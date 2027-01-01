package main

import (
	"bufio"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// everything here drives the existing shell scripts so the CLI and the dashboard stay in sync

func p(name string) string    { return filepath.Join(addonDir, name) }
func ctlPath() string         { return p("zapret-reloaded.sh") }
func configPath() string      { return p("config") }
func bcPidFile() string       { return "/tmp/zapret-reloaded-blockcheck.pid" }
func bcLog() string           { return "/tmp/zapret-reloaded-blockcheck.log" }
func bcSummary() string       { return p("blockcheck-summary.txt") }
func bcStatus() string        { return p("blockcheck-status.txt") }
func scanDomainsFile() string { return p("scan-domains") }
func updateLogFile() string   { return "/tmp/zapret-reloaded-update.log" }
func updatePidFile() string   { return "/tmp/zapret-reloaded-update.pid" }
func daemonPidFile() string {
	return "/tmp/zapret-reloaded.pid"
}

const defaultDomains = "pornhub.com xvideos.com xnxx.com paradisehill.cc"

// configMu serializes config edits and service actions
var configMu sync.Mutex

func run(timeout time.Duration, name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, name, args...)
	cmd.Dir = "/tmp"
	out, err := cmd.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return string(out), fmt.Errorf("timed out after %s", timeout)
	}
	return string(out), err
}

// detached runs a command in its own session so it survives a dashboard restart
func detached(logPath string, env []string, name string, args ...string) (int, error) {
	lf, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return 0, err
	}
	defer lf.Close()
	cmd := exec.Command(name, args...)
	cmd.Dir = "/tmp"
	cmd.Stdout, cmd.Stderr = lf, lf
	cmd.Env = append(os.Environ(), env...)
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	pid := cmd.Process.Pid
	go cmd.Wait() // reap
	return pid, nil
}

// ---------------- config (a sourced shell file) ----------------

const defaultStubbornStrategy = "--lua-desync=wssize_fixer:wsize=1:scale=6:cutoff=d2 --payload=tls_client_hello --lua-desync=multidisorder:pos=sniext+4:seqovl=sniext+3"

var configKeys = []string{"ZAPRET_DIR", "QNUM", "DESYNC_MARK", "WAN_IF", "PORTS_TCP", "BLOCK_QUIC", "AUTO_HOSTLIST", "HOSTLIST_AUTO", "PKT_OUT", "PKT_IN", "HOSTLIST_EXCLUDE", "HOSTLIST_STUBBORN", "STUBBORN_STRATEGY", "SCOPE_IP", "STRATEGY"}

// readConfig sources the config with sh so values match what the control script sees
func readConfig() (map[string]string, error) {
	if _, err := os.Stat(configPath()); err != nil {
		// let the control script create the default config
		_, _ = run(10*time.Second, "sh", ctlPath(), "status")
	}
	script := "ADDON_DIR=" + shQuote(addonDir) + "; . \"$1\" >/dev/null 2>&1; [ -z \"$STRATEGY\" ] && [ -n \"$NFQWS2_STRATEGY\" ] && STRATEGY=\"$NFQWS2_STRATEGY\"; for k in " + strings.Join(configKeys, " ") + "; do eval \"v=\\$$k\"; printf '%s=%s\\0' \"$k\" \"$v\"; done"
	out, err := exec.Command("sh", "-c", script, "sh", configPath()).Output()
	if err != nil {
		return nil, fmt.Errorf("reading config: %v", err)
	}
	m := map[string]string{}
	for _, kv := range strings.Split(string(out), "\x00") {
		if i := strings.IndexByte(kv, '='); i > 0 {
			m[kv[:i]] = kv[i+1:]
		}
	}
	return m, nil
}

