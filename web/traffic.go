package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"os"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

type trafficDevice struct {
	IP    string `json:"ip"`
	Name  string `json:"name"`
	Flows int    `json:"flows"`
	Bytes int64  `json:"bytes"`
}

type trafficRow struct {
	Device       string `json:"device"`
	SrcIP        string `json:"srcIp"`
	Proto        string `json:"proto"`
	Domain       string `json:"domain"`
	DstIP        string `json:"dstIp"`
	Dport        int    `json:"dport"`
	Flows        int    `json:"flows"`
	Packets      int64  `json:"packets"`
	OrigPackets  int64  `json:"origPackets"`
	ReplyPackets int64  `json:"replyPackets"`
	Bytes        int64  `json:"bytes"`
	State        string `json:"state"`
	Stalled      bool   `json:"stalled,omitempty"`
	Profile      string `json:"profile"` // main | stubborn | excluded | direct
}

type trafficResp struct {
	Updated string          `json:"updated"`
	WebOnly bool            `json:"webOnly"`
	Source  string          `json:"source"`
	Devices []trafficDevice `json:"devices"`
	Rows    []trafficRow    `json:"rows"`
}

// ---------------- device names ----------------

func loadDeviceMap() map[string]string {
	m := map[string]string{}
	if b, err := os.ReadFile("/etc/hosts"); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			f := strings.Fields(strings.SplitN(l, "#", 2)[0])
			if len(f) >= 2 && f[0] != "127.0.0.1" {
				m[f[0]] = f[1]
			}
		}
	}
	if b, err := os.ReadFile("/var/lib/misc/dnsmasq.leases"); err == nil {
		for _, l := range strings.Split(string(b), "\n") {
			f := strings.Fields(l)
			if len(f) >= 4 && f[3] != "*" && f[3] != "" {
				m[f[2]] = f[3]
			}
		}
	}
	if lan := nvram("lan_ipaddr"); lan != "" {
		m[lan] = "Router"
	}
	if wan := nvram("wan0_ipaddr"); wan != "" {
		m[wan] = "Router"
	}
	if addrs, err := net.InterfaceAddrs(); err == nil {
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			if v4 := ip.To4(); v4 != nil && !v4.IsLoopback() {
				m[v4.String()] = "Router"
			}
		}
	}
	return m
}

// ---------------- AdGuard Home querylog A-record cache ----------------

var (
	dnsCacheMu   sync.Mutex
	dnsCacheTime time.Time
	dnsCacheMap  = map[string]string{}
	rdnsCache    = map[string]string{}
)

func findAGHQueryLog() string {
	for _, pth := range []string{
		"/opt/etc/AdGuardHome/data/querylog.json",
		"/opt/etc/AdGuardHome/data/querylog.json.1",
		"/jffs/addons/AdGuardHome.d/data/querylog.json",
		"/jffs/addons/AdGuardHome.d/data/querylog.json.1",
	} {
		if _, err := os.Stat(pth); err == nil {
			return pth
		}
	}
	return ""
}

// parseDNSAnswerIPv4 extracts A-record IPv4 addresses from a raw wire-format DNS response.
func parseDNSAnswerIPv4(msg []byte) []string {
	if len(msg) < 12 {
		return nil
	}
	qdcount := int(binary.BigEndian.Uint16(msg[4:6]))
	ancount := int(binary.BigEndian.Uint16(msg[6:8]))
	if ancount == 0 {
		return nil
	}
	off := 12
	skipName := func() bool {
		for steps := 0; steps < 64 && off < len(msg); steps++ {
			l := int(msg[off])
			if l == 0 {
				off++
				return true
			}
			if l&0xC0 == 0xC0 {
				if off+1 >= len(msg) {
					return false
				}
				off += 2
				return true
			}
			off += 1 + l
		}
		return false
	}
	for i := 0; i < qdcount; i++ {
		if !skipName() || off+4 > len(msg) {
			return nil
		}
		off += 4
	}
	var out []string
	for i := 0; i < ancount; i++ {
		if !skipName() || off+10 > len(msg) {
			return out
		}
		rtype := binary.BigEndian.Uint16(msg[off : off+2])
		rclass := binary.BigEndian.Uint16(msg[off+2 : off+4])
		rdlen := int(binary.BigEndian.Uint16(msg[off+8 : off+10]))
		off += 10
		if off+rdlen > len(msg) {
			return out
		}
		if rtype == 1 && rclass == 1 && rdlen == 4 {
			ip := net.IPv4(msg[off], msg[off+1], msg[off+2], msg[off+3]).String()
			out = append(out, ip)
		}
		off += rdlen
	}
	return out
}

