package main

import (
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"
)

var (
	cfCIDRsOnce sync.Once
	cfCIDRs     []*net.IPNet
	reTitle     = regexp.MustCompile(`(?is)<title[^>]*>(.*?)</title>`)
	reSpaces    = regexp.MustCompile(`\s+`)
)

var cfCandidateIPs = []string{
	"104.18.2.1", "104.21.0.1", "172.67.70.1", "104.17.2.1",
	"104.19.2.1", "104.20.2.1", "104.22.2.1", "104.23.2.1",
	"104.26.2.1", "172.64.2.1", "172.65.2.1", "172.66.2.1",
	"172.67.2.1", "188.114.96.1", "188.114.97.1", "162.159.140.1",
}

func isCloudflareIP(ipStr string) bool {
	cfCIDRsOnce.Do(func() {
		raw := []string{
			"173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22",
			"103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18",
			"190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22",
			"198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13",
			"104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22",
		}
		for _, c := range raw {
			if _, nw, err := net.ParseCIDR(c); err == nil {
				cfCIDRs = append(cfCIDRs, nw)
			}
		}
	})
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return false
	}
	v4 := ip.To4()
	if v4 == nil {
		return false
	}
	for _, nw := range cfCIDRs {
		if nw.Contains(v4) {
			return true
		}
	}
	return false
}

func normalizeDomainInput(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if i := strings.Index(s, "://"); i >= 0 {
		s = s[i+3:]
	} else {
		s = strings.TrimPrefix(s, "//")
	}
	s = strings.TrimPrefix(s, "*.")
	if i := strings.IndexAny(s, "/?#"); i >= 0 {
		s = s[:i]
	}
	if i := strings.LastIndexByte(s, '@'); i >= 0 {
		s = s[i+1:]
	}
	if i := strings.LastIndexByte(s, ':'); i >= 0 {
		s = s[:i]
	}
	s = strings.TrimRight(strings.ToLower(strings.TrimSpace(s)), ".,;")
	if !reHost.MatchString(s) {
		return "", fmt.Errorf("invalid domain: %s", strings.TrimSpace(raw))
	}
	return s, nil
}

func parseDomainList(raw string, max int) ([]string, error) {
	tokens := strings.FieldsFunc(raw, func(r rune) bool {
		return unicode.IsSpace(r) || r == ',' || r == ';'
	})
	seen := make(map[string]bool, len(tokens))
	out := make([]string, 0, len(tokens))
	for _, tok := range tokens {
		dom, err := normalizeDomainInput(tok)
		if err != nil {
			return nil, err
		}
		if seen[dom] {
			continue
		}
		seen[dom] = true
		out = append(out, dom)
	}
	if len(out) == 0 || len(out) > max {
		return nil, fmt.Errorf("enter 1 to %d domains", max)
	}
	return out, nil
}

func normalizeHostlistLine(line string) string {
	l := strings.TrimSpace(line)
	if l == "" || strings.HasPrefix(l, "#") {
		return l
	}
	if strings.HasPrefix(l, "*.") || strings.Contains(l, "://") || strings.ContainsAny(l, "/?#") {
		if dom, err := normalizeDomainInput(l); err == nil {
			return dom
		}
	}
	return l
}

type diagIPResult struct {
	IP         string `json:"ip"`
	Cloudflare bool   `json:"cloudflare"`
	TCPOk      bool   `json:"tcpOk"`
	ConnectMs  int64  `json:"connectMs"`
	Error      string `json:"error,omitempty"`
}

type diagHTTPSResult struct {
	IP          string `json:"ip"`
	OK          bool   `json:"ok"`
	HTTPCode    int    `json:"httpCode"`
	ConnectMs   int64  `json:"connectMs"`
	TLSMs       int64  `json:"tlsMs"`
	TotalMs     int64  `json:"totalMs"`
	TLSVersion  string `json:"tlsVersion,omitempty"`
	Bytes       int    `json:"bytes"`
	Server      string `json:"server,omitempty"`
	Location    string `json:"location,omitempty"`
	Title       string `json:"title,omitempty"`
	CFChallenge bool   `json:"cfChallenge"`
	Error       string `json:"error,omitempty"`
	TLS12OK     *bool  `json:"tls12Ok,omitempty"`
	TLS12Code   int    `json:"tls12Code,omitempty"`
	TLS12Ms     int64  `json:"tls12Ms,omitempty"`
}

