package quickwit

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"
)

// Ported from src/api/lib/quickwit.test.ts, with an httptest server in
// place of the stubbed fetch.

type call struct {
	method, uri, contentType, body string
}

type fake struct {
	mu    sync.Mutex
	calls []call
}

func (f *fake) recorded() []call {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]call(nil), f.calls...)
}

// newFake starts a server answering every request with handler, recording
// each call. It returns a client pointed at it (with a trailing slash, which
// New must strip) and the recorder.
func newFake(t *testing.T, handler func(w http.ResponseWriter, r *http.Request)) (*Client, *fake) {
	t.Helper()
	f := &fake{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		f.mu.Lock()
		f.calls = append(f.calls, call{r.Method, r.RequestURI, r.Header.Get("Content-Type"), string(body)})
		f.mu.Unlock()
		handler(w, r)
	}))
	t.Cleanup(srv.Close)
	c := New(srv.URL+"/", false)
	c.logf = func(string, ...any) {}
	return c, f
}

func jsonReply(status int, body any) func(http.ResponseWriter, *http.Request) {
	return func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(body)
	}
}

func doc(name string) Doc {
	return Doc{DocID: "h1:" + strings.ToLower(name), HouseholdID: "h1", Name: name}
}

func hits(names ...string) map[string]any {
	h := make([]map[string]string, len(names))
	for i, n := range names {
		h[i] = map[string]string{"name": n}
	}
	return map[string]any{"hits": h}
}

func TestSearchNamesDisabled(t *testing.T) {
	_, f := newFake(t, jsonReply(200, hits()))
	for _, c := range []*Client{New("", false), New("http://quickwit:7280", true), nil} {
		if got := c.SearchNames(context.Background(), "h1", "milk"); got != nil {
			t.Fatalf("got %v, want nil", got)
		}
	}
	if n := len(f.recorded()); n != 0 {
		t.Fatalf("%d calls", n)
	}
}

func TestSearchNamesHitOrder(t *testing.T) {
	c, _ := newFake(t, jsonReply(200, hits("Milk", "Oat Milk")))
	if got := c.SearchNames(context.Background(), "h1", "milk"); !reflect.DeepEqual(got, []string{"Milk", "Oat Milk"}) {
		t.Fatalf("got %v", got)
	}
}

func TestSearchNamesDeduplicates(t *testing.T) {
	c, _ := newFake(t, jsonReply(200, hits("Milk", "Milk", "Oat Milk")))
	if got := c.SearchNames(context.Background(), "h1", "milk"); !reflect.DeepEqual(got, []string{"Milk", "Oat Milk"}) {
		t.Fatalf("got %v", got)
	}
}

func TestSearchNamesEmptyHits(t *testing.T) {
	for _, body := range []any{hits(), map[string]any{}, map[string]any{"hits": nil}} {
		c, _ := newFake(t, jsonReply(200, body))
		got := c.SearchNames(context.Background(), "h1", "milk")
		if got == nil || len(got) != 0 {
			t.Fatalf("body %v: got %#v, want empty non-nil", body, got)
		}
	}
}

func TestSearchNames500(t *testing.T) {
	c, _ := newFake(t, jsonReply(500, map[string]string{"error": "boom"}))
	if got := c.SearchNames(context.Background(), "h1", "milk"); got != nil {
		t.Fatalf("got %v", got)
	}
}

func TestSearchNamesBadBody(t *testing.T) {
	for _, body := range []string{"not json", "null", "[]", `{"hits":{}}`, `{"hits":[null]}`} {
		c, _ := newFake(t, func(w http.ResponseWriter, _ *http.Request) { _, _ = io.WriteString(w, body) })
		if got := c.SearchNames(context.Background(), "h1", "milk"); got != nil {
			t.Fatalf("body %s: got %v", body, got)
		}
	}
}

