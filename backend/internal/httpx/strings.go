package httpx

import (
	"net/http"
	"strconv"
	"unicode/utf16"
	"unicode/utf8"
)

// JSLength is a JS string's .length: UTF-16 code units.
func JSLength(s string) int {
	n := 0
	for _, r := range s { // invalid UTF-8 decodes as U+FFFD: one unit
		n += utf16.RuneLen(r)
	}
	return n
}

// CodePoints counts Unicode code points (what zod 4 string min/max count).
func CodePoints(s string) int { return utf8.RuneCountInString(s) }

// JSSubstring is s.substring(0, n) on a JS string: the first n UTF-16 code
// units. A surrogate pair split in half leaves a lone surrogate, which
// becomes U+FFFD once encoded as UTF-8 (what mysql2 stored).
func JSSubstring(s string, n int) string {
	units := 0
	for i, r := range s {
		w := utf16.RuneLen(r) // 1 or 2; range never yields surrogates
		if units+w > n {
			if units < n { // half a surrogate pair fits
				return s[:i] + "\uFFFD"
			}
			return s[:i]
		}
		units += w
	}
	return s
}

// OptionalHeader is req.headers.get(name): nil when absent, else the value
// (repeated lines joined with ", ").
func OptionalHeader(r *http.Request, name string) *string {
	vals := r.Header.Values(name)
	if len(vals) == 0 {
		return nil
	}
	v := vals[0]
	for _, x := range vals[1:] {
		v += ", " + x
	}
	return &v
}

// FormatInt formats an int in base 10.
func FormatInt(n int) string { return strconv.Itoa(n) }
