package httpx

import (
	"io"
	"math"
	"net/http/httptest"
	"testing"
	"time"
)

func TestMarshalLikeJSONStringify(t *testing.T) {
	ls := string(rune(0x2028))
	tests := []struct {
		in   any
		want string
	}{
		{map[string]string{"a": "<b>&</b>"}, `{"a":"<b>&</b>"}`},
		{"x" + ls + "y", `"x` + ls + `y"`},
		{"\\" + "u2028", `"\\` + `u2028"`},
		{Obj{{"z", 1}, {"a", nil}}, `{"z":1,"a":null}`},
		{JSTime(time.Date(2026, 12, 2, 10, 11, 12, 0, time.UTC)), `"2026-12-02T10:11:12.000Z"`},
		{NullJSTime{}, `null`},
		{1e21, `1e+21`},
	}
	for _, tt := range tests {
		got, err := Marshal(tt.in)
		if err != nil || string(got) != tt.want {
			t.Errorf("Marshal(%#v) = %s, %v; want %s", tt.in, got, err, tt.want)
		}
	}
}

func TestParseCookies(t *testing.T) {
	c := ParseCookies("a=1; session= abc=def ;b; session2=x")
	if c["session"] != "abc=def" || c["a"] != "1" || c["b"] != "" || c["session2"] != "x" {
		t.Errorf("ParseCookies = %v", c)
	}
}

func TestReadJSON(t *testing.T) {
	for body, ok := range map[string]bool{"{bad": false, "": false, `{"email": "a@b.c",}`: false, "null x": false, "\xef\xbb\xbf{}": true, " [1] ": true, "null": true} {
		r := httptest.NewRequest("POST", "/", nil)
		r.Body = nopBody{body: []byte(body)}
		_, res := ReadJSON(r)
		if (res == nil) != ok {
			t.Errorf("ReadJSON(%q): ok=%v", body, res == nil)
		}
		if res != nil && string(res.Body) != `{"error":"Invalid JSON"}` {
			t.Errorf("body %s", res.Body)
		}
	}
}

type nopBody struct{ body []byte }

func (b nopBody) Read(p []byte) (int, error) { return copy(p, b.body), io.EOF }
func (b nopBody) Close() error               { return nil }

func TestJSSubstring(t *testing.T) {
	apple := string(rune(0x1F34E))
	if got := JSSubstring("ab"+apple, 3); got != "ab"+string(rune(0xFFFD)) {
		t.Errorf("split surrogate pair: %q", got)
	}
	if got := JSSubstring("ab"+apple, 4); got != "ab"+apple {
		t.Errorf("full pair: %q", got)
	}
	if JSLength("ab"+apple) != 4 {
		t.Error("JSLength")
	}
}

func TestReadJSONNumbersLikeJSONParse(t *testing.T) {
	read := func(body string) (any, *Response) {
		r := httptest.NewRequest("POST", "/", nil)
		r.Body = nopBody{body: []byte(body)}
		return ReadJSON(r)
	}
	v, res := read(`{"a":1e400,"b":[-1e400,1e-400,2.5]}`)
	if res != nil {
		t.Fatalf("out-of-range numbers are valid JSON: %s", res.Body)
	}
	m := v.(map[string]any)
	b := m["b"].([]any)
	if !math.IsInf(m["a"].(float64), 1) || !math.IsInf(b[0].(float64), -1) || b[1].(float64) != 0 || b[2].(float64) != 2.5 {
		t.Errorf("numbers = %v", v)
	}
	for _, bad := range []string{"1 2", "{} {}", "[1]]", "null x", `{"a":1}x`} {
		if _, res := read(bad); res == nil {
			t.Errorf("ReadJSON(%q) accepted trailing data", bad)
		}
	}
}