func TestSearchNamesConnectionRefused(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	base := srv.URL
	srv.Close()
	c := New(base, false)
	logged := 0
	c.logf = func(string, ...any) { logged++ }
	for range 3 {
		if got := c.SearchNames(context.Background(), "h1", "milk"); got != nil {
			t.Fatalf("got %v", got)
		}
	}
	if logged != 1 {
		t.Fatalf("logged %d times, want once per client", logged)
	}
}

func TestSearchNamesTimeout(t *testing.T) {
	release := make(chan struct{})
	c, _ := newFake(t, func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	defer close(release)
	c.http.Timeout = 50 * time.Millisecond
	start := time.Now()
	if got := c.SearchNames(context.Background(), "h1", "milk"); got != nil {
		t.Fatalf("got %v", got)
	}
	if d := time.Since(start); d > 2*time.Second {
		t.Fatalf("took %v", d)
	}
}

func TestSearchNamesNoTerms(t *testing.T) {
	c, f := newFake(t, jsonReply(200, hits()))
	for _, q := range []string{"   ", "(*?):", "\u00a0\ufeff", ""} {
		if got := c.SearchNames(context.Background(), "h1", q); got != nil {
			t.Fatalf("%q: got %v", q, got)
		}
	}
	if n := len(f.recorded()); n != 0 {
		t.Fatalf("%d calls", n)
	}
}

func TestSearchNamesQuery(t *testing.T) {
	c, f := newFake(t, jsonReply(200, hits()))
	c.SearchNames(context.Background(), "house-42", "Oat Milk")
	calls := f.recorded()
	if len(calls) != 1 {
		t.Fatalf("%d calls", len(calls))
	}
	u, err := url.Parse(calls[0].uri)
	if err != nil {
		t.Fatal(err)
	}
	if u.Path != "/api/v1/stockd_items/search" || u.Query().Get("max_hits") != "200" {
		t.Fatalf("uri %s", calls[0].uri)
	}
	if got := u.Query().Get("query"); got != `household_id:"house-42" AND (oat* OR milk*)` {
		t.Fatalf("query %q", got)
	}
	// encodeURIComponent: space as %20, quotes and parens as in JS.
	want := "/api/v1/stockd_items/search?query=household_id%3A%22house-42%22%20AND%20(oat*%20OR%20milk*)&max_hits=200"
	if calls[0].uri != want {
		t.Fatalf("uri %s\nwant %s", calls[0].uri, want)
	}
}

func TestTerms(t *testing.T) {
	cases := map[string][]string{
		"Oat Milk":             {"oat*", "milk*"},
		"  ÄPFEL\u00a0+saft-":  {"äpfel*", "saft*"},
		`a\b/c "d" e:f`:        {"abc*", "d*", "ef*"},
		"(*?):":                nil,
		"x\u0085y":             {"x\u0085y*"}, // NEL is not JS whitespace
		"ΟΔΟΣ\u3000k\ufeff[j]": {"οδος*", "k*", "j*"},
	}
	for in, want := range cases {
		if got := Terms(in); !reflect.DeepEqual(got, want) {
			t.Errorf("Terms(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestEncodeURIComponent(t *testing.T) {
	in := "aZ09-_.!~*'() \"#$%&+,/:;<=>?@[]^`{|}äß🍎"
	want := "aZ09-_.!~*'()%20%22%23%24%25%26%2B%2C%2F%3A%3B%3C%3D%3E%3F%40%5B%5D%5E%60%7B%7C%7D%C3%A4%C3%9F%F0%9F%8D%8E"
	if got := EncodeURIComponent(in); got != want {
		t.Fatalf("got %s", got)
	}
}

func TestIndexItemsNDJSON(t *testing.T) {
	c, f := newFake(t, jsonReply(200, map[string]any{}))
	c.IndexItems(context.Background(), []Doc{doc("Milk"), doc("Bread"), doc("Eggs")})
	calls := f.recorded()
	if len(calls) != 1 {
		t.Fatalf("%d calls", len(calls))
	}
	got := calls[0]
	if got.method != http.MethodPost || got.uri != "/api/v1/stockd_items/ingest?commit=auto" || got.contentType != "application/x-ndjson" {
		t.Fatalf("call %+v", got)
	}
	lines := strings.Split(got.body, "\n")
	if len(lines) != 3 {
		t.Fatalf("%d lines", len(lines))
	}
	var gotNames []string
	for _, l := range lines {
		var d Doc
		if err := json.Unmarshal([]byte(l), &d); err != nil {
			t.Fatal(err)
		}
		gotNames = append(gotNames, d.Name)
	}
	if !reflect.DeepEqual(gotNames, []string{"Milk", "Bread", "Eggs"}) {
		t.Fatalf("names %v", gotNames)
	}
	if lines[0] != `{"doc_id":"h1:milk","household_id":"h1","name":"Milk","description":"","category_name":""}` {
		t.Fatalf("line %s", lines[0])
	}
}

func TestIndexItemsEmpty(t *testing.T) {
	c, f := newFake(t, jsonReply(200, map[string]any{}))
	c.IndexItems(context.Background(), nil)
	if n := len(f.recorded()); n != 0 {
		t.Fatalf("%d calls", n)
	}
}

func TestIndexItemsFailureDoesNotPanic(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	base := srv.URL
	srv.Close()
	c := New(base, false)
	c.logf = func(string, ...any) {}
	c.IndexItems(context.Background(), []Doc{doc("Milk")})
}

func TestInitExistingIndex(t *testing.T) {
	c, f := newFake(t, jsonReply(200, map[string]any{}))
	c.Init(context.Background())
	calls := f.recorded()
	if len(calls) != 1 || calls[0].method != http.MethodGet || calls[0].uri != "/api/v1/indexes/stockd_items" {
		t.Fatalf("calls %+v", calls)
	}
}

func TestInitCreatesMissingIndex(t *testing.T) {
	c, f := newFake(t, func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			w.WriteHeader(http.StatusNotFound)
		}
	})
	c.Init(context.Background())
	calls := f.recorded()
	if len(calls) != 2 {
		t.Fatalf("calls %+v", calls)
	}
	post := calls[1]
	if post.method != http.MethodPost || post.uri != "/api/v1/indexes" || post.contentType != "application/json" {
		t.Fatalf("post %+v", post)
	}
	want := `{"version":"0.8","index_id":"stockd_items","doc_mapping":{"field_mappings":[` +
		`{"name":"doc_id","type":"text","tokenizer":"raw","fast":true},` +
		`{"name":"household_id","type":"text","tokenizer":"raw"},` +
		`{"name":"name","type":"text","tokenizer":"default","record":"position"},` +
		`{"name":"description","type":"text","tokenizer":"default"},` +
		`{"name":"category_name","type":"text","tokenizer":"default"}]},` +
		`"search_settings":{"default_search_fields":["name","description","category_name"]},` +
		`"indexing_settings":{"commit_timeout_secs":5}}`
	if post.body != want {
		t.Fatalf("body %s", post.body)
	}
}

func TestInitOtherStatusDoesNotCreate(t *testing.T) {
	c, f := newFake(t, jsonReply(503, map[string]any{}))
	logged := ""
	c.logf = func(format string, args ...any) { logged = fmt.Sprintf(format, args...) }
	c.Init(context.Background())
	if n := len(f.recorded()); n != 1 {
		t.Fatalf("%d calls", n)
	}
	if !strings.Contains(logged, "GET index stockd_items failed") || !strings.Contains(logged, "HTTP 503") {
		t.Fatalf("log %q", logged)
	}
}

func TestInitDisabledNoRequest(t *testing.T) {
	New("", false).Init(context.Background())
	New("http://127.0.0.1:1", true).Init(context.Background())
}
