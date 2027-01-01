package recipe

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func page(ld string) string {
	return `<!doctype html><html><head><script type="application/ld+json">` + ld + `</script></head><body></body></html>`
}

func TestParse(t *testing.T) {
	four := 4
	want := &Recipe{Title: "Linsensuppe", Servings: &four, Ingredients: []string{"250 g Linsen", "2 EL Öl"}}
	const body = `"name":"Linsensuppe","recipeYield":"4 Portionen","recipeIngredient":["250 g Linsen","2 EL &Ouml;l"]`
	for name, html := range map[string]string{
		"root":            page(`{"@type":"Recipe",` + body + `}`),
		"list":            page(`[{"@type":"Organization"},{"@type":"Recipe",` + body + `}]`),
		"graph":           page(`{"@graph":[{"@type":"WebPage"},{"@type":["Recipe","NewsArticle"],` + body + `}]}`),
		"main entity":     page(`{"@type":"WebPage","mainEntity":{"@type":"http://schema.org/Recipe",` + body + `}}`),
		"second block":    page(`{"@type":"WebSite"}`) + page(`{"@type":"Recipe",`+body+`}`),
		"after a bad one": page(`{oops`) + page(`{"@type":"Recipe",`+body+`}`),
		"line break in a string": page(`{"@type":"Recipe","description":"one
two",` + body + `}`),
		"attribute order": `<script data-x="1" class='y' type='application/ld+json' id=z>{"@type":"Recipe",` + body + `}</script>`,
		"yield list":      page(`{"@type":"Recipe","name":"Linsensuppe","recipeYield":["4","4 bowls"],"recipeIngredient":["<b>250 g</b> Linsen"," 2  EL &amp;Ouml;l ",""]}`),
		"one string":      page(`{"@type":"Recipe","name":"Linsensuppe","recipeYield":4,"ingredients":"250 g Linsen<br>2 EL Öl"}`),
	} {
		if got := Parse(html); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: got %+v", name, got)
		}
	}
	for name, html := range map[string]string{
		"nothing":        "<html></html>",
		"no ingredients": page(`{"@type":"Recipe","name":"x","recipeIngredient":[]}`),
		"other types":    page(`{"@type":"Product","recipeIngredient":["a"]}`),
		"odd types":      page(`{"@type":"Recipe","name":7,"recipeIngredient":[1,null,{}]}`),
	} {
		if got := Parse(html); got != nil {
			t.Errorf("%s: got %+v, want nil", name, got)
		}
	}
}

func TestParseLimits(t *testing.T) {
	long := `"` + strings.Repeat("ä", 1000) + `"`
	r := Parse(page(`{"@type":"Recipe","recipeYield":"9999","recipeIngredient":[` + strings.Repeat(long+",", 200) + long + `]}`))
	if r == nil || len(r.Ingredients) != maxIngredients || len([]rune(r.Ingredients[0])) != maxLineRunes || r.Servings != nil {
		t.Fatalf("limits not applied: %+v", r)
	}
	// A huge block is not decoded, a normal one after it still is.
	huge := page(`{"@type":"Recipe","recipeIngredient":["1 egg"],"x":"` + strings.Repeat("x", maxBlockBytes) + `"}`)
	if r := Parse(huge); r != nil {
		t.Errorf("huge block: got %+v, want nil", r)
	}
	if r := Parse(huge + page(`{"@type":"Recipe","recipeIngredient":["2 eggs"]}`)); r == nil || r.Ingredients[0] != "2 eggs" {
		t.Errorf("block after a huge one: got %+v", r)
	}
}

