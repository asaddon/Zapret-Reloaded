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
	Enabled     bool   `json:"enabled"`
	AutoHeal    bool   `json:"autoHeal"`
	Domains     string `json:"domains"`
	IntervalMin int    `json:"intervalMin"`
	MaxRetries  int    `json:"maxRetries"`
	CooldownMin int    `json:"cooldownMin"`
}

type watchdogEvent struct {
	Time    string `json:"time"`
	Kind    string `json:"kind"` // check | degraded | heal | reverted | recovered | error
	Message string `json:"message"`
}

type watchdogState struct {
	Config        watchdogConfig  `json:"config"`
	Status        string          `json:"status"` // disabled | idle | healthy | degraded | healing | cooldown | gave_up
	FailCount     int             `json:"failCount"`
	HealFails     int             `json:"healFails"`
	LastCheck     string          `json:"lastCheck,omitempty"`
	NextCheck     string          `json:"nextCheck,omitempty"`
	CooldownUntil string          `json:"cooldownUntil,omitempty"`
	LastReason    string          `json:"lastReason,omitempty"`
	Domains       []probeResult   `json:"domains"`
	Events        []watchdogEvent `json:"events"`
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

func normalizeWatchdogConfig(c watchdogConfig) watchdogConfig {
	if strings.TrimSpace(c.Domains) == "" {
		c.Domains = scanDomains()
	}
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

func (w *watchdogMgr) loadLocked() {
	if w.loaded {
		return
	}
	w.loaded = true
	w.state = watchdogState{
		Config:  normalizeWatchdogConfig(watchdogConfig{}),
		Status:  "disabled",
		Domains: []probeResult{},
		Events:  []watchdogEvent{},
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
		if !st.Config.Enabled {
			st.Status = "disabled"
		} else if st.Status == "healing" {
			st.Status = "idle"
		}
		w.state = st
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

func cloneWatchdogState(st watchdogState) watchdogState {
	out := st
	out.Domains = make([]probeResult, len(st.Domains))
	copy(out.Domains, st.Domains)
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
	w.mu.Lock()
	w.loadLocked()
	wasEnabled := w.state.Config.Enabled
	w.state.Config = cfg
	if !cfg.Enabled {
		w.state.Status = "disabled"
		w.state.NextCheck = ""
	} else {
		if !wasEnabled || w.state.Status == "disabled" || w.state.Status == "gave_up" {
			w.state.Status = "idle"
			w.state.HealFails = 0
			w.state.FailCount = 0
			w.state.NextCheck = time.Now().Add(5 * time.Second).Format(time.RFC3339)
		}
		w.addEventLocked("check", fmt.Sprintf("Watchdog updated (every %dm, auto-heal=%v)", cfg.IntervalMin, cfg.AutoHeal))
	}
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
		// manual check clears gave_up so user can retry
		w.state.HealFails = 0
	}
	domains, err := parseDomainsInput(cfg.Domains)
	if err != nil {
		w.state.LastReason = err.Error()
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
	if !anySanOK {
		w.mu.Lock()
		w.state.LastCheck = time.Now().Format(time.RFC3339)
		w.state.NextCheck = time.Now().Add(time.Duration(cfg.IntervalMin) * time.Minute).Format(time.RFC3339)
		w.state.LastReason = "Internet / CDNs unreachable, skipped check"
		w.addEventLocked("error", w.state.LastReason)
		w.saveLocked()
		w.mu.Unlock()
		return
	}

	res := probeDomains(ctx, domains, false, "auto")
	var failed []string
	for _, r := range res {
		if !r.OK {
			failed = append(failed, r.Domain)
		}
	}

	now := time.Now()
	shouldHeal := false
	if res == nil {
		res = []probeResult{}
	}
	w.mu.Lock()
	w.state.Domains = res
	w.state.LastCheck = now.Format(time.RFC3339)
	w.state.NextCheck = now.Add(time.Duration(cfg.IntervalMin) * time.Minute).Format(time.RFC3339)
	if len(failed) == 0 {
		wasBad := w.state.Status == "degraded" || w.state.Status == "cooldown" || w.state.Status == "gave_up"
		w.state.Status = "healthy"
		w.state.FailCount = 0
		w.state.HealFails = 0
		w.state.CooldownUntil = ""
		w.state.LastReason = fmt.Sprintf("All %d site(s) healthy", len(domains))
		if wasBad || manual {
			w.addEventLocked("recovered", w.state.LastReason)
		}
		w.saveLocked()
		w.mu.Unlock()
		return
	}

	w.state.FailCount++
	w.state.Status = "degraded"
	w.state.LastReason = fmt.Sprintf("Failed: %s (%d/%d retries)", strings.Join(failed, ", "), w.state.FailCount, cfg.MaxRetries)
	w.addEventLocked("degraded", w.state.LastReason)

	inCooldown := false
	if w.state.CooldownUntil != "" {
		if cu, err := time.Parse(time.RFC3339, w.state.CooldownUntil); err == nil && now.Before(cu) {
			inCooldown = true
		}
	}
	if cfg.AutoHeal && w.state.FailCount >= cfg.MaxRetries {
		if w.state.HealFails >= 3 {
			w.state.Status = "gave_up"
			w.state.LastReason = "Gave up after 3 failed heals; click Check now to retry"
		} else if inCooldown {
			w.state.Status = "cooldown"
			w.state.LastReason = "Waiting for heal cooldown"
		} else {
			w.state.Status = "healing"
			w.state.LastReason = "Searching for a safe replacement strategy…"
			shouldHeal = true
		}
	}
	w.saveLocked()
	w.mu.Unlock()

	if !shouldHeal {
		return
	}

	best, err := qs.FindReplacementStrategy(ctx, domains)
	w.mu.Lock()
	if err != nil {
		w.state.Status = "cooldown"
		w.state.LastReason = "Heal skipped: " + err.Error()
		w.state.CooldownUntil = time.Now().Add(5 * time.Minute).Format(time.RFC3339)
		w.addEventLocked("error", w.state.LastReason)
		w.saveLocked()
		w.mu.Unlock()
		return
	}
	if best == nil {
		w.state.HealFails++
		if w.state.HealFails >= 3 {
			w.state.Status = "gave_up"
		} else {
			w.state.Status = "cooldown"
		}
		w.state.CooldownUntil = time.Now().Add(time.Duration(cfg.CooldownMin) * time.Minute).Format(time.RFC3339)
		w.state.LastReason = "No safe preset passed all watched sites"
		w.addEventLocked("error", w.state.LastReason)
		w.saveLocked()
		w.mu.Unlock()
		return
	}
	w.mu.Unlock()

	// Apply and verify live
	_, applyErr := applyStrategy(best.Strategy)
	time.Sleep(1500 * time.Millisecond)
	verify := probeDomains(ctx, domains, false, "auto")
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
	w.state.Domains = verify
	if allOK {
		w.state.Status = "healthy"
		w.state.FailCount = 0
		w.state.HealFails = 0
		w.state.CooldownUntil = ""
		w.state.LastReason = "Healed using " + best.Name
		w.addEventLocked("heal", w.state.LastReason)
	} else {
		_ = revertStrategy()
		w.state.HealFails++
		if w.state.HealFails >= 3 {
			w.state.Status = "gave_up"
		} else {
			w.state.Status = "cooldown"
		}
		w.state.CooldownUntil = time.Now().Add(time.Duration(cfg.CooldownMin) * time.Minute).Format(time.RFC3339)
		w.state.LastReason = fmt.Sprintf("Candidate %s failed live verification — reverted previous strategy", best.Name)
		w.addEventLocked("reverted", w.state.LastReason)
	}
	w.saveLocked()
	w.mu.Unlock()
}
