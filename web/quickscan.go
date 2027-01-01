package main

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Isolated strategy testing using SO_MARK + dedicated mangle chains (ZR_TEST_OUT / ZR_TEST_IN).
// Disjoint from live ZAPRET_RELOADED mark (0x60000000), old zapret1 (0x40000000), and VPN marks (0x1, 0x9).
const (
	testTagMark    = 0x10000000
	testDesyncMark = 0x08000000
	testChainOut   = "ZR_TEST_OUT"
	testChainIn    = "ZR_TEST_IN"
)

// Nearby CDN sites probed alongside every strategy so presets that break normal sites
// (e.g. a decoy TTL high enough to reach Google/Cloudflare edge servers) are flagged and demoted.
var sanityDomains = []string{"google.com", "cloudflare.com", "github.com"}

type strategyPreset struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Strategy    string `json:"strategy"`
	Advanced    bool   `json:"advanced,omitempty"`
}

var strategyPresets = []strategyPreset{
	{
		ID:          "fake-ttl5",
		Name:        "Fake Packet (TTL 5)",
		Description: "Sends a decoy packet that expires before the server. Fast and widely effective.",
		Strategy:    "--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=5 --payload=http_req --lua-desync=fake:blob=fake_default_http:ip_ttl=5",
	},
	{
		ID:          "fake-autottl",
		Name:        "Fake Packet (Auto-TTL)",
		Description: "Estimates hop distance to the server automatically to expire decoy packets cleanly.",
		Strategy:    "--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_autottl=2,3-20 --payload=http_req --lua-desync=fake:blob=fake_default_http:ip_autottl=2,3-20",
	},
	{
		ID:          "fake-ttl3",
		Name:        "Fake Packet (Low TTL 3)",
		Description: "For ISPs whose DPI filter sits very close to your router.",
		Strategy:    "--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=3 --payload=http_req --lua-desync=fake:blob=fake_default_http:ip_ttl=3",
	},
	{
		ID:          "fake-ttl7",
		Name:        "Fake Packet (TTL 7)",
		Description: "For ISPs whose DPI filter sits farther downstream.",
		Strategy:    "--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=7 --payload=http_req --lua-desync=fake:blob=fake_default_http:ip_ttl=7",
	},
	{
		ID:          "fake-badsum",
		Name:        "Fake Packet (Bad Checksum)",
		Description: "Decoy packet with an invalid TCP checksum so the real server drops it.",
		Strategy:    "--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:badsum:tls_mod=rnd,dupsid --payload=http_req --lua-desync=fake:blob=fake_default_http:badsum",
	},
	{
		ID:          "multisplit-sni",
		Name:        "SNI Split",
		Description: "Breaks the hostname field across multiple small packets without sending decoys.",
		Strategy:    "--payload=tls_client_hello --lua-desync=multisplit:pos=1,sniext+1,host+1,midsld-2,midsld,midsld+2,endhost-1 --payload=http_req --lua-desync=multisplit:pos=method+2,midsld",
	},
	{
		ID:          "multidisorder-sni",
		Name:        "Out-of-Order Split",
		Description: "Splits the request and delivers the pieces out of order.",
		Strategy:    "--payload=tls_client_hello --lua-desync=multidisorder:pos=1,midsld --payload=http_req --lua-desync=multidisorder:pos=method+2,midsld",
	},
	{
		ID:          "multidisorder-seqovl",
		Name:        "Overlap Disorder",
		Description: "Sends overlapping out-of-order segments to confuse stateful DPI inspection.",
		Strategy:    "--payload=tls_client_hello --lua-desync=multidisorder:pos=midsld:seqovl=midsld-1 --payload=http_req --lua-desync=multidisorder:pos=midsld:seqovl=2",
	},
	{
		ID:          "fake-badsum-split",
		Name:        "Fake + SNI Split",
		Description: "Combines a bad-checksum decoy with hostname splitting for tougher filters.",
		Strategy:    "--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:badsum:tls_mod=rnd,dupsid --lua-desync=multisplit:pos=1,sniext+1,midsld --payload=http_req --lua-desync=fake:blob=fake_default_http:badsum --lua-desync=multisplit:pos=midsld",
	},
	{
		ID:          "syndata-disorder",
		Name:        "Syndata + Disorder",
		Description: "Places decoy TLS data in the initial SYN packet plus out-of-order splitting.",
		Strategy:    "--lua-desync=syndata:blob=fake_default_tls:tls_mod=rnd,dupsid,rndsni --payload=tls_client_hello --lua-desync=multidisorder --payload=http_req --lua-desync=multidisorder:pos=midsld",
	},
	{
		ID:          "hostfakesplit",
		Name:        "Host Fake Split",
		Description: "Wraps the real hostname between fake segments with shifted TCP timestamps.",
		Strategy:    "--payload=tls_client_hello --lua-desync=hostfakesplit:disorder_after:nofake1:midhost=midsld:tcp_ts=-1000 --payload=http_req --lua-desync=hostfakesplit:midhost=midsld:tcp_ts=-1000",
	},
	// Advanced / stubborn-site presets (window-shrink and SYN-data)
	{
		ID:          "wssize-fixer-disorder",
		Name:        "Window Shrink Fixer + SNI Overlap",
		Description: "Shrinks the TCP handshake window (wsize=2) for stubborn TLS 1.2 sites, then restores full TCP window speed for downloads. Fastest & most reliable single-profile stubborn preset.",
		Strategy:    "--lua-desync=wssize_fixer:wsize=2:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=sniext+4:seqovl=sniext+3 --payload=http_req --lua-desync=multidisorder:pos=midsld",
		Advanced:    true,
	},
	{
		ID:          "wssize-disorder-sniext4",
		Name:        "Window Shrink + SNI Overlap Disorder",
		Description: "Shrinks the TCP handshake window to fragment TLS 1.2 certificates with overlapping out-of-order segments. Fast on normal sites and beats stubborn TLS 1.2 blocks.",
		Strategy:    "--lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=sniext+4:seqovl=sniext+3 --payload=http_req --lua-desync=multidisorder:pos=midsld",
		Advanced:    true,
	},
	{
		ID:          "wssize-disorder-sniext1",
		Name:        "Window Shrink + Fake Overlap Disorder",
		Description: "Shrinks the TCP handshake window with randomized fake-TLS overlap segments delivered out of order for strict TLS 1.2 DPI.",
		Strategy:    "--lua-init=fake_default_tls=tls_mod(fake_default_tls,'rnd') --lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multidisorder:pos=sniext+1:seqovl=sniext:seqovl_pattern=fake_default_tls --payload=http_req --lua-desync=multidisorder:pos=midsld",
		Advanced:    true,
	},
	{
		ID:          "wssize-multisplit-seqovl",
		Name:        "Window Shrink + Overlap Split",
		Description: "Shrinks the TCP handshake window with in-order fake-TLS overlap splitting. Works on servers that dislike out-of-order segments (slightly slower handshakes).",
		Strategy:    "--lua-init=fake_default_tls=tls_mod(fake_default_tls,'rnd') --lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=multisplit:pos=10:seqovl=#fake_default_tls:seqovl_pattern=fake_default_tls --payload=http_req --lua-desync=multisplit:pos=midsld",
		Advanced:    true,
	},
	{
		ID:          "wssize-tcpseg-seqovl",
		Name:        "Window Shrink + TCP Segment Overlap",
		Description: "Shrinks the TCP handshake window and re-segments the ClientHello with a fake-TLS overlap prefix.",
		Strategy:    "--lua-init=fake_default_tls=tls_mod(fake_default_tls,'rnd') --lua-desync=wssize:wsize=1:scale=6 --payload=tls_client_hello --lua-desync=tcpseg:pos=0,-1:seqovl=#fake_default_tls:seqovl_pattern=fake_default_tls --lua-desync=drop --payload=http_req --lua-desync=multisplit:pos=midsld",
		Advanced:    true,
	},
	{
		ID:          "syndata-raw-disorder",
		Name:        "Syndata (Minimal) + Disorder",
		Description: "Sends minimal payload inside the TCP SYN packet plus out-of-order splitting without shrinking TCP windows. Fast, though some strict servers drop SYN data.",
		Strategy:    "--lua-desync=syndata --payload=tls_client_hello --lua-desync=multidisorder --payload=http_req --lua-desync=multidisorder:pos=midsld",
		Advanced:    true,
	},
}

