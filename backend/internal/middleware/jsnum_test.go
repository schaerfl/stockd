package middleware

import (
	"math"
	"testing"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// Expected values were taken from Bun: String(Number(s)) and String(n).
func TestJSNumber(t *testing.T) {
	tests := []struct{ in, want string }{
		{"", "0"}, {" ", "0"}, {" 5 ", "5"}, {"1e3", "1000"}, {"0x10", "16"}, {"0X1f", "31"},
		{"0b101", "5"}, {"0o17", "15"}, {"-0x10", "NaN"}, {"abc", "NaN"}, {"1.5", "1.5"},
		{".5", "0.5"}, {"5.", "5"}, {"+5", "5"}, {"-5", "-5"}, {"Infinity", "Infinity"},
		{"-Infinity", "-Infinity"}, {"infinity", "NaN"}, {"1_000", "NaN"}, {"0x", "NaN"},
		{"1e", "NaN"}, {"\u00a05\ufeff", "5"}, {"12abc", "NaN"}, {"1e400", "Infinity"}, {"-0", "0"},
		{"inf", "NaN"}, {"0x1p3", "NaN"},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			if got := config.FormatJSNumber(config.JSNumber(tt.in)); got != tt.want {
				t.Errorf("String(Number(%q)) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

func TestFormatJSNumber(t *testing.T) {
	tests := []struct {
		in   float64
		want string
	}{
		{0, "0"}, {math.Copysign(0, -1), "0"}, {1, "1"}, {1.5, "1.5"}, {100, "100"}, {2505600, "2505600"},
		{1e21, "1e+21"}, {1e-7, "1e-7"}, {1.5e-7, "1.5e-7"}, {123456789012345680000, "123456789012345680000"},
		{0.000001, "0.000001"}, {0.30000000000000004, "0.30000000000000004"}, {-1.25, "-1.25"},
		{1 << 53, "9007199254740992"}, {math.NaN(), "NaN"}, {math.Inf(1), "Infinity"},
		{5e-324, "5e-324"}, {math.MaxFloat64, "1.7976931348623157e+308"}, {86400 * 29.5, "2548800"},
	}
	for _, tt := range tests {
		if got := config.FormatJSNumber(tt.in); got != tt.want {
			t.Errorf("FormatJSNumber(%v) = %q, want %q", tt.in, got, tt.want)
		}
	}
}

func TestConfigEmptyVsUnset(t *testing.T) {
	env := map[string]string{
		"RATE_LIMIT_RPS": "", "TOTP_ISSUER": "", "SMTP_USER": "", "REDIS_URL": "", "DB_PORT": "",
		"MAX_BODY_BYTES": "abc", "REQUEST_TIMEOUT_MS": " 0x10 ", "NODE_ENV": "production",
	}
	cfg := config.FromLookup(func(k string) (string, bool) { v, ok := env[k]; return v, ok }, "/app")
	if cfg.RateLimitRPS != 0 {
		t.Errorf("RATE_LIMIT_RPS='' → %v, want 0 (Number(''))", cfg.RateLimitRPS)
	}
	if cfg.RateLimitBlockSecs != 30 || cfg.SessionMaxAgeDays != 30 || cfg.SessionInactivityDays != 7 {
		t.Errorf("unset numeric defaults wrong: %+v", cfg)
	}
	if cfg.TOTPIssuer != "" {
		t.Errorf("TOTP_ISSUER='' → %q, want ''", cfg.TOTPIssuer)
	}
	if !math.IsNaN(cfg.MaxBodyBytes) || cfg.RequestTimeoutMs != 16 {
		t.Errorf("MAX_BODY_BYTES=abc → %v (want NaN), REQUEST_TIMEOUT_MS=' 0x10 ' → %v (want 16)", cfg.MaxBodyBytes, cfg.RequestTimeoutMs)
	}
	if cfg.DBPort != 3306 || cfg.RedisURL != "" || cfg.SMTPUser != "" {
		t.Errorf("empty string vars must act as unset: %+v", cfg)
	}
	if cfg.AllowedOrigin != "" || !cfg.Production {
		t.Errorf("production without CORS_ORIGIN → %q, want ''", cfg.AllowedOrigin)
	}
	if cfg.UploadDir != "/app/src/uploads" || cfg.DistDir != "/app/dist" || cfg.TOTPIssuer != "" {
		t.Errorf("paths: %q %q", cfg.UploadDir, cfg.DistDir)
	}
	dev := config.FromLookup(func(string) (string, bool) { return "", false }, "/app")
	if dev.AllowedOrigin != "https://localhost:5173" || dev.TOTPIssuer != "Stockd" || dev.Production {
		t.Errorf("dev defaults: %+v", dev)
	}
}

func TestRequestTimeout(t *testing.T) {
	for in, want := range map[float64]int64{3000: 3000, 0: 1, -5: 1, 0.5: 1, 1.9: 1, 3e9: 1} {
		if got := RequestTimeout(in).Milliseconds(); got != want {
			t.Errorf("RequestTimeout(%v) = %d ms, want %d", in, got, want)
		}
	}
	if got := RequestTimeout(math.NaN()).Milliseconds(); got != 1 {
		t.Errorf("RequestTimeout(NaN) = %d ms, want 1", got)
	}
}
