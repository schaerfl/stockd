// Package product names the product behind a barcode with the help of Open Food
// Facts, a free and open product database.
package product

import (
	"context"
	"encoding/json"
	"errors"
	"html"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"
)

var (
	// ErrUnknown: the database does not have the product, or has no name for it.
	ErrUnknown = errors.New("product: unknown barcode")
	// ErrUnavailable: the database did not give a usable answer.
	ErrUnavailable = errors.New("product: lookup failed")
)

const (
	apiBase      = "https://world.openfoodfacts.org"
	timeout      = 6 * time.Second // below REQUEST_TIMEOUT_MS's default of 10 s
	maxBody      = 256 << 10
	maxText      = 200 // the column width of item names
	maxRedirects = 3
	userAgent    = "Stockd (self-hosted shopping list)"
)

// Product is what is printed on the pack. Name is never empty.
type Product struct {
	Name    string `json:"name"`
	Brand   string `json:"brand"`
	Generic string `json:"generic"` // what it is, e.g. "Nuss-Nougat-Creme"
	Amount  string `json:"amount"`  // e.g. "400 g"
}

var client = &http.Client{
	Timeout: timeout,
	CheckRedirect: func(_ *http.Request, via []*http.Request) error {
		if len(via) >= maxRedirects {
			return errors.New("product: too many redirects")
		}
		return nil
	},
}

// Normalise returns code as an EAN-13 or EAN-8, or false when it is neither or
// its check digit is wrong. A 12-digit UPC is an EAN-13 with a leading zero.
func Normalise(code string) (string, bool) {
	if len(code) == 12 {
		code = "0" + code
	}
	if len(code) != 8 && len(code) != 13 {
		return "", false
	}
	sum := 0
	for i, r := range code {
		if r < '0' || r > '9' {
			return "", false
		}
		weight := 1
		if (len(code)-i)%2 == 0 { // every second digit, the check digit counts once
			weight = 3
		}
		sum += int(r-'0') * weight
	}
	return code, sum%10 == 0 && strings.Trim(code, "0") != ""
}

// Lookup asks Open Food Facts for a normalised code. lang is "de" or "en".
func Lookup(ctx context.Context, code, lang string) (*Product, error) {
	return lookup(ctx, apiBase, code, lang)
}

func lookup(ctx context.Context, base, code, lang string) (*Product, error) {
	fields := "product_name,product_name_" + lang + ",generic_name,generic_name_" + lang + ",brands,quantity"
	u := base + "/api/v2/product/" + url.PathEscape(code) + "?fields=" + url.QueryEscape(fields)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, ErrUnavailable
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "application/json")
	res, err := client.Do(req)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotFound {
		return nil, ErrUnknown
	}
	if res.StatusCode != http.StatusOK {
		return nil, ErrUnavailable
	}
	var answer struct {
		Status  int            `json:"status"`
		Product map[string]any `json:"product"`
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, maxBody)).Decode(&answer); err != nil {
		return nil, ErrUnavailable
	}
	if answer.Status != 1 {
		return nil, ErrUnknown
	}
	field := func(names ...string) string {
		for _, n := range names {
			if s, _ := answer.Product[n].(string); s != "" {
				if s = clean(s); s != "" {
					return s
				}
			}
		}
		return ""
	}
	brand, _, _ := strings.Cut(field("brands"), ",")
	p := &Product{
		Name:    field("product_name_"+lang, "product_name"),
		Brand:   strings.TrimSpace(brand),
		Generic: field("generic_name_"+lang, "generic_name"),
		Amount:  field("quantity"),
	}
	if p.Name == "" {
		p.Name = p.Generic
	}
	if p.Name == "" {
		return nil, ErrUnknown
	}
	return p, nil
}

// clean turns a value anyone may have typed into one line of plain text.
func clean(s string) string {
	s = strings.Join(strings.Fields(strings.ToValidUTF8(html.UnescapeString(s), "")), " ")
	if utf8.RuneCountInString(s) > maxText {
		s = strings.TrimSpace(string([]rune(s)[:maxText]))
	}
	return s
}