type probeResult struct {
	Domain     string `json:"domain"`
	OK         bool   `json:"ok"`
	Code       int    `json:"code"`
	Ms         int64  `json:"ms"`
	Error      string `json:"error,omitempty"`
	TLSVersion string `json:"tlsVersion,omitempty"`
	Location   string `json:"location,omitempty"`
}

type quickScanOpts struct {
	Confirm     int    `json:"confirm"`
	StopOnFirst bool   `json:"stopOnFirst"`
	TLSMode     string `json:"tlsMode"`
	UseWinners  *bool  `json:"useWinners"`
}

func normalizeOpts(o quickScanOpts) quickScanOpts {
	if o.Confirm < 1 {
		o.Confirm = 1
	}
	if o.Confirm > 3 {
		o.Confirm = 3
	}
	switch o.TLSMode {
	case "1.2", "1.3":
	default:
		o.TLSMode = "auto"
	}
	if o.UseWinners == nil {
		t := true
		o.UseWinners = &t
	}
	return o
}

type presetResult struct {
	ID           string        `json:"id"`
	Name         string        `json:"name"`
	Description  string        `json:"description"`
	Strategy     string        `json:"strategy"`
	Advanced     bool          `json:"advanced,omitempty"`
	Passed       int           `json:"passed"`
	Total        int           `json:"total"`
	AvgMs        int64         `json:"avgMs"`
	Results      []probeResult `json:"results"`
	Sanity       []probeResult `json:"sanity,omitempty"`
	SanityPassed int           `json:"sanityPassed,omitempty"`
	SanityTotal  int           `json:"sanityTotal,omitempty"`
	SanityAvgMs  int64         `json:"sanityAvgMs,omitempty"`
	BreaksNormal bool          `json:"breaksNormal,omitempty"`
	Error        string        `json:"error,omitempty"`
}

type quickScanState struct {
	Running             bool           `json:"running"`
	Step                int            `json:"step"`
	Total               int            `json:"total"`
	CurrentName         string         `json:"currentName"`
	Domains             string         `json:"domains"`
	Confirm             int            `json:"confirm,omitempty"`
	TLSMode             string         `json:"tlsMode,omitempty"`
	StopOnFirst         bool           `json:"stopOnFirst,omitempty"`
	Baseline            []probeResult  `json:"baseline"`
	BaselineSanity      []probeResult  `json:"baselineSanity,omitempty"`
	BaselineSanityAvgMs int64          `json:"baselineSanityAvgMs,omitempty"`
	Results             []presetResult `json:"results"`
	Finished            string         `json:"finished,omitempty"`
	Error               string         `json:"error,omitempty"`
}

// ---------------- iptables isolation ----------------

