// Package fuzzy ports src/shared/fuzzy.ts (the search ranking) together with
// the JavaScript string semantics it depends on: String.prototype.toLowerCase
// (full Unicode mapping, final sigma), .trim() and \s (the ECMAScript
// whitespace set), .normalize('NFD') and .length (UTF-16 code units).
package fuzzy

import (
	"cmp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf16"

	"golang.org/x/text/unicode/norm"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// IsJSWhitespace reports whether r is in the ECMAScript WhiteSpace or
// LineTerminator set (what trim() strips and \s matches). Unlike
// unicode.IsSpace it includes U+FEFF and excludes U+0085.
func IsJSWhitespace(r rune) bool {
	return strings.ContainsRune(config.JSWhitespace, r)
}

// JSTrim is String.prototype.trim.
func JSTrim(s string) string { return strings.Trim(s, config.JSWhitespace) }

// JSLower is String.prototype.toLowerCase: the default Unicode lower-case
// mapping including SpecialCasing's unconditional İ → i̇ and the
// language-insensitive Final_Sigma rule (Σ → ς at the end of a word).
func JSLower(s string) string {
	if isASCIILower(s) {
		return s
	}
	runes := []rune(s)
	var b strings.Builder
	b.Grow(len(s))
	for i, r := range runes {
		switch {
		case r == 'İ':
			b.WriteString("i\u0307")
		case r == 'Σ':
			if isFinalSigma(runes, i) {
				b.WriteRune('ς')
			} else {
				b.WriteRune('σ')
			}
		default:
			b.WriteRune(unicode.ToLower(r))
		}
	}
	return b.String()
}

func isASCIILower(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 0x80 || ('A' <= c && c <= 'Z') {
			return false
		}
	}
	return true
}

// isFinalSigma is the Unicode Final_Sigma condition for runes[i]: preceded
// by a cased letter (skipping case-ignorable characters) and not followed by
// one.
func isFinalSigma(runes []rune, i int) bool {
	before := false
	for j := i - 1; j >= 0; j-- {
		if isCaseIgnorable(runes[j]) {
			continue
		}
		before = isCased(runes[j])
		break
	}
	if !before {
		return false
	}
	for j := i + 1; j < len(runes); j++ {
		if isCaseIgnorable(runes[j]) {
			continue
		}
		return !isCased(runes[j])
	}
	return true
}

func isCased(r rune) bool {
	return unicode.IsUpper(r) || unicode.IsLower(r) || unicode.IsTitle(r) ||
		unicode.Is(unicode.Other_Lowercase, r) || unicode.Is(unicode.Other_Uppercase, r)
}

// caseIgnorableExtra are the Word_Break MidLetter / MidNumLet / Single_Quote
// characters that are Case_Ignorable without being Mn/Me/Cf/Lm/Sk.
const caseIgnorableExtra = "'.:\u00b7\u0387\u055f\u05f4\u2018\u2019\u2024\u2027\ufe13\ufe52\ufe55\uff07\uff0e\uff1a"

func isCaseIgnorable(r rune) bool {
	return unicode.In(r, unicode.Mn, unicode.Me, unicode.Cf, unicode.Lm, unicode.Sk) ||
		strings.ContainsRune(caseIgnorableExtra, r)
}

// normalize is fuzzy.ts normalize: toLowerCase, trim, NFD, then drop the
// combining diacritical marks U+0300–U+036F.
func normalize(s string) string {
	s = norm.NFD.String(JSTrim(JSLower(s)))
	return strings.Map(func(r rune) rune {
		if r >= 0x300 && r <= 0x36f {
			return -1
		}
		return r
	}, s)
}

// isWordSeparator is the character class [\s-] of fuzzy.ts.
func isWordSeparator(r rune) bool { return r == '-' || IsJSWhitespace(r) }

// Score is fuzzyScore(query, target) from src/shared/fuzzy.ts: 1.0 exact (or
// empty query), 0.9 prefix, 0.8 word prefix, 0.7 substring, up to 0.6 for a
// subsequence, else 0. Lengths are UTF-16 code units, like JS.
func Score(query, target string) float64 {
	q := normalize(query)
	t := normalize(target)
	if q == "" {
		return 1.0
	}
	if t == "" {
		return 0
	}
	if q == t {
		return 1.0
	}
	if strings.HasPrefix(t, q) {
		return 0.9
	}
	for _, word := range strings.FieldsFunc(t, isWordSeparator) {
		if strings.HasPrefix(word, q) {
			return 0.8
		}
	}
	if strings.Contains(t, q) {
		return 0.7
	}
	// Subsequence: `for (const ch of t)` walks code points but compares each
	// with q[i], a single UTF-16 unit, so a non-BMP character never matches.
	qu := utf16.Encode([]rune(q))
	i := 0
	for _, ch := range t {
		if ch < 0x10000 && uint16(ch) == qu[i] {
			i++
		}
		if i == len(qu) {
			break
		}
	}
	if i == len(qu) {
		return min(0.6, 0.4+0.2*(float64(len(qu))/float64(utf16Len(t))))
	}
	return 0
}

func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		n += utf16.RuneLen(r)
	}
	return n
}

// Filter is fuzzyFilter: the items scoring above 0 for query, best first,
// ties in input order. A blank query returns items itself.
func Filter[T any](items []T, query string, key func(T) string) []T {
	if JSTrim(query) == "" {
		return items
	}
	type scored struct {
		item  T
		score float64
	}
	var hits []scored
	for _, it := range items {
		if s := Score(query, key(it)); s > 0 {
			hits = append(hits, scored{it, s})
		}
	}
	slices.SortStableFunc(hits, func(a, b scored) int { return cmp.Compare(b.score, a.score) })
	out := make([]T, len(hits))
	for i, h := range hits {
		out[i] = h.item
	}
	return out
}
