package main

import (
	"bytes"
	"compress/gzip"
	"context"
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed all:ui/dist
var uiFS embed.FS

type server struct {
	sess *sessionStore
	qs   *quickScanMgr
	det  *detectorMgr
	wd   *watchdogMgr
}

func serve() error {
	os.Setenv("PATH", "/sbin:/bin:/usr/sbin:/usr/bin:/opt/sbin:/opt/bin:"+os.Getenv("PATH"))
	cleanupTestFirewall()
	wc, err := loadWebConf()
	if err != nil {
		return fmt.Errorf("no login configured (%s): run 'zapret-reloaded-web passwd admin'", webConfPath())
	}
	s := &server{
		sess: newSessionStore(),
		qs:   newQuickScanMgr(),
		det:  newDetectorMgr(),
		wd:   newWatchdogMgr(),
	}
	loopCtx, loopCancel := context.WithCancel(context.Background())
	defer loopCancel()
	s.wd.StartLoop(loopCtx, s.qs)
	mux := http.NewServeMux()

	mux.HandleFunc("POST /api/login", s.login)
	mux.HandleFunc("POST /api/logout", s.logout)
	mux.HandleFunc("GET /api/me", s.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, map[string]any{"user": currentUser()}) }))

	mux.HandleFunc("GET /api/status", s.auth(s.status))
	mux.HandleFunc("POST /api/service/{action}", s.auth(s.service))
	mux.HandleFunc("GET /api/settings", s.auth(s.getSettings))
	mux.HandleFunc("PUT /api/settings", s.auth(s.putSettings))
	mux.HandleFunc("GET /api/hostlist", s.auth(s.getHostlist))
	mux.HandleFunc("PUT /api/hostlist", s.auth(s.putHostlist))
	mux.HandleFunc("GET /api/stubborn", s.auth(s.getStubborn))
	mux.HandleFunc("PUT /api/stubborn", s.auth(s.putStubborn))
	mux.HandleFunc("GET /api/autohostlist", s.auth(s.getAutoHostlist))
	mux.HandleFunc("PUT /api/autohostlist", s.auth(s.putAutoHostlist))

	mux.HandleFunc("GET /api/presets", s.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, strategyPresets) }))
	mux.HandleFunc("GET /api/quickscan", s.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.qs.State()) }))
	mux.HandleFunc("POST /api/quickscan", s.auth(s.postQuickScan))
	mux.HandleFunc("DELETE /api/quickscan", s.auth(s.deleteQuickScan))
	mux.HandleFunc("GET /api/quickscan/winners", s.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, loadWinners()) }))
	mux.HandleFunc("DELETE /api/quickscan/winners", s.auth(func(w http.ResponseWriter, r *http.Request) {
		_ = clearWinners()
		writeJSON(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("POST /api/strategy/try", s.auth(s.tryStrategy))

	mux.HandleFunc("GET /api/detector", s.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.det.State()) }))
	mux.HandleFunc("POST /api/detector", s.auth(s.postDetector))
	mux.HandleFunc("DELETE /api/detector", s.auth(s.deleteDetector))

	mux.HandleFunc("GET /api/watchdog", s.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.wd.State()) }))
	mux.HandleFunc("PUT /api/watchdog", s.auth(s.putWatchdog))
	mux.HandleFunc("POST /api/watchdog/check", s.auth(func(w http.ResponseWriter, r *http.Request) {
		s.wd.Trigger()
		writeJSON(w, map[string]bool{"ok": true})
	}))
	mux.HandleFunc("DELETE /api/watchdog/history", s.auth(func(w http.ResponseWriter, r *http.Request) {
		s.wd.ClearHistory()
		writeJSON(w, map[string]bool{"ok": true})
	}))

	mux.HandleFunc("GET /api/traffic", s.auth(s.getTrafficAPI))
	mux.HandleFunc("POST /api/traffic/list", s.auth(s.postTrafficList))
	mux.HandleFunc("POST /api/traffic/check", s.auth(s.postTrafficCheck))

	mux.HandleFunc("GET /api/scan", s.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, getScan()) }))
	mux.HandleFunc("POST /api/scan", s.auth(s.postScan))
	mux.HandleFunc("DELETE /api/scan", s.auth(s.deleteScan))
	mux.HandleFunc("DELETE /api/scan/results", s.auth(s.clearScanResults))
	mux.HandleFunc("GET /api/scan/benchmark", s.auth(func(w http.ResponseWriter, r *http.Request) { writeJSON(w, s.qs.BenchState()) }))
	mux.HandleFunc("POST /api/scan/benchmark", s.auth(s.postDeepBench))
	mux.HandleFunc("DELETE /api/scan/benchmark", s.auth(s.deleteDeepBench))
	mux.HandleFunc("POST /api/strategy/apply", s.auth(s.applyStrategy))
	mux.HandleFunc("POST /api/strategy/revert", s.auth(s.revertStrategy))
	mux.HandleFunc("POST /api/strategy/test", s.auth(s.testStrategy))

	mux.HandleFunc("POST /api/check", s.auth(s.check))
	mux.HandleFunc("POST /api/diagnose", s.auth(s.postDiagnose))
	mux.HandleFunc("GET /api/logs", s.auth(s.logs))
	mux.HandleFunc("DELETE /api/logs", s.auth(s.clearLogs))
	mux.HandleFunc("GET /api/update", s.auth(s.getUpdate))
	mux.HandleFunc("POST /api/update", s.auth(s.postUpdate))
	mux.HandleFunc("POST /api/password", s.auth(s.password))

	sub, _ := fs.Sub(uiFS, "ui/dist")
	files := http.FileServerFS(sub)
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			http.NotFound(w, r)
			return
		}
		// redirect unknown paths to / (navigation uses hash fragments)
		if r.URL.Path != "/" {
			if fi, err := fs.Stat(sub, strings.TrimPrefix(r.URL.Path, "/")); err != nil || fi.IsDir() {
				http.Redirect(w, r, "/", http.StatusFound)
				return
			}
		}
		switch {
		case r.URL.Path == "/" || r.URL.Path == "/manifest.webmanifest":
			w.Header().Set("Cache-Control", "no-cache")
		case strings.HasPrefix(r.URL.Path, "/assets/"):
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		default:
			w.Header().Set("Cache-Control", "public, max-age=86400")
		}
		switch {
		case strings.HasSuffix(r.URL.Path, ".svg"):
			w.Header().Set("Content-Type", "image/svg+xml")
		case strings.HasSuffix(r.URL.Path, ".png"):
			w.Header().Set("Content-Type", "image/png")
		case strings.HasSuffix(r.URL.Path, ".webmanifest"):
			w.Header().Set("Content-Type", "application/manifest+json")
		}
		if r.URL.Path != "/" && serveGzipped(w, r, sub) {
			return
		}
		files.ServeHTTP(w, r)
	})

	addr := net.JoinHostPort(listenHost(wc), strconv.Itoa(wc.Port))
	srv := &http.Server{
		Addr:              addr,
		Handler:           securityHeaders(mux),
		ReadHeaderTimeout: 10 * time.Second,
		WriteTimeout:      150 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
	go func() {
		ch := make(chan os.Signal, 1)
		signal.Notify(ch, syscall.SIGTERM, syscall.SIGINT)
		<-ch
		loopCancel()
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = srv.Shutdown(ctx)
	}()
	appendServiceLog("web", "dashboard started (%s on http://%s)", version, addr)
	log.Printf("zapret-reloaded-web %s listening on http://%s", version, addr)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		return err
	}
	return nil
}

