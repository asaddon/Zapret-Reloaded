package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"sync"
	"time"
)

type watchdogConfig struct {
	Enabled         bool   `json:"enabled"`
	AutoHeal        bool   `json:"autoHeal"`
	Domains         string `json:"domains"`
	StubbornEnabled bool   `json:"stubbornEnabled"`
	StubbornDomains string `json:"stubbornDomains"`
	IntervalMin     int    `json:"intervalMin"`
	MaxRetries      int    `json:"maxRetries"`
	CooldownMin     int    `json:"cooldownMin"`
}

type watchdogEvent struct {
	Time    string `json:"time"`
	Kind    string `json:"kind"` // check | degraded | heal | reverted | recovered | error
	Message string `json:"message"`
}

type watchdogProfileState struct {
	Status        string        `json:"status"` // disabled | idle | healthy | degraded | healing | cooldown | gave_up
	FailCount     int           `json:"failCount"`
	HealFails     int           `json:"healFails"`
	CooldownUntil string        `json:"cooldownUntil,omitempty"`
	LastReason    string        `json:"lastReason,omitempty"`
	Domains       []probeResult `json:"domains"`
}

type watchdogState struct {
	Config        watchdogConfig       `json:"config"`
	Status        string               `json:"status"` // disabled | idle | healthy | degraded | healing | cooldown | gave_up
	FailCount     int                  `json:"failCount"`
	HealFails     int                  `json:"healFails"`
	LastCheck     string               `json:"lastCheck,omitempty"`
	NextCheck     string               `json:"nextCheck,omitempty"`
	CooldownUntil string               `json:"cooldownUntil,omitempty"`
	LastReason    string               `json:"lastReason,omitempty"`
	Domains       []probeResult        `json:"domains"`
	Main          watchdogProfileState `json:"main"`
	Stubborn      watchdogProfileState `json:"stubborn"`
	Events        []watchdogEvent      `json:"events"`
}

type watchdogMgr struct {
	mu      sync.Mutex
	state   watchdogState
	loaded  bool
	trigger chan struct{}
}

func newWatchdogMgr() *watchdogMgr {
	return &watchdogMgr{trigger: make(chan struct{}, 1)}
}

func watchdogPath() string { return p("watchdog.json") }

func defaultMainWatchdogDomains() string {
	stubSet := map[string]bool{}
	for _, d := range readStubbornDomains(0) {
		stubSet[strings.ToLower(d)] = true
	}
	filter := func(in []string) []string {
		var out []string
		for _, d := range in {
			if !stubSet[strings.ToLower(d)] {
				out = append(out, d)
			}
		}
		return out
	}
	if kept := filter(strings.Fields(scanDomains())); len(kept) > 0 {
		return strings.Join(kept, " ")
	}
	if kept := filter([]string{"pornhub.com", "xvideos.com", "xnxx.com"}); len(kept) > 0 {
		return strings.Join(kept, " ")
	}
	return "pornhub.com xvideos.com"
}

func normalizeWatchdogConfig(c watchdogConfig) watchdogConfig {
	if strings.TrimSpace(c.Domains) == "" {
		c.Domains = defaultMainWatchdogDomains()
	}
	c.StubbornDomains = strings.TrimSpace(c.StubbornDomains)
	if c.IntervalMin < 5 {
		c.IntervalMin = 15
	}
	if c.IntervalMin > 1440 {
		c.IntervalMin = 1440
	}
	if c.MaxRetries < 1 {
		c.MaxRetries = 3
	}
	if c.MaxRetries > 10 {
		c.MaxRetries = 10
	}
	if c.CooldownMin < 5 {
		c.CooldownMin = 30
	}
	if c.CooldownMin > 240 {
		c.CooldownMin = 240
	}
	return c
}

func emptyProfileState(status string) watchdogProfileState {
	return watchdogProfileState{
		Status:  status,
		Domains: []probeResult{},
	}
}