func shQuote(s string) string { return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'" }

// setConfig rewrites only the given KEY= lines (or appends them); every other line is kept as is
func setConfig(vals map[string]string) error {
	b, err := os.ReadFile(configPath())
	if err != nil {
		return err
	}
	lines := strings.Split(strings.TrimRight(string(b), "\n"), "\n")
	if _, hasStrat := vals["STRATEGY"]; hasStrat {
		filtered := make([]string, 0, len(lines))
		for _, l := range lines {
			if strings.HasPrefix(l, "NFQWS2_STRATEGY=") {
				continue
			}
			filtered = append(filtered, l)
		}
		lines = filtered
	}
	done := map[string]bool{}
	for i, l := range lines {
		for k, v := range vals {
			if strings.HasPrefix(l, k+"=") {
				lines[i] = k + "=" + shQuote(v)
				done[k] = true
			}
		}
	}
	keys := make([]string, 0, len(vals))
	for k := range vals {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	for _, k := range keys {
		if !done[k] {
			lines = append(lines, k+"="+shQuote(vals[k]))
		}
	}
	tmp := configPath() + ".tmp"
	if err := os.WriteFile(tmp, []byte(strings.Join(lines, "\n")+"\n"), 0644); err != nil {
		return err
	}
	if err := os.Rename(tmp, configPath()); err != nil {
		return err
	}
	// verify round trip
	got, err := readConfig()
	if err != nil {
		return err
	}
	for k, v := range vals {
		if got[k] != v {
			return fmt.Errorf("config verification failed for %s", k)
		}
	}
	return nil
}

func backupConfig() error {
	b, err := os.ReadFile(configPath())
	if err != nil {
		return err
	}
	return os.WriteFile(configPath()+".prev", b, 0644)
}

var (
	reInt   = regexp.MustCompile(`^[0-9]{1,6}$`)
	rePorts = regexp.MustCompile(`^[0-9]{1,5}([,:][0-9]{1,5})*$`)
	reIface = regexp.MustCompile(`^[A-Za-z0-9._-]{0,15}$`)
	reIP    = regexp.MustCompile(`^([0-9]{1,3}\.){3}[0-9]{1,3}$`)
	reHost  = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9-]{0,62}\.)+[A-Za-z]{2,63}$`)
)

func validateSettings(v map[string]string) error {
	for k, val := range v {
		ok := true
		switch k {
		case "PORTS_TCP":
			ok = rePorts.MatchString(val)
		case "BLOCK_QUIC", "AUTO_HOSTLIST":
			ok = val == "" || val == "0" || val == "1"
		case "PKT_OUT", "PKT_IN":
			ok = reInt.MatchString(val) && val != "0"
		case "WAN_IF":
			ok = reIface.MatchString(val)
		case "SCOPE_IP":
			ok = val == "" || reIP.MatchString(val)
		case "STRATEGY", "STUBBORN_STRATEGY":
			ok = strings.TrimSpace(val) != "" && !strings.ContainsAny(val, "\n\r") && len(val) < 4000
		default:
			return fmt.Errorf("setting %s cannot be changed here", k)
		}
		if !ok {
			return fmt.Errorf("invalid value for %s", k)
		}
	}
	return nil
}

// ---------------- status ----------------

type ruleCounter struct {
	Chain   string `json:"chain"`
	Packets int64  `json:"packets"`
	Bytes   int64  `json:"bytes"`
}

type status struct {
	Version           string            `json:"version"`
	WebVersion        string            `json:"webVersion"`
	Running           bool              `json:"running"`
	Pid               int               `json:"pid"`
	UptimeSec         int64             `json:"uptimeSec"`
	RSSKB             int64             `json:"rssKB"`
	Autostart         bool              `json:"autostart"`
	WanIf             string            `json:"wanIf"`
	Queue             string            `json:"queue"`
	Rules             []ruleCounter     `json:"rules"`
	Strategy          string            `json:"strategy"`
	StubbornCount     int               `json:"stubbornCount"`
	StubbornStrategy  string            `json:"stubbornStrategy,omitempty"`
	BlockQuic         bool              `json:"blockQuic"`
	AutoHostlist      bool              `json:"autoHostlist"`
	AutoHostlistCount int               `json:"autoHostlistCount"`
	Scope             string            `json:"scope"`
	ScanRunning       bool              `json:"scanRunning"`
	Router            map[string]string `json:"router"`
	Config            map[string]string `json:"config"`
}

func nvram(k string) string {
	out, err := exec.Command("nvram", "get", k).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func getStatus() (status, error) {
	c, err := readConfig()
	if err != nil {
		return status{}, err
	}
	s := status{WebVersion: version, Config: c, Queue: c["QNUM"], Strategy: c["STRATEGY"], BlockQuic: c["BLOCK_QUIC"] == "1", AutoHostlist: c["AUTO_HOSTLIST"] == "1", Scope: c["SCOPE_IP"]}
	if b, err := os.ReadFile(p("version")); err == nil {
		s.Version = strings.TrimSpace(string(b))
	}
	s.Pid, s.Running = runningPid(daemonPidFile())
	if s.Running {
		s.UptimeSec = procUptime(s.Pid)
		s.RSSKB = procRSS(s.Pid)
	} else {
		s.Pid = 0
	}
	_, err = os.Stat(p("disabled"))
	s.Autostart = err != nil
	s.WanIf = c["WAN_IF"]
	if s.WanIf == "" {
		if s.WanIf = nvram("wan0_pppoe_ifname"); s.WanIf == "" {
			s.WanIf = nvram("wan0_ifname")
		}
	}
	s.Rules = ruleCounters()
	_, s.ScanRunning = runningPid(bcPidFile())
	sp := c["HOSTLIST_STUBBORN"]
	if sp == "" {
		sp = p("hosts-stubborn.txt")
	}
	if b, err := os.ReadFile(sp); err == nil {
		for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
			l = strings.TrimSpace(l)
			if l != "" && !strings.HasPrefix(l, "#") {
				s.StubbornCount++
			}
		}
	}
	if s.StubbornCount > 0 {
		s.StubbornStrategy = c["STUBBORN_STRATEGY"]
		if s.StubbornStrategy == "" {
			s.StubbornStrategy = defaultStubbornStrategy
		}
	}
	ap := c["HOSTLIST_AUTO"]
	if ap == "" {
		ap = p("hosts-auto.txt")
	}
	if b, err := os.ReadFile(ap); err == nil {
		for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
			l = strings.TrimSpace(l)
			if l != "" && !strings.HasPrefix(l, "#") {
				s.AutoHostlistCount++
			}
		}
	}
	s.Router = map[string]string{"model": nvram("productid"), "firmware": nvram("buildno"), "lan": nvram("lan_ipaddr")}
	return s, nil
}

func ruleCounters() []ruleCounter {
	res := []ruleCounter{}
	for _, ch := range []string{"ZAPRET_RELOADED_OUT", "ZAPRET_RELOADED_IN"} {
		out, err := exec.Command("iptables", "-t", "mangle", "-L", ch, "-n", "-v", "-x").Output()
		if err != nil {
			continue
		}
		rc := ruleCounter{Chain: ch}
		sc := bufio.NewScanner(strings.NewReader(string(out)))
		for sc.Scan() {
			f := strings.Fields(sc.Text())
			if len(f) > 2 && f[2] == "NFQUEUE" {
				pk, _ := strconv.ParseInt(f[0], 10, 64)
				by, _ := strconv.ParseInt(f[1], 10, 64)
				rc.Packets += pk
				rc.Bytes += by
			}
		}
		res = append(res, rc)
	}
	return res
}

func procUptime(pid int) int64 {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
	if err != nil {
		return 0
	}
	s := string(b)
	i := strings.LastIndexByte(s, ')')
	if i < 0 {
		return 0
	}
	f := strings.Fields(s[i+1:])
	if len(f) < 20 {
		return 0
	}
	start, _ := strconv.ParseInt(f[19], 10, 64) // starttime, clock ticks (USER_HZ=100)
	ub, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return 0
	}
	up, _ := strconv.ParseFloat(strings.Fields(string(ub))[0], 64)
	return int64(up) - start/100
}

func procRSS(pid int) int64 {
	b, err := os.ReadFile(fmt.Sprintf("/proc/%d/status", pid))
	if err != nil {
		return 0
	}
	for _, l := range strings.Split(string(b), "\n") {
		if strings.HasPrefix(l, "VmRSS:") {
			f := strings.Fields(l)
			if len(f) >= 2 {
				n, _ := strconv.ParseInt(f[1], 10, 64)
				return n
			}
		}
	}
	return 0
}

// ---------------- service ----------------

func serviceAction(action string) (string, error) {
	switch action {
	case "start", "stop", "restart":
	default:
		return "", fmt.Errorf("unknown action")
	}
	configMu.Lock()
	defer configMu.Unlock()
	return run(60*time.Second, "sh", ctlPath(), action)
}

// ---------------- strategy scan ----------------

type candidate struct {
	Score    int      `json:"score"`
	Coverage []string `json:"coverage"`
	Strategy string   `json:"strategy"`
}

type scanState struct {
	Running    bool        `json:"running"`
	Domains    string      `json:"domains"`
	Status     []string    `json:"status"`
	LogTail    []string    `json:"logTail"`
	Finished   string      `json:"finished"`
	Candidates []candidate `json:"candidates"`
}

func scanDomains() string {
	b, _ := os.ReadFile(scanDomainsFile())
	if d := strings.TrimSpace(string(b)); d != "" {
		return d
	}
	return defaultDomains
}

func tailLines(path string, n int) []string {
	b, err := os.ReadFile(path)
	if err != nil {
		return []string{}
	}
	trimmed := strings.TrimRight(strings.ReplaceAll(string(b), "\r", ""), "\n")
	if trimmed == "" {
		return []string{}
	}
	lines := strings.Split(trimmed, "\n")
	if len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return lines
}

func getScan() scanState {
	st := scanState{Domains: scanDomains()}
	_, st.Running = runningPid(bcPidFile())
	st.Status = tailLines(bcStatus(), 12)
	if st.Running {
		st.LogTail = tailLines(bcLog(), 25)
	} else {
		st.Candidates = parseCandidates(bcSummary(), 20)
		if fi, err := os.Stat(bcSummary()); err == nil {
			st.Finished = fi.ModTime().Format(time.RFC3339)
		}
	}
	return st
}

func startScan(domains string) error {
	if _, ok := runningPid(bcPidFile()); ok {
		return fmt.Errorf("a scan is already running")
	}
	f, err := parseDomainList(domains, 10)
	if err != nil {
		return err
	}
	domains = strings.Join(f, " ")
	if err := os.WriteFile(scanDomainsFile(), []byte(domains+"\n"), 0644); err != nil {
		return err
	}
	os.Remove(bcSummary())
	_, err = detached("/dev/null", []string{"DOMAINS=" + domains}, "sh", p("blockcheck-run.sh"))
	if err != nil {
		return err
	}
	time.Sleep(1500 * time.Millisecond)
	return nil
}

func cancelScan() error {
	pid, ok := runningPid(bcPidFile())
	if !ok {
		return fmt.Errorf("no scan running")
	}
	// the runner traps TERM, kills blockcheck and restores Zapret-Reloaded
	_ = exec.Command("pkill", "-TERM", "-f", "blockcheck2.sh").Run()
	return syscall.Kill(pid, syscall.SIGTERM)
}

func clearScanResults() error {
	if _, ok := runningPid(bcPidFile()); ok {
		return fmt.Errorf("a deep scan is currently running")
	}
	for _, f := range []string{bcSummary(), bcStatus(), bcLog()} {
		if err := os.Remove(f); err != nil && !os.IsNotExist(err) {
			return err
		}
	}
	return nil
}

var (
	reCov  = regexp.MustCompile(`^([0-9]+)/([0-9]+) `)
	reTest = regexp.MustCompile(`curl_test_([a-z0-9_]+)`)
	reDom  = regexp.MustCompile(`^curl_test_[a-z0-9_]+ ipv[46] (\S+) :`)
)

// parseCandidates ranks strategies from a blockcheck2 summary by total successes
// across tests and sites (COVERAGE section); falls back to raw result lines.
func parseCandidates(path string, limit int) []candidate {
	b, err := os.ReadFile(path)
	if err != nil {
		return []candidate{}
	}
	type acc struct {
		idx   int
		score int
		cov   []string
	}
	m := map[string]*acc{}
	var order []string
	add := func(s, t string, k int, n string) {
		a, ok := m[s]
		if !ok {
			a = &acc{idx: len(order)}
			m[s] = a
			order = append(order, s)
		}
		a.score += k
		if n == "" {
			a.cov = append(a.cov, t)
		} else {
			a.cov = append(a.cov, fmt.Sprintf("%s %d/%s", t, k, n))
		}
	}
	type fbKey struct{ s, t string }
	fb := map[fbKey]int{}
	var fbOrder []fbKey
	doms := map[string]bool{}
	have, cov := false, false
	for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
		if strings.HasPrefix(l, "* COVERAGE") {
			cov = true
			continue
		}
		if cov && l == "" {
			cov = false
			continue
		}
		i := strings.LastIndex(l, " : nfqws2 ")
		if i < 0 {
			continue
		}
		s := strings.TrimSpace(l[i+len(" : nfqws2 "):])
		t := ""
		if mt := reTest.FindStringSubmatch(l); mt != nil {
			t = strings.TrimPrefix(mt[1], "https_")
		}
		if cov {
			if mc := reCov.FindStringSubmatch(l); mc != nil {
				k, _ := strconv.Atoi(mc[1])
				add(s, t, k, mc[2])
				have = true
			}
		} else if !strings.HasPrefix(l, "* ") {
			if md := reDom.FindStringSubmatch(l); md != nil {
				doms[md[1]] = true
			}
			key := fbKey{s, t}
			if _, ok := fb[key]; !ok {
				fbOrder = append(fbOrder, key)
			}
			fb[key]++
		}
	}
	if !have {
		denom := ""
		if len(doms) > 0 {
			denom = strconv.Itoa(len(doms))
		}
		for _, k := range fbOrder {
			add(k.s, k.t, fb[k], denom)
		}
	}
	res := make([]candidate, 0, len(order))
	for _, s := range order {
		res = append(res, candidate{Score: m[s].score, Coverage: m[s].cov, Strategy: s})
	}
	sort.SliceStable(res, func(i, j int) bool { return res[i].Score > res[j].Score })
	if len(res) > limit {
		res = res[:limit]
	}
	return res
}

type siteResult struct {
	Domain string `json:"domain"`
	OK     bool   `json:"ok"`
	Code   string `json:"code"`
}

func testSites(domains []string) []siteResult {
	res := make([]siteResult, len(domains))
	var wg sync.WaitGroup
	for i, d := range domains {
		wg.Add(1)
		go func(i int, d string) {
			defer wg.Done()
			out, _ := run(15*time.Second, "curl", "-s", "-L", "--max-redirs", "6", "-A", "Mozilla/5.0", "-o", "/dev/null", "-m", "10", "-w", "%{http_code}", "https://"+d)
			code := strings.TrimSpace(out)
			res[i] = siteResult{Domain: d, Code: code, OK: code != "" && code != "000"}
		}(i, d)
	}
	wg.Wait()
	return res
}

func applyStrategy(strategy string) ([]siteResult, error) {
	if err := validateSettings(map[string]string{"STRATEGY": strategy}); err != nil {
		return nil, err
	}
	configMu.Lock()
	if err := backupConfig(); err != nil {
		configMu.Unlock()
		return nil, err
	}
	if err := setConfig(map[string]string{"STRATEGY": strategy}); err != nil {
		_ = restoreConfig()
		configMu.Unlock()
		return nil, err
	}
	_, _ = run(60*time.Second, "sh", ctlPath(), "restart")
	configMu.Unlock()
	time.Sleep(2 * time.Second)
	return testSites(strings.Fields(scanDomains())), nil
}

func applyStubbornStrategy(strategy string) error {
	if err := validateSettings(map[string]string{"STUBBORN_STRATEGY": strategy}); err != nil {
		return err
	}
	configMu.Lock()
	if err := backupConfig(); err != nil {
		configMu.Unlock()
		return err
	}
	if err := setConfig(map[string]string{"STUBBORN_STRATEGY": strategy}); err != nil {
		_ = restoreConfig()
		configMu.Unlock()
		return err
	}
	_, _ = run(60*time.Second, "sh", ctlPath(), "restart")
	configMu.Unlock()
	time.Sleep(2 * time.Second)
	return nil
}

func readStubbornDomains(limit int) []string {
	pth, err := stubbornHostlistPath()
	if err != nil {
		return nil
	}
	b, err := os.ReadFile(pth)
	if err != nil {
		return nil
	}
	seen := map[string]bool{}
	var out []string
	for _, line := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		dom, err := normalizeDomainInput(line)
		if err != nil || seen[dom] {
			continue
		}
		seen[dom] = true
		out = append(out, dom)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}

func restoreConfig() error {
	b, err := os.ReadFile(configPath() + ".prev")
	if err != nil {
		return fmt.Errorf("no previous config saved")
	}
	return os.WriteFile(configPath(), b, 0644)
}

func revertStrategy() error {
	configMu.Lock()
	defer configMu.Unlock()
	if err := restoreConfig(); err != nil {
		return err
	}
	_, err := run(60*time.Second, "sh", ctlPath(), "restart")
	return err
}

// ---------------- updates ----------------

func latestRelease() (string, error) {
	out, err := run(20*time.Second, "curl", "-fsSL", "--connect-timeout", "10", "https://api.github.com/repos/asaddon/Zapret-Reloaded/releases/latest")
	if err != nil {
		return "", fmt.Errorf("cannot reach GitHub")
	}
	m := regexp.MustCompile(`"tag_name":\s*"((?:r[0-9]|reloaded-v)[^"]+)"`).FindStringSubmatch(out)
	if m == nil {
		return "", fmt.Errorf("no release found")
	}
	return m[1], nil
}

func startUpdate() error {
	if _, ok := runningPid(updatePidFile()); ok {
		return fmt.Errorf("an update is already running")
	}
	pid, err := detached(updateLogFile(), nil, "sh", p("zapret-reloaded-installer.sh"), "update")
	if err != nil {
		return err
	}
	return os.WriteFile(updatePidFile(), []byte(strconv.Itoa(pid)), 0644)
}