func currentUser() string {
	wc, _ := loadWebConf()
	return wc.User
}

// gzip cache for js/css assets (compressed once, kept in memory)
var (
	gzMu    sync.Mutex
	gzCache = map[string][]byte{}
)

func serveGzipped(w http.ResponseWriter, r *http.Request, sub fs.FS) bool {
	name := strings.TrimPrefix(r.URL.Path, "/")
	ctype := ""
	switch {
	case strings.HasSuffix(name, ".js"):
		ctype = "text/javascript; charset=utf-8"
	case strings.HasSuffix(name, ".css"):
		ctype = "text/css; charset=utf-8"
	default:
		return false
	}
	if !strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
		return false
	}
	gzMu.Lock()
	data, ok := gzCache[name]
	if !ok {
		raw, err := fs.ReadFile(sub, name)
		if err != nil {
			gzMu.Unlock()
			return false
		}
		var buf bytes.Buffer
		zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		_, _ = zw.Write(raw)
		_ = zw.Close()
		data = buf.Bytes()
		gzCache[name] = data
	}
	gzMu.Unlock()
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Encoding", "gzip")
	w.Header().Set("Vary", "Accept-Encoding")
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	_, _ = w.Write(data)
	return true
}

func securityHeaders(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		h.ServeHTTP(w, r)
	})
}