type diagCFCandidate struct {
	IP       string `json:"ip"`
	HTTPCode int    `json:"httpCode"`
	Ms       int64  `json:"ms"`
	Title    string `json:"title,omitempty"`
}

type diagResult struct {
	Domain        string            `json:"domain"`
	CheckedAt     string            `json:"checkedAt"`
	ZapretRunning bool              `json:"zapretRunning"`
	Profile       string            `json:"profile"` // main | stubborn | excluded | stopped
	Verdict       string            `json:"verdict"` // works | dpi_block | ip_block | dns_issue | site_block | site_error | error
	VerdictTitle  string            `json:"verdictTitle"`
	VerdictDetail string            `json:"verdictDetail"`
	Hints         []string          `json:"hints"`
	DNSStatus     string            `json:"dnsStatus"` // ok | differs | hijacked | missing_local | nxdomain
	LocalIPs      []string          `json:"localIps"`
	DohIPs        []string          `json:"dohIps"`
	Cloudflare    bool              `json:"cloudflare"`
	IPs           []diagIPResult    `json:"ips"`
	HTTPS         *diagHTTPSResult  `json:"https,omitempty"`
	CFCandidates  []diagCFCandidate `json:"cfCandidates"`
	RawSummary    string            `json:"rawSummary"`
}

func tlsVersionName(v uint16) string {
	switch v {
	case tls.VersionTLS13:
		return "1.3"
	case tls.VersionTLS12:
		return "1.2"
	case tls.VersionTLS11:
		return "1.1"
	case tls.VersionTLS10:
		return "1.0"
	default:
		return ""
	}
}

func extractTitle(body []byte) string {
	m := reTitle.FindSubmatch(body)
	if len(m) < 2 {
		return ""
	}
	t := reSpaces.ReplaceAllString(strings.TrimSpace(string(m[1])), " ")
	if len(t) > 80 {
		t = t[:80] + "…"
	}
	return t
}

func classifyDialErr(err error) string {
	if err == nil {
		return ""
	}
	var ne net.Error
	if errors.As(err, &ne) && ne.Timeout() {
		return "timeout"
	}
	msg := strings.ToLower(err.Error())
	switch {
	case strings.Contains(msg, "reset"):
		return "connection reset"
	case strings.Contains(msg, "refused"):
		return "refused"
	case strings.Contains(msg, "timeout"):
		return "timeout"
	default:
		return "unreachable"
	}
}

