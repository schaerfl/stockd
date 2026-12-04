package middleware

import (
	"net"
	"net/http"
	"net/netip"
	"strings"
	"sync/atomic"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// trustedProxies holds the TRUSTED_PROXIES prefixes. Until SetTrustedProxies
// runs (tests, subcommands) the default list applies.
var trustedProxies atomic.Pointer[[]netip.Prefix]

func init() {
	def, _ := config.ParseTrustedProxies("")
	trustedProxies.Store(&def)
}

// SetTrustedProxies installs the configured trusted proxies. Call it once at
// startup, before serving.
func SetTrustedProxies(prefixes []netip.Prefix) {
	p := append([]netip.Prefix(nil), prefixes...)
	trustedProxies.Store(&p)
}

func isTrustedProxy(a netip.Addr) bool {
	for _, p := range *trustedProxies.Load() {
		if p.Contains(a) {
			return true
		}
	}
	return false
}

// parseIP accepts "1.2.3.4", "1.2.3.4:80", "::1", "[::1]:80"; IPv4-mapped
// IPv6 addresses are unmapped and zones dropped.
func parseIP(s string) (netip.Addr, bool) {
	s = strings.Trim(s, config.JSWhitespace)
	if a, err := netip.ParseAddr(s); err == nil {
		return a.Unmap().WithZone(""), true
	}
	if ap, err := netip.ParseAddrPort(s); err == nil {
		return ap.Addr().Unmap().WithZone(""), true
	}
	return netip.Addr{}, false
}

// ClientIP returns the address rate limits, lockouts, the WebSocket cap and
// the session/login logs are keyed on.
//
//   - A direct client (its connection does not come from a trusted proxy,
//     see TRUSTED_PROXIES) is identified by the connection's address; any
//     X-Forwarded-For / X-Real-IP it sends is ignored.
//   - Behind trusted proxies, X-Forwarded-For is read from the right: the
//     first address that is not itself a trusted proxy is the client, so
//     entries a client prepends cannot change its identity. If every entry
//     is a trusted proxy, the leftmost is used. Without X-Forwarded-For,
//     X-Real-IP is used; without either, the connection's address.
//
// Repeated header lines are joined with ", " like the Fetch Headers API.
func ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	peer, ok := parseIP(host)
	if !ok {
		// No IP connection (e.g. an in-process test request): nothing to
		// trust or report but loopback.
		peer = netip.AddrFrom4([4]byte{127, 0, 0, 1})
	}
	if !isTrustedProxy(peer) {
		return peer.String()
	}

	if fwd := strings.Join(r.Header.Values("X-Forwarded-For"), ", "); strings.Trim(fwd, config.JSWhitespace+",") != "" {
		parts := strings.Split(fwd, ",")
		var leftmost netip.Addr
		for i := len(parts) - 1; i >= 0; i-- {
			a, ok := parseIP(parts[i])
			if !ok {
				continue // not an address: a proxy would never write this
			}
			if !isTrustedProxy(a) {
				return a.String()
			}
			leftmost = a
		}
		if leftmost.IsValid() {
			return leftmost.String()
		}
	}
	if a, ok := parseIP(strings.Join(r.Header.Values("X-Real-IP"), ", ")); ok {
		return a.String()
	}
	return peer.String()
}
