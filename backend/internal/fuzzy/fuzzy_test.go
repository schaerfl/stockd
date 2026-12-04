package fuzzy

import (
	"reflect"
	"testing"
)

// Ported from src/shared/fuzzy.test.ts.

func TestScoreExactMatch(t *testing.T) {
	if got := Score("Bananas", "bananas"); got != 1.0 {
		t.Fatalf("got %v", got)
	}
}

func TestScorePrefixBeatsSubstringBeatsSubsequence(t *testing.T) {
	prefix := Score("mil", "Milk")
	substring := Score("mil", "Buttermilk")
	subsequence := Score("mlk", "Mulled wine keg")
	if !(prefix > substring && substring > subsequence) {
		t.Fatalf("prefix %v, substring %v, subsequence %v", prefix, substring, subsequence)
	}
}

func TestScoreDiacriticInsensitive(t *testing.T) {
	if got := Score("musli", "Müsli"); got != 1.0 {
		t.Fatalf("got %v", got)
	}
}

func TestScoreWordBoundaryPrefix(t *testing.T) {
	if got := Score("milk", "Oat Milk"); got != 0.8 {
		t.Fatalf("got %v", got)
	}
}

func TestScoreNonMatch(t *testing.T) {
	if got := Score("xyz", "Bananas"); got != 0 {
		t.Fatalf("got %v", got)
	}
}

func TestScoreEmptyQuery(t *testing.T) {
	for _, q := range []string{"", "   "} {
		if got := Score(q, "Bananas"); got != 1.0 {
			t.Fatalf("Score(%q) = %v", q, got)
		}
	}
}

type named struct{ name string }

var filterItems = []named{{"Oat Milk"}, {"Milk"}, {"Bananas"}, {"Buttermilk"}}

func names(xs []named) []string {
	out := make([]string, len(xs))
	for i, x := range xs {
		out[i] = x.name
	}
	return out
}