func fetchHTTPSViaIP(ctx context.Context, domain, ip string, tls12Only bool) diagHTTPSResult {
	out := diagHTTPSResult{IP: ip}
	start := time.Now()

	tCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	d := net.Dialer{Timeout: 5 * time.Second}
	rawConn, err := d.DialContext(tCtx, "tcp4", net.JoinHostPort(ip, "443"))
	out.ConnectMs = time.Since(start).Milliseconds()
	if err != nil {
		out.TotalMs = time.Since(start).Milliseconds()
		out.Error = classifyDialErr(err)
		return out
	}
	defer rawConn.Close()

	cfg := &tls.Config{
		ServerName:         domain,
		InsecureSkipVerify: true, // diagnostic only, mirrors curl -k
		CurvePreferences:   []tls.CurveID{tls.X25519, tls.CurveP256, tls.CurveP384},
	}
	if tls12Only {
		cfg.MaxVersion = tls.VersionTLS12
	}
	tlsConn := tls.Client(rawConn, cfg)
	tlsStart := time.Now()
	if err := tlsConn.HandshakeContext(tCtx); err != nil {
		out.TLSMs = time.Since(tlsStart).Milliseconds()
		out.TotalMs = time.Since(start).Milliseconds()
		var ne net.Error
		msg := strings.ToLower(err.Error())
		switch {
		case errors.As(err, &ne) && ne.Timeout():
			out.Error = "tls_timeout"
		case strings.Contains(msg, "reset") || errors.Is(err, io.EOF) || strings.Contains(msg, "eof"):
			out.Error = "connection reset"
		default:
			out.Error = "tls_error"
		}
		return out
	}
	out.TLSMs = time.Since(tlsStart).Milliseconds()
	out.TLSVersion = tlsVersionName(tlsConn.ConnectionState().Version)

	req, err := http.NewRequestWithContext(tCtx, http.MethodGet, "https://"+domain+"/", nil)
	if err != nil {
		out.TotalMs = time.Since(start).Milliseconds()
		out.Error = "request_error"
		return out
	}
	req.Header.Set("User-Agent", "Mozilla/5.0")
	req.Header.Set("Connection", "close")

	used := false
	tr := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(dctx context.Context, _, addr string) (net.Conn, error) {
			return d.DialContext(dctx, "tcp4", addr)
		},
		DialTLSContext: func(dctx context.Context, _, addr string) (net.Conn, error) {
			if !used {
				used = true
				return tlsConn, nil
			}
			host, _, err := net.SplitHostPort(addr)
			if err != nil {
				host = addr
			}
			raw, err := d.DialContext(dctx, "tcp4", addr)
			if err != nil {
				return nil, err
			}
			rcfg := &tls.Config{
				ServerName:         host,
				InsecureSkipVerify: true, // diagnostic only, mirrors curl -k
				CurvePreferences:   []tls.CurveID{tls.X25519, tls.CurveP256, tls.CurveP384},
			}
			if tls12Only {
				rcfg.MaxVersion = tls.VersionTLS12
			}
			tc := tls.Client(raw, rcfg)
			if err := tc.HandshakeContext(dctx); err != nil {
				_ = raw.Close()
				return nil, err
			}
			return tc, nil
		},
	}
	client := &http.Client{
		Transport: tr,
		Timeout:   12 * time.Second,
		CheckRedirect: func(r *http.Request, via []*http.Request) error {
			if len(via) >= 6 {
				return fmt.Errorf("too many redirects")
			}
			r.Header.Set("User-Agent", "Mozilla/5.0")
			return nil
		},
	}
	resp, err := client.Do(req)
	if err != nil {
		out.TotalMs = time.Since(start).Milliseconds()
		var ne net.Error
		msg := strings.ToLower(err.Error())
		switch {
		case errors.As(err, &ne) && ne.Timeout():
			out.Error = "response_timeout"
		case strings.Contains(msg, "too many redirects"):
			out.Error = "too many redirects"
		case strings.Contains(msg, "reset") || errors.Is(err, io.EOF) || strings.Contains(msg, "eof"):
			out.Error = "connection reset"
		default:
			out.Error = "http_error"
		}
		return out
	}
	defer resp.Body.Close()

	body, _ := io.ReadAll(io.LimitReader(resp.Body, 32*1024))
	out.TotalMs = time.Since(start).Milliseconds()
	out.OK = true
	out.HTTPCode = resp.StatusCode
	out.Bytes = len(body)
	out.Server = resp.Header.Get("Server")
	if resp.Request != nil && resp.Request.URL != nil {
		if finalURL := resp.Request.URL.String(); finalURL != "https://"+domain+"/" {
			out.Location = finalURL
		}
	}
	out.Title = extractTitle(body)
	if resp.Header.Get("cf-mitigated") != "" || strings.Contains(strings.ToLower(out.Title), "just a moment") {
		out.CFChallenge = true
	}
	return out
}

func scanCloudflareCandidates(ctx context.Context, domain string, skip map[string]bool) []diagCFCandidate {
	var targets []string
	for _, ip := range cfCandidateIPs {
		if !skip[ip] {
			targets = append(targets, ip)
		}
	}
	if len(targets) == 0 {
		return []diagCFCandidate{}
	}

	sCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	jobs := make(chan string, len(targets))
	for _, ip := range targets {
		jobs <- ip
	}
	close(jobs)

	var (
		mu    sync.Mutex
		found []diagCFCandidate
		wg    sync.WaitGroup
	)
	const workers = 6
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for ip := range jobs {
				if sCtx.Err() != nil {
					return
				}
				cCtx, cCancel := context.WithTimeout(sCtx, 5*time.Second)
				r := fetchHTTPSViaIP(cCtx, domain, ip, false)
				cCancel()
				if r.OK && !r.CFChallenge && (r.HTTPCode == 200 || r.HTTPCode == 301 || r.HTTPCode == 302 || r.HTTPCode == 307 || r.HTTPCode == 308) {
					mu.Lock()
					if len(found) < 3 {
						found = append(found, diagCFCandidate{
							IP:       ip,
							HTTPCode: r.HTTPCode,
							Ms:       r.TotalMs,
							Title:    r.Title,
						})
						if len(found) >= 3 {
							cancel()
						}
					}
					mu.Unlock()
				}
			}
		}()
	}
	wg.Wait()
	if found == nil {
		return []diagCFCandidate{}
	}
	return found
}

