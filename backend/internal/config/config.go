// Package config reads every environment variable the Bun backend read, once,
// at startup. It never loads a .env file.
//
// Two families of variables, reproducing the TypeScript reads exactly
// (tests/parity/contract/README.md §1, "Empty vs unset"):
//
//   - string / flag / URL variables were read with `||`, a truthiness check or
//     `=== 'true'`: an empty value behaves exactly like an unset one.
//   - the ten numeric variables were read with `Number(process.env.X ?? d)`:
//     unset gives the default, but an empty value is Number("") = 0, and any
//     other value goes through JavaScript's Number() (so "abc" is NaN, "0x10"
//     is 16, " 5 " is 5, "1e3" is 1000). They are kept as float64, NaN and
//     ±Inf included, and every consumer compares them the way the TS code did.
//     TOTP_ISSUER is read with `?? 'Stockd'`, so an empty value stays "".
package config

import (
	"math"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// Config is the process configuration. Treat it as read-only after Load.
type Config struct {
	// NodeEnv is NODE_ENV as given ("" when unset or empty).
	NodeEnv string
	// Production is NODE_ENV === 'production': Secure session cookie,
	// generic 500 bodies, empty CORS default, no Host-header reset links.
	Production bool

	DBHost     string  // DB_HOST || 'localhost'
	DBPort     float64 // Number(DB_PORT || 3306); NaN makes the connection fail, as in TS
	DBName     string  // DB_NAME || 'stockd'
	DBUser     string  // DB_USER || 'stockd_app'
	DBPassword string  // DB_PASSWORD || ''

	// SessionSecret is SESSION_SECRET ("" = unset; TS throws lazily on use).
	SessionSecret string

	// Numeric variables (JS Number() semantics, see the package comment).
	SessionMaxAgeDays     float64 // SESSION_MAX_AGE_DAYS ?? 30
	SessionInactivityDays float64 // SESSION_INACTIVITY_DAYS ?? 7
	RateLimitRPS          float64 // RATE_LIMIT_RPS ?? 200 (per 60 s window)
	RateLimitBlockSecs    float64 // RATE_LIMIT_BLOCK_SECS ?? 30
	LoginMaxPer15Min      float64 // LOGIN_MAX_PER_15MIN ?? 5
	LoginMaxPerHour       float64 // LOGIN_MAX_PER_HOUR ?? 10
	LoginMaxPerDay        float64 // LOGIN_MAX_PER_DAY ?? 20
	LoginIPMaxPer15Min    float64 // LOGIN_IP_MAX_PER_15MIN ?? 20
	MaxBodyBytes          float64 // MAX_BODY_BYTES ?? 65536
	RequestTimeoutMs      float64 // REQUEST_TIMEOUT_MS ?? 10000

	// WSRevalidate is how often open WebSockets are re-checked against their
	// session and household membership: WS_REVALIDATE_MS (milliseconds, a Go
	// addition, not a Bun variable). Unset, empty, 0 or anything that is not
	// a positive finite number gives DefaultWSRevalidate.
	WSRevalidate time.Duration
	// TrustedProxies are the peers whose X-Forwarded-For / X-Real-IP headers
	// are believed (TRUSTED_PROXIES: comma-separated IPs or CIDRs, "none" for
	// no proxy at all; unset or empty = DefaultTrustedProxies).
	TrustedProxies []netip.Prefix
	// TrustedProxiesInvalid lists TRUSTED_PROXIES entries that did not parse
	// (logged at startup and ignored).
	TrustedProxiesInvalid []string

	TLSCertPath string // TLS_CERT_PATH ("" = unset)
	TLSKeyPath  string // TLS_KEY_PATH ("" = unset)

	// UploadDir is UPLOAD_DIR, or <cwd>/src/uploads when unset/empty (the TS
	// fallback was <app>/src/uploads and the app runs from <app>).
	UploadDir string

	// DemoMode is DEMO_MODE === 'true' exactly.
	DemoMode bool

	// TOTPIssuer is TOTP_ISSUER ?? 'Stockd' (empty stays empty).
	TOTPIssuer string

	SMTPHost   string  // SMTP_HOST || 'localhost'
	SMTPPort   float64 // Number(SMTP_PORT || 587)
	SMTPSecure bool    // SMTP_SECURE === 'true'
	SMTPUser   string  // SMTP_USER; AUTH only when non-empty
	SMTPPass   string  // SMTP_PASS
	SMTPFrom   string  // SMTP_FROM || 'Stockd <noreply@stockd.app>'

	// CORSOrigin is CORS_ORIGIN as given ("" = unset). Password-reset links use
	// it raw; AllowedOrigin is the derived header value.
	CORSOrigin string
	// AllowedOrigin is the Access-Control-Allow-Origin value: CORS_ORIGIN, else
	// '' in production, else 'https://localhost:5173'.
	AllowedOrigin string

	RedisURL    string // REDIS_URL ("" = Redis off)
	QuickwitURL string // QUICKWIT_URL ("" = Quickwit off)

	// ProductLookup is PRODUCT_LOOKUP !== 'off': ask Open Food Facts about
	// barcodes the household has not named yet.
	ProductLookup bool

	// DistDir is the built frontend: <cwd>/dist (TS: <app>/dist).
	DistDir string
}

// AvatarDir is where avatars live: $UPLOAD_DIR/avatars.
func (c *Config) AvatarDir() string { return c.UploadDir + "/avatars" }

// ReceiptDir is where receipt photos live: $UPLOAD_DIR/receipts.
func (c *Config) ReceiptDir() string { return c.UploadDir + "/receipts" }

// Load reads the process environment.
func Load() *Config {
	cwd, err := os.Getwd()
	if err != nil {
		cwd = "."
	}
	return FromLookup(os.LookupEnv, cwd)
}

// FromLookup builds a Config from an env lookup function (os.LookupEnv in
// production; a map in tests). baseDir replaces the TS app directory.
func FromLookup(lookup func(string) (string, bool), baseDir string) *Config {
	str := func(name, def string) string { // `process.env.X || def`
		if v, ok := lookup(name); ok && v != "" {
			return v
		}
		return def
	}
	num := func(name string, def float64) float64 { // `Number(process.env.X ?? def)`
		if v, ok := lookup(name); ok {
			return JSNumber(v)
		}
		return def
	}

	c := &Config{}
	c.NodeEnv = str("NODE_ENV", "")
	c.Production = c.NodeEnv == "production"

	c.DBHost = str("DB_HOST", "localhost")
	c.DBPort = JSNumber(str("DB_PORT", "3306"))
	c.DBName = str("DB_NAME", "stockd")
	c.DBUser = str("DB_USER", "stockd_app")
	c.DBPassword = str("DB_PASSWORD", "")

	c.SessionSecret = str("SESSION_SECRET", "")

	c.SessionMaxAgeDays = num("SESSION_MAX_AGE_DAYS", 30)
	c.SessionInactivityDays = num("SESSION_INACTIVITY_DAYS", 7)
	c.RateLimitRPS = num("RATE_LIMIT_RPS", 200)
	c.RateLimitBlockSecs = num("RATE_LIMIT_BLOCK_SECS", 30)
	c.LoginMaxPer15Min = num("LOGIN_MAX_PER_15MIN", 5)
	c.LoginMaxPerHour = num("LOGIN_MAX_PER_HOUR", 10)
	c.LoginMaxPerDay = num("LOGIN_MAX_PER_DAY", 20)
	c.LoginIPMaxPer15Min = num("LOGIN_IP_MAX_PER_15MIN", 20)
	c.MaxBodyBytes = num("MAX_BODY_BYTES", 65536)
	c.RequestTimeoutMs = num("REQUEST_TIMEOUT_MS", 10000)
	c.WSRevalidate = wsRevalidate(lookup)
	c.TrustedProxies, c.TrustedProxiesInvalid = ParseTrustedProxies(str("TRUSTED_PROXIES", ""))

	c.TLSCertPath = str("TLS_CERT_PATH", "")
	c.TLSKeyPath = str("TLS_KEY_PATH", "")
	c.UploadDir = str("UPLOAD_DIR", filepath.Join(baseDir, "src", "uploads"))

	if v, ok := lookup("DEMO_MODE"); ok && v == "true" {
		c.DemoMode = true
	}
	if v, ok := lookup("TOTP_ISSUER"); ok {
		c.TOTPIssuer = v
	} else {
		c.TOTPIssuer = "Stockd"
	}

	c.SMTPHost = str("SMTP_HOST", "localhost")
	c.SMTPPort = JSNumber(str("SMTP_PORT", "587"))
	if v, ok := lookup("SMTP_SECURE"); ok && v == "true" {
		c.SMTPSecure = true
	}
	c.SMTPUser = str("SMTP_USER", "")
	c.SMTPPass = str("SMTP_PASS", "")
	c.SMTPFrom = str("SMTP_FROM", "Stockd <noreply@stockd.app>")

	c.CORSOrigin = str("CORS_ORIGIN", "")
	switch {
	case c.CORSOrigin != "":
		c.AllowedOrigin = c.CORSOrigin
	case c.Production:
		c.AllowedOrigin = ""
	default:
		c.AllowedOrigin = "https://localhost:5173"
	}

	c.RedisURL = str("REDIS_URL", "")
	c.QuickwitURL = str("QUICKWIT_URL", "")
	c.ProductLookup = str("PRODUCT_LOOKUP", "on") != "off"
	c.DistDir = filepath.Join(baseDir, "dist")
	return c
}

// DefaultTrustedProxies is the TRUSTED_PROXIES default: loopback and the
// private ranges, where reverse proxies in Docker and Kubernetes live. A
// client connecting from a public address is never a trusted proxy.
var DefaultTrustedProxies = []string{
	"127.0.0.0/8", "::1/128",
	"10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
	"fc00::/7",
}

// ParseTrustedProxies parses TRUSTED_PROXIES: entries separated by commas or
// whitespace, each an IP address or a CIDR prefix. "" means the default list,
// "none" means no trusted proxy. Entries that do not parse are returned in
// invalid and otherwise ignored.
func ParseTrustedProxies(raw string) (prefixes []netip.Prefix, invalid []string) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		for _, s := range DefaultTrustedProxies {
			prefixes = append(prefixes, netip.MustParsePrefix(s))
		}
		return prefixes, nil
	}
	if strings.EqualFold(raw, "none") {
		return nil, nil
	}
	for _, f := range strings.FieldsFunc(raw, func(r rune) bool { return r == ',' || unicode.IsSpace(r) }) {
		if p, err := netip.ParsePrefix(f); err == nil {
			prefixes = append(prefixes, p.Masked())
		} else if a, err := netip.ParseAddr(f); err == nil {
			a = a.Unmap()
			prefixes = append(prefixes, netip.PrefixFrom(a, a.BitLen()))
		} else {
			invalid = append(invalid, f)
		}
	}
	return prefixes, invalid
}