func (w *watchdogMgr) loadLocked() {
	if w.loaded {
		return
	}
	w.loaded = true
	w.state = watchdogState{
		Config:   normalizeWatchdogConfig(watchdogConfig{}),
		Status:   "disabled",
		Domains:  []probeResult{},
		Main:     emptyProfileState("disabled"),
		Stubborn: emptyProfileState("disabled"),
		Events:   []watchdogEvent{},
	}
	b, err := os.ReadFile(watchdogPath())
	if err != nil {
		return
	}
	var st watchdogState
	if json.Unmarshal(b, &st) == nil {
		st.Config = normalizeWatchdogConfig(st.Config)
		if st.Domains == nil {
			st.Domains = []probeResult{}
		}
		if st.Events == nil {
			st.Events = []watchdogEvent{}
		}
		// Migrate legacy single-profile watchdog.json cleanly
		if st.Main.Status == "" {
			st.Main = watchdogProfileState{
				Status:        st.Status,
				FailCount:     st.FailCount,
				HealFails:     st.HealFails,
				CooldownUntil: st.CooldownUntil,
				LastReason:    st.LastReason,
				Domains:       st.Domains,
			}
		}
		if st.Main.Domains == nil {
			st.Main.Domains = []probeResult{}
		}
		if st.Stubborn.Domains == nil {
			st.Stubborn.Domains = []probeResult{}
		}
		if !st.Config.Enabled {
			st.Main.Status = "disabled"
			st.Stubborn.Status = "disabled"
			st.NextCheck = ""
		} else {
			if st.Main.Status == "" || st.Main.Status == "healing" {
				st.Main.Status = "idle"
			}
			if !st.Config.StubbornEnabled {
				st.Stubborn.Status = "disabled"
			} else if st.Stubborn.Status == "" || st.Stubborn.Status == "healing" || st.Stubborn.Status == "disabled" {
				st.Stubborn.Status = "idle"
			}
		}
		w.state = st
		w.syncOverallLocked()
	}
}

func (w *watchdogMgr) saveLocked() {
	b, err := json.MarshalIndent(w.state, "", "  ")
	if err != nil {
		return
	}
	tmp := watchdogPath() + ".tmp"
	if os.WriteFile(tmp, b, 0644) == nil {
		_ = os.Rename(tmp, watchdogPath())
	}
}

func (w *watchdogMgr) addEventLocked(kind, msg string) {
	ev := watchdogEvent{
		Time:    time.Now().Format(time.RFC3339),
		Kind:    kind,
		Message: msg,
	}
	w.state.Events = append([]watchdogEvent{ev}, w.state.Events...)
	if len(w.state.Events) > 40 {
		w.state.Events = w.state.Events[:40]
	}
	appendServiceLog("watchdog", "%s: %s", kind, msg)
}

func statusRank(st string) int {
	switch st {
	case "healing":
		return 6
	case "gave_up":
		return 5
	case "degraded":
		return 4
	case "cooldown":
		return 3
	case "healthy":
		return 2
	case "idle":
		return 1
	default:
		return 0
	}
}

func (w *watchdogMgr) syncOverallLocked() {
	if !w.state.Config.Enabled {
		w.state.Status = "disabled"
	} else {
		best := w.state.Main.Status
		if w.state.Config.StubbornEnabled && statusRank(w.state.Stubborn.Status) > statusRank(best) {
			best = w.state.Stubborn.Status
		}
		if best == "" {
			best = "idle"
		}
		w.state.Status = best
	}
	w.state.FailCount = w.state.Main.FailCount
	w.state.HealFails = w.state.Main.HealFails
	w.state.CooldownUntil = w.state.Main.CooldownUntil
	w.state.Domains = w.state.Main.Domains
	if w.state.Domains == nil {
		w.state.Domains = []probeResult{}
	}
	var parts []string
	if w.state.Main.LastReason != "" {
		parts = append(parts, "Main: "+w.state.Main.LastReason)
	}
	if w.state.Config.StubbornEnabled && w.state.Stubborn.LastReason != "" {
		parts = append(parts, "Stubborn: "+w.state.Stubborn.LastReason)
	}
	w.state.LastReason = strings.Join(parts, " · ")
}

func cloneProfileState(ps watchdogProfileState) watchdogProfileState {
	out := ps
	out.Domains = make([]probeResult, len(ps.Domains))
	copy(out.Domains, ps.Domains)
	return out
}

func cloneWatchdogState(st watchdogState) watchdogState {
	out := st
	out.Domains = make([]probeResult, len(st.Domains))
	copy(out.Domains, st.Domains)
	out.Main = cloneProfileState(st.Main)
	out.Stubborn = cloneProfileState(st.Stubborn)
	out.Events = make([]watchdogEvent, len(st.Events))
	copy(out.Events, st.Events)
	return out
}