func TestFilterSortsByScore(t *testing.T) {
	got := names(Filter(filterItems, "milk", func(n named) string { return n.name }))
	want := []string{"Milk", "Oat Milk", "Buttermilk"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

func TestFilterEmptyQueryReturnsInput(t *testing.T) {
	for _, q := range []string{"", "  "} {
		got := Filter(filterItems, q, func(n named) string { return n.name })
		if &got[0] != &filterItems[0] || len(got) != len(filterItems) {
			t.Fatalf("Filter(%q) did not return the input slice", q)
		}
	}
}

func TestFilterDoesNotMutateInput(t *testing.T) {
	input := append([]named(nil), filterItems...)
	Filter(input, "milk", func(n named) string { return n.name })
	if !reflect.DeepEqual(names(input), names(filterItems)) {
		t.Fatalf("input changed: %v", names(input))
	}
}

// The scores below were produced by fuzzyScore in Bun; Go must agree exactly
// (no tolerance: same IEEE operations in the same order).
func TestScoreMatchesJS(t *testing.T) {
	for _, c := range jsScoreTable {
		if got := Score(c.q, c.t); got != c.score {
			t.Errorf("Score(%+q, %+q) = %v, JS %v", c.q, c.t, got, c.score)
		}
	}
}

func TestJSLowerMatchesJS(t *testing.T) {
	for _, c := range jsLowerTable {
		if got := JSLower(c.in); got != c.want {
			t.Errorf("JSLower(%+q) = %+q, JS %+q", c.in, got, c.want)
		}
	}
}

func TestJSTrim(t *testing.T) {
	cases := map[string]string{
		"\u00a0milch\u2003":    "milch",
		"\ufeffmilch":          "milch",
		"\u0085milch":          "\u0085milch", // NEL is not JS whitespace
		"\u180emilch":          "\u180emilch", // nor is the Mongolian vowel separator
		" \t\n\v\f\r x \u3000": "x",
	}
	for in, want := range cases {
		if got := JSTrim(in); got != want {
			t.Errorf("JSTrim(%+q) = %+q, want %+q", in, got, want)
		}
	}
}

// The tables below were generated with Bun from src/shared/fuzzy.ts: every
// (query, target) pair scored with fuzzyScore and every string lower-cased
// with String.prototype.toLowerCase. Inputs cover umlauts, NBSP and other
// JS-only whitespace, NEL, emoji (non-BMP), ß, final sigma, dotted I,
// ligatures and empty strings. Regenerate them the same way when adding cases.
var jsScoreTable = []struct {
	q, t  string
	score float64
}{
	{"", "", 1},
	{"", "Milch", 1},
	{"   ", "Bananas", 1},
	{"milch", "", 0},
	{"milch", "   ", 0},
	{"milch", "Milch", 1},
	{"MILCH", "  milch  ", 1},
	{"milch", "Milchreis", 0.9},
	{"milch", "Bio Milch", 0.8},
	{"milch", "Frische Milch", 0.8},
	{"milch", "Soja\u00a0Milch", 0.8},
	{"milch", "Ahornmilch", 0.7},
	{"milch", "Mineralwasser leicht", 0.45},
	{"milch", "\u00a0milch\u2003", 1},
	{"milch", "\ufeffmilch", 1},
	{"milch", "Soja\u0085Milch", 0.7},
	{"milch", "Soja\u2028Milch", 0.8},
	{"milch", "Soja-Milch", 0.8},
	{"milch", "Soja--Milch", 0.8},
	{"milch", "Soja\u3000Milch", 0.8},
	{"milch", "Soja\u180eMilch", 0.7},
	{"apfel", "\u00c4pfel", 1},
	{"\u00c4PFEL", "apfel", 1},
	{"apfel", "Apfelsaft", 0.9},
	{"el", "\u00c4pfel", 0.7},
	{"el", "Mehl", 0.5},
	{"el", "Hafermilch", 0.44000000000000006},
	{"mlch", "Milch", 0.56},
	{"mlch", "Vollmilch", 0.48888888888888893},
	{"mlch", "Hafermilch", 0.48000000000000004},
	{"kase", "K\u00e4se", 1},
	{"K\u00c4SE", "K\u00e4se", 1},
	{"kaese", "K\u00e4se", 0},
	{"zuker", "Zucker", 0.5666666666666667},
	{"passiert", "Dose, passiert", 0.8},
	{"dose", "Dose, passiert", 0.9},
	{"strasse", "Stra\u00dfe", 0},
	{"stra\u00dfe", "Stra\u00dfe", 1},
	{"STRASSE", "stra\u00dfe", 0},
	{"\u00df", "Stra\u00dfe", 0.7},
	{"ss", "Stra\u00dfe", 0},
	{"\U0001f34e", "\U0001f34e Apfel", 0.9},
	{"\U0001f34e", "Apfel \U0001f34e", 0.8},
	{"\U0001f34e", "A\U0001f34eB", 0.7},
	{"a\U0001f34e", "aX\U0001f34e", 0},
	{"ab", "a\U0001f34eb", 0.5},
	{"ab", "a\U0001f34e\U0001f34e\U0001f34eb", 0.45},
	{"ab", "a\u00e9b", 0.5333333333333333},
	{"ab", "a\u0301b", 1},
	{"e", "\u00e9", 1},
	{"\u00e9", "e", 1},
	{"e\u0301", "\u00e9", 1},
	{"\u00f1", "nino", 0.9},
	{"nino", "Ni\u00f1o", 1},
	{"i", "\u0130stanbul", 0.9},
	{"istanbul", "\u0130stanbul", 1},
	{"i\u0307stanbul", "\u0130STANBUL", 1},
	{"ist", "\u0130st", 1},
	{"\u03c3", "\u039f\u0394\u039f\u03a3", 0},
	{"\u03bf\u03b4\u03bf\u03c2", "\u039f\u0394\u039f\u03a3", 1},
	{"\u03bf\u03b4\u03bf\u03c3", "\u039f\u0394\u039f\u03a3", 0},
	{"\u03bf\u03b4\u03bf\u03c2", "\u039f\u0394\u039f\u03a3 \u039a\u0391\u0399", 0.9},
	{"\u03a3", "\u03a3", 1},
	{"\u03c2", "A\u03a3", 0.7},
	{"\u03c3", "A\u03a3B", 0.7},
	{"\u03b1\u03c2", "A\u03a3'", 0},
	{"mulled", "Mulled wine keg", 0.9},
	{"mlk", "Mulled wine keg", 0.44000000000000006},
	{"mil", "Buttermilk", 0.7},
	{"xyz", "Bananas", 0},
	{"musli", "M\u00fcsli", 1},
	{"a", "b", 0},
	{"ab", "ba", 0},
	{"abc", "aabbcc", 0.5},
	{"abc", "a b c d e f g h i j", 0.43157894736842106},
	{"x", "xylophone extra long name for ratio", 0.9},
	{"ae", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaae", 0.7},
	{"q", "Quark", 0.9},
	{"\ufb01", "\ufb01sh", 0.9},
	{"fi", "\ufb01sh", 0},
	{"\u01c6", "\u01c5emal", 0.9},
	{"\u01c4", "\u01c6", 1},
	{"\uab70", "\u13a0", 1},
	{"\u03c9", "\u03a9", 1},
	{"k", "K", 1},
	{"milch", "milch\u200b", 0.9},
	{"\u200bmilch", "milch", 0},
	{"m i l c h", "milch", 0},
	{"ab", "a\u0009b", 0.5333333333333333},
	{"b", "a\u000bb", 0.8},
	{"\u00e9", "\u00c9", 1},
	{"\u01f0", "J\u030c", 1},
	{"\ufb00", "FF", 0},
	{"tomaten", "Tomaten", 1},
	{"milch fett", "Milch, fettarm", 0.5428571428571429},
}

var jsLowerTable = []struct{ in, want string }{
	{"\u0130stanbul", "i\u0307stanbul"},
	{"\u039f\u0394\u039f\u03a3", "\u03bf\u03b4\u03bf\u03c2"},
	{"\u039f\u0394\u039f\u03a3 \u039a\u0391\u0399", "\u03bf\u03b4\u03bf\u03c2 \u03ba\u03b1\u03b9"},
	{"A\u03a3'", "a\u03c2'"},
	{"A\u03a3.B", "a\u03c3.b"},
	{"\u03a3", "\u03c3"},
	{"A\u03a3", "a\u03c2"},
	{"\u00c4PFEL", "\u00e4pfel"},
	{"STRASSE", "strasse"},
	{"\u01c5", "\u01c6"},
	{"\u01c4", "\u01c6"},
	{"\u13a0", "\uab70"},
	{"\u1e9e", "\u00df"},
	{"\u216b", "\u217b"},
	{"\u24b6", "\u24d0"},
	{"\U00010400", "\U00010428"},
	{"KELVIN K", "kelvin k"},
	{"\u00c5", "\u00e5"},
	{"\u0391\u03a3\u0301", "\u03b1\u03c2\u0301"},
	{"A\u03a3\u0345", "a\u03c2\u0345"},
	{"\u0391\u03a31", "\u03b1\u03c21"},
	{"\u1f88", "\u1f80"},
	{"\u03a9", "\u03c9"},
}