// DefaultWSRevalidate is the WS_REVALIDATE_MS default (60 s).
const DefaultWSRevalidate = 60 * time.Second

// wsRevalidate parses WS_REVALIDATE_MS; see Config.WSRevalidate.
func wsRevalidate(lookup func(string) (string, bool)) time.Duration {
	v, ok := lookup("WS_REVALIDATE_MS")
	if !ok {
		return DefaultWSRevalidate
	}
	ms := JSNumber(v)
	// The upper bound keeps the conversion inside time.Duration (~292 years).
	if math.IsNaN(ms) || ms <= 0 || ms > float64(math.MaxInt64/int64(time.Millisecond)) {
		return DefaultWSRevalidate
	}
	d := time.Duration(ms * float64(time.Millisecond))
	if d <= 0 {
		return DefaultWSRevalidate
	}
	return d
}

// JSWhitespace is the cutset String.prototype.trim (and so Number()) strips:
// the WhiteSpace and LineTerminator code points. Use
// strings.Trim(s, config.JSWhitespace) wherever TS called .trim().
const JSWhitespace = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

var decimalLiteral = regexp.MustCompile(`^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$`)

// JSNumber converts a string the way JavaScript's Number(string) does:
// whitespace-trimmed; "" → 0; decimal literals with optional sign and
// exponent; "Infinity" with optional sign; unsigned 0x / 0o / 0b integer
// literals; anything else → NaN.
func JSNumber(s string) float64 {
	s = strings.Trim(s, JSWhitespace)
	if s == "" {
		return 0
	}
	switch s {
	case "Infinity", "+Infinity":
		return math.Inf(1)
	case "-Infinity":
		return math.Inf(-1)
	}
	if len(s) > 2 && s[0] == '0' {
		base := 0
		switch s[1] {
		case 'x', 'X':
			base = 16
		case 'o', 'O':
			base = 8
		case 'b', 'B':
			base = 2
		}
		if base != 0 {
			return parseRadix(s[2:], base)
		}
	}
	if !decimalLiteral.MatchString(s) {
		return math.NaN()
	}
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		// Only ErrRange is possible after the regex; f is then ±Inf or ±0,
		// which is what JavaScript yields too.
		return f
	}
	return f
}