func iptMangle(args ...string) error {
	return exec.Command("iptables", append([]string{"-t", "mangle"}, args...)...).Run()
}

func cleanupTestFirewall() {
	for _, table := range []string{"POSTROUTING", "INPUT"} {
		for i := 0; i < 16; i++ {
			out, err := exec.Command("iptables", "-t", "mangle", "-L", table, "--line-numbers", "-n").Output()
			if err != nil {
				break
			}
			deleted := false
			for _, line := range strings.Split(string(out), "\n") {
				f := strings.Fields(line)
				if len(f) >= 2 && (f[1] == testChainOut || f[1] == testChainIn) {
					_ = iptMangle("-D", table, f[0])
					deleted = true
					break
				}
			}
			if !deleted {
				break
			}
		}
	}
	for _, ch := range []string{testChainOut, testChainIn} {
		_ = iptMangle("-F", ch)
		_ = iptMangle("-X", ch)
	}
}

func setupTestFirewall(wanIf string, testQnum int, withQueue bool) error {
	cleanupTestFirewall()
	tagHex := fmt.Sprintf("0x%x/0x%x", testTagMark, testTagMark)
	desyncHex := fmt.Sprintf("0x%x/0x%x", testDesyncMark, testDesyncMark)
	qStr := strconv.Itoa(testQnum)

	if err := iptMangle("-N", testChainOut); err != nil {
		return fmt.Errorf("create %s: %w", testChainOut, err)
	}
	if err := iptMangle("-N", testChainIn); err != nil {
		cleanupTestFirewall()
		return fmt.Errorf("create %s: %w", testChainIn, err)
	}

	rules := [][]string{
		// Outgoing: accept test nfqws2's own injected packets first
		{"-A", testChainOut, "-m", "mark", "--mark", desyncHex, "-j", "ACCEPT"},
		// Stamp conntrack so replies are matched cleanly in INPUT
		{"-A", testChainOut, "-m", "mark", "--mark", tagHex, "-j", "CONNMARK", "--set-xmark", tagHex},
	}
	if withQueue {
		rules = append(rules, []string{
			"-A", testChainOut, "-m", "mark", "--mark", tagHex,
			"-p", "tcp", "-m", "multiport", "--dports", "80,443",
			"-m", "connbytes", "--connbytes", "1:8", "--connbytes-mode", "packets", "--connbytes-dir", "original",
			"-j", "NFQUEUE", "--queue-num", qStr, "--queue-bypass",
		})
	}
	// Never let tagged test traffic fall through to live ZAPRET_RELOADED_OUT
	rules = append(rules, []string{"-A", testChainOut, "-m", "mark", "--mark", tagHex, "-j", "ACCEPT"})

	if withQueue {
		rules = append(rules, []string{
			"-A", testChainIn, "-m", "connmark", "--mark", tagHex,
			"-p", "tcp", "-m", "multiport", "--sports", "80,443",
			"-m", "connbytes", "--connbytes", "1:8", "--connbytes-mode", "packets", "--connbytes-dir", "reply",
			"-j", "NFQUEUE", "--queue-num", qStr, "--queue-bypass",
		})
	}
	// Never let tagged test replies fall through to live ZAPRET_RELOADED_IN
	rules = append(rules, []string{"-A", testChainIn, "-m", "connmark", "--mark", tagHex, "-j", "ACCEPT"})

	// Attach at position 1 so rules execute BEFORE live ZAPRET_RELOADED chains
	rules = append(rules,
		[]string{"-I", "POSTROUTING", "1", "-o", wanIf, "-p", "tcp", "-j", testChainOut},
		[]string{"-I", "INPUT", "1", "-i", wanIf, "-p", "tcp", "-j", testChainIn},
	)

	for _, r := range rules {
		if err := iptMangle(r...); err != nil {
			cleanupTestFirewall()
			return fmt.Errorf("iptables %s: %w", strings.Join(r, " "), err)
		}
	}
	return nil
}

// ---------------- marked probe ----------------

func shortProbeErr(err error) string {
	if err == nil {
		return ""
	}
	s := strings.ToLower(err.Error())
	switch {
	case errors.Is(err, context.DeadlineExceeded), strings.Contains(s, "timeout"), strings.Contains(s, "deadline exceeded"):
		return "timeout"
	case strings.Contains(s, "connection reset"):
		return "connection reset"
	case strings.Contains(s, "connection refused"):
		return "refused"
	case strings.Contains(s, "eof"):
		return "connection closed"
	case strings.Contains(s, "no such host"):
		return "DNS failed"
	case strings.Contains(s, "tls"), strings.Contains(s, "x509"):
		return "TLS error"
	case strings.Contains(s, "too many redirects"):
		return "too many redirects"
	default:
		return "failed"
	}
}

func probeDomainsMarked(ctx context.Context, domains []string) []probeResult {
	return probeDomains(ctx, domains, true, "auto")
}

