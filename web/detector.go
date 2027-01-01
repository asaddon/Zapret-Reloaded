package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

const defaultDetectorDomains = "pornhub.com paradisehill.cc xvideos.com google.com cloudflare.com github.com"

type detectorReq struct {
	Domains  string `json:"domains"`
	CheckDNS *bool  `json:"checkDns"`
	TryTLS12 *bool  `json:"tryTls12"`
}

type siteDetectResult struct {
	Domain       string       `json:"domain"`
	Outcome      string       `json:"outcome"`   // works | fixed | blocked | broken | fake_dns | site_error | error
	BlockType    string       `json:"blockType"` // "" | reset | timeout | tls_error | fake_dns | isp_redirect | cert_error | unreachable
	Reason       string       `json:"reason"`
	Direct       probeResult  `json:"direct"`
	Through      probeResult  `json:"through"`
	TLS12Direct  *probeResult `json:"tls12Direct,omitempty"`
	TLS12Through *probeResult `json:"tls12Through,omitempty"`
	LocalIPs     []string     `json:"localIps,omitempty"`
	DohIPs       []string     `json:"dohIps,omitempty"`
	FakeDNS      bool         `json:"fakeDns,omitempty"`
}

type detectorState struct {
	Running  bool               `json:"running"`
	Step     int                `json:"step"`
	Total    int                `json:"total"`
	Current  string             `json:"current"`
	Domains  string             `json:"domains"`
	CheckDNS bool               `json:"checkDns"`
	TryTLS12 bool               `json:"tryTls12"`
	Results  []siteDetectResult `json:"results"`
	Summary  map[string]int     `json:"summary"`
	Finished string             `json:"finished,omitempty"`
	Error    string             `json:"error,omitempty"`
}

type detectorMgr struct {
	mu     sync.Mutex
	state  detectorState
	cancel context.CancelFunc
}

func newDetectorMgr() *detectorMgr {
	_ = os.Remove(p("detector.json"))
	return &detectorMgr{}
}

func cloneDetectorState(st detectorState) detectorState {
	out := st
	out.Results = make([]siteDetectResult, len(st.Results))
	copy(out.Results, st.Results)
	m := make(map[string]int, len(st.Summary))
	for k, v := range st.Summary {
		m[k] = v
	}
	out.Summary = m
	return out
}

func (d *detectorMgr) State() detectorState {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.state.Running && d.state.Finished != "" {
		if t, err := time.Parse(time.RFC3339, d.state.Finished); err == nil && time.Since(t) > transientResultTTL {
			d.state = detectorState{}
		}
	}
	if d.state.Domains == "" {
		d.state.Domains = defaultDetectorDomains
	}
	if d.state.Summary == nil {
		d.state.Summary = map[string]int{}
	}
	return cloneDetectorState(d.state)
}

func (d *detectorMgr) Cancel() error {
	d.mu.Lock()
	defer d.mu.Unlock()
	if !d.state.Running || d.cancel == nil {
		return fmt.Errorf("no detector check running")
	}
	d.cancel()
	return nil
}

func (d *detectorMgr) Start(qs *quickScanMgr, req detectorReq) (detectorState, error) {
	raw := strings.TrimSpace(req.Domains)
	if raw == "" {
		raw = defaultDetectorDomains
	}
	f, err := parseDomainList(raw, 20)
	if err != nil {
		return detectorState{}, err
	}
	checkDNS := true
	if req.CheckDNS != nil {
		checkDNS = *req.CheckDNS
	}
	tryTLS12 := true
	if req.TryTLS12 != nil {
		tryTLS12 = *req.TryTLS12
	}
	_, wanIf, testQnum, err := resolveRuntimeParams()
	if err != nil {
		return detectorState{}, err
	}
	if !qs.AcquireTestSlot() {
		return detectorState{}, fmt.Errorf("another scan or test is already running")
	}

	ctx, cancel := context.WithCancel(context.Background())
	d.mu.Lock()
	d.cancel = cancel
	d.state = detectorState{
		Running:  true,
		Step:     0,
		Total:    len(f),
		Current:  f[0],
		Domains:  strings.Join(f, " "),
		CheckDNS: checkDNS,
		TryTLS12: tryTLS12,
		Results:  []siteDetectResult{},
		Summary:  map[string]int{},
	}
	snap := cloneDetectorState(d.state)
	d.mu.Unlock()

	go d.run(ctx, qs, wanIf, testQnum, f, checkDNS, tryTLS12)
	return snap, nil
}

