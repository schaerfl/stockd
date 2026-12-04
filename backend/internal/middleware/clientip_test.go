package middleware

import (
	"net/http/httptest"
	"testing"

	"github.com/schaerfl/stockd/backend/internal/config"
)

func TestClientIP(t *testing.T) {
	t.Cleanup(func() { p, _ := config.ParseTrustedProxies(""); SetTrustedProxies(p) })

	cases := []struct {
		name    string
		trusted string // TRUSTED_PROXIES
		remote  string
		xff     []string
		realIP  string
		want    string
	}{
		{"direct public client: headers ignored", "", "203.0.113.7:5000", []string{"1.1.1.1"}, "2.2.2.2", "203.0.113.7"},
		{"direct client without headers", "", "203.0.113.7:5000", nil, "", "203.0.113.7"},
		{"LAN client without headers", "", "192.168.1.20:5000", nil, "", "192.168.1.20"},
		{"proxy on loopback, single XFF", "", "127.0.0.1:5000", []string{"198.51.100.4"}, "", "198.51.100.4"},
		{"spoofed entry prepended by client", "", "10.42.0.9:5000", []string{"6.6.6.6, 198.51.100.4"}, "", "198.51.100.4"},
		{"chain of trusted proxies", "", "10.42.0.9:5000", []string{"198.51.100.4, 10.42.0.1, 172.17.0.1"}, "", "198.51.100.4"},
		{"repeated header lines", "", "10.0.0.1:5000", []string{"6.6.6.6", "198.51.100.4"}, "", "198.51.100.4"},
		{"all entries trusted: leftmost", "", "127.0.0.1:5000", []string{"10.1.2.3, 10.9.9.9"}, "", "10.1.2.3"},
		{"garbage entries skipped", "", "127.0.0.1:5000", []string{"x, 198.51.100.4, unknown"}, "", "198.51.100.4"},
		{"only garbage: X-Real-IP", "", "127.0.0.1:5000", []string{" , x"}, "198.51.100.9", "198.51.100.9"},
		{"X-Real-IP from trusted proxy", "", "127.0.0.1:5000", nil, "198.51.100.9", "198.51.100.9"},
		{"XFF with port and mapped IPv6", "", "[::1]:5000", []string{"[::ffff:198.51.100.4]:443"}, "", "198.51.100.4"},
		{"IPv6 client", "", "[fd00::1]:5000", []string{"2001:db8::5"}, "", "2001:db8::5"},
		{"none: proxy headers never trusted", "none", "127.0.0.1:5000", []string{"198.51.100.4"}, "", "127.0.0.1"},
		{"custom list: only that proxy", "203.0.113.0/24", "203.0.113.1:5000", []string{"10.0.0.5"}, "", "10.0.0.5"},
		{"custom list: private no longer trusted", "203.0.113.0/24", "10.0.0.2:5000", []string{"198.51.100.4"}, "", "10.0.0.2"},
		{"unparsable remote addr counts as loopback", "", "@", []string{"198.51.100.4"}, "", "198.51.100.4"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p, bad := config.ParseTrustedProxies(tc.trusted)
			if len(bad) > 0 {
				t.Fatalf("invalid test list %v", bad)
			}
			SetTrustedProxies(p)
			r := httptest.NewRequest("GET", "/", nil)
			r.RemoteAddr = tc.remote
			for _, v := range tc.xff {
				r.Header.Add("X-Forwarded-For", v)
			}
			if tc.realIP != "" {
				r.Header.Set("X-Real-IP", tc.realIP)
			}
			if got := ClientIP(r); got != tc.want {
				t.Fatalf("ClientIP = %q, want %q", got, tc.want)
			}
		})
	}
}

func TestParseTrustedProxies(t *testing.T) {
	p, bad := config.ParseTrustedProxies(" 10.0.0.1, 192.168.0.0/16  fd00::/8,bogus ")
	if len(p) != 3 || len(bad) != 1 || bad[0] != "bogus" {
		t.Fatalf("got %v, invalid %v", p, bad)
	}
	if p[0].String() != "10.0.0.1/32" {
		t.Fatalf("single IP became %v", p[0])
	}
	if p, _ := config.ParseTrustedProxies("NONE"); len(p) != 0 {
		t.Fatalf("none should trust nothing, got %v", p)
	}
	if p, _ := config.ParseTrustedProxies(""); len(p) != len(config.DefaultTrustedProxies) {
		t.Fatalf("default list has %d entries", len(p))
	}
}