func (w *watchdogMgr) State() watchdogState {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.loadLocked()
	return cloneWatchdogState(w.state)
}

func (w *watchdogMgr) UpdateConfig(cfg watchdogConfig) (watchdogState, error) {
	cfg = normalizeWatchdogConfig(cfg)
	doms, err := parseDomainsInput(cfg.Domains)
	if err != nil {
		return watchdogState{}, err
	}
	cfg.Domains = strings.Join(doms, " ")
	if cfg.StubbornDomains != "" {
		sDoms, err := parseDomainsInput(cfg.StubbornDomains)
		if err != nil {
			return watchdogState{}, fmt.Errorf("stubborn sites: %w", err)
		}
		cfg.StubbornDomains = strings.Join(sDoms, " ")
	}
	w.mu.Lock()
	w.loadLocked()
	wasEnabled := w.state.Config.Enabled
	wasStubEnabled := w.state.Config.StubbornEnabled
	w.state.Config = cfg
	if !cfg.Enabled {
		w.state.Main.Status = "disabled"
		w.state.Stubborn.Status = "disabled"
		w.state.NextCheck = ""
	} else {
		if !wasEnabled || w.state.Main.Status == "disabled" || w.state.Main.Status == "gave_up" {
			w.state.Main.Status = "idle"
			w.state.Main.HealFails = 0
			w.state.Main.FailCount = 0
		}
		if !cfg.StubbornEnabled {
			w.state.Stubborn.Status = "disabled"
			w.state.Stubborn.FailCount = 0
			w.state.Stubborn.HealFails = 0
			w.state.Stubborn.CooldownUntil = ""
		} else if !wasEnabled || !wasStubEnabled || w.state.Stubborn.Status == "disabled" || w.state.Stubborn.Status == "gave_up" {
			w.state.Stubborn.Status = "idle"
			w.state.Stubborn.HealFails = 0
			w.state.Stubborn.FailCount = 0
		}
		w.state.NextCheck = time.Now().Add(5 * time.Second).Format(time.RFC3339)
		w.addEventLocked("check", fmt.Sprintf("Watchdog updated (every %dm, auto-heal=%v, stubborn=%v)", cfg.IntervalMin, cfg.AutoHeal, cfg.StubbornEnabled))
	}
	w.syncOverallLocked()
	w.saveLocked()
	out := cloneWatchdogState(w.state)
	w.mu.Unlock()
	if cfg.Enabled {
		w.Trigger()
	}
	return out, nil
}

func (w *watchdogMgr) Trigger() {
	select {
	case w.trigger <- struct{}{}:
	default:
	}
}

func (w *watchdogMgr) StartLoop(ctx context.Context, qs *quickScanMgr) {
	go func() {
		t := time.NewTicker(30 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-w.trigger:
				w.runCheck(ctx, qs, true)
			case <-t.C:
				w.runCheck(ctx, qs, false)
			}
		}
	}()
}

func probeWatchdogDomains(ctx context.Context, domains []string, allowTLS12Fallback bool) []probeResult {
	res := probeDomains(ctx, domains, false, "auto")
	for i := range res {
		if res[i].OK || ctx.Err() != nil {
			continue
		}
		if res[i].Error == "connection reset" || res[i].Error == "connection closed" {
			select {
			case <-time.After(200 * time.Millisecond):
				res[i] = probeDomains(ctx, []string{res[i].Domain}, false, "auto")[0]
			case <-ctx.Done():
				return res
			}
		}
		if allowTLS12Fallback && !res[i].OK && (res[i].Error == "connection reset" || res[i].Error == "connection closed" || res[i].Error == "TLS error") {
			t12 := probeDomains(ctx, []string{res[i].Domain}, false, "1.2")[0]
			if t12.OK {
				res[i] = t12
			}
		}
	}
	return res
}

func (w *watchdogMgr) profilePtrLocked(profileKey string) *watchdogProfileState {
	if profileKey == "stubborn" {
		return &w.state.Stubborn
	}
	return &w.state.Main
}

