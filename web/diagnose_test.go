package main

import (
	"reflect"
	"testing"
)

func TestNormalizeDomainInput(t *testing.T) {
	cases := []struct {
		in   string
		want string
		err  bool
	}{
		{"https://www.google.com/?gws_rd=cr&ei=-MuXV5D0GenX6QTksJWoBQ", "www.google.com", false},
		{"HTTP://Example.COM:8443/path#frag", "example.com", false},
		{"//cdn.example.org/video.mp4", "cdn.example.org", false},
		{"*.example.com", "example.com", false},
		{"https://*.example.com/path", "example.com", false},
		{"user:pass@sub.example.com:443/test", "sub.example.com", false},
		{"example.com.", "example.com", false},
		{"https://example.com,", "example.com", false},
		{"  pornhub.com  ", "pornhub.com", false},
		{"", "", true},
		{"not a domain", "", true},
		{"localhost", "", true},
		{"http://bad/path", "", true},
	}
	for _, tc := range cases {
		got, err := normalizeDomainInput(tc.in)
		if tc.err {
			if err == nil {
				t.Errorf("normalizeDomainInput(%q) = %q, want error", tc.in, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("normalizeDomainInput(%q) unexpected error: %v", tc.in, err)
			continue
		}
		if got != tc.want {
			t.Errorf("normalizeDomainInput(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestParseDomainList(t *testing.T) {
	raw := "https://www.google.com/?gws_rd=cr&ei=-MuXV5D0GenX6QTksJWoBQ, HTTP://Example.COM:8443/path#frag\n//cdn.example.org/video.mp4; www.google.com"
	got, err := parseDomainList(raw, 10)
	if err != nil {
		t.Fatalf("parseDomainList unexpected error: %v", err)
	}
	want := []string{"www.google.com", "example.com", "cdn.example.org"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("parseDomainList = %v, want %v", got, want)
	}

	if _, err := parseDomainList("a.com b.com c.com", 2); err == nil {
		t.Errorf("expected max-count error")
	}
	if _, err := parseDomainList("   , ; ", 10); err == nil {
		t.Errorf("expected empty error")
	}
	if _, err := parseDomainList("good.com invalid", 10); err == nil {
		t.Errorf("expected invalid domain error")
	}
}

func TestNormalizeHostlistLine(t *testing.T) {
	cases := []struct {
		in   string
		want string
	}{
		{"# comment https://example.com", "# comment https://example.com"},
		{"  https://www.google.com/?q=1  ", "www.google.com"},
		{"example.com/path", "example.com"},
		{"*.example.com", "example.com"},
		{"^example.com", "^example.com"},
		{"!sub.example.com", "!sub.example.com"},
		{"bare.example.org", "bare.example.org"},
		{"   ", ""},
		{"not-a-valid-url/foo", "not-a-valid-url/foo"},
	}
	for _, tc := range cases {
		if got := normalizeHostlistLine(tc.in); got != tc.want {
			t.Errorf("normalizeHostlistLine(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}
