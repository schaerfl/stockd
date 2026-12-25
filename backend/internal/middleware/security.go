// Package middleware ports src/api/middleware: client IP, DDoS guard, body
// size guard, request timeout, security headers/CORS, login lockout,
// sanitising and zod-style body validation.
package middleware

import "net/http"

// ContentSecurityPolicy is the CSP every routed response carries.
const ContentSecurityPolicy = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' wss:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; worker-src 'self' blob:"

// SetSecurityHeaders is setSecurityHeaders from securityHeaders.ts: the nine
// security/CORS headers (overwriting any the handler set) and no Server /
// X-Powered-By. CORS never looks at the request Origin: allowedOrigin is the
// fixed configured value (config.AllowedOrigin), possibly "".
func SetSecurityHeaders(h http.Header, allowedOrigin string) {
	h.Set("Content-Security-Policy", ContentSecurityPolicy)
	h.Set("X-Frame-Options", "DENY")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("Permissions-Policy", "camera=(self), microphone=(), geolocation=()")
	h.Set("Access-Control-Allow-Origin", allowedOrigin)
	h.Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
	h.Set("Access-Control-Allow-Headers", "Content-Type")
	h.Set("Access-Control-Allow-Credentials", "true")
	h.Del("X-Powered-By")
	h.Del("Server")
}
