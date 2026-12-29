package main

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// web.json in the addon dir: login + listen settings
type webConf struct {
	User string `json:"user"`
	Salt string `json:"salt"`
	Hash string `json:"hash"`
	Port int    `json:"port"`
	Bind string `json:"bind,omitempty"` // empty = router LAN IP
}

const pbkdfIter = 60000

func webConfPath() string { return filepath.Join(addonDir, "web.json") }

func loadWebConf() (webConf, error) {
	wc := webConf{Port: 8088}
	b, err := os.ReadFile(webConfPath())
	if err != nil {
		return wc, err
	}
	if err := json.Unmarshal(b, &wc); err != nil {
		return wc, err
	}
	if wc.Port == 0 {
		wc.Port = 8088
	}
	return wc, nil
}

func saveWebConf(wc webConf) error {
	b, _ := json.MarshalIndent(wc, "", "  ")
	tmp := webConfPath() + ".tmp"
	if err := os.WriteFile(tmp, b, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, webConfPath())
}

func hashPw(pw, salt string) string {
	k, _ := pbkdf2.Key(sha256.New, pw, []byte(salt), pbkdfIter, 32)
	return hex.EncodeToString(k)
}

func (wc *webConf) setPassword(pw string) {
	s := make([]byte, 16)
	_, _ = rand.Read(s)
	wc.Salt = hex.EncodeToString(s)
	wc.Hash = hashPw(pw, wc.Salt)
}

func (wc webConf) check(user, pw string) bool {
	if wc.Hash == "" {
		return false
	}
	u := subtle.ConstantTimeCompare([]byte(user), []byte(wc.User))
	h := subtle.ConstantTimeCompare([]byte(hashPw(pw, wc.Salt)), []byte(wc.Hash))
	return u&h == 1
}

var userRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,32}$`)

func validUser(u string) bool { return userRe.MatchString(u) }

func listenHost(wc webConf) string {
	if wc.Bind != "" {
		return wc.Bind
	}
	if out, err := exec.Command("nvram", "get", "lan_ipaddr").Output(); err == nil {
		if ip := strings.TrimSpace(string(out)); net.ParseIP(ip) != nil {
			return ip
		}
	}
	return "0.0.0.0"
}

// ---- sessions ----

const sessionCookie = "z2sid"
const sessionTTL = 7 * 24 * time.Hour

type sessionStore struct {
	mu       sync.Mutex
	sessions map[string]time.Time
	fails    map[string]failInfo
}

type failInfo struct {
	n     int
	until time.Time
}

func newSessionStore() *sessionStore {
	return &sessionStore{sessions: map[string]time.Time{}, fails: map[string]failInfo{}}
}

func (s *sessionStore) create() string {
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	t := hex.EncodeToString(b)
	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now()
	for k, exp := range s.sessions {
		if now.After(exp) {
			delete(s.sessions, k)
		}
	}
	s.sessions[t] = now.Add(sessionTTL)
	return t
}

func (s *sessionStore) valid(t string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	exp, ok := s.sessions[t]
	return ok && time.Now().Before(exp)
}

func (s *sessionStore) drop(t string) {
	s.mu.Lock()
	delete(s.sessions, t)
	s.mu.Unlock()
}

func (s *sessionStore) dropAll() {
	s.mu.Lock()
	s.sessions = map[string]time.Time{}
	s.mu.Unlock()
}

// login throttling per client IP: after 5 failures, wait 30s
func (s *sessionStore) blocked(ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.fails[ip]
	return time.Now().Before(f.until)
}

func (s *sessionStore) fail(ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	f := s.fails[ip]
	f.n++
	if f.n >= 5 {
		f.until = time.Now().Add(30 * time.Second)
		f.n = 0
	}
	s.fails[ip] = f
}

func (s *sessionStore) ok(ip string) {
	s.mu.Lock()
	delete(s.fails, ip)
	s.mu.Unlock()
}

func clientIP(r *http.Request) string {
	h, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return h
}
