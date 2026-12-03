package middleware

import (
	"encoding/json"
	"math"
	"regexp"
	"testing"

	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// The expected details were produced by zod 4 (z.flattenError(...).fieldErrors)
// for the equivalent TS schema:
//
//	z.object({
//	  a: z.string().min(3).max(5).regex(/^[a-z]+$/),
//	  b: z.array(z.guid()).min(2).max(3).optional(),
//	  c: z.number().int().optional(),
//	  d: z.string().length(4).regex(/^\d+$/).optional(),
//	  e: z.email().max(10).optional(),
//	  f: z.number().positive().max(99999).optional(),
//	})
var testSchema = Object(
	Field("a", String().Min(3).Max(5).Regex(regexp.MustCompile(`^[a-z]+$`), `/^[a-z]+$/`)),
	Field("b", Array(String().GUID()).Min(2).Max(3).Optional()),
	Field("c", Number().Int().Optional()),
	Field("d", String().Length(4).Regex(regexp.MustCompile(`^\d+$`), `/^\d+$/`).Optional()),
	Field("e", String().Email().Max(10).Optional()),
	Field("f", Number().Positive().Max(99999).Optional()),
)

func TestValidateMatchesZod(t *testing.T) {
	tests := []struct{ in, want string }{
		{`{"a":[]}`, `{"a":["Invalid input: expected string, received array","Too small: expected array to have >=3 items"]}`},
		{`{"a":[1,2,3,4,5,6]}`, `{"a":["Invalid input: expected string, received array","Too big: expected array to have <=5 items"]}`},
		{`{"a":"AB"}`, `{"a":["Too small: expected string to have >=3 characters","Invalid string: must match pattern /^[a-z]+$/"]}`},
		{`{"a":"abc","b":["x","y","z","w"]}`, `{"b":["Invalid GUID","Invalid GUID","Invalid GUID","Invalid GUID","Too big: expected array to have <=3 items"]}`},
		{`{"a":"abc","b":"x"}`, `{"b":["Invalid input: expected array, received string","Too small: expected string to have >=2 characters"]}`},
		{`{"a":"abc","c":1.5}`, `{"c":["Invalid input: expected int, received number"]}`},
		{`{"a":"abc","c":"1"}`, `{"c":["Invalid input: expected number, received string"]}`},
		{`{"a":"abc","d":"12a"}`, `{"d":["Too small: expected string to have exactly 4 characters","Invalid string: must match pattern /^\\d+$/"]}`},
		{`{"a":"abc","d":[1,2,3,4,5]}`, `{"d":["Invalid input: expected string, received array","Too big: expected array to have exactly 4 items"]}`},
		{`{"a":"abc","e":"bad"}`, `{"e":["Invalid email address"]}`},
		{`{"a":"abc","e":"aaaaaaa@bbbbbb.cc"}`, `{"e":["Too big: expected string to have <=10 characters"]}`},
		{`{"a":"abc","f":-1}`, `{"f":["Too small: expected number to be >0"]}`},
		{`{"a":"abc","f":1e6}`, `{"f":["Too big: expected number to be <=99999"]}`},
		{`{"a":"abc","c":1152921504606846976}`, `{"c":["Too big: expected int to be <=9007199254740991"]}`},
		{`{"a":{"length":1}}`, `{"a":["Invalid input: expected string, received object","Too small: expected unknown to be >=3"]}`},
		{`{"a":"abc","b":[5]}`, `{"b":["Invalid input: expected string, received number","Too small: expected array to have >=2 items"]}`},
		{`{}`, `{"a":["Invalid input: expected string, received undefined"]}`},
		{`{"a":null,"f":"x"}`, `{"a":["Invalid input: expected string, received null"],"f":["Invalid input: expected number, received string"]}`},
		{`null`, `{}`},
		{`[]`, `{}`},
		{`5`, `{}`},
	}
	for _, tt := range tests {
		t.Run(tt.in, func(t *testing.T) {
			var raw any
			if err := json.Unmarshal([]byte(tt.in), &raw); err != nil {
				t.Fatal(err)
			}
			_, res := Validate(raw, testSchema)
			if res == nil {
				t.Fatal("expected a validation error")
			}
			want := `{"error":"Validation failed","details":` + tt.want + `}`
			if string(res.Body) != want || res.Status != 400 || res.Header.Get("Content-Type") != httpx.ContentTypeJSON {
				t.Errorf("got %d %s\nwant 400 %s", res.Status, res.Body, want)
			}
		})
	}
}

func TestValidateOutput(t *testing.T) {
	schema := Object(
		Field("name", String().Min(1)),
		Field("emoji", String().Max(8).Optional().Default("x")),
		Field("store", String().Nullable().Optional()),
		Field("note", String().Optional()),
	)
	var raw any
	_ = json.Unmarshal([]byte(`{"name":"<b>a</b>","store":null,"extra":1}`), &raw)
	out, res := Validate(raw, schema)
	if res != nil {
		t.Fatalf("unexpected error %s", res.Body)
	}
	got, _ := httpx.Marshal(out)
	if string(got) != `{"emoji":"x","name":"<b>a</b>","store":null}` {
		t.Errorf("output %s", got)
	}
	if s := SanitiseStrings(out).(map[string]any)["name"]; s != "a" {
		t.Errorf("sanitised name %q", s)
	}
	// 8 code points pass max(8), 9 fail (zod 4.6 counts code points).
	apples8, apples9 := "", ""
	for i := 0; i < 8; i++ {
		apples8 += "\U0001F34E"
	}
	apples9 = apples8 + "\U0001F34E"
	if _, res := Validate(map[string]any{"name": "a", "emoji": apples8}, schema); res != nil {
		t.Errorf("8 apples rejected: %s", res.Body)
	}
	if _, res := Validate(map[string]any{"name": "a", "emoji": apples9}, schema); res == nil {
		t.Error("9 apples accepted")
	}
}

func TestValidateInfinityFromJSON(t *testing.T) {
	_, res := Validate(map[string]any{"a": "abc", "f": math.Inf(1)}, testSchema)
	want := `{"error":"Validation failed","details":{"f":["Invalid input: expected number, received Infinity"]}}`
	if res == nil || string(res.Body) != want {
		t.Errorf("got %v", res)
	}
}