// auth requires a session; state-changing requests also need the X-ZR header,
// which cross-site pages cannot send (CSRF protection on top of SameSite=Strict)
func (s *server) auth(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(sessionCookie)
		if err != nil || !s.sess.valid(c.Value) {
			writeErr(w, http.StatusUnauthorized, "login required")
			return
		}
		if r.Method != http.MethodGet && r.Header.Get("X-ZR") != "1" {
			writeErr(w, http.StatusForbidden, "missing X-ZR header")
			return
		}
		h(w, r)
	}
}

func writeJSON(w http.ResponseWriter, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": msg})
}

func readBody(r *http.Request, v any) error {
	return json.NewDecoder(io.LimitReader(r.Body, 1<<20)).Decode(v)
}

// ---- handlers ----

func (s *server) login(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if s.sess.blocked(ip) {
		appendServiceLog("auth", "login rate-limited from %s", ip)
		writeErr(w, http.StatusTooManyRequests, "too many attempts, wait 30 seconds")
		return
	}
	if r.Header.Get("X-ZR") != "1" {
		writeErr(w, http.StatusForbidden, "missing X-ZR header")
		return
	}
	var req struct{ User, Password string }
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	wc, err := loadWebConf()
	if err != nil || !wc.check(req.User, req.Password) {
		s.sess.fail(ip)
		appendServiceLog("auth", "login failed from %s", ip)
		time.Sleep(500 * time.Millisecond)
		writeErr(w, http.StatusUnauthorized, "wrong username or password")
		return
	}
	s.sess.ok(ip)
	http.SetCookie(w, &http.Cookie{Name: sessionCookie, Value: s.sess.create(), Path: "/", HttpOnly: true,
		SameSite: http.SameSiteStrictMode, MaxAge: int(sessionTTL.Seconds())})
	writeJSON(w, map[string]any{"user": wc.User})
}

func (s *server) logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(sessionCookie); err == nil {
		s.sess.drop(c.Value)
	}
	http.SetCookie(w, &http.Cookie{
		Name:     sessionCookie,
		Value:    "",
		Path:     "/",
		HttpOnly: true,
		SameSite: http.SameSiteStrictMode,
		MaxAge:   -1,
	})
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) password(w http.ResponseWriter, r *http.Request) {
	var req struct{ Current, New string }
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	wc, err := loadWebConf()
	if err != nil || !wc.check(wc.User, req.Current) {
		writeErr(w, http.StatusForbidden, "current password is wrong")
		return
	}
	if len(req.New) < 6 {
		writeErr(w, http.StatusBadRequest, "new password must be at least 6 characters")
		return
	}
	wc.setPassword(req.New)
	if err := saveWebConf(wc); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	s.sess.dropAll()
	appendServiceLog("auth", "dashboard password changed")
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) status(w http.ResponseWriter, r *http.Request) {
	st, err := getStatus()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, st)
}

func (s *server) service(w http.ResponseWriter, r *http.Request) {
	out, err := serviceAction(r.PathValue("action"))
	if err != nil && out == "" {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, map[string]any{"ok": err == nil, "output": out})
}

var editableKeys = []string{"PORTS_TCP", "BLOCK_QUIC", "AUTO_HOSTLIST", "PKT_OUT", "PKT_IN", "WAN_IF", "SCOPE_IP", "STRATEGY"}

func (s *server) getSettings(w http.ResponseWriter, r *http.Request) {
	c, err := readConfig()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	res := map[string]string{}
	for _, k := range editableKeys {
		res[k] = c[k]
	}
	writeJSON(w, res)
}

