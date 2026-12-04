package middleware

import (
	"regexp"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/config"
)

var tagRE = regexp.MustCompile(`<[^>]*>`)

// SanitiseString is the string case of sanitiseStrings (sanitise.ts): remove
// every <…> tag, remove NUL characters, then JS-trim.
func SanitiseString(s string) string {
	s = tagRE.ReplaceAllString(s, "")
	s = strings.ReplaceAll(s, "\x00", "")
	return strings.Trim(s, config.JSWhitespace)
}

// SanitiseStrings is sanitiseStrings: applies SanitiseString to every string
// in a JSON.parse-style value (map[string]any, []any, string), recursively.
// Other values are returned unchanged. Maps and slices are copied, never
// modified in place.
func SanitiseStrings(v any) any {
	switch t := v.(type) {
	case string:
		return SanitiseString(t)
	case []any:
		out := make([]any, len(t))
		for i, e := range t {
			out[i] = SanitiseStrings(e)
		}
		return out
	case map[string]any:
		out := make(map[string]any, len(t))
		for k, e := range t {
			out[k] = SanitiseStrings(e)
		}
		return out
	default:
		return v
	}
}