func scanAGHQueryLogTail(pth string, maxRead int64, dst map[string]string) int64 {
	f, err := os.Open(pth)
	if err != nil {
		return -1
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return -1
	}
	if fi.Size() > maxRead {
		_, _ = f.Seek(fi.Size()-maxRead, io.SeekStart)
	}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 64*1024), 256*1024)
	first := fi.Size() > maxRead
	for sc.Scan() {
		if first {
			first = false
			continue // skip partial first line
		}
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		var entry struct {
			QH     string `json:"QH"`
			QT     string `json:"QT"`
			Answer string `json:"Answer"`
		}
		if json.Unmarshal(line, &entry) != nil {
			continue
		}
		if entry.QT != "A" || entry.QH == "" || entry.Answer == "" {
			continue
		}
		raw, err := base64.StdEncoding.DecodeString(entry.Answer)
		if err != nil {
			continue
		}
		for _, ip := range parseDNSAnswerIPv4(raw) {
			dst[ip] = strings.TrimSuffix(entry.QH, ".")
		}
	}
	return fi.Size()
}

const sniMapFile = "/tmp/zapret-reloaded-sni.map"

func findDnsmasqLog() string {
	for _, pth := range []string{
		"/opt/var/log/dnsmasq.log",
		"/tmp/dnsmasq.log",
		"/jffs/dnsmasq.log",
	} {
		if _, err := os.Stat(pth); err == nil {
			return pth
		}
	}
	return ""
}

func scanDnsmasqLogTail(pth string, maxRead int64, dst map[string]string) bool {
	f, err := os.Open(pth)
	if err != nil {
		return false
	}
	defer f.Close()
	fi, err := f.Stat()
	if err != nil {
		return false
	}
	if fi.Size() > maxRead {
		_, _ = f.Seek(fi.Size()-maxRead, io.SeekStart)
	}
	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 32*1024), 128*1024)
	first := fi.Size() > maxRead
	for sc.Scan() {
		if first {
			first = false
			continue
		}
		line := sc.Text()
		idx := strings.Index(line, " reply ")
		if idx < 0 {
			continue
		}
		f := strings.Fields(line[idx+7:])
		if len(f) < 3 || f[1] != "is" {
			continue
		}
		dom := strings.TrimSuffix(strings.ToLower(f[0]), ".")
		ip := f[2]
		if dom == "" || !isPublicIPv4(ip) {
			continue
		}
		dst[ip] = dom
	}
	return true
}

func loadSNIMap(dst map[string]string) bool {
	f, err := os.Open(sniMapFile)
	if err != nil {
		return false
	}
	defer f.Close()
	found := false
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) != 2 || !isPublicIPv4(fields[0]) {
			continue
		}
		dst[fields[0]] = strings.ToLower(strings.TrimSuffix(fields[1], "."))
		found = true
	}
	return found
}