func (w *watchdogMgr) checkAndHealProfile(ctx context.Context, qs *quickScanMgr, manual bool, cfg watchdogConfig, label, profileKey string, domains []string, allowTLS12Fallback bool) {
	res := probeWatchdogDomains(ctx, domains, allowTLS12Fallback)
	if res == nil {
		res = []probeResult{}
	}
	var failed []string
	for _, r := range res {
		if !r.OK {
			failed = append(failed, r.Domain)
		}
	}

	now := time.Now()
	shouldHeal := false
	w.mu.Lock()
	ps := w.profilePtrLocked(profileKey)
	ps.Domains = res
	if len(failed) == 0 {
		wasBad := ps.Status == "degraded" || ps.Status == "cooldown" || ps.Status == "gave_up"
		ps.Status = "healthy"
		ps.FailCount = 0
		ps.HealFails = 0
		ps.CooldownUntil = ""
		ps.LastReason = fmt.Sprintf("All %d site(s) healthy", len(domains))
		if wasBad || manual {
			w.addEventLocked("recovered", fmt.Sprintf("[%s] %s", label, ps.LastReason))
		}
		w.syncOverallLocked()
		w.saveLocked()
		w.mu.Unlock()
		return
	}

	ps.FailCount++
	ps.Status = "degraded"
	ps.LastReason = fmt.Sprintf("Failed: %s", strings.Join(failed, ", "))
	w.addEventLocked("degraded", fmt.Sprintf("[%s] Failed: %s (%d/%d retries)", label, strings.Join(failed, ", "), ps.FailCount, cfg.MaxRetries))

	inCooldown := false
	if ps.CooldownUntil != "" {
		if cu, err := time.Parse(time.RFC3339, ps.CooldownUntil); err == nil && now.Before(cu) {
			inCooldown = true
		}
	}
	if cfg.AutoHeal && ps.FailCount >= cfg.MaxRetries {
		if ps.HealFails >= 3 {
			ps.Status = "gave_up"
			ps.LastReason = "Gave up after 3 failed heals; click Check now to retry"
		} else if inCooldown {
			ps.Status = "cooldown"
			ps.LastReason = "Waiting for heal cooldown"
		} else {
			ps.Status = "healing"
			ps.LastReason = "Searching for a safe replacement strategy…"
			shouldHeal = true
		}
	}
	w.syncOverallLocked()
	w.saveLocked()
	w.mu.Unlock()

	if !shouldHeal {
		return
	}

	conf, _ := readConfig()
	currentStrat := conf["STRATEGY"]
	if profileKey == "stubborn" {
		currentStrat = conf["STUBBORN_STRATEGY"]
	}

	best, err := qs.FindReplacementStrategy(ctx, domains, profileKey, currentStrat)
	w.mu.Lock()
	ps = w.profilePtrLocked(profileKey)
	if err != nil {
		ps.Status = "cooldown"
		ps.LastReason = "Heal skipped: " + err.Error()
		ps.CooldownUntil = time.Now().Add(5 * time.Minute).Format(time.RFC3339)
		w.addEventLocked("error", fmt.Sprintf("[%s] %s", label, ps.LastReason))
		w.syncOverallLocked()
		w.saveLocked()
		w.mu.Unlock()
		return
	}
	if best == nil {
		ps.HealFails++
		if ps.HealFails >= 3 {
			ps.Status = "gave_up"
		} else {
			ps.Status = "cooldown"
		}
		ps.CooldownUntil = time.Now().Add(time.Duration(cfg.CooldownMin) * time.Minute).Format(time.RFC3339)
		ps.LastReason = "No safe replacement preset passed all watched sites"
		w.addEventLocked("error", fmt.Sprintf("[%s] %s", label, ps.LastReason))
		w.syncOverallLocked()
		w.saveLocked()
		w.mu.Unlock()
		return
	}
	w.mu.Unlock()

	var applyErr error
	if profileKey == "stubborn" {
		applyErr = applyStubbornStrategy(best.Strategy)
	} else {
		_, applyErr = applyStrategy(best.Strategy)
	}
	time.Sleep(1500 * time.Millisecond)
	verify := probeWatchdogDomains(ctx, domains, allowTLS12Fallback)
	verifySan := probeDomains(ctx, sanityDomains, false, "auto")
	allOK := applyErr == nil
	for _, r := range verify {
		if !r.OK {
			allOK = false
		}
	}
	for _, r := range verifySan {
		if !r.OK {
			allOK = false
		}
	}

	if verify == nil {
		verify = []probeResult{}
	}
	w.mu.Lock()
	ps = w.profilePtrLocked(profileKey)
	ps.Domains = verify
	if allOK {
		ps.Status = "healthy"
		ps.FailCount = 0
		ps.HealFails = 0
		ps.CooldownUntil = ""
		ps.LastReason = "Healed using " + best.Name
		w.addEventLocked("heal", fmt.Sprintf("[%s] %s", label, ps.LastReason))
	} else {
		_ = revertStrategy()
		ps.HealFails++
		if ps.HealFails >= 3 {
			ps.Status = "gave_up"
		} else {
			ps.Status = "cooldown"
		}
		ps.CooldownUntil = time.Now().Add(time.Duration(cfg.CooldownMin) * time.Minute).Format(time.RFC3339)
		ps.LastReason = fmt.Sprintf("Candidate %s failed live verification — reverted", best.Name)
		w.addEventLocked("reverted", fmt.Sprintf("[%s] %s", label, ps.LastReason))
	}
	w.syncOverallLocked()
	w.saveLocked()
	w.mu.Unlock()
}

