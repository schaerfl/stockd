// Package quickwit ports src/api/lib/quickwit.ts: the optional full-text
// index that narrows search candidates. MySQL stays the source of truth;
// Quickwit only answers "which item names of this household could match this
// query", and the fuzzy matcher still decides the final ranking.
//
// Quickwit is never required: without QUICKWIT_URL (or in demo mode) every
// method is a no-op / returns nil and callers run the pure-SQL search path.
// The same happens when Quickwit is unreachable, slow (1500 ms timeout) or
// errors: every call fails soft, logs once per Client (one per process) and
// degrades to the SQL fallback. There is deliberately no delete path: a stale
// document hydrates to nothing.
package quickwit

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/schaerfl/stockd/backend/internal/fuzzy"
	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// Index is QUICKWIT_INDEX.
const Index = "stockd_items"

// RequestTimeout is REQUEST_TIMEOUT_MS: the bound on every request,
// response body included (AbortSignal.timeout covers the body read too).
const RequestTimeout = 1500 * time.Millisecond

// Doc is QuickwitDoc; field order is the JSON key order.
type Doc struct {
	DocID        string `json:"doc_id"`
	HouseholdID  string `json:"household_id"`
	Name         string `json:"name"`
	Description  string `json:"description"`
	CategoryName string `json:"category_name"`
}

// Client talks to one Quickwit base URL. The zero base URL means "off". Safe
// for concurrent use.
type Client struct {
	base    string
	enabled bool
	http    *http.Client

	logOnce sync.Once
	logf    func(format string, args ...any)
}

// New is getQuickwitUrl() bound into a client: off in demo mode and when
// quickwitURL is empty; otherwise the URL without trailing slashes.
func New(quickwitURL string, demoMode bool) *Client {
	c := &Client{
		http: &http.Client{Timeout: RequestTimeout},
		logf: log.Printf,
	}
	if demoMode || quickwitURL == "" {
		return c
	}
	c.enabled = true
	c.base = strings.TrimRight(quickwitURL, "/")
	return c
}

// Enabled reports whether a Quickwit URL is configured (getQuickwitUrl() !== null).
func (c *Client) Enabled() bool { return c != nil && c.enabled }

// logFailure logs the first failure of this client only.
func (c *Client) logFailure(what string, err error) {
	c.logOnce.Do(func() {
		c.logf("[quickwit] %s failed — search degrades to the SQL fallback. Further failures this process are not logged. %v", what, err)
	})
}

func (c *Client) do(ctx context.Context, method, url, contentType string, body []byte) (*http.Response, error) {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, url, rd)
	if err != nil {
		return nil, err
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	return c.http.Do(req)
}

// drain discards the rest of a response body and closes it so the
// connection can be reused.
func drain(res *http.Response) {
	_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 1<<20)) // best effort; the body is not used
	_ = res.Body.Close()                                        // nothing to do about a close error
}

func ok(status int) bool { return status >= 200 && status <= 299 }

type fieldMapping struct {
	Name      string `json:"name"`
	Type      string `json:"type"`
	Tokenizer string `json:"tokenizer"`
	Fast      bool   `json:"fast,omitempty"`
	Record    string `json:"record,omitempty"`
}

type indexConfig struct {
	Version    string `json:"version"`
	IndexID    string `json:"index_id"`
	DocMapping struct {
		FieldMappings []fieldMapping `json:"field_mappings"`
	} `json:"doc_mapping"`
	SearchSettings struct {
		DefaultSearchFields []string `json:"default_search_fields"`
	} `json:"search_settings"`
	IndexingSettings struct {
		CommitTimeoutSecs int `json:"commit_timeout_secs"`
	} `json:"indexing_settings"`
}

// IndexConfigJSON is the body initQuickwit POSTs to create the index.
func IndexConfigJSON() []byte {
	var cfg indexConfig
	cfg.Version = "0.8"
	cfg.IndexID = Index
	cfg.DocMapping.FieldMappings = []fieldMapping{
		{Name: "doc_id", Type: "text", Tokenizer: "raw", Fast: true},
		{Name: "household_id", Type: "text", Tokenizer: "raw"},
		{Name: "name", Type: "text", Tokenizer: "default", Record: "position"},
		{Name: "description", Type: "text", Tokenizer: "default"},
		{Name: "category_name", Type: "text", Tokenizer: "default"},
	}
	cfg.SearchSettings.DefaultSearchFields = []string{"name", "description", "category_name"}
	cfg.IndexingSettings.CommitTimeoutSecs = 5
	b, err := httpx.Marshal(cfg)
	if err != nil {
		panic(err) // static value: cannot fail
	}
	return b
}

// Init is initQuickwit: make sure the index exists (GET it; on 404 create
// it). No-op when disabled; failures are logged once, never returned.
func (c *Client) Init(ctx context.Context) {
	if !c.Enabled() {
		return
	}
	res, err := c.do(ctx, http.MethodGet, c.base+"/api/v1/indexes/"+Index, "", nil)
	if err != nil {
		c.logFailure("GET index "+Index, err)
		return
	}
	drain(res)
	if ok(res.StatusCode) {
		return
	}
	if res.StatusCode != http.StatusNotFound {
		c.logFailure("GET index "+Index, fmt.Errorf("HTTP %d", res.StatusCode))
		return
	}
	res, err = c.do(ctx, http.MethodPost, c.base+"/api/v1/indexes", "application/json", IndexConfigJSON())
	if err != nil {
		c.logFailure("Create index", err)
		return
	}
	drain(res)
	if !ok(res.StatusCode) {
		c.logFailure("Create index", fmt.Errorf("HTTP %d", res.StatusCode))
	}
}