func loadDNSDomainMap() (map[string]string, string) {
	dnsCacheMu.Lock()
	cold := len(dnsCacheMap) == 0
	needRefresh := cold || time.Since(dnsCacheTime) >= 10*time.Second
	dnsCacheMu.Unlock()

	aghPath := findAGHQueryLog()
	dmPath := findDnsmasqLog()
	var sources []string

	if needRefresh && (aghPath != "" || dmPath != "") {
		const (
			coldMaxRead = 2 * 1024 * 1024
			warmMaxRead = 512 * 1024
			maxCacheLen = 4000
		)
		m := map[string]string{}
		maxRead := int64(warmMaxRead)
		if cold {
			maxRead = coldMaxRead
		}
		if dmPath != "" {
			scanDnsmasqLogTail(dmPath, maxRead, m)
		}
		if aghPath != "" {
			if cold && strings.HasSuffix(aghPath, "querylog.json") {
				if fi, err := os.Stat(aghPath); err == nil && fi.Size() < warmMaxRead {
					scanAGHQueryLogTail(aghPath+".1", warmMaxRead, m)
				}
			}
			scanAGHQueryLogTail(aghPath, maxRead, m)
		}
		dnsCacheMu.Lock()
		if len(dnsCacheMap) > maxCacheLen {
			dnsCacheMap = m
		} else {
			for k, v := range m {
				dnsCacheMap[k] = v
			}
		}
		dnsCacheTime = time.Now()
		dnsCacheMu.Unlock()
	}

	dnsCacheMu.Lock()
	cp := make(map[string]string, len(dnsCacheMap)+64)
	for k, v := range dnsCacheMap {
		cp[k] = v
	}
	dnsCacheMu.Unlock()

	// Engine SNI / HTTP Host overlay takes highest priority (works without AGH or even with private DoH)
	if loadSNIMap(cp) {
		sources = append(sources, "sni")
	}
	if aghPath != "" {
		sources = append(sources, "adguard")
	}
	if dmPath != "" {
		sources = append(sources, "dnsmasq")
	}
	src := "rdns"
	if len(sources) > 0 {
		src = strings.Join(sources, "+")
	}
	return cp, src
}

func lookupRDNSQuick(ip string) string {
	dnsCacheMu.Lock()
	if v, ok := rdnsCache[ip]; ok {
		dnsCacheMu.Unlock()
		return v
	}
	if len(rdnsCache) > 500 {
		rdnsCache = map[string]string{}
	}
	dnsCacheMu.Unlock()

	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	names, err := net.DefaultResolver.LookupAddr(ctx, ip)
	name := ""
	if err == nil && len(names) > 0 {
		name = strings.TrimSuffix(names[0], ".")
	}
	dnsCacheMu.Lock()
	rdnsCache[ip] = name
	dnsCacheMu.Unlock()
	return name
}

// ---------------- hostlist matching ----------------

func loadHostSet(pth string) []string {
	b, err := os.ReadFile(pth)
	if err != nil {
		return nil
	}
	var out []string
	for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
		l = strings.TrimSpace(strings.ToLower(l))
		if l != "" && !strings.HasPrefix(l, "#") {
			out = append(out, l)
		}
	}
	return out
}

func hostMatches(domain string, list []string) bool {
	if domain == "" {
		return false
	}
	d := strings.ToLower(domain)
	for _, h := range list {
		if d == h || strings.HasSuffix(d, "."+h) {
			return true
		}
	}
	return false
}

func parsePortSet(spec string) map[int]bool {
	m := map[int]bool{}
	for _, part := range strings.Split(spec, ",") {
		part = strings.TrimSpace(part)
		if part == "" {
			continue
		}
		if i := strings.IndexByte(part, ':'); i > 0 {
			lo, _ := strconv.Atoi(part[:i])
			hi, _ := strconv.Atoi(part[i+1:])
			for p := lo; p <= hi && p-lo < 200; p++ {
				m[p] = true
			}
		} else if p, err := strconv.Atoi(part); err == nil {
			m[p] = true
		}
	}
	if len(m) == 0 {
		m[80] = true
		m[443] = true
	}
	return m
}

func isPublicIPv4(s string) bool {
	ip := net.ParseIP(s)
	if ip == nil {
		return false
	}
	v4 := ip.To4()
	if v4 == nil {
		return false
	}
	return !v4.IsLoopback() && !v4.IsPrivate() && !v4.IsMulticast() && !v4.IsLinkLocalUnicast() && !v4.IsUnspecified()
}

