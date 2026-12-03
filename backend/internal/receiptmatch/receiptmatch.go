// Package receiptmatch matches OCR receipt lines against shopping-list item
// names. It is a port of src/api/lib/receiptMatch.ts and is deliberately
// conservative: a wrong auto-tick is worse than a missed one. Only exact or
// prefix-level agreement on the normalized name scores high enough; a bare
// substring ("contains") never matches on its own, and any line two
// different items could claim is left unmatched.
package receiptmatch

import (
	"regexp"
	"slices"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/fuzzy"
)

// Candidate is a list item a receipt line may claim.
type Candidate struct {
	ID   string
	Name string
}

// Match is one claimed pair: indices into the lines and items passed to
// MatchLines, and the score that decided it.
type Match struct {
	Line  int
	Item  int
	Score int
}

// Result is matchReceiptLines' answer: the claimed pairs in claim order
// (so ordered by score, not by line order) and the names of the lines no
// item claimed (or claimed ambiguously), in line order.
type Result struct {
	Matched   []Match
	Unmatched []string
}

// Threshold is the lowest score that ticks a line: exact/stem-equal and
// startsWith qualify, contains-only does not.
const Threshold = 75

// Tokens that only describe a pack size or quantity, e.g. "1kg", "500 g",
// "3,5%", "6er". The expressions are the TS ones (case-insensitive); after
// normalisation a token only holds [a-z0-9], so the "stück" alternative and
// the separator forms can never match, exactly as in TS.
var (
	quantityToken = regexp.MustCompile(`(?i)^[0-9]+(?:[.,][0-9]+)?\s*(kg|g|gr|l|ml|cl|stk|stueck|stück|pack|pkg|er|x|%)?$`)
	unitToken     = regexp.MustCompile(`(?i)^(kg|g|gr|l|ml|cl|stk|stueck|stück|pack|pkg)$`)
)

// NormalizeName lower-cases, harmonizes umlauts both ways, drops
// punctuation and pack-size tokens (normalizeName).
func NormalizeName(raw string) string {
	s := fuzzy.JSLower(raw)
	s = strings.NewReplacer("ä", "a", "ö", "o", "ü", "u", "ß", "ss").Replace(s)
	// OCR and manual entry disagree on umlaut spelling ("Müller" vs
	// "Mueller"): collapse the digraph forms onto the same single vowel.
	// Sequential replaces, like the three chained .replace(/../g) calls.
	s = strings.ReplaceAll(s, "ae", "a")
	s = strings.ReplaceAll(s, "oe", "o")
	s = strings.ReplaceAll(s, "ue", "u")

	// [^a-z0-9\s] → ' ', then split on whitespace: every character outside
	// a-z0-9 separates tokens, whether it was whitespace or not.
	tokens := strings.FieldsFunc(s, func(r rune) bool {
		return !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9')
	})
	kept := tokens[:0]
	for _, t := range tokens {
		if quantityToken.MatchString(t) || unitToken.MatchString(t) {
			continue
		}
		kept = append(kept, t)
	}
	return strings.Join(kept, " ")
}

// stemEqual is prefix-tolerant equality: "tomate" vs "tomaten".
func stemEqual(a, b string) bool {
	if a == b {
		return true
	}
	shorter, longer := a, b
	if len(a) > len(b) {
		shorter, longer = b, a
	}
	return len(shorter) >= 4 && strings.HasPrefix(longer, shorter)
}

// pairScore scores two normalised names (all ASCII, so byte length is the
// JS string length).
func pairScore(a, b string) int {
	if a == "" || b == "" {
		return 0
	}
	if a == b {
		return 100
	}

	aTokens := strings.Split(a, " ")
	bTokens := strings.Split(b, " ")
	if len(aTokens) == len(bTokens) {
		all := true
		for i, t := range aTokens {
			if !stemEqual(t, bTokens[i]) {
				all = false
				break
			}
		}
		if all {
			return 90
		}
	}

	shorter, longer := a, b
	if len(a) > len(b) {
		shorter, longer = b, a
	}
	if len(shorter) >= 5 && strings.HasPrefix(longer, shorter) {
		return 75
	}
	if len(shorter) >= 5 && strings.Contains(longer, shorter) {
		return 60
	}
	return 0
}

// ScoreLine is the best similarity between an OCR line and a list item name
// (0-100).
func ScoreLine(line, itemName string) int {
	return pairScore(NormalizeName(line), NormalizeName(itemName))
}

// MatchLines assigns receipt lines (by name) to list items. Greedy by
// descending score; each item can be claimed once. A line is dropped when it
// has no candidate at or above Threshold or when two different items tie for
// it.
func MatchLines(lines []string, items []Candidate) Result {
	type scoredPair struct{ line, item, score int }
	var scored []scoredPair
	for li, line := range lines {
		for ii, item := range items {
			if score := ScoreLine(line, item.Name); score >= Threshold {
				scored = append(scored, scoredPair{li, ii, score})
			}
		}
	}
	// Array.prototype.sort is stable: ties keep line order, then item order.
	slices.SortStableFunc(scored, func(a, b scoredPair) int { return b.score - a.score })

	matched := []Match{}
	claimedItems := map[string]bool{}
	claimedLines := map[int]bool{}
	ambiguousLines := map[int]bool{}

	for _, p := range scored {
		item := items[p.item]
		if claimedLines[p.line] || claimedItems[item.ID] || ambiguousLines[p.line] {
			continue
		}
		// Ambiguity: another unclaimed item scores the same for this line.
		tie := false
		for _, c := range scored {
			if c.line == p.line && items[c.item].ID != item.ID && c.score == p.score && !claimedItems[items[c.item].ID] {
				tie = true
				break
			}
		}
		if tie {
			ambiguousLines[p.line] = true
			continue
		}
		matched = append(matched, Match{Line: p.line, Item: p.item, Score: p.score})
		claimedLines[p.line] = true
		claimedItems[item.ID] = true
	}

	unmatched := []string{}
	for i, name := range lines {
		if !claimedLines[i] {
			unmatched = append(unmatched, name)
		}
	}
	return Result{Matched: matched, Unmatched: unmatched}
}