func (d *detectorMgr) CheckOne(ctx context.Context, qs *quickScanMgr, rawDomain string) (siteDetectResult, error) {
	domain, err := normalizeDomainInput(rawDomain)
	if err != nil {
		return siteDetectResult{}, err
	}
	_, wanIf, testQnum, err := resolveRuntimeParams()
	if err != nil {
		return siteDetectResult{}, err
	}
	if !qs.AcquireTestSlot() {
		return siteDetectResult{}, fmt.Errorf("another scan or check is already running")
	}
	defer qs.ReleaseTestSlot()

	if err := setupTestFirewall(wanIf, testQnum, false); err != nil {
		return siteDetectResult{}, err
	}
	defer cleanupTestFirewall()

	cCtx, cancel := context.WithTimeout(ctx, 18*time.Second)
	defer cancel()
	return detectOne(cCtx, domain, true, true), nil
}

func (d *detectorMgr) run(ctx context.Context, qs *quickScanMgr, wanIf string, testQnum int, domains []string, checkDNS, tryTLS12 bool) {
	defer func() {
		cleanupTestFirewall()
		qs.ReleaseTestSlot()
		d.mu.Lock()
		d.state.Running = false
		d.state.Current = ""
		d.state.Finished = time.Now().Format(time.RFC3339)
		d.cancel = nil
		sum := map[string]int{}
		for _, r := range d.state.Results {
			sum[r.Outcome]++
		}
		d.state.Summary = sum
		snap := cloneDetectorState(d.state)
		d.mu.Unlock()
		if ctx.Err() == nil && len(snap.Results) > 0 {
			appendServiceLog("detector", "checked %d site(s): works=%d fixed=%d blocked=%d broken=%d fake_dns=%d",
				len(snap.Results), sum["works"], sum["fixed"], sum["blocked"], sum["broken"], sum["fake_dns"])
		}
	}()

	if err := setupTestFirewall(wanIf, testQnum, false); err != nil {
		d.mu.Lock()
		d.state.Error = err.Error()
		d.mu.Unlock()
		return
	}

	// Process in batches of 2 for router friendliness
	const batch = 2
	for start := 0; start < len(domains); start += batch {
		if ctx.Err() != nil {
			return
		}
		end := start + batch
		if end > len(domains) {
			end = len(domains)
		}
		chunk := domains[start:end]
		d.mu.Lock()
		d.state.Current = strings.Join(chunk, ", ")
		d.mu.Unlock()

		res := make([]siteDetectResult, len(chunk))
		var wg sync.WaitGroup
		for i, dom := range chunk {
			wg.Add(1)
			go func(i int, dom string) {
				defer wg.Done()
				res[i] = detectOne(ctx, dom, checkDNS, tryTLS12)
			}(i, dom)
		}
		wg.Wait()
		if ctx.Err() != nil {
			return
		}
		d.mu.Lock()
		d.state.Results = append(d.state.Results, res...)
		d.state.Step = end
		d.mu.Unlock()
	}
}

func isPrivateOrStubIP(ipStr string) bool {
	ip := net.ParseIP(ipStr)
	if ip == nil {
		return true
	}
	v4 := ip.To4()
	if v4 == nil {
		return ip.IsLoopback() || ip.IsUnspecified() || ip.IsPrivate()
	}
	return v4.IsLoopback() || v4.IsUnspecified() || v4.IsPrivate() || v4.IsLinkLocalUnicast()
}

func queryDoH(ctx context.Context, domain string) []string {
	endpoints := []string{
		"https://1.1.1.1/dns-query?name=" + domain + "&type=A",
		"https://dns.google/resolve?name=" + domain + "&type=A",
	}
	client := &http.Client{Timeout: 4 * time.Second}
	for _, ep := range endpoints {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, ep, nil)
		if err != nil {
			continue
		}
		req.Header.Set("Accept", "application/dns-json")
		resp, err := client.Do(req)
		if err != nil {
			continue
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 16384))
		_ = resp.Body.Close()
		if err != nil || resp.StatusCode != 200 {
			continue
		}
		var parsed struct {
			Answer []struct {
				Type int    `json:"type"`
				Data string `json:"data"`
			} `json:"Answer"`
		}
		if json.Unmarshal(body, &parsed) != nil {
			continue
		}
		var ips []string
		for _, a := range parsed.Answer {
			if a.Type == 1 && !isPrivateOrStubIP(a.Data) {
				ips = append(ips, a.Data)
			}
		}
		if len(ips) > 0 {
			return ips
		}
	}
	return nil
}

func lookupLocalIPv4(ctx context.Context, domain string) []string {
	lctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	addrs, err := net.DefaultResolver.LookupHost(lctx, domain)
	if err != nil {
		return nil
	}
	var out []string
	for _, a := range addrs {
		if ip := net.ParseIP(a); ip != nil && ip.To4() != nil {
			out = append(out, a)
		}
	}
	return out
}

func classifyBlock(r probeResult, fakeDNS bool) string {
	if fakeDNS {
		return "fake_dns"
	}
	if r.OK {
		if r.Location != "" && strings.Contains(strings.ToLower(r.Location), "block") {
			return "isp_redirect"
		}
		return ""
	}
	switch r.Error {
	case "connection reset":
		return "reset"
	case "timeout":
		return "timeout"
	case "TLS error":
		return "tls_error"
	case "refused":
		return "unreachable"
	case "DNS failed":
		return "fake_dns"
	default:
		return "unreachable"
	}
}