// ---------------- conntrack snapshot ----------------

func getTraffic(webOnly bool) (trafficResp, error) {
	c, _ := readConfig()
	exclPath := c["HOSTLIST_EXCLUDE"]
	if exclPath == "" {
		exclPath = p("hosts-exclude.txt")
	}
	stubPath := c["HOSTLIST_STUBBORN"]
	if stubPath == "" {
		stubPath = p("hosts-stubborn.txt")
	}
	autoMode := c["AUTO_HOSTLIST"] == "1"
	var autoList []string
	if autoMode {
		autoPath := c["HOSTLIST_AUTO"]
		if autoPath == "" {
			autoPath = p("hosts-auto.txt")
		}
		autoList = loadHostSet(autoPath)
	}
	exclList := loadHostSet(exclPath)
	stubList := loadHostSet(stubPath)
	portSet := parsePortSet(c["PORTS_TCP"])
	devices := loadDeviceMap()
	dnsMap, src := loadDNSDomainMap()

	f, err := os.Open("/proc/net/nf_conntrack")
	if err != nil {
		return trafficResp{}, fmt.Errorf("read nf_conntrack: %w", err)
	}
	defer f.Close()

	type aggKey struct {
		srcIP  string
		proto  string
		target string
		dport  int
	}
	rowsMap := map[aggKey]*trafficRow{}
	devMap := map[string]*trafficDevice{}

	sc := bufio.NewScanner(f)
	sc.Buffer(make([]byte, 0, 16*1024), 64*1024)
	for sc.Scan() {
		fields := strings.Fields(sc.Text())
		if len(fields) < 10 || fields[0] != "ipv4" {
			continue
		}
		proto := strings.ToUpper(fields[2])
		if proto != "TCP" && proto != "UDP" {
			continue
		}
		state := ""
		srcIP, dstIP := "", ""
		dport := 0
		var pkts, origPkts, replyPkts, bytes int64
		pktSeen := 0
		for _, tok := range fields[4:] {
			switch {
			case strings.HasPrefix(tok, "src="):
				if srcIP == "" {
					srcIP = tok[4:]
				}
			case strings.HasPrefix(tok, "dst="):
				if dstIP == "" {
					dstIP = tok[4:]
				}
			case strings.HasPrefix(tok, "dport="):
				if dport == 0 {
					dport, _ = strconv.Atoi(tok[6:])
				}
			case strings.HasPrefix(tok, "packets="):
				v, _ := strconv.ParseInt(tok[8:], 10, 64)
				pkts += v
				if pktSeen == 0 {
					origPkts = v
				} else if pktSeen == 1 {
					replyPkts = v
				}
				pktSeen++
			case strings.HasPrefix(tok, "bytes="):
				v, _ := strconv.ParseInt(tok[6:], 10, 64)
				bytes += v
			case state == "" && (tok == "ESTABLISHED" || tok == "SYN_SENT" || tok == "SYN_RECV" || tok == "TIME_WAIT" || tok == "CLOSE_WAIT" || tok == "FIN_WAIT"):
				state = tok
			}
		}
		if srcIP == "" || !isPublicIPv4(dstIP) {
			continue
		}
		if webOnly && (proto != "TCP" || !portSet[dport]) {
			continue
		}
		dom := dnsMap[dstIP]
		target := dom
		if target == "" {
			target = dstIP
		}
		devName := devices[srcIP]
		if devName == "" {
			devName = srcIP
		}
		profile := "direct"
		if proto == "TCP" && portSet[dport] {
			switch {
			case hostMatches(dom, exclList):
				profile = "excluded"
			case hostMatches(dom, stubList):
				profile = "stubborn"
			case autoMode:
				if hostMatches(dom, autoList) {
					profile = "main"
				} else {
					profile = "direct"
				}
			default:
				profile = "main"
			}
		}
		k := aggKey{srcIP: srcIP, proto: proto, target: target, dport: dport}
		r, ok := rowsMap[k]
		if !ok {
			r = &trafficRow{
				Device:  devName,
				SrcIP:   srcIP,
				Proto:   proto,
				Domain:  dom,
				DstIP:   dstIP,
				Dport:   dport,
				State:   state,
				Profile: profile,
			}
			rowsMap[k] = r
		}
		r.Flows++
		r.Packets += pkts
		r.OrigPackets += origPkts
		r.ReplyPackets += replyPkts
		r.Bytes += bytes
		if state == "ESTABLISHED" {
			r.State = state
		}

		dv, ok := devMap[srcIP]
		if !ok {
			dv = &trafficDevice{IP: srcIP, Name: devName}
			devMap[srcIP] = dv
		}
		dv.Flows++
		dv.Bytes += bytes
	}

	rows := make([]trafficRow, 0, len(rowsMap))
	for _, r := range rowsMap {
		if r.Proto == "TCP" && r.ReplyPackets == 0 && ((r.State == "SYN_SENT" && r.OrigPackets >= 2) || r.OrigPackets >= 3) {
			r.Stalled = true
		}
		rows = append(rows, *r)
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Bytes != rows[j].Bytes {
			return rows[i].Bytes > rows[j].Bytes
		}
		return rows[i].Packets > rows[j].Packets
	})
	if len(rows) > 250 {
		rows = rows[:250]
	}
	// Quick cached rDNS only for top 12 unresolved IPs so response stays fast
	rdnsBudget := 12
	for i := range rows {
		if rows[i].Domain == "" && rdnsBudget > 0 {
			rdnsBudget--
			if n := lookupRDNSQuick(rows[i].DstIP); n != "" {
				rows[i].Domain = n
				if rows[i].Profile == "main" || (autoMode && rows[i].Profile == "direct" && rows[i].Proto == "TCP" && portSet[rows[i].Dport]) {
					if hostMatches(n, exclList) {
						rows[i].Profile = "excluded"
					} else if hostMatches(n, stubList) {
						rows[i].Profile = "stubborn"
					} else if autoMode && hostMatches(n, autoList) {
						rows[i].Profile = "main"
					}
				}
			}
		}
	}

	devs := make([]trafficDevice, 0, len(devMap))
	for _, d := range devMap {
		devs = append(devs, *d)
	}
	sort.Slice(devs, func(i, j int) bool {
		if devs[i].Flows != devs[j].Flows {
			return devs[i].Flows > devs[j].Flows
		}
		return devs[i].Name < devs[j].Name
	})

	return trafficResp{
		Updated: time.Now().Format(time.RFC3339),
		WebOnly: webOnly,
		Source:  src,
		Devices: devs,
		Rows:    rows,
	}, nil
}

func addDomainToList(domain, listName string) (bool, error) {
	domain = strings.TrimSpace(strings.ToLower(domain))
	if !reHost.MatchString(domain) {
		return false, fmt.Errorf("invalid domain: %s", domain)
	}
	var pth string
	var err error
	switch listName {
	case "stubborn":
		pth, err = stubbornHostlistPath()
	case "exclude":
		pth, err = hostlistPath()
	default:
		return false, fmt.Errorf("invalid list: %s", listName)
	}
	if err != nil {
		return false, err
	}
	var lines []string
	if b, err := os.ReadFile(pth); err == nil {
		_ = os.WriteFile(pth+".prev", b, 0644)
		for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
			l = strings.TrimSpace(l)
			if l == "" {
				continue
			}
			if strings.EqualFold(l, domain) {
				return false, nil
			}
			lines = append(lines, l)
		}
	}
	lines = append(lines, domain)
	if err := os.WriteFile(pth, []byte(strings.Join(lines, "\n")+"\n"), 0644); err != nil {
		return false, err
	}
	_, _ = serviceAction("restart")
	return true, nil
}