func diagnoseSite(ctx context.Context, rawDomain string) (diagResult, error) {
	domain, err := normalizeDomainInput(rawDomain)
	if err != nil {
		return diagResult{}, err
	}

	_, running := runningPid(daemonPidFile())
	profile := "stopped"
	if running {
		c, _ := readConfig()
		exclPath := c["HOSTLIST_EXCLUDE"]
		if exclPath == "" {
			exclPath = p("hosts-exclude.txt")
		}
		stubPath := c["HOSTLIST_STUBBORN"]
		if stubPath == "" {
			stubPath = p("hosts-stubborn.txt")
		}
		switch {
		case hostMatches(domain, loadHostSet(exclPath)):
			profile = "excluded"
		case hostMatches(domain, loadHostSet(stubPath)):
			profile = "stubborn"
		default:
			profile = "main"
		}
	}

	res := diagResult{
		Domain:        domain,
		CheckedAt:     time.Now().Format(time.RFC3339),
		ZapretRunning: running,
		Profile:       profile,
		Hints:         []string{},
		LocalIPs:      []string{},
		DohIPs:        []string{},
		IPs:           []diagIPResult{},
		CFCandidates:  []diagCFCandidate{},
	}

	// 1. DNS check (local resolver vs DoH in parallel)
	var localIPs, dohIPs []string
	var dnsWG sync.WaitGroup
	dnsWG.Add(2)
	go func() {
		defer dnsWG.Done()
		localIPs = lookupLocalIPv4(ctx, domain)
	}()
	go func() {
		defer dnsWG.Done()
		dohIPs = queryDoH(ctx, domain)
	}()
	dnsWG.Wait()
	if localIPs != nil {
		res.LocalIPs = localIPs
	}
	if dohIPs != nil {
		res.DohIPs = dohIPs
	}

	localHasStub := false
	for _, lip := range res.LocalIPs {
		if isPrivateOrStubIP(lip) {
			localHasStub = true
			break
		}
	}
	dohSet := make(map[string]bool, len(res.DohIPs))
	for _, dip := range res.DohIPs {
		dohSet[dip] = true
	}
	hasOverlap := false
	for _, lip := range res.LocalIPs {
		if dohSet[lip] {
			hasOverlap = true
			break
		}
	}

	switch {
	case len(res.LocalIPs) == 0 && len(res.DohIPs) == 0:
		res.DNSStatus = "nxdomain"
		res.Verdict = "dns_issue"
		res.VerdictTitle = "Domain does not resolve"
		res.VerdictDetail = "Neither the router DNS nor public DoH (1.1.1.1 / Google) returned an IPv4 address for this domain."
		res.Hints = append(res.Hints,
			"Double-check the spelling of the domain name.",
			"The site may be offline, expired, or blocked at DNS level across resolvers.",
		)
		res.RawSummary = buildDiagSummary(res)
		return res, nil
	case len(res.LocalIPs) == 0 && len(res.DohIPs) > 0:
		res.DNSStatus = "missing_local"
	case localHasStub && len(res.DohIPs) > 0:
		res.DNSStatus = "hijacked"
	case len(res.LocalIPs) > 0 && len(res.DohIPs) > 0 && !hasOverlap:
		res.DNSStatus = "differs"
	default:
		res.DNSStatus = "ok"
	}

	// Candidate IPs to test
	testIPs := res.LocalIPs
	if len(testIPs) == 0 || res.DNSStatus == "hijacked" {
		testIPs = res.DohIPs
	}
	if len(testIPs) > 6 {
		testIPs = testIPs[:6]
	}

	// Deduplicate while preserving order
	seen := map[string]bool{}
	uniqueIPs := make([]string, 0, len(testIPs))
	for _, ip := range testIPs {
		if !seen[ip] {
			seen[ip] = true
			uniqueIPs = append(uniqueIPs, ip)
		}
	}
	for _, ip := range res.DohIPs {
		if isCloudflareIP(ip) {
			res.Cloudflare = true
		}
	}
	for _, ip := range uniqueIPs {
		if isCloudflareIP(ip) {
			res.Cloudflare = true
		}
	}

	// 2. Per-IP TCP 443 check
	ipResults := make([]diagIPResult, len(uniqueIPs))
	var tcpWG sync.WaitGroup
	for i, ip := range uniqueIPs {
		tcpWG.Add(1)
		go func(i int, ip string) {
			defer tcpWG.Done()
			start := time.Now()
			conn, err := net.DialTimeout("tcp4", net.JoinHostPort(ip, "443"), 4*time.Second)
			ms := time.Since(start).Milliseconds()
			r := diagIPResult{
				IP:         ip,
				Cloudflare: isCloudflareIP(ip),
				ConnectMs:  ms,
			}
			if err != nil {
				r.Error = classifyDialErr(err)
			} else {
				r.TCPOk = true
				_ = conn.Close()
			}
			ipResults[i] = r
		}(i, ip)
	}
	tcpWG.Wait()
	res.IPs = ipResults

	firstOK := ""
	for _, r := range ipResults {
		if r.TCPOk {
			firstOK = r.IP
			break
		}
	}

	// 3. HTTPS/TLS probe via first reachable IP
	if firstOK != "" {
		hr := fetchHTTPSViaIP(ctx, domain, firstOK, false)
		if !hr.OK && (hr.Error == "connection reset" || hr.Error == "tls_error") {
			t12 := fetchHTTPSViaIP(ctx, domain, firstOK, true)
			ok := t12.OK
			hr.TLS12OK = &ok
			hr.TLS12Code = t12.HTTPCode
			hr.TLS12Ms = t12.TotalMs
		}
		res.HTTPS = &hr
	}

	// 4. Cloudflare alternate edge IP scan when all resolved IPs drop TCP 443
	if firstOK == "" && res.Cloudflare {
		skip := map[string]bool{}
		for _, ip := range res.LocalIPs {
			skip[ip] = true
		}
		for _, ip := range res.DohIPs {
			skip[ip] = true
		}
		res.CFCandidates = scanCloudflareCandidates(ctx, domain, skip)
	}

	// 5. Verdict & actionable hints
	switch {
	case res.DNSStatus == "hijacked":
		res.Verdict = "dns_issue"
		res.VerdictTitle = "DNS hijacked or blocked locally"
		res.VerdictDetail = fmt.Sprintf("Router DNS returned %s instead of DoH answer %s.", strings.Join(res.LocalIPs, ", "), strings.Join(res.DohIPs, ", "))
		res.Hints = append(res.Hints,
			"Check AdGuard Home filtering or DNS rewrites for this domain.",
			"Enable encrypted upstream DNS (DoH/DoT) in AdGuard Home or router settings.",
		)
	case res.DNSStatus == "missing_local":
		res.Verdict = "dns_issue"
		res.VerdictTitle = "Local DNS returned no answer"
		res.VerdictDetail = fmt.Sprintf("Your router DNS gave no IP, while public DoH resolved %s.", strings.Join(res.DohIPs, ", "))
		res.Hints = append(res.Hints,
			"Check if AdGuard Home is blocking this domain in its query log or blocklists.",
		)
	case firstOK == "":
		res.Verdict = "ip_block"
		res.VerdictTitle = "IP-level block (Zapret cannot bypass this)"
		res.VerdictDetail = "No resolved IP accepted a TCP connection on port 443 (SYN dropped or unreachable). Zapret-Reloaded only modifies packets after a connection opens."
		if len(res.CFCandidates) > 0 {
			res.Hints = append(res.Hints,
				fmt.Sprintf("Found %d working alternate Cloudflare IP(s). Add a DNS rewrite in AdGuard Home: %s → %s (Filters → DNS rewrites).", len(res.CFCandidates), domain, res.CFCandidates[0].IP),
			)
		} else if res.Cloudflare {
			res.Hints = append(res.Hints,
				"This site uses Cloudflare, but no alternate edge IP responded. The block may be broader or the site may restrict access.",
			)
		} else {
			res.Hints = append(res.Hints,
				"This site does not appear to be on Cloudflare, so alternate-IP DNS rewrites won't help. Use a VPN/proxy for this domain, or check if the server is down.",
			)
		}
	case res.HTTPS != nil && res.HTTPS.OK:
		code := res.HTTPS.HTTPCode
		switch {
		case code == 403 || code == 429 || (code == 503 && res.HTTPS.CFChallenge):
			res.Verdict = "site_block"
			if res.HTTPS.CFChallenge {
				res.VerdictTitle = "Cloudflare challenge (not an ISP block)"
				res.VerdictDetail = fmt.Sprintf("Connected cleanly over TLS %s, but Cloudflare showed a bot-protection challenge (HTTP %d).", res.HTTPS.TLSVersion, code)
				res.Hints = append(res.Hints,
					"Try opening the site in a normal browser (scripts/curl often trigger challenges).",
					"If a VPN/shared IP is flagged, try disabling VPN or clearing site cookies.",
				)
			} else {
				res.VerdictTitle = fmt.Sprintf("Blocked by the site itself (HTTP %d)", code)
				res.VerdictDetail = "The connection succeeded with no DPI interference, but the remote server rejected the request (geo-block, rate limit, or anti-bot rule)."
				res.Hints = append(res.Hints,
					"This is not a Zapret-Reloaded issue; the server itself returned HTTP "+fmt.Sprintf("%d", code)+".",
				)
			}
		case code >= 500:
			res.Verdict = "site_error"
			res.VerdictTitle = fmt.Sprintf("Site server error (HTTP %d)", code)
			res.VerdictDetail = "Your connection reached the server cleanly, but the site returned a server-side error."
			res.Hints = append(res.Hints, "Wait and retry later — the issue is on the site's side.")
		default:
			res.Verdict = "works"
			res.VerdictTitle = fmt.Sprintf("Reachable from router (HTTP %d)", code)
			res.VerdictDetail = fmt.Sprintf("Loaded cleanly over %s in %d ms%s.", res.HTTPS.IP, res.HTTPS.TotalMs, func() string {
				if res.HTTPS.TLSVersion != "" {
					return " (TLS " + res.HTTPS.TLSVersion + ")"
				}
				return ""
			}())
			res.Hints = append(res.Hints,
				"If it still fails on a phone or PC: disable QUIC/HTTP3 in the browser, flush device DNS cache, or check Traffic to see if a separate CDN/media domain is blocked.",
			)
			if res.DNSStatus == "differs" {
				res.Hints = append(res.Hints,
					"Note: local DNS returned a different IP than DoH (common with CDNs or AdGuard rewrites).",
				)
			}
		}
	case res.HTTPS != nil && !res.HTTPS.OK:
		switch res.HTTPS.Error {
		case "connection reset", "tls_timeout", "tls_error":
			if res.HTTPS.TLS12OK != nil && *res.HTTPS.TLS12OK {
				switch {
				case res.HTTPS.TLS12Code >= 500:
					res.Verdict = "site_error"
					res.VerdictTitle = fmt.Sprintf("Site server error over TLS 1.2 (HTTP %d)", res.HTTPS.TLS12Code)
					res.VerdictDetail = fmt.Sprintf("Default TLS 1.3 handshake failed (%s), and TLS 1.2 connected cleanly but the site returned HTTP %d.", res.HTTPS.Error, res.HTTPS.TLS12Code)
					res.Hints = append(res.Hints, "Wait and retry later — the issue is on the site's side.")
				case res.HTTPS.TLS12Code == 403 || res.HTTPS.TLS12Code == 429:
					res.Verdict = "site_block"
					res.VerdictTitle = fmt.Sprintf("Blocked by the site over TLS 1.2 (HTTP %d)", res.HTTPS.TLS12Code)
					res.VerdictDetail = fmt.Sprintf("Default TLS 1.3 handshake failed (%s), and TLS 1.2 reached the server but returned HTTP %d.", res.HTTPS.Error, res.HTTPS.TLS12Code)
					res.Hints = append(res.Hints, "Try opening the site in a normal browser — this response came from the site itself.")
				default:
					res.Verdict = "works"
					res.VerdictTitle = fmt.Sprintf("Reachable over TLS 1.2 (HTTP %d)", res.HTTPS.TLS12Code)
					res.VerdictDetail = fmt.Sprintf("Default TLS 1.3 handshake failed (%s), but TLS 1.2 loaded cleanly over %s in %d ms.", res.HTTPS.Error, res.HTTPS.IP, res.HTTPS.TLS12Ms)
					res.Hints = append(res.Hints,
						"This site works over TLS 1.2 with your current Zapret-Reloaded setup.",
						"If it still fails on a phone or PC: disable QUIC/HTTP3 (or toggle Block QUIC in Settings), flush device DNS cache, or check Traffic for a blocked CDN subdomain.",
					)
				}
			} else {
				res.Verdict = "dpi_block"
				res.VerdictTitle = "DPI / TLS handshake blocked"
				if res.HTTPS.Error == "tls_timeout" {
					res.VerdictDetail = "TCP port 443 connects, but the TLS ClientHello stalled with no reply — classic DPI packet dropping."
				} else {
					res.VerdictDetail = "TCP port 443 connects, but the TLS handshake was reset or disrupted — classic DPI / SNI blocking."
				}
				res.Hints = append(res.Hints,
					"Use Quick Finder on the Strategy page to find a strategy that bypasses this site.",
					"Or add it to Stubborn sites so it uses a stronger multi-profile strategy without slowing down normal traffic.",
				)
			}
		case "response_timeout":
			res.Verdict = "error"
			res.VerdictTitle = "Handshake succeeded, response timed out"
			res.VerdictDetail = "TCP and TLS completed, but the server stopped sending data (slow server or post-handshake throttling)."
			res.Hints = append(res.Hints, "Retry in a moment, or check if the site is experiencing load or throttling.")
		default:
			res.Verdict = "error"
			res.VerdictTitle = "Connection failed after TCP connect"
			res.VerdictDetail = fmt.Sprintf("TCP connected to %s, but the HTTPS request failed (%s).", res.HTTPS.IP, res.HTTPS.Error)
			res.Hints = append(res.Hints, "Re-run the diagnostic or test this domain in Batch Detector.")
		}
	default:
		res.Verdict = "error"
		res.VerdictTitle = "Could not complete diagnostic"
		res.VerdictDetail = "The probe did not receive enough information to classify the issue."
	}

	res.RawSummary = buildDiagSummary(res)
	return res, nil
}