func (w *watchdogMgr) runCheck(ctx context.Context, qs *quickScanMgr, manual bool) {
	w.mu.Lock()
	w.loadLocked()
	cfg := w.state.Config
	if !cfg.Enabled && !manual {
		w.mu.Unlock()
		return
	}
	if !manual && w.state.NextCheck != "" {
		if next, err := time.Parse(time.RFC3339, w.state.NextCheck); err == nil && time.Now().Before(next) {
			w.mu.Unlock()
			return
		}
	}
	if manual {
		// manual check clears gave_up so user can retry both profiles
		w.state.Main.HealFails = 0
		w.state.Stubborn.HealFails = 0
	}
	mainDomains, err := parseDomainsInput(cfg.Domains)
	if err != nil {
		w.state.Main.LastReason = err.Error()
		w.syncOverallLocked()
		w.mu.Unlock()
		return
	}
	w.mu.Unlock()

	// Check WAN/CDN sanity first so router outages don't trigger false heals
	san := probeDomains(ctx, sanityDomains, false, "auto")
	anySanOK := false
	for _, r := range san {
		if r.OK {
			anySanOK = true
			break
		}
	}
	now := time.Now()
	if !anySanOK {
		w.mu.Lock()
		w.state.LastCheck = now.Format(time.RFC3339)
		if cfg.Enabled {
			w.state.NextCheck = now.Add(time.Duration(cfg.IntervalMin) * time.Minute).Format(time.RFC3339)
		} else {
			w.state.NextCheck = ""
		}
		w.state.Main.LastReason = "Internet / CDNs unreachable, skipped check"
		w.addEventLocked("error", w.state.Main.LastReason)
		w.syncOverallLocked()
		w.saveLocked()
		w.mu.Unlock()
		return
	}

	w.mu.Lock()
	w.state.LastCheck = now.Format(time.RFC3339)
	if cfg.Enabled {
		w.state.NextCheck = now.Add(time.Duration(cfg.IntervalMin) * time.Minute).Format(time.RFC3339)
	} else {
		w.state.NextCheck = ""
	}
	w.syncOverallLocked()
	w.saveLocked()
	w.mu.Unlock()

	// 1. Main profile (Standard presets only, TLS 1.2 fallback allowed)
	w.checkAndHealProfile(ctx, qs, manual, cfg, "Main", "main", mainDomains, true)

	// 2. Stubborn profile (optional, Stubborn-first presets, TLS 1.2 fallback allowed)
	if !cfg.StubbornEnabled {
		w.mu.Lock()
		w.state.Stubborn.Status = "disabled"
		w.syncOverallLocked()
		w.saveLocked()
		w.mu.Unlock()
		return
	}

	var stubDomains []string
	if strings.TrimSpace(cfg.StubbornDomains) != "" {
		stubDomains, _ = parseDomainsInput(cfg.StubbornDomains)
	} else {
		stubDomains = readStubbornDomains(10)
	}
	if len(stubDomains) == 0 {
		w.mu.Lock()
		w.state.Stubborn.Status = "disabled"
		w.state.Stubborn.Domains = []probeResult{}
		w.state.Stubborn.LastReason = "No stubborn sites configured"
		w.syncOverallLocked()
		w.saveLocked()
		w.mu.Unlock()
		return
	}

	w.checkAndHealProfile(ctx, qs, manual, cfg, "Stubborn", "stubborn", stubDomains, true)
}