func detectOne(ctx context.Context, domain string, checkDNS, tryTLS12 bool) siteDetectResult {
	out := siteDetectResult{Domain: domain}

	var localIPs, dohIPs []string
	var dnsWg sync.WaitGroup
	if checkDNS {
		dnsWg.Add(2)
		go func() {
			defer dnsWg.Done()
			localIPs = lookupLocalIPv4(ctx, domain)
		}()
		go func() {
			defer dnsWg.Done()
			dohIPs = queryDoH(ctx, domain)
		}()
	}

	// Run through-Zapret and direct probes sequentially so an un-desynced direct
	// request never collides with the live desync probe, and retry transient resets once.
	through := probeDomains(ctx, []string{domain}, false, "auto")[0]
	if !through.OK && (through.Error == "connection reset" || through.Error == "connection closed") && ctx.Err() == nil {
		select {
		case <-time.After(200 * time.Millisecond):
			through = probeDomains(ctx, []string{domain}, false, "auto")[0]
		case <-ctx.Done():
		}
	}
	direct := probeDomains(ctx, []string{domain}, true, "auto")[0]
	dnsWg.Wait()

	out.LocalIPs = localIPs
	out.DohIPs = dohIPs
	out.Direct = direct
	out.Through = through

	fakeDNS := false
	if checkDNS && len(dohIPs) > 0 {
		if len(localIPs) == 0 {
			fakeDNS = true
		} else {
			for _, lip := range localIPs {
				if isPrivateOrStubIP(lip) {
					fakeDNS = true
					break
				}
			}
		}
	}
	out.FakeDNS = fakeDNS

	if tryTLS12 && (!direct.OK || !through.OK) {
		if !through.OK && (through.Error == "TLS error" || through.Error == "connection reset" || through.Error == "connection closed") {
			t12t := probeDomains(ctx, []string{domain}, false, "1.2")[0]
			out.TLS12Through = &t12t
		}
		if !direct.OK && (direct.Error == "TLS error" || direct.Error == "connection reset" || direct.Error == "connection closed") {
			t12d := probeDomains(ctx, []string{domain}, true, "1.2")[0]
			out.TLS12Direct = &t12d
		}
	}

	// Promote successful TLS 1.2 retries into the effective verdict (matching Deep Diagnostic).
	throughUsedTLS12 := false
	directUsedTLS12 := false
	if !through.OK && out.TLS12Through != nil && out.TLS12Through.OK {
		through = *out.TLS12Through
		out.Through = through
		throughUsedTLS12 = true
	}
	if !direct.OK && out.TLS12Direct != nil && out.TLS12Direct.OK {
		direct = *out.TLS12Direct
		out.Direct = direct
		directUsedTLS12 = true
	}

	btDirect := classifyBlock(direct, fakeDNS)
	out.BlockType = btDirect

	switch {
	case fakeDNS:
		out.Outcome = "fake_dns"
		out.Reason = fmt.Sprintf("Router DNS returned %v instead of DoH answer %v.", localIPs, dohIPs)
	case direct.OK && through.OK:
		if direct.Code >= 500 && through.Code >= 500 {
			out.Outcome = "site_error"
			out.Reason = fmt.Sprintf("Site returned HTTP %d both ways (server-side issue).", through.Code)
		} else {
			out.Outcome = "works"
			out.Reason = fmt.Sprintf("Reachable both directly (%d ms) and through Zapret-Reloaded (%d ms).", direct.Ms, through.Ms)
			if directUsedTLS12 || throughUsedTLS12 {
				out.Reason = fmt.Sprintf("Reachable both directly (%d ms) and through Zapret-Reloaded (%d ms) (via TLS 1.2).", direct.Ms, through.Ms)
			}
		}
	case !direct.OK && through.OK:
		out.Outcome = "fixed"
		if throughUsedTLS12 {
			out.Reason = fmt.Sprintf("Blocked directly (%s), fixed by Zapret-Reloaded over TLS 1.2 (HTTP %d in %d ms).", direct.Error, through.Code, through.Ms)
		} else {
			out.Reason = fmt.Sprintf("Blocked directly (%s), fixed by Zapret-Reloaded (HTTP %d in %d ms).", direct.Error, through.Code, through.Ms)
		}
	case direct.OK && !through.OK:
		out.Outcome = "broken"
		out.Reason = fmt.Sprintf("Loads directly (%d ms), but failed through Zapret-Reloaded (%s). Check CDN/TTL settings.", direct.Ms, through.Error)
	case !direct.OK && !through.OK:
		out.Outcome = "blocked"
		out.Reason = fmt.Sprintf("Blocked both directly (%s) and through Zapret-Reloaded (%s).", direct.Error, through.Error)
	default:
		out.Outcome = "error"
		out.Reason = "Could not complete probe."
	}
	return out
}
