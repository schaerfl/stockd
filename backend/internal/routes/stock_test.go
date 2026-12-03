package routes

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func bodyRequest(body string) *http.Request {
	return httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
}

// The JSON body handling of the stock and template handlers (fixed after the
// Go port, 2026-12): like middleware.ParseBody, except that other non-objects
// keep reading as an empty object.
func TestStockBody(t *testing.T) {
	tests := []struct {
		name     string
		body     string
		sanitise bool
		status   int // 0 = accepted
		response string
		wantKeys map[string]any
	}{
		{name: "object", body: `{"name":"Milk"}`, wantKeys: map[string]any{"name": "Milk"}},
		{name: "sanitised", body: `{"name":" <b>Milk</b> "}`, sanitise: true, wantKeys: map[string]any{"name": "Milk"}},
		{name: "unsanitised", body: `{"name":" <b>Milk</b> "}`, wantKeys: map[string]any{"name": " <b>Milk</b> "}},
		{name: "array is an empty object", body: `[1]`, wantKeys: map[string]any{}},
		{name: "scalar is an empty object", body: `7`, sanitise: true, wantKeys: map[string]any{}},
		{name: "null", body: `null`, status: 400, response: `{"error":"Validation failed","details":{}}`},
		{name: "malformed", body: `{oops`, status: 400, response: `{"error":"Invalid JSON"}`},
		{name: "truncated", body: `{"name":"x"`, status: 400, response: `{"error":"Invalid JSON"}`},
		{name: "empty", body: ``, status: 400, response: `{"error":"Invalid JSON"}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, res := stockBody(bodyRequest(tt.body), tt.sanitise)
			if tt.status != 0 {
				if res == nil || res.Status != tt.status || string(res.Body) != tt.response {
					t.Fatalf("got %+v, want %d %s", res, tt.status, tt.response)
				}
				return
			}
			if res != nil {
				t.Fatalf("unexpected response %d %s", res.Status, res.Body)
			}
			if len(got) != len(tt.wantKeys) {
				t.Fatalf("got %v, want %v", got, tt.wantKeys)
			}
			for k, v := range tt.wantKeys {
				if got[k] != v {
					t.Errorf("key %q = %v, want %v", k, got[k], v)
				}
			}
		})
	}
}

// create-list keeps accepting no body at all; only a non-empty body that is
// not valid JSON is refused.
func TestTplOptionalBody(t *testing.T) {
	tests := []struct {
		name    string
		body    string
		wantErr bool
		wantKey string
	}{
		{name: "empty", body: ``},
		{name: "blank", body: " \n\t"},
		{name: "BOM only", body: "\xef\xbb\xbf"},
		{name: "null", body: `null`},
		{name: "object", body: `{"name":"X"}`, wantKey: "name"},
		{name: "array", body: `[1]`},
		{name: "malformed", body: `{oops`, wantErr: true},
		{name: "truncated", body: `{"name":"x"`, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, res := tplOptionalBody(bodyRequest(tt.body))
			if tt.wantErr {
				if res == nil || res.Status != http.StatusBadRequest || string(res.Body) != `{"error":"Invalid JSON"}` {
					t.Fatalf("got %+v, want 400 Invalid JSON", res)
				}
				return
			}
			if res != nil {
				t.Fatalf("unexpected response %d %s", res.Status, res.Body)
			}
			if _, ok := got[tt.wantKey]; tt.wantKey != "" && !ok {
				t.Errorf("missing key %q in %v", tt.wantKey, got)
			}
			if tt.wantKey == "" && len(got) != 0 {
				t.Errorf("got %v, want none", got)
			}
		})
	}
}
