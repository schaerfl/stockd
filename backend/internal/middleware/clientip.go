package middleware

import (
	"net/http"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// ClientIP is getClientIP from ddos.ts: the first X-Forwarded-For entry
// (split on ',', trimmed; may be "" for a header like " , x"), else
// X-Real-IP as sent, else the literal "127.0.0.1". The socket address is
// never used and both headers are trusted from any client (contract §4).
// Repeated header lines are joined with ", " like the Fetch Headers API.
func ClientIP(r *http.Request) string {
	if fwd := strings.Join(r.Header.Values("X-Forwarded-For"), ", "); fwd != "" {
		first, _, _ := strings.Cut(fwd, ",")
		return strings.Trim(first, config.JSWhitespace)
	}
	if real := strings.Join(r.Header.Values("X-Real-IP"), ", "); real != "" {
		return real
	}
	return "127.0.0.1"
}