func (s *server) putSettings(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Values  map[string]string `json:"values"`
		Restart bool              `json:"restart"`
	}
	if readBody(r, &req) != nil || len(req.Values) == 0 {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	if err := validateSettings(req.Values); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	configMu.Lock()
	_ = backupConfig()
	err := setConfig(req.Values)
	if err != nil {
		_ = restoreConfig()
	}
	configMu.Unlock()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	var parts []string
	for _, k := range editableKeys {
		if v, ok := req.Values[k]; ok {
			if k == "STRATEGY" {
				parts = append(parts, "STRATEGY=(updated)")
			} else {
				parts = append(parts, fmt.Sprintf("%s=%s", k, v))
			}
		}
	}
	if len(parts) > 0 {
		appendServiceLog("settings", "updated %s", strings.Join(parts, ", "))
	}
	out := ""
	if req.Restart {
		out, _ = serviceAction("restart")
	}
	writeJSON(w, map[string]any{"ok": true, "output": out})
}

func hostlistPath() (string, error) {
	c, err := readConfig()
	if err != nil {
		return "", err
	}
	pth := c["HOSTLIST_EXCLUDE"]
	if pth == "" {
		pth = p("hosts-exclude.txt")
	}
	return pth, nil
}

func (s *server) getHostlist(w http.ResponseWriter, r *http.Request) {
	pth, err := hostlistPath()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	b, _ := os.ReadFile(pth)
	writeJSON(w, map[string]string{"path": pth, "content": string(b)})
}

func (s *server) putHostlist(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Content string `json:"content"`
		Restart bool   `json:"restart"`
	}
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	pth, err := hostlistPath()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	var clean []string
	for _, l := range strings.Split(strings.ReplaceAll(req.Content, "\r", ""), "\n") {
		if l = normalizeHostlistLine(l); l != "" {
			clean = append(clean, l)
		}
	}
	data := strings.Join(clean, "\n")
	if data != "" {
		data += "\n"
	}
	if b, err := os.ReadFile(pth); err == nil {
		_ = os.WriteFile(pth+".prev", b, 0644)
	}
	if err := os.WriteFile(pth, []byte(data), 0644); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	appendServiceLog("hostlist", "excluded sites saved (%d entries)", len(clean))
	out := ""
	if req.Restart {
		out, _ = serviceAction("restart")
	}
	writeJSON(w, map[string]any{"ok": true, "lines": len(clean), "output": out})
}

func stubbornHostlistPath() (string, error) {
	c, err := readConfig()
	if err != nil {
		return "", err
	}
	pth := c["HOSTLIST_STUBBORN"]
	if pth == "" {
		pth = p("hosts-stubborn.txt")
	}
	return pth, nil
}

func (s *server) getStubborn(w http.ResponseWriter, r *http.Request) {
	c, err := readConfig()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	pth := c["HOSTLIST_STUBBORN"]
	if pth == "" {
		pth = p("hosts-stubborn.txt")
	}
	strat := c["STUBBORN_STRATEGY"]
	if strat == "" {
		strat = defaultStubbornStrategy
	}
	b, _ := os.ReadFile(pth)
	writeJSON(w, map[string]string{
		"path":            pth,
		"content":         string(b),
		"strategy":        strat,
		"defaultStrategy": defaultStubbornStrategy,
	})
}

