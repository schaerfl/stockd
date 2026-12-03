package httpx

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// maxJSONRead bounds a JSON body read. The router already caps non-upload
// bodies at MAX_BODY_BYTES; this only protects against a misconfigured cap
// (Bun's own hard limit was 128 MiB).
const maxJSONRead = 128 << 20

// ReadJSON is `await req.json()`: the body is parsed as JSON whatever the
// Content-Type says. On any failure (empty body, syntax error, trailing
// garbage, read error, timeout) it returns the 400 {"error":"Invalid JSON"}
// response to send. A leading UTF-8 BOM is ignored, as TextDecoder does.
//
// The value has JSON.parse types: map[string]any, []any, string, float64,
// bool or nil. Validate it with middleware.ParseBody rather than using it raw.
func ReadJSON(r *http.Request) (any, *Response) {
	if r.Body == nil {
		return nil, Error(http.StatusBadRequest, "Invalid JSON")
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxJSONRead))
	if err != nil {
		return nil, Error(http.StatusBadRequest, "Invalid JSON")
	}
	raw = bytes.TrimPrefix(raw, []byte("\xef\xbb\xbf"))
	v, err := parseJSON(raw)
	if err != nil {
		return nil, Error(http.StatusBadRequest, "Invalid JSON")
	}
	return v, nil
}

var errTrailingData = errors.New("unexpected data after JSON value")

// parseJSON is JSON.parse: one value, only whitespace after it, numbers as
// float64 with out-of-range values becoming ±Infinity (1e400) or 0, not an
// error.
func parseJSON(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	if _, err := dec.Token(); !errors.Is(err, io.EOF) {
		return nil, errTrailingData
	}
	return convertNumbers(v)
}

// convertNumbers replaces every json.Number with its float64 value.
func convertNumbers(v any) (any, error) {
	switch t := v.(type) {
	case json.Number:
		f, err := strconv.ParseFloat(string(t), 64)
		if err != nil && !errors.Is(err, strconv.ErrRange) {
			return nil, err
		}
		return f, nil // on ErrRange f is ±Inf or ±0, as JSON.parse yields
	case []any:
		for i, e := range t {
			c, err := convertNumbers(e)
			if err != nil {
				return nil, err
			}
			t[i] = c
		}
	case map[string]any:
		for k, e := range t {
			c, err := convertNumbers(e)
			if err != nil {
				return nil, err
			}
			t[k] = c
		}
	}
	return v, nil
}

// ParseCookies parses a Cookie header like parseCookies in
// middleware/auth.ts: split on ';', name = text before the first '=',
// value = the rest (later '=' kept), both JS-trimmed, no URL decoding, the
// last duplicate wins. A pair whose untrimmed name is empty is skipped.
func ParseCookies(header string) map[string]string {
	cookies := map[string]string{}
	for _, pair := range strings.Split(header, ";") {
		key, val, _ := strings.Cut(pair, "=")
		if key == "" {
			continue
		}
		cookies[strings.Trim(key, config.JSWhitespace)] = strings.Trim(val, config.JSWhitespace)
	}
	return cookies
}

// SessionCookie is the Set-Cookie value login and the 2FA challenge send:
// session=<id>; HttpOnly; SameSite=Lax;[ Secure;] Path=/; Max-Age=<days*86400>
// (Secure only in production, Max-Age with JS number formatting).
func SessionCookie(cfg *config.Config, sessionID string) string {
	secure := ""
	if cfg.Production {
		secure = " Secure;"
	}
	return "session=" + sessionID + "; HttpOnly; SameSite=Lax;" + secure + " Path=/; Max-Age=" +
		config.FormatJSNumber(cfg.SessionMaxAgeDays*86400)
}

// ClearSessionCookie is the Set-Cookie value logout and account deletion send.
const ClearSessionCookie = "session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0"