func probeDomains(ctx context.Context, domains []string, marked bool, tlsMode string) []probeResult {
	dialer := &net.Dialer{Timeout: 4 * time.Second}
	if marked {
		dialer.Control = func(network, address string, c syscall.RawConn) error {
			var sockErr error
			if err := c.Control(func(fd uintptr) {
				sockErr = setSocketMark(fd, testTagMark)
			}); err != nil {
				return err
			}
			return sockErr
		}
	}
	tlsCfg := &tls.Config{
		CurvePreferences: []tls.CurveID{tls.X25519, tls.CurveP256, tls.CurveP384},
	}
	switch tlsMode {
	case "1.2":
		tlsCfg.MinVersion = tls.VersionTLS12
		tlsCfg.MaxVersion = tls.VersionTLS12
	case "1.3":
		tlsCfg.MinVersion = tls.VersionTLS13
	}
	tr := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(dctx context.Context, _, addr string) (net.Conn, error) {
			return dialer.DialContext(dctx, "tcp4", addr)
		},
		TLSClientConfig:     tlsCfg,
		TLSHandshakeTimeout: 4 * time.Second,
	}
	defer tr.CloseIdleConnections()

	client := &http.Client{
		Transport: tr,
		Timeout:   8 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 6 {
				return fmt.Errorf("too many redirects")
			}
			req.Header.Set("User-Agent", "Mozilla/5.0")
			return nil
		},
	}

	out := make([]probeResult, len(domains))
	var wg sync.WaitGroup
	for i, d := range domains {
		wg.Add(1)
		go func(i int, d string) {
			defer wg.Done()
			pctx, cancel := context.WithTimeout(ctx, 8*time.Second)
			defer cancel()
			start := time.Now()
			req, err := http.NewRequestWithContext(pctx, http.MethodGet, "https://"+d+"/", nil)
			if err != nil {
				out[i] = probeResult{Domain: d, Error: "invalid url"}
				return
			}
			req.Header.Set("User-Agent", "Mozilla/5.0")
			resp, err := client.Do(req)
			ms := time.Since(start).Milliseconds()
			if err != nil {
				out[i] = probeResult{Domain: d, Ms: ms, Error: shortProbeErr(err)}
				return
			}
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			_ = resp.Body.Close()
			tlsVer := ""
			if resp.TLS != nil {
				switch resp.TLS.Version {
				case tls.VersionTLS13:
					tlsVer = "1.3"
				case tls.VersionTLS12:
					tlsVer = "1.2"
				case tls.VersionTLS11:
					tlsVer = "1.1"
				case tls.VersionTLS10:
					tlsVer = "1.0"
				}
			}
			loc := ""
			if resp.Request != nil && resp.Request.URL != nil {
				if finalURL := resp.Request.URL.String(); finalURL != "https://"+d+"/" {
					loc = finalURL
				}
			}
			ok := resp.StatusCode >= 100 && resp.StatusCode < 600
			out[i] = probeResult{Domain: d, OK: ok, Code: resp.StatusCode, Ms: ms, TLSVersion: tlsVer, Location: loc}
		}(i, d)
	}
	wg.Wait()
	return out
}

func summarizeProbes(res []probeResult) (passed int, total int, avgMs int64) {
	total = len(res)
	var sum int64
	for _, r := range res {
		if r.OK {
			passed++
			sum += r.Ms
		}
	}
	if passed > 0 {
		avgMs = sum / int64(passed)
	}
	return
}

// ---------------- strategy execution ----------------

func tokenizeStrategy(s string) ([]string, error) {
	// Split on whitespace without stripping quotes so Lua string literals
	// (e.g. --lua-init=fake_default_tls=tls_mod(fake_default_tls,'rnd'))
	// are passed through identically to zapret-reloaded.sh.
	args := strings.Fields(s)
	if len(args) == 0 {
		return nil, fmt.Errorf("empty strategy")
	}
	return args, nil
}

func runIsolatedStrategy(ctx context.Context, zapretDir string, testQnum int, strategy string, domains []string) ([]probeResult, error) {
	return runIsolatedStrategyOpts(ctx, zapretDir, testQnum, strategy, domains, "auto")
}

func runIsolatedStrategyOpts(ctx context.Context, zapretDir string, testQnum int, strategy string, domains []string, tlsMode string) ([]probeResult, error) {
	tokens, err := tokenizeStrategy(strategy)
	if err != nil {
		return nil, err
	}
	bin := filepath.Join(zapretDir, "zapret-reloaded")
	if _, err := os.Stat(bin); err != nil {
		bin = filepath.Join(zapretDir, "nfq2", "nfqws2")
	}
	if _, err := os.Stat(bin); err != nil {
		return nil, fmt.Errorf("engine binary not found at %s", filepath.Join(zapretDir, "zapret-reloaded"))
	}
	args := []string{
		"--uid=1:1",
		fmt.Sprintf("--qnum=%d", testQnum),
		fmt.Sprintf("--fwmark=0x%x", testDesyncMark),
		"--lua-init=@" + filepath.Join(zapretDir, "lua", "zapret-lib.lua"),
		"--lua-init=@" + filepath.Join(zapretDir, "lua", "zapret-antidpi.lua"),
	}
	args = append(args, tokens...)

	cmd := exec.Command(bin, args...)
	cmd.Dir = "/tmp"
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	cmd.Stdout = io.Discard
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("start test engine: %w", err)
	}

	waitCh := make(chan error, 1)
	go func() { waitCh <- cmd.Wait() }()

	// ensure the test engine stays alive before probing
	select {
	case err := <-waitCh:
		msg := strings.TrimSpace(stderr.String())
		if len(msg) > 200 {
			msg = msg[:200]
		}
		if msg == "" && err != nil {
			msg = err.Error()
		}
		return nil, fmt.Errorf("strategy failed to start: %s", msg)
	case <-time.After(300 * time.Millisecond):
	case <-ctx.Done():
		_ = cmd.Process.Kill()
		<-waitCh
		return nil, ctx.Err()
	}

	res := probeDomains(ctx, domains, true, tlsMode)
	_ = cmd.Process.Kill()
	<-waitCh
	return res, nil
}

// ---------------- remembered winners ----------------