func parseRadix(digits string, base int) float64 {
	if digits == "" {
		return math.NaN()
	}
	var f float64
	for _, r := range digits {
		var d int
		switch {
		case r >= '0' && r <= '9':
			d = int(r - '0')
		case r >= 'a' && r <= 'z':
			d = int(r-'a') + 10
		case r >= 'A' && r <= 'Z':
			d = int(r-'A') + 10
		default:
			return math.NaN()
		}
		if d >= base {
			return math.NaN()
		}
		f = f*float64(base) + float64(d)
	}
	return f
}

// FormatJSNumber renders a float64 the way JavaScript's String(number) does
// (Number::toString): "NaN", "Infinity", "-Infinity", "0" for ±0, integers
// without a fraction, shortest round-trip digits, exponent form outside
// 1e-7 <= |x| < 1e21 ("1e+21", "1.5e-7").
func FormatJSNumber(f float64) string {
	switch {
	case math.IsNaN(f):
		return "NaN"
	case math.IsInf(f, 1):
		return "Infinity"
	case math.IsInf(f, -1):
		return "-Infinity"
	case f == 0:
		return "0"
	}
	sign := ""
	if f < 0 {
		sign = "-"
		f = -f
	}
	// Shortest digits and decimal exponent: d.ddd e±x.
	e := strconv.FormatFloat(f, 'e', -1, 64)
	mant, expStr, _ := strings.Cut(e, "e")
	digits := strings.Replace(mant, ".", "", 1)
	exp, _ := strconv.Atoi(expStr) // FormatFloat always emits a valid exponent
	k := len(digits)
	n := exp + 1 // position of the decimal point relative to the digits
	var out string
	switch {
	case k <= n && n <= 21:
		out = digits + strings.Repeat("0", n-k)
	case 0 < n && n <= 21:
		out = digits[:n] + "." + digits[n:]
	case -6 < n && n <= 0:
		out = "0." + strings.Repeat("0", -n) + digits
	default:
		es := strconv.Itoa(n - 1)
		if n-1 >= 0 {
			es = "+" + es
		}
		if k == 1 {
			out = digits + "e" + es
		} else {
			out = digits[:1] + "." + digits[1:] + "e" + es
		}
	}
	return sign + out
}