func TestPublicAddr(t *testing.T) {
	for s, want := range map[string]bool{
		"93.184.216.34": true, "::ffff:93.184.216.34": true,
		"2606:2800:220:1::1": false, // global, but perhaps a device behind our own router
		"127.0.0.1":          false, "10.1.2.3": false, "172.16.0.1": false, "192.168.1.1": false, "169.254.169.254": false,
		"100.64.0.1": false, "0.0.0.0": false, "224.0.0.1": false, "255.255.255.255": false, "198.18.0.1": false,
		"::1": false, "::": false, "fe80::1": false, "fd00::1": false, "::ffff:192.168.1.1": false,
		"64:ff9b::c0a8:101": false, "2002:c0a8:101::1": false, "2001:db8::1": false, "::192.168.1.1": false,
	} {
		if got := publicAddr(netip.MustParseAddr(s)); got != want {
			t.Errorf("publicAddr(%s) = %v", s, got)
		}
	}
}

func TestParseURL(t *testing.T) {
	for raw, want := range map[string]string{
		" https://example.com/a?b=c#top ": "https://example.com/a?b=c",
		"example.com/rezept":              "https://example.com/rezept",
		"http://example.com":              "http://example.com",
	} {
		u, err := ParseURL(raw)
		if err != nil || u.String() != want {
			t.Errorf("ParseURL(%q) = %v, %v", raw, u, err)
		}
	}
	for _, raw := range []string{"", "file:///etc/passwd", "ftp://example.com", "https://u:p@example.com", "localhost/x", "https://", "javascript:alert(1)", "https://e.com/" + strings.Repeat("a", 3000)} {
		if u, err := ParseURL(raw); err == nil {
			t.Errorf("ParseURL(%q) = %v, want an error", raw, u)
		}
	}
}

func TestImport(t *testing.T) {
	open := newClient(nil) // the test server is on 127.0.0.1
	hits := 0
	mux := http.NewServeMux()
	mux.HandleFunc("/ok", func(w http.ResponseWriter, r *http.Request) {
		hits++
		w.Write([]byte(page(`{"@type":"Recipe","name":"K` + "\xe4" + `se","recipeIngredient":["1 Ei"]}`))) // Latin-1
	})
	mux.HandleFunc("/moved", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/ok", http.StatusFound) })
	mux.HandleFunc("/loop", func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, "/loop", http.StatusFound) })
	mux.HandleFunc("/empty", func(w http.ResponseWriter, r *http.Request) {})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	at := func(path string) *url.URL {
		u, _ := url.Parse(srv.URL + path)
		return u
	}
	ctx := context.Background()

	for _, path := range []string{"/ok", "/moved"} {
		if r, err := importWith(ctx, open, at(path)); err != nil || r.Title != "Käse" {
			t.Errorf("%s: %+v, %v", path, r, err)
		}
	}
	for path, want := range map[string]error{"/loop": ErrUnreachable, "/none": ErrUnreachable, "/empty": ErrNoRecipe} {
		if _, err := importWith(ctx, open, at(path)); !errors.Is(err, want) {
			t.Errorf("%s: %v, want %v", path, err, want)
		}
	}

	// The real client must not even connect to it.
	hits = 0
	if _, err := Import(ctx, at("/ok")); !errors.Is(err, ErrUnreachable) || hits != 0 {
		t.Errorf("a local address was contacted: %v, %d requests", err, hits)
	}
}

func TestImportLimitsHowManyRunAtOnce(t *testing.T) {
	var now, most atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := now.Add(1)
		defer now.Add(-1)
		for old := most.Load(); n > old && !most.CompareAndSwap(old, n); old = most.Load() {
		}
		time.Sleep(30 * time.Millisecond)
		w.Write([]byte(page(`{"@type":"Recipe","name":"x","recipeIngredient":["1 Ei"]}`)))
	}))
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	var wg sync.WaitGroup
	for range 4 * maxAtOnce {
		wg.Go(func() {
			if _, err := importWith(context.Background(), newClient(nil), u); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if most.Load() > maxAtOnce {
		t.Errorf("%d at once, want at most %d", most.Load(), maxAtOnce)
	}

	// With every place taken, a request gives up when its time is over.
	for range maxAtOnce {
		slots <- struct{}{}
	}
	defer func() {
		for range maxAtOnce {
			<-slots
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := importWith(ctx, newClient(nil), u); !errors.Is(err, ErrUnreachable) {
		t.Errorf("waited in vain: %v, want ErrUnreachable", err)
	}
}