func buildDiagSummary(r diagResult) string {
	var b strings.Builder
	fmt.Fprintf(&b, "=== %s ===\n", r.Domain)
	fmt.Fprintf(&b, "Zapret-Reloaded: %s (profile: %s)\n", func() string {
		if r.ZapretRunning {
			return "running"
		}
		return "stopped"
	}(), r.Profile)
	fmt.Fprintf(&b, "DNS local  : %s\n", orDash(strings.Join(r.LocalIPs, " ")))
	fmt.Fprintf(&b, "DNS DoH    : %s\n", orDash(strings.Join(r.DohIPs, " ")))
	fmt.Fprintf(&b, "DNS status : %s | Cloudflare: %v\n", r.DNSStatus, r.Cloudflare)
	for _, ip := range r.IPs {
		if ip.TCPOk {
			fmt.Fprintf(&b, "TCP %s:443 : connects (%d ms)\n", ip.IP, ip.ConnectMs)
		} else {
			fmt.Fprintf(&b, "TCP %s:443 : NO ANSWER (%s, %d ms)\n", ip.IP, ip.Error, ip.ConnectMs)
		}
	}
	if r.HTTPS != nil {
		h := r.HTTPS
		if h.OK {
			fmt.Fprintf(&b, "HTTPS %s : HTTP %d | connect=%dms tls=%dms total=%dms | TLS %s | bytes=%d | server=%s | cf-challenge=%v\n",
				h.IP, h.HTTPCode, h.ConnectMs, h.TLSMs, h.TotalMs, orDash(h.TLSVersion), h.Bytes, orDash(h.Server), h.CFChallenge)
			if h.Location != "" {
				fmt.Fprintf(&b, "Final URL  : %s\n", h.Location)
			}
			if h.Title != "" {
				fmt.Fprintf(&b, "Title      : %s\n", h.Title)
			}
		} else {
			fmt.Fprintf(&b, "HTTPS %s : FAILED (%s) | connect=%dms tls=%dms total=%dms\n",
				h.IP, h.Error, h.ConnectMs, h.TLSMs, h.TotalMs)
			if h.TLS12OK != nil {
				fmt.Fprintf(&b, "TLS 1.2    : ok=%v code=%d total=%dms\n", *h.TLS12OK, h.TLS12Code, h.TLS12Ms)
			}
		}
	}
	if len(r.CFCandidates) > 0 {
		fmt.Fprintf(&b, "Alt CF IPs :\n")
		for _, c := range r.CFCandidates {
			fmt.Fprintf(&b, "  %s -> HTTP %d (%d ms) %s\n", c.IP, c.HTTPCode, c.Ms, c.Title)
		}
	}
	fmt.Fprintf(&b, "Verdict    : %s — %s\n", r.VerdictTitle, r.VerdictDetail)
	return b.String()
}

func orDash(s string) string {
	if strings.TrimSpace(s) == "" {
		return "—"
	}
	return s
}