func winnersPath() string { return p("winners.json") }

func loadWinners() []strategyPreset {
	b, err := os.ReadFile(winnersPath())
	if err != nil {
		return []strategyPreset{}
	}
	var out []strategyPreset
	if json.Unmarshal(b, &out) != nil {
		return []strategyPreset{}
	}
	return out
}

func saveWinner(pr strategyPreset) {
	pr.Strategy = strings.TrimSpace(pr.Strategy)
	if pr.Strategy == "" {
		return
	}
	existing := loadWinners()
	next := []strategyPreset{pr}
	for _, w := range existing {
		if strings.TrimSpace(w.Strategy) == pr.Strategy {
			continue
		}
		next = append(next, w)
		if len(next) >= 10 {
			break
		}
	}
	b, err := json.MarshalIndent(next, "", "  ")
	if err != nil {
		return
	}
	tmp := winnersPath() + ".tmp"
	if os.WriteFile(tmp, b, 0644) == nil {
		_ = os.Rename(tmp, winnersPath())
	}
}

func clearWinners() error {
	err := os.Remove(winnersPath())
	if os.IsNotExist(err) {
		return nil
	}
	return err
}

func mergeWithWinners(base []strategyPreset) []strategyPreset {
	winners := loadWinners()
	if len(winners) == 0 {
		return base
	}
	seen := make(map[string]bool, len(base)+len(winners))
	out := make([]strategyPreset, 0, len(base)+len(winners))
	byStrat := make(map[string]strategyPreset, len(base))
	for _, p := range base {
		byStrat[strings.TrimSpace(p.Strategy)] = p
	}
	for _, w := range winners {
		key := strings.TrimSpace(w.Strategy)
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		if match, ok := byStrat[key]; ok {
			out = append(out, match)
		} else {
			if w.ID == "" {
				w.ID = fmt.Sprintf("winner-%d", len(out))
			}
			if w.Name == "" {
				w.Name = "Previous winner"
			}
			out = append(out, w)
		}
	}
	for _, p := range base {
		key := strings.TrimSpace(p.Strategy)
		if !seen[key] {
			seen[key] = true
			out = append(out, p)
		}
	}
	return out
}

// ---------------- manager ----------------

const transientResultTTL = 15 * time.Minute

type quickScanMgr struct {
	mu          sync.Mutex
	state       quickScanState
	bench       quickScanState
	benchLoaded bool
	cancel      context.CancelFunc
	trying      bool
	extBusy     bool
}

func (q *quickScanMgr) AcquireTestSlot() bool {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.loadBenchLocked()
	if q.state.Running || q.bench.Running || q.trying || q.extBusy {
		return false
	}
	q.extBusy = true
	return true
}

func (q *quickScanMgr) ReleaseTestSlot() {
	q.mu.Lock()
	q.extBusy = false
	q.mu.Unlock()
}

func newQuickScanMgr() *quickScanMgr {
	_ = os.Remove(p("quickscan.json"))
	return &quickScanMgr{}
}

func deepBenchPath() string { return p("deepbench.json") }

func loadStateFile(path string, dst *quickScanState) {
	b, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var st quickScanState
	if json.Unmarshal(b, &st) == nil {
		st.Running = false
		st.CurrentName = ""
		*dst = st
	}
}

func saveStateFile(path string, st quickScanState) {
	b, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return
	}
	tmp := path + ".tmp"
	if os.WriteFile(tmp, b, 0644) == nil {
		_ = os.Rename(tmp, path)
	}
}

func (q *quickScanMgr) loadBenchLocked() {
	if q.benchLoaded {
		return
	}
	q.benchLoaded = true
	loadStateFile(deepBenchPath(), &q.bench)
}

func cloneState(st quickScanState) quickScanState {
	out := st
	out.Baseline = make([]probeResult, len(st.Baseline))
	copy(out.Baseline, st.Baseline)
	if st.BaselineSanity != nil {
		out.BaselineSanity = make([]probeResult, len(st.BaselineSanity))
		copy(out.BaselineSanity, st.BaselineSanity)
	}
	out.Results = make([]presetResult, len(st.Results))
	copy(out.Results, st.Results)
	return out
}

func (q *quickScanMgr) State() quickScanState {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.state.Running && q.state.Finished != "" {
		if t, err := time.Parse(time.RFC3339, q.state.Finished); err == nil && time.Since(t) > transientResultTTL {
			q.state = quickScanState{}
		}
	}
	if q.state.Domains == "" {
		q.state.Domains = scanDomains()
	}
	return cloneState(q.state)
}

func (q *quickScanMgr) BenchState() quickScanState {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.loadBenchLocked()
	return cloneState(q.bench)
}

func (q *quickScanMgr) ClearBench() error {
	q.mu.Lock()
	defer q.mu.Unlock()
	q.loadBenchLocked()
	if q.bench.Running {
		return fmt.Errorf("a benchmark is currently running")
	}
	q.bench = quickScanState{}
	_ = os.Remove(deepBenchPath())
	return nil
}

func parseDomainsInput(raw string) ([]string, error) {
	return parseDomainList(raw, 10)
}

func resolveRuntimeParams() (zapretDir, wanIf string, testQnum int, err error) {
	c, err := readConfig()
	if err != nil {
		return "", "", 0, err
	}
	zapretDir = c["ZAPRET_DIR"]
	if zapretDir == "" {
		return "", "", 0, fmt.Errorf("ZAPRET_DIR not configured")
	}
	wanIf = c["WAN_IF"]
	if wanIf == "" {
		if wanIf = nvram("wan0_pppoe_ifname"); wanIf == "" {
			wanIf = nvram("wan0_ifname")
		}
	}
	if wanIf == "" {
		return "", "", 0, fmt.Errorf("cannot determine WAN interface")
	}
	qnum := 300
	if n, err := strconv.Atoi(c["QNUM"]); err == nil && n > 0 && n < 65534 {
		qnum = n
	}
	return zapretDir, wanIf, qnum + 1, nil
}

