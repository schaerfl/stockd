package product

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNormalise(t *testing.T) {
	for in, want := range map[string]string{
		"3017620422003": "3017620422003",
		"4001686301555": "4001686301555",
		"96385074":      "96385074",
		"036000291452":  "0036000291452",
		"3017620422004": "", "96385075": "", "0000000000000": "", "00000000": "",
		"": "", "301762042200": "", "30176204220031": "", "301762042200x": "", "３017620422003": "",
	} {
		got, ok := Normalise(in)
		if ok != (want != "") || (ok && got != want) {
			t.Errorf("Normalise(%q) = %q, %v; want %q", in, got, ok, want)
		}
	}
}

func TestLookup(t *testing.T) {
	var body string
	status := http.StatusOK
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v2/product/3017620422003" || !strings.Contains(r.URL.Query().Get("fields"), "product_name_de") || r.UserAgent() != userAgent {
			t.Errorf("unexpected request %s, agent %q", r.URL, r.UserAgent())
		}
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer srv.Close()

	for _, c := range []struct {
		name, body string
		status     int
		want       Product
		err        error
	}{
		{"full", `{"status":1,"product":{"product_name":"Nutella FR","product_name_de":" Nutella ","generic_name_de":"Nuss-Nougat-Creme","brands":"Ferrero, Nutella","quantity":"400 g"}}`, 200,
			Product{"Nutella", "Ferrero", "Nuss-Nougat-Creme", "400 g"}, nil},
		{"other language", `{"status":1,"product":{"product_name":"Lait","product_name_de":""}}`, 200, Product{Name: "Lait"}, nil},
		{"only what it is", `{"status":1,"product":{"generic_name":"Milk &amp; honey\n drink"}}`, 200, Product{Name: "Milk & honey drink", Generic: "Milk & honey drink"}, nil},
		{"long", `{"status":1,"product":{"product_name":"` + strings.Repeat("ä", 500) + `"}}`, 200, Product{Name: strings.Repeat("ä", 200)}, nil},
		{"odd types", `{"status":1,"product":{"product_name":"X","brands":["a"],"quantity":5}}`, 200, Product{Name: "X"}, nil},
		{"no name", `{"status":1,"product":{"brands":"Ferrero"}}`, 200, Product{}, ErrUnknown},
		{"not found", `{"status":0}`, 200, Product{}, ErrUnknown},
		{"not found as 404", `{"status":0}`, 404, Product{}, ErrUnknown},
		{"too many requests", ``, 429, Product{}, ErrUnavailable},
		{"no JSON", `<html>`, 200, Product{}, ErrUnavailable},
	} {
		body, status = c.body, c.status
		got, err := lookup(context.Background(), srv.URL, "3017620422003", "de")
		if !errors.Is(err, c.err) || (err == nil && *got != c.want) {
			t.Errorf("%s: got %+v, %v", c.name, got, err)
		}
	}
	srv.Close()
	if _, err := lookup(context.Background(), srv.URL, "3017620422003", "de"); !errors.Is(err, ErrUnavailable) {
		t.Errorf("server down: %v", err)
	}
}