// isQuerySyntax is QUERY_SYNTAX_CHARS: characters with meaning in
// Quickwit's query language, stripped from user input.
func isQuerySyntax(r rune) bool { return strings.ContainsRune(`+-&|!(){}[]^"~*?:\/`, r) }

// Terms is the term list quickwitSearchNames builds: q split on JS
// whitespace, each term lower-cased with syntax characters removed, empty
// terms dropped, "*" appended.
func Terms(q string) []string {
	var terms []string
	for _, raw := range strings.FieldsFunc(q, fuzzy.IsJSWhitespace) {
		term := strings.Map(func(r rune) rune {
			if isQuerySyntax(r) {
				return -1
			}
			return r
		}, fuzzy.JSLower(raw))
		if term != "" {
			terms = append(terms, term+"*")
		}
	}
	return terms
}

// SearchNames is quickwitSearchNames: the distinct item names (in hit order)
// of the household that Quickwit considers a match for q. nil means "no
// answer" (disabled, no searchable term, or any failure); callers then run
// the SQL path. A non-nil empty slice means Quickwit found nothing.
func (c *Client) SearchNames(ctx context.Context, householdID, q string) []string {
	if !c.Enabled() {
		return nil
	}
	terms := Terms(q)
	// A query with no searchable term would match nothing meaningful; let the
	// caller run the SQL fallback instead.
	if len(terms) == 0 {
		return nil
	}
	queryString := `household_id:"` + householdID + `" AND (` + strings.Join(terms, " OR ") + ")"
	url := c.base + "/api/v1/" + Index + "/search?query=" + EncodeURIComponent(queryString) + "&max_hits=200"
	res, err := c.do(ctx, http.MethodGet, url, "", nil)
	if err != nil {
		c.logFailure("Search", err)
		return nil
	}
	if !ok(res.StatusCode) {
		drain(res)
		c.logFailure("Search", fmt.Errorf("HTTP %d", res.StatusCode))
		return nil
	}
	raw, err := io.ReadAll(res.Body)
	_ = res.Body.Close() // fully read; a close error changes nothing
	if err != nil {
		c.logFailure("Search", err)
		return nil
	}
	names, err := hitNames(raw)
	if err != nil {
		c.logFailure("Search", err)
		return nil
	}
	return names
}

var errBadResponse = errors.New("unexpected search response shape")

// hitNames is the `body.hits ?? []` walk: distinct string names in order.
// Shapes that would make the TS code throw (non-object body, hits not an
// array, a null hit) are errors. A hit without a string name is skipped.
func hitNames(raw []byte) ([]string, error) {
	var body any
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, err
	}
	obj, isObj := body.(map[string]any)
	if !isObj {
		return nil, errBadResponse
	}
	names := []string{}
	hitsVal, has := obj["hits"]
	if !has || hitsVal == nil {
		return names, nil
	}
	hits, isArr := hitsVal.([]any)
	if !isArr {
		return nil, errBadResponse
	}
	seen := map[string]bool{}
	for _, h := range hits {
		if h == nil {
			return nil, errBadResponse
		}
		hit, isObj := h.(map[string]any)
		if !isObj {
			continue
		}
		name, isStr := hit["name"].(string)
		if !isStr || seen[name] {
			continue
		}
		seen[name] = true
		names = append(names, name)
	}
	return names, nil
}

// IndexItems is quickwitIndexItems: POST the docs as NDJSON to the ingest
// endpoint. No-op when disabled or docs is empty; failures are logged once.
// Callers that must not wait run it in a goroutine (fire-and-forget); it is
// bounded by RequestTimeout.
func (c *Client) IndexItems(ctx context.Context, docs []Doc) {
	if !c.Enabled() || len(docs) == 0 {
		return
	}
	lines := make([][]byte, 0, len(docs))
	for _, d := range docs {
		b, err := httpx.Marshal(d)
		if err != nil {
			c.logFailure("Ingest", err)
			return
		}
		lines = append(lines, b)
	}
	res, err := c.do(ctx, http.MethodPost, c.base+"/api/v1/"+Index+"/ingest?commit=auto", "application/x-ndjson", bytes.Join(lines, []byte("\n")))
	if err != nil {
		c.logFailure("Ingest", err)
		return
	}
	drain(res)
	if !ok(res.StatusCode) {
		c.logFailure("Ingest", fmt.Errorf("HTTP %d", res.StatusCode))
	}
}

// EncodeURIComponent is the JS global of that name for well-formed strings:
// every UTF-8 byte is percent-encoded (upper-case hex) except A–Z a–z 0–9
// and - _ . ! ~ * ' ( ).
func EncodeURIComponent(s string) string {
	const hex = "0123456789ABCDEF"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if 'A' <= c && c <= 'Z' || 'a' <= c && c <= 'z' || '0' <= c && c <= '9' || strings.IndexByte("-_.!~*'()", c) >= 0 {
			b.WriteByte(c)
			continue
		}
		b.WriteByte('%')
		b.WriteByte(hex[c>>4])
		b.WriteByte(hex[c&15])
	}
	return b.String()
}