func combineDomains(primary, extra []string) []string {
	seen := make(map[string]bool, len(primary)+len(extra))
	out := make([]string, 0, len(primary)+len(extra))
	for _, d := range primary {
		if !seen[d] {
			seen[d] = true
			out = append(out, d)
		}
	}
	for _, d := range extra {
		if !seen[d] {
			seen[d] = true
			out = append(out, d)
		}
	}
	return out
}

func splitProbeResults(all []probeResult, primary, sanity []string) (targetRes, sanityRes []probeResult) {
	byDom := make(map[string]probeResult, len(all))
	for _, r := range all {
		byDom[r.Domain] = r
	}
	targetRes = make([]probeResult, 0, len(primary))
	for _, d := range primary {
		if r, ok := byDom[d]; ok {
			targetRes = append(targetRes, r)
		}
	}
	sanityRes = make([]probeResult, 0, len(sanity))
	for _, d := range sanity {
		if r, ok := byDom[d]; ok {
			sanityRes = append(sanityRes, r)
		}
	}
	return
}

func checksBreakNormal(sanityRes []probeResult, baselineOK map[string]bool) bool {
	for _, r := range sanityRes {
		if baselineOK != nil && !baselineOK[r.Domain] {
			continue
		}
		if !r.OK {
			return true
		}
	}
	return false
}

func sortPresetResults(res []presetResult) {
	sort.SliceStable(res, func(i, j int) bool {
		if res[i].BreaksNormal != res[j].BreaksNormal {
			return !res[i].BreaksNormal
		}
		if res[i].Passed != res[j].Passed {
			return res[i].Passed > res[j].Passed
		}
		if res[i].Passed > 0 && res[i].AvgMs != res[j].AvgMs {
			return res[i].AvgMs < res[j].AvgMs
		}
		return false
	})
}

func (q *quickScanMgr) Start(domainsRaw string, opts quickScanOpts) (quickScanState, error) {
	opts = normalizeOpts(opts)
	domains, err := parseDomainsInput(domainsRaw)
	if err != nil {
		return quickScanState{}, err
	}
	zapretDir, wanIf, testQnum, err := resolveRuntimeParams()
	if err != nil {
		return quickScanState{}, err
	}
	presets := strategyPresets
	if *opts.UseWinners {
		presets = mergeWithWinners(strategyPresets)
	}
	q.mu.Lock()
	q.loadBenchLocked()
	if q.state.Running || q.bench.Running || q.trying || q.extBusy {
		q.mu.Unlock()
		return quickScanState{}, fmt.Errorf("a quick test is already running")
	}
	domainsStr := strings.Join(domains, " ")
	_ = os.WriteFile(scanDomainsFile(), []byte(domainsStr+"\n"), 0644)

	ctx, cancel := context.WithCancel(context.Background())
	q.cancel = cancel
	q.state = quickScanState{
		Running:     true,
		Step:        0,
		Total:       len(presets) + 1,
		CurrentName: "Checking baseline (without bypass)",
		Domains:     domainsStr,
		Confirm:     opts.Confirm,
		TLSMode:     opts.TLSMode,
		StopOnFirst: opts.StopOnFirst,
		Baseline:    []probeResult{},
		Results:     []presetResult{},
	}
	snap := cloneState(q.state)
	q.mu.Unlock()

	go q.runBatch(ctx, zapretDir, wanIf, testQnum, domains, presets, &q.state, "", opts, true)
	return snap, nil
}

func (q *quickScanMgr) StartBench(domainsRaw string) (quickScanState, error) {
	domains, err := parseDomainsInput(domainsRaw)
	if err != nil {
		return quickScanState{}, err
	}
	cands := parseCandidates(bcSummary(), 20)
	if len(cands) == 0 {
		return quickScanState{}, fmt.Errorf("no deep scan candidates found")
	}
	zapretDir, wanIf, testQnum, err := resolveRuntimeParams()
	if err != nil {
		return quickScanState{}, err
	}
	presets := make([]strategyPreset, 0, len(cands))
	for i, c := range cands {
		presets = append(presets, strategyPreset{
			ID:       fmt.Sprintf("deep-%d", i),
			Name:     fmt.Sprintf("Candidate #%d", i+1),
			Strategy: c.Strategy,
		})
	}

	q.mu.Lock()
	q.loadBenchLocked()
	if q.state.Running || q.bench.Running || q.trying || q.extBusy {
		q.mu.Unlock()
		return quickScanState{}, fmt.Errorf("a quick test is already running")
	}
	domainsStr := strings.Join(domains, " ")

	ctx, cancel := context.WithCancel(context.Background())
	q.cancel = cancel
	q.bench = quickScanState{
		Running:     true,
		Step:        0,
		Total:       len(presets) + 1,
		CurrentName: "Checking baseline (without bypass)",
		Domains:     domainsStr,
		Baseline:    []probeResult{},
		Results:     []presetResult{},
	}
	snap := cloneState(q.bench)
	q.mu.Unlock()

	go q.runBatch(ctx, zapretDir, wanIf, testQnum, domains, presets, &q.bench, deepBenchPath(), normalizeOpts(quickScanOpts{}), false)
	return snap, nil
}

