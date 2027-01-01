package recipe

import (
	"encoding/json"
	"html"
	"regexp"
	"strconv"
	"strings"
)

// Recipe is what a page says about its dish. The ingredient lines are as the
// site wrote them ("2 EL Olivenöl"); the app splits them.
type Recipe struct {
	Title       string   `json:"title"`
	Servings    *int     `json:"servings"`
	Ingredients []string `json:"ingredients"`
}

const (
	maxIngredients = 100
	maxLineRunes   = 300
	maxTitleRunes  = 200
	maxServings    = 100
	// Decoding takes many times the size of the text. Real recipes have a few
	// kilobytes, so a larger block is skipped instead of filling the memory.
	maxBlockBytes = 512 << 10
)

var (
	ldScript  = regexp.MustCompile(`(?is)<script\b[^>]*\btype\s*=\s*["']?application/ld\+json\b[^>]*>(.*?)</script\s*>`)
	tag       = regexp.MustCompile(`<[^<>]*>`)
	number    = regexp.MustCompile(`\d+`)
	lineBreak = regexp.MustCompile(`(?i)<br\s*/?>|</li>|\r?\n`)
)

// Parse returns the first recipe with ingredients in the page's JSON-LD
// blocks, or nil.
func Parse(page string) *Recipe {
	for _, m := range ldScript.FindAllStringSubmatch(page, -1) {
		if len(m[1]) > maxBlockBytes {
			continue
		}
		v, ok := decode(m[1])
		if !ok {
			continue
		}
		if r := find(v); r != nil {
			return r
		}
	}
	return nil
}

func decode(raw string) (any, bool) {
	raw = strings.TrimSpace(raw)
	raw = strings.TrimSuffix(strings.TrimPrefix(raw, "<!--"), "-->")
	raw = strings.TrimSuffix(strings.TrimPrefix(strings.TrimSpace(raw), "//<![CDATA["), "//]]>")
	var v any
	if json.Unmarshal([]byte(raw), &v) == nil {
		return v, true
	}
	// The most common mistake on real pages: line breaks and tabs inside
	// strings, which JSON forbids. As blanks they do no harm anywhere.
	fixed := strings.Map(func(r rune) rune {
		if r < 0x20 {
			return ' '
		}
		return r
	}, raw)
	if json.Unmarshal([]byte(fixed), &v) == nil {
		return v, true
	}
	return nil, false
}

// find walks the document: the recipe may be the root, one of several roots,
// in an @graph or the mainEntity of a page.
func find(v any) *Recipe {
	switch t := v.(type) {
	case []any:
		for _, e := range t {
			if r := find(e); r != nil {
				return r
			}
		}
	case map[string]any:
		if isRecipe(t["@type"]) {
			if r := read(t); r != nil {
				return r
			}
		}
		for _, key := range []string{"@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"} {
			if r := find(t[key]); r != nil {
				return r
			}
		}
	}
	return nil
}

func isRecipe(t any) bool {
	switch t := t.(type) {
	case string:
		return t == "Recipe" || strings.HasSuffix(t, "schema.org/Recipe")
	case []any:
		for _, e := range t {
			if isRecipe(e) {
				return true
			}
		}
	}
	return false
}

func read(m map[string]any) *Recipe {
	r := &Recipe{Ingredients: []string{}}
	if s, ok := m["name"].(string); ok {
		r.Title = clean(s, maxTitleRunes)
	}
	r.Servings = servings(m["recipeYield"])
	if r.Servings == nil {
		r.Servings = servings(m["yield"])
	}
	lines := m["recipeIngredient"]
	if lines == nil {
		lines = m["ingredients"] // the property's name until 2016
	}
	add := func(s string) {
		if s = clean(s, maxLineRunes); s != "" && len(r.Ingredients) < maxIngredients {
			r.Ingredients = append(r.Ingredients, s)
		}
	}
	switch t := lines.(type) {
	case string:
		for _, s := range lineBreak.Split(t, -1) {
			add(s)
		}
	case []any:
		for _, e := range t {
			if s, ok := e.(string); ok {
				add(s)
			}
		}
	}
	if len(r.Ingredients) == 0 {
		return nil
	}
	return r
}

// servings reads "4", 4, "4 Portionen", "Für 4 Personen" or a list of those.
func servings(v any) *int {
	switch t := v.(type) {
	case float64:
		if n := int(t); n >= 1 && n <= maxServings {
			return &n
		}
	case string:
		if n, err := strconv.Atoi(number.FindString(t)); err == nil && n >= 1 && n <= maxServings {
			return &n
		}
	case []any:
		for _, e := range t {
			if n := servings(e); n != nil {
				return n
			}
		}
	}
	return nil
}

// clean makes one line of plain text: entities (some sites escape twice) and
// tags gone, blanks collapsed, at most limit characters.
func clean(s string, limit int) string {
	s = html.UnescapeString(html.UnescapeString(s))
	s = strings.Join(strings.Fields(tag.ReplaceAllString(s, " ")), " ")
	if r := []rune(s); len(r) > limit {
		s = strings.TrimSpace(string(r[:limit]))
	}
	return s
}