func (s *server) putStubborn(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Content  *string `json:"content"`
		Strategy string  `json:"strategy"`
		Restart  bool    `json:"restart"`
	}
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	strat := strings.TrimSpace(req.Strategy)
	if req.Content == nil && strat == "" {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	if strat != "" {
		vals := map[string]string{"STUBBORN_STRATEGY": strat}
		if err := validateSettings(vals); err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		configMu.Lock()
		_ = backupConfig()
		err := setConfig(vals)
		if err != nil {
			_ = restoreConfig()
		}
		configMu.Unlock()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	count := 0
	if req.Content != nil {
		pth, err := stubbornHostlistPath()
		if err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		var clean []string
		for _, l := range strings.Split(strings.ReplaceAll(*req.Content, "\r", ""), "\n") {
			if l = normalizeHostlistLine(l); l != "" {
				clean = append(clean, l)
				if !strings.HasPrefix(l, "#") {
					count++
				}
			}
		}
		data := strings.Join(clean, "\n")
		if data != "" {
			data += "\n"
		}
		if b, err := os.ReadFile(pth); err == nil {
			_ = os.WriteFile(pth+".prev", b, 0644)
		}
		if err := os.WriteFile(pth, []byte(data), 0644); err != nil {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
		appendServiceLog("stubborn", "stubborn sites saved (%d entries)", count)
	} else {
		stratName := "custom strategy"
		for _, pr := range strategyPresets {
			if pr.Strategy == strat {
				stratName = pr.Name
				break
			}
		}
		appendServiceLog("stubborn", "stubborn strategy updated (%s)", stratName)
	}
	out := ""
	if req.Restart {
		out, _ = serviceAction("restart")
	}
	writeJSON(w, map[string]any{"ok": true, "lines": count, "output": out})
}

func autoHostlistPath() (string, error) {
	c, err := readConfig()
	if err != nil {
		return "", err
	}
	pth := c["HOSTLIST_AUTO"]
	if pth == "" {
		pth = p("hosts-auto.txt")
	}
	return pth, nil
}

func (s *server) getAutoHostlist(w http.ResponseWriter, r *http.Request) {
	c, err := readConfig()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	pth := c["HOSTLIST_AUTO"]
	if pth == "" {
		pth = p("hosts-auto.txt")
	}
	b, _ := os.ReadFile(pth)
	count := 0
	for _, l := range strings.Split(strings.ReplaceAll(string(b), "\r", ""), "\n") {
		l = strings.TrimSpace(l)
		if l != "" && !strings.HasPrefix(l, "#") {
			count++
		}
	}
	writeJSON(w, map[string]any{
		"path":    pth,
		"enabled": c["AUTO_HOSTLIST"] == "1",
		"content": string(b),
		"count":   count,
	})
}

func (s *server) putAutoHostlist(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Content string `json:"content"`
		Restart bool   `json:"restart"`
	}
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	pth, err := autoHostlistPath()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	seen := map[string]bool{}
	var clean []string
	count := 0
	for _, l := range strings.Split(strings.ReplaceAll(req.Content, "\r", ""), "\n") {
		l = normalizeHostlistLine(l)
		if l == "" {
			continue
		}
		key := strings.ToLower(l)
		if !strings.HasPrefix(l, "#") {
			if seen[key] {
				continue
			}
			seen[key] = true
			count++
		}
		clean = append(clean, l)
	}
	data := strings.Join(clean, "\n")
	if data != "" {
		data += "\n"
	}
	if err := os.WriteFile(pth, []byte(data), 0666); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	_ = os.Chmod(pth, 0666)
	if count == 0 {
		appendServiceLog("autohostlist", "learned list cleared")
	} else {
		appendServiceLog("autohostlist", "learned list saved (%d entries)", count)
	}
	out := ""
	if req.Restart {
		out, _ = serviceAction("restart")
	}
	writeJSON(w, map[string]any{"ok": true, "lines": count, "output": out})
}

func (s *server) postQuickScan(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Domains     string `json:"domains"`
		Confirm     int    `json:"confirm"`
		StopOnFirst bool   `json:"stopOnFirst"`
		TLSMode     string `json:"tlsMode"`
		UseWinners  *bool  `json:"useWinners"`
	}
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	st, err := s.qs.Start(req.Domains, quickScanOpts{
		Confirm:     req.Confirm,
		StopOnFirst: req.StopOnFirst,
		TLSMode:     req.TLSMode,
		UseWinners:  req.UseWinners,
	})
	if err != nil {
		code := http.StatusBadRequest
		if strings.Contains(err.Error(), "already running") {
			code = http.StatusConflict
		}
		writeErr(w, code, err.Error())
		return
	}
	writeJSON(w, st)
}

func (s *server) postDetector(w http.ResponseWriter, r *http.Request) {
	var req detectorReq
	_ = readBody(r, &req)
	st, err := s.det.Start(s.qs, req)
	if err != nil {
		code := http.StatusBadRequest
		if strings.Contains(err.Error(), "already running") {
			code = http.StatusConflict
		}
		writeErr(w, code, err.Error())
		return
	}
	writeJSON(w, st)
}