func probeWithConfirm(ctx context.Context, zapretDir string, testQnum int, strategy string, domains, sanity []string, opts quickScanOpts) (res, sanityRes []probeResult, err error) {
	combined := combineDomains(domains, sanity)
	allRes, err := runIsolatedStrategyOpts(ctx, zapretDir, testQnum, strategy, combined, opts.TLSMode)
	if err != nil {
		return nil, nil, err
	}
	res, sanityRes = splitProbeResults(allRes, domains, sanity)
	if opts.Confirm <= 1 {
		return res, sanityRes, nil
	}
	allPassed := true
	for _, r := range res {
		if !r.OK {
			allPassed = false
			break
		}
	}
	if !allPassed {
		return res, sanityRes, nil
	}
	// Re-probe to filter out flaky strategies (like intermittent SYN-data resets)
	sumMs := make([]int64, len(res))
	okCnt := make([]int, len(res))
	for i, r := range res {
		if r.OK {
			sumMs[i] += r.Ms
			okCnt[i]++
		}
	}
	for round := 2; round <= opts.Confirm; round++ {
		if ctx.Err() != nil {
			return nil, nil, ctx.Err()
		}
		rAll, rErr := runIsolatedStrategyOpts(ctx, zapretDir, testQnum, strategy, combined, opts.TLSMode)
		if rErr != nil {
			return nil, nil, rErr
		}
		rRes, rSan := splitProbeResults(rAll, domains, sanity)
		for i, rr := range rRes {
			if i >= len(res) {
				break
			}
			if rr.OK {
				sumMs[i] += rr.Ms
				okCnt[i]++
			} else {
				res[i].OK = false
				res[i].Code = rr.Code
				res[i].Error = rr.Error
			}
		}
		for i, sr := range rSan {
			if i < len(sanityRes) && !sr.OK {
				sanityRes[i] = sr
			}
		}
	}
	for i := range res {
		if okCnt[i] > 0 {
			res[i].Ms = sumMs[i] / int64(okCnt[i])
		}
	}
	return res, sanityRes, nil
}

func (q *quickScanMgr) runBatch(ctx context.Context, zapretDir, wanIf string, testQnum int, domains []string, presets []strategyPreset, st *quickScanState, savePath string, opts quickScanOpts, rememberWinner bool) {
	defer func() {
		cleanupTestFirewall()
		q.mu.Lock()
		st.Running = false
		st.CurrentName = ""
		st.Finished = time.Now().Format(time.RFC3339)
		q.cancel = nil
		snap := cloneState(*st)
		q.mu.Unlock()
		if savePath != "" {
			saveStateFile(savePath, snap)
		}
		if len(snap.Results) > 0 {
			best := snap.Results[0]
			tag := "quickscan"
			if !rememberWinner {
				tag = "deepbench"
			}
			appendServiceLog(tag, "finished (%d site(s)): top = %s (%d/%d, %dms)", best.Total, best.Name, best.Passed, best.Total, best.AvgMs)
			if rememberWinner && !best.BreaksNormal && best.Passed > 0 && best.Passed == best.Total {
				saveWinner(strategyPreset{
					ID:          best.ID,
					Name:        best.Name,
					Description: best.Description,
					Strategy:    best.Strategy,
					Advanced:    best.Advanced,
				})
			}
		}
	}()

	// Step 0: baseline without bypass (also check which sanity CDN sites work directly)
	if err := setupTestFirewall(wanIf, testQnum, false); err != nil {
		q.mu.Lock()
		st.Error = err.Error()
		q.mu.Unlock()
		return
	}
	combined := combineDomains(domains, sanityDomains)
	baseAll := probeDomains(ctx, combined, true, opts.TLSMode)
	if ctx.Err() != nil {
		return
	}
	base, baseSanity := splitProbeResults(baseAll, domains, sanityDomains)
	baseSanityOK := make(map[string]bool, len(baseSanity))
	for _, r := range baseSanity {
		baseSanityOK[r.Domain] = r.OK
	}
	_, _, baseSanityAvg := summarizeProbes(baseSanity)
	q.mu.Lock()
	st.Baseline = base
	st.BaselineSanity = baseSanity
	st.BaselineSanityAvgMs = baseSanityAvg
	st.Step = 1
	q.mu.Unlock()

	// Steps 1..N: isolated test queue for all strategies in the batch
	if err := setupTestFirewall(wanIf, testQnum, true); err != nil {
		q.mu.Lock()
		st.Error = err.Error()
		q.mu.Unlock()
		return
	}
	for i, pr := range presets {
		if ctx.Err() != nil {
			return
		}
		q.mu.Lock()
		st.CurrentName = pr.Name
		q.mu.Unlock()

		res, sanityRes, err := probeWithConfirm(ctx, zapretDir, testQnum, pr.Strategy, domains, sanityDomains, opts)
		if ctx.Err() != nil {
			return
		}
		item := presetResult{
			ID:          pr.ID,
			Name:        pr.Name,
			Description: pr.Description,
			Strategy:    pr.Strategy,
			Advanced:    pr.Advanced,
			Total:       len(domains),
		}
		if err != nil {
			item.Error = err.Error()
			item.Results = []probeResult{}
		} else {
			item.Results = res
			item.Sanity = sanityRes
			item.SanityPassed, item.SanityTotal, item.SanityAvgMs = summarizeProbes(sanityRes)
			item.BreaksNormal = checksBreakNormal(sanityRes, baseSanityOK)
			item.Passed, item.Total, item.AvgMs = summarizeProbes(res)
		}
		q.mu.Lock()
		st.Results = append(st.Results, item)
		sortPresetResults(st.Results)
		st.Step = i + 2
		q.mu.Unlock()

		if opts.StopOnFirst && !item.BreaksNormal && item.Total > 0 && item.Passed == item.Total {
			return
		}
	}
}