func (s *server) deleteDetector(w http.ResponseWriter, r *http.Request) {
	if err := s.det.Cancel(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) putWatchdog(w http.ResponseWriter, r *http.Request) {
	var cfg watchdogConfig
	if readBody(r, &cfg) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	st, err := s.wd.UpdateConfig(cfg)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, st)
}

func (s *server) getTrafficAPI(w http.ResponseWriter, r *http.Request) {
	webOnly := r.URL.Query().Get("all") != "1"
	resp, err := getTraffic(webOnly)
	if err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, resp)
}

func (s *server) postTrafficList(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Domain string `json:"domain"`
		List   string `json:"list"`
	}
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	added, err := addDomainToList(req.Domain, req.List)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	if added {
		appendServiceLog("traffic", "added %s to %s list", req.Domain, req.List)
	}
	writeJSON(w, map[string]any{"ok": true, "added": added, "list": req.List})
}

func (s *server) postTrafficCheck(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Domain string `json:"domain"`
	}
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	res, err := s.det.CheckOne(r.Context(), s.qs, req.Domain)
	if err != nil {
		code := http.StatusBadRequest
		if strings.Contains(err.Error(), "already running") {
			code = http.StatusConflict
		}
		writeErr(w, code, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *server) deleteQuickScan(w http.ResponseWriter, r *http.Request) {
	if err := s.qs.Cancel(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) tryStrategy(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Strategy string `json:"strategy"`
		Domains  string `json:"domains"`
	}
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	if strings.TrimSpace(req.Domains) == "" {
		req.Domains = scanDomains()
	}
	res, err := s.qs.Try(r.Context(), req.Strategy, req.Domains)
	if err != nil {
		code := http.StatusBadRequest
		if strings.Contains(err.Error(), "already running") {
			code = http.StatusConflict
		}
		writeErr(w, code, err.Error())
		return
	}
	writeJSON(w, res)
}

func (s *server) postScan(w http.ResponseWriter, r *http.Request) {
	var req struct{ Domains string }
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	if err := startScan(req.Domains); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	_ = s.qs.ClearBench()
	writeJSON(w, getScan())
}

func (s *server) postDeepBench(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Domains string `json:"domains"`
	}
	_ = readBody(r, &req)
	if strings.TrimSpace(req.Domains) == "" {
		req.Domains = scanDomains()
	}
	st, err := s.qs.StartBench(req.Domains)
	if err != nil {
		code := http.StatusBadRequest
		if strings.Contains(err.Error(), "already running") {
			code = http.StatusConflict
		}
		writeErr(w, code, err.Error())
		return
	}
	writeJSON(w, st)
}

func (s *server) deleteDeepBench(w http.ResponseWriter, r *http.Request) {
	if err := s.qs.CancelBench(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) deleteScan(w http.ResponseWriter, r *http.Request) {
	if err := cancelScan(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) clearScanResults(w http.ResponseWriter, r *http.Request) {
	if _, ok := runningPid(bcPidFile()); ok {
		writeErr(w, http.StatusConflict, "a deep scan is currently running")
		return
	}
	if err := s.qs.ClearBench(); err != nil {
		writeErr(w, http.StatusConflict, err.Error())
		return
	}
	if err := clearScanResults(); err != nil {
		writeErr(w, http.StatusInternalServerError, err.Error())
		return
	}
	appendServiceLog("scan", "cleared deep scan results")
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) applyStrategy(w http.ResponseWriter, r *http.Request) {
	var req struct{ Strategy string }
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	if _, ok := runningPid(bcPidFile()); ok {
		writeErr(w, http.StatusConflict, "a scan is running, wait for it to finish")
		return
	}
	res, err := applyStrategy(strings.TrimSpace(req.Strategy))
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	stratName := "custom strategy"
	for _, pr := range strategyPresets {
		if pr.Strategy == strings.TrimSpace(req.Strategy) {
			stratName = pr.Name
			break
		}
	}
	okCnt := 0
	for _, r := range res {
		if r.OK {
			okCnt++
		}
	}
	appendServiceLog("strategy", "applied %s (%d/%d test sites ok)", stratName, okCnt, len(res))
	writeJSON(w, map[string]any{"ok": true, "results": res})
}

func (s *server) revertStrategy(w http.ResponseWriter, r *http.Request) {
	if err := revertStrategy(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	appendServiceLog("strategy", "reverted to previous strategy")
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) testStrategy(w http.ResponseWriter, r *http.Request) {
	var req struct{ Domains string }
	_ = readBody(r, &req)
	var d []string
	if strings.TrimSpace(req.Domains) != "" {
		var err error
		d, err = parseDomainList(req.Domains, 10)
		if err != nil {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
	} else {
		d = strings.Fields(scanDomains())
		if len(d) > 10 {
			d = d[:10]
		}
	}
	writeJSON(w, map[string]any{"results": testSites(d)})
}

func (s *server) check(w http.ResponseWriter, r *http.Request) {
	var req struct{ Domain string }
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "enter a valid domain, e.g. example.com")
		return
	}
	dom, err := normalizeDomainInput(req.Domain)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	out, runErr := run(120*time.Second, "sh", p("site-check.sh"), dom)
	writeJSON(w, map[string]any{"ok": runErr == nil, "output": out})
}

func (s *server) postDiagnose(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Domain string `json:"domain"`
	}
	if readBody(r, &req) != nil {
		writeErr(w, http.StatusBadRequest, "bad request")
		return
	}
	res, err := diagnoseSite(r.Context(), req.Domain)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, res)
}

const serviceLogFile = "/tmp/zapret-reloaded.log"

var serviceLogMu sync.Mutex

func appendServiceLog(tag, format string, args ...any) {
	msg := fmt.Sprintf(format, args...)
	line := fmt.Sprintf("%s [%s] %s\n", time.Now().Format("2006-01-02 15:04:05"), tag, msg)
	serviceLogMu.Lock()
	defer serviceLogMu.Unlock()
	f, err := os.OpenFile(serviceLogFile, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0644)
	if err != nil {
		return
	}
	_, _ = f.WriteString(line)
	_ = f.Close()
	if fi, err := os.Stat(serviceLogFile); err == nil && fi.Size() > 65536 {
		lines := tailLines(serviceLogFile, 300)
		tmp := serviceLogFile + ".tmp"
		if os.WriteFile(tmp, []byte(strings.Join(lines, "\n")+"\n"), 0644) == nil {
			_ = os.Rename(tmp, serviceLogFile)
		}
	}
}

func (s *server) logs(w http.ResponseWriter, r *http.Request) {
	var lines []string
	switch r.URL.Query().Get("src") {
	case "scan":
		lines = tailLines(bcLog(), 300)
	case "update":
		lines = tailLines(updateLogFile(), 300)
	default:
		lines = tailLines(serviceLogFile, 300)
	}
	if lines == nil {
		lines = []string{}
	}
	writeJSON(w, map[string]any{"lines": lines})
}

func (s *server) clearLogs(w http.ResponseWriter, r *http.Request) {
	switch r.URL.Query().Get("src") {
	case "scan":
		if err := os.Truncate(bcLog(), 0); err != nil && !os.IsNotExist(err) {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	case "update":
		if err := os.Truncate(updateLogFile(), 0); err != nil && !os.IsNotExist(err) {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	default:
		serviceLogMu.Lock()
		err := os.Truncate(serviceLogFile, 0)
		serviceLogMu.Unlock()
		if err != nil && !os.IsNotExist(err) {
			writeErr(w, http.StatusInternalServerError, err.Error())
			return
		}
	}
	writeJSON(w, map[string]bool{"ok": true})
}

func (s *server) getUpdate(w http.ResponseWriter, r *http.Request) {
	st := map[string]any{"installed": "", "running": false}
	if b, err := os.ReadFile(p("version")); err == nil {
		st["installed"] = strings.TrimSpace(string(b))
	}
	_, st["running"] = runningPid(updatePidFile())
	st["log"] = tailLines(updateLogFile(), 40)
	if r.URL.Query().Get("check") == "1" {
		latest, err := latestRelease()
		st["latest"] = latest
		if err != nil {
			st["error"] = err.Error()
		}
	}
	writeJSON(w, st)
}

func (s *server) postUpdate(w http.ResponseWriter, r *http.Request) {
	if err := startUpdate(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, map[string]bool{"ok": true})
}