// FindReplacementStrategy is used by Watchdog to find a safe confirmed replacement strategy in isolation.
// For "main", only fast Standard presets are tried; for "stubborn", Stubborn presets are tried first with Standard as fallback.
func (q *quickScanMgr) FindReplacementStrategy(ctx context.Context, domains []string, profile string, currentStrategy string) (*presetResult, error) {
	if !q.AcquireTestSlot() {
		return nil, fmt.Errorf("busy")
	}
	defer func() {
		cleanupTestFirewall()
		q.ReleaseTestSlot()
	}()
	zapretDir, wanIf, testQnum, err := resolveRuntimeParams()
	if err != nil {
		return nil, err
	}
	if err := setupTestFirewall(wanIf, testQnum, false); err != nil {
		return nil, err
	}
	baseSanity := probeDomains(ctx, sanityDomains, true, "auto")
	baseSanityOK := make(map[string]bool, len(baseSanity))
	for _, r := range baseSanity {
		baseSanityOK[r.Domain] = r.OK
	}
	if err := setupTestFirewall(wanIf, testQnum, true); err != nil {
		return nil, err
	}
	var candidates []strategyPreset
	cur := strings.TrimSpace(currentStrategy)
	if profile == "stubborn" {
		for _, pr := range strategyPresets {
			if pr.Advanced && strings.TrimSpace(pr.Strategy) != cur {
				candidates = append(candidates, pr)
			}
		}
		for _, pr := range strategyPresets {
			if !pr.Advanced && strings.TrimSpace(pr.Strategy) != cur {
				candidates = append(candidates, pr)
			}
		}
	} else {
		for _, pr := range strategyPresets {
			if !pr.Advanced && strings.TrimSpace(pr.Strategy) != cur {
				candidates = append(candidates, pr)
			}
		}
	}
	opts := normalizeOpts(quickScanOpts{Confirm: 2, StopOnFirst: true})
	var best *presetResult
	for _, pr := range candidates {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		res, sanityRes, rErr := probeWithConfirm(ctx, zapretDir, testQnum, pr.Strategy, domains, sanityDomains, opts)
		if rErr != nil {
			continue
		}
		breaks := checksBreakNormal(sanityRes, baseSanityOK)
		passed, total, avgMs := summarizeProbes(res)
		if !breaks && total > 0 && passed == total {
			sPassed, sTotal, sAvg := summarizeProbes(sanityRes)
			item := presetResult{
				ID:           pr.ID,
				Name:         pr.Name,
				Description:  pr.Description,
				Strategy:     pr.Strategy,
				Advanced:     pr.Advanced,
				Passed:       passed,
				Total:        total,
				AvgMs:        avgMs,
				Results:      res,
				Sanity:       sanityRes,
				SanityPassed: sPassed,
				SanityTotal:  sTotal,
				SanityAvgMs:  sAvg,
			}
			best = &item
			break
		}
	}
	return best, nil
}

func (q *quickScanMgr) Cancel() error {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.state.Running || q.cancel == nil {
		return fmt.Errorf("no quick scan running")
	}
	q.cancel()
	return nil
}

func (q *quickScanMgr) CancelBench() error {
	q.mu.Lock()
	defer q.mu.Unlock()
	if !q.bench.Running || q.cancel == nil {
		return fmt.Errorf("no benchmark running")
	}
	q.cancel()
	return nil
}

func (q *quickScanMgr) Try(ctx context.Context, strategy string, domainsRaw string) (presetResult, error) {
	strategy = strings.TrimSpace(strategy)
	if err := validateSettings(map[string]string{"STRATEGY": strategy}); err != nil {
		return presetResult{}, err
	}
	domains, err := parseDomainsInput(domainsRaw)
	if err != nil {
		return presetResult{}, err
	}
	zapretDir, wanIf, testQnum, err := resolveRuntimeParams()
	if err != nil {
		return presetResult{}, err
	}

	q.mu.Lock()
	q.loadBenchLocked()
	if q.state.Running || q.bench.Running || q.trying || q.extBusy {
		q.mu.Unlock()
		return presetResult{}, fmt.Errorf("a quick test is already running")
	}
	q.trying = true
	q.mu.Unlock()
	defer func() {
		cleanupTestFirewall()
		q.mu.Lock()
		q.trying = false
		q.mu.Unlock()
	}()

	if err := setupTestFirewall(wanIf, testQnum, true); err != nil {
		return presetResult{}, err
	}
	combined := combineDomains(domains, sanityDomains)
	allRes, err := runIsolatedStrategy(ctx, zapretDir, testQnum, strategy, combined)
	if err != nil {
		return presetResult{}, err
	}
	res, sanityRes := splitProbeResults(allRes, domains, sanityDomains)
	passed, total, avgMs := summarizeProbes(res)
	sPassed, sTotal, sAvg := summarizeProbes(sanityRes)
	return presetResult{
		Strategy:     strategy,
		Passed:       passed,
		Total:        total,
		AvgMs:        avgMs,
		Results:      res,
		Sanity:       sanityRes,
		SanityPassed: sPassed,
		SanityTotal:  sTotal,
		SanityAvgMs:  sAvg,
		BreaksNormal: checksBreakNormal(sanityRes, nil),
	}, nil
}
