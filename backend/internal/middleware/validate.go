package middleware

import (
	"encoding/json"
	"math"
	"net/http"
	"regexp"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// This file is parseBody from validate.ts plus a small subset of zod 4 that
// reproduces its messages exactly (contract: lists-items.md §0). Build a
// schema once at package level:
//
//	var createStoreSchema = middleware.Object(
//		middleware.Field("name", middleware.String().Min(1).Max(100)),
//	)
//
//	body, errRes := middleware.ParseBody(r, createStoreSchema)
//	if errRes != nil { return errRes, nil }
//	name := body["name"].(string)
//
// The parsed value keeps only schema keys (unknown keys dropped), applies
// defaults, omits absent optional keys and keeps explicit nulls as nil.

// Schema validates one JSON.parse value. present is false for an absent key
// (JS undefined). It returns the output value, whether to emit it, and the
// zod messages (in zod's order).
type Schema interface {
	parse(v any, present bool) (out any, emit bool, issues []string)
}

// modifiers shared by every schema: .optional(), .nullable(), .default(v).
type modifiers struct {
	optional   bool
	nullable   bool
	hasDefault bool
	def        any
}

// pre handles undefined/null before the type check. done = the value is
// settled by a modifier.
func (m modifiers) pre(v any, present bool) (out any, emit bool, done bool) {
	if !present {
		if m.hasDefault {
			return m.def, true, true
		}
		if m.optional {
			return nil, false, true
		}
		return nil, false, false
	}
	if v == nil && m.nullable {
		return nil, true, true
	}
	return nil, false, false
}

// receivedType is zod's parsedType name for a JSON.parse value.
func receivedType(v any, present bool) string {
	if !present {
		return "undefined"
	}
	switch t := v.(type) {
	case nil:
		return "null"
	case string:
		return "string"
	case bool:
		return "boolean"
	case float64:
		if math.IsNaN(t) || math.IsInf(t, 0) {
			return config.FormatJSNumber(t)
		}
		return "number"
	case []any:
		return "array"
	default:
		return "object"
	}
}

func invalidType(expected string, v any, present bool) []string {
	return []string{"Invalid input: expected " + expected + ", received " + receivedType(v, present)}
}

// ---- length checks (zod's min/max/length with a `when` guard) ----

// zod runs length checks even after a failed type check, on the raw input,
// whenever it has a .length: arrays count items, strings count code points
// (zod 4.6), an object's own "length" member is used as-is ("unknown" origin).
type lengthKind int

const (
	lenMin lengthKind = iota
	lenMax
	lenExact
)

type lengthCheck struct {
	kind lengthKind
	n    int
}

// lengthOf returns the input's length and zod origin; ok=false when the
// value has no length (the check is skipped).
func lengthOf(v any) (float64, string, bool) {
	switch t := v.(type) {
	case string:
		return float64(httpx.CodePoints(t)), "string", true
	case []any:
		return float64(len(t)), "array", true
	case map[string]any:
		l, has := t["length"]
		if !has {
			return 0, "", false
		}
		if f, isNum := l.(float64); isNum {
			return f, "unknown", true
		}
		return math.NaN(), "unknown", true // JS comparison with a non-number: treated as NaN
	}
	return 0, "", false
}

func (c lengthCheck) run(v any) string {
	l, origin, ok := lengthOf(v)
	if !ok {
		return ""
	}
	n := float64(c.n)
	var small, big bool
	switch c.kind {
	case lenMin:
		small = !(l >= n)
	case lenMax:
		big = !(l <= n)
	case lenExact:
		small, big = !(l >= n) && l != n, !(l <= n) && l != n
		if math.IsNaN(l) {
			small, big = true, false
		}
	}
	if !small && !big {
		return ""
	}
	prefix, adj := "Too small: expected ", ">="
	if big {
		prefix, adj = "Too big: expected ", "<="
	}
	if c.kind == lenExact {
		adj = "exactly "
	}
	switch origin {
	case "string":
		return prefix + "string to have " + adj + jsNum(c.n) + " characters"
	case "array":
		return prefix + "array to have " + adj + jsNum(c.n) + " items"
	default:
		return prefix + origin + " to be " + adj + jsNum(c.n)
	}
}

// ---- string ----

type stringCheck func(s string) string // "" = ok

// strEntry is one check: a length check (also run after a type failure) or
// a format check (string inputs only).
type strEntry struct {
	length *lengthCheck
	format stringCheck
}

// StringSchema is z.string() with checks in call order.
type StringSchema struct {
	modifiers
	checks []strEntry
}

// String is z.string().
func String() *StringSchema { return &StringSchema{} }

func (s *StringSchema) add(e strEntry) *StringSchema {
	n := *s
	n.checks = append(append([]strEntry(nil), s.checks...), e)
	return &n
}

func jsNum(n int) string { return config.FormatJSNumber(float64(n)) }

// Min is .min(n): at least n code points.
func (s *StringSchema) Min(n int) *StringSchema {
	return s.add(strEntry{length: &lengthCheck{lenMin, n}})
}

// Max is .max(n): at most n code points.
func (s *StringSchema) Max(n int) *StringSchema {
	return s.add(strEntry{length: &lengthCheck{lenMax, n}})
}

// Length is .length(n): exactly n code points.
func (s *StringSchema) Length(n int) *StringSchema {
	return s.add(strEntry{length: &lengthCheck{lenExact, n}})
}

// Regex is .regex(re); jsPattern is the JS literal as zod prints it,
// e.g. `/^\d+$/`.
func (s *StringSchema) Regex(re *regexp.Regexp, jsPattern string) *StringSchema {
	return s.add(strEntry{format: func(v string) string {
		if !re.MatchString(v) {
			return "Invalid string: must match pattern " + jsPattern
		}
		return ""
	}})
}

var (
	emailRE = regexp.MustCompile(`^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$`)
	guidRE  = regexp.MustCompile(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$`)
)

// Email is z.email() (zod 4's default email regex).
func (s *StringSchema) Email() *StringSchema {
	return s.add(strEntry{format: func(v string) string {
		if !emailRE.MatchString(v) {
			return "Invalid email address"
		}
		return ""
	}})
}

// GUID is z.guid(): any 8-4-4-4-12 hex pattern.
func (s *StringSchema) GUID() *StringSchema {
	return s.add(strEntry{format: func(v string) string {
		if !guidRE.MatchString(v) {
			return "Invalid GUID"
		}
		return ""
	}})
}

// Optional is .optional().
func (s *StringSchema) Optional() *StringSchema { n := *s; n.optional = true; return &n }

// Nullable is .nullable().
func (s *StringSchema) Nullable() *StringSchema { n := *s; n.nullable = true; return &n }

// Default is .default(v) (applies to an absent key).
func (s *StringSchema) Default(v string) *StringSchema {
	n := *s
	n.hasDefault, n.def = true, v
	return &n
}

func (s *StringSchema) parse(v any, present bool) (any, bool, []string) {
	if out, emit, done := s.pre(v, present); done {
		return out, emit, nil
	}
	str, ok := v.(string)
	if !ok || !present {
		issues := invalidType("string", v, present)
		if present {
			for _, c := range s.checks {
				if c.length != nil {
					if msg := c.length.run(v); msg != "" {
						issues = append(issues, msg)
					}
				}
			}
		}
		return nil, false, issues
	}
	var issues []string
	for _, c := range s.checks {
		msg := ""
		if c.length != nil {
			msg = c.length.run(str)
		} else {
			msg = c.format(str)
		}
		if msg != "" {
			issues = append(issues, msg)
		}
	}
	return str, true, issues
}

// ---- number ----

type numberCheck func(f float64) string

// NumberSchema is z.number().
type NumberSchema struct {
	modifiers
	checks []numberCheck
}

// Number is z.number().
func Number() *NumberSchema { return &NumberSchema{} }

func (s *NumberSchema) add(c numberCheck) *NumberSchema {
	n := *s
	n.checks = append(append([]numberCheck(nil), s.checks...), c)
	return &n
}

// Positive is .positive(): > 0.
func (s *NumberSchema) Positive() *NumberSchema {
	return s.add(func(f float64) string {
		if !(f > 0) {
			return "Too small: expected number to be >0"
		}
		return ""
	})
}

// Min is .min(n): >= n.
func (s *NumberSchema) Min(n float64) *NumberSchema {
	return s.add(func(f float64) string {
		if !(f >= n) {
			return "Too small: expected number to be >=" + config.FormatJSNumber(n)
		}
		return ""
	})
}

// Max is .max(n): <= n.
func (s *NumberSchema) Max(n float64) *NumberSchema {
	return s.add(func(f float64) string {
		if !(f <= n) {
			return "Too big: expected number to be <=" + config.FormatJSNumber(n)
		}
		return ""
	})
}

// Int is .int(): a safe integer.
func (s *NumberSchema) Int() *NumberSchema {
	return s.add(func(f float64) string {
		switch {
		case f != math.Trunc(f):
			return "Invalid input: expected int, received number"
		case f > 1<<53-1:
			return "Too big: expected int to be <=9007199254740991"
		case f < -(1<<53 - 1):
			return "Too small: expected int to be >=-9007199254740991"
		}
		return ""
	})
}

// Optional is .optional().
func (s *NumberSchema) Optional() *NumberSchema { n := *s; n.optional = true; return &n }

// Nullable is .nullable().
func (s *NumberSchema) Nullable() *NumberSchema { n := *s; n.nullable = true; return &n }

// Default is .default(v).
func (s *NumberSchema) Default(v float64) *NumberSchema {
	n := *s
	n.hasDefault, n.def = true, v
	return &n
}

func (s *NumberSchema) parse(v any, present bool) (any, bool, []string) {
	if out, emit, done := s.pre(v, present); done {
		return out, emit, nil
	}
	f, ok := v.(float64)
	if !ok || !present || math.IsNaN(f) || math.IsInf(f, 0) {
		return nil, false, invalidType("number", v, present)
	}
	var issues []string
	for _, c := range s.checks {
		if msg := c(f); msg != "" {
			issues = append(issues, msg)
		}
	}
	return f, true, issues
}

// ---- boolean ----

// BoolSchema is z.boolean().
type BoolSchema struct{ modifiers }

// Bool is z.boolean().
func Bool() *BoolSchema { return &BoolSchema{} }

// Optional is .optional().
func (s *BoolSchema) Optional() *BoolSchema { n := *s; n.optional = true; return &n }

// Nullable is .nullable().
func (s *BoolSchema) Nullable() *BoolSchema { n := *s; n.nullable = true; return &n }

func (s *BoolSchema) parse(v any, present bool) (any, bool, []string) {
	if out, emit, done := s.pre(v, present); done {
		return out, emit, nil
	}
	b, ok := v.(bool)
	if !ok || !present {
		return nil, false, invalidType("boolean", v, present)
	}
	return b, true, nil
}

// ---- array ----

// ArraySchema is z.array(elem).
type ArraySchema struct {
	modifiers
	elem     Schema
	min, max int // -1 = unset
}

// Array is z.array(elem).
func Array(elem Schema) *ArraySchema { return &ArraySchema{elem: elem, min: -1, max: -1} }

// Min is .min(n) items.
func (s *ArraySchema) Min(n int) *ArraySchema { c := *s; c.min = n; return &c }

// Max is .max(n) items.
func (s *ArraySchema) Max(n int) *ArraySchema { c := *s; c.max = n; return &c }

// Optional is .optional().
func (s *ArraySchema) Optional() *ArraySchema { c := *s; c.optional = true; return &c }

// Nullable is .nullable().
func (s *ArraySchema) Nullable() *ArraySchema { c := *s; c.nullable = true; return &c }

func (s *ArraySchema) parse(v any, present bool) (any, bool, []string) {
	if out, emit, done := s.pre(v, present); done {
		return out, emit, nil
	}
	arr, ok := v.([]any)
	var issues []string
	if !ok || !present {
		issues = invalidType("array", v, present)
		if !present {
			return nil, false, issues
		}
	}
	out := make([]any, 0, len(arr))
	for _, e := range arr { // element issues first (zod parses items before length checks)
		ev, _, ei := s.elem.parse(e, true)
		issues = append(issues, ei...)
		out = append(out, ev)
	}
	if s.min >= 0 {
		if msg := (lengthCheck{lenMin, s.min}).run(v); msg != "" {
			issues = append(issues, msg)
		}
	}
	if s.max >= 0 {
		if msg := (lengthCheck{lenMax, s.max}).run(v); msg != "" {
			issues = append(issues, msg)
		}
	}
	if !ok {
		return nil, false, issues
	}
	return out, true, issues
}

// ---- object ----

// FieldDef is one key of an object schema.
type FieldDef struct {
	Key    string
	Schema Schema
}

// Field declares a key of an object schema.
func Field(key string, s Schema) FieldDef { return FieldDef{Key: key, Schema: s} }

// ObjectSchema is z.object({...}) (unknown keys stripped).
type ObjectSchema struct {
	modifiers
	fields []FieldDef
}

// Object is z.object with fields in schema order.
func Object(fields ...FieldDef) *ObjectSchema { return &ObjectSchema{fields: fields} }

// Optional is .optional().
func (s *ObjectSchema) Optional() *ObjectSchema { c := *s; c.optional = true; return &c }

func (s *ObjectSchema) parse(v any, present bool) (any, bool, []string) {
	out, fieldErrs, ok := s.parseFields(v, present)
	if !ok {
		return nil, false, invalidType("object", v, present)
	}
	var issues []string
	for _, kv := range fieldErrs {
		issues = append(issues, kv.V.([]string)...)
	}
	return out, true, issues
}

// parseFields returns the stripped object and the per-key messages in schema
// order. ok=false when v is not a JSON object.
func (s *ObjectSchema) parseFields(v any, present bool) (map[string]any, httpx.Obj, bool) {
	m, isObj := v.(map[string]any)
	if !isObj || !present {
		return nil, nil, false
	}
	out := map[string]any{}
	var fieldErrs httpx.Obj
	for _, f := range s.fields {
		val, has := m[f.Key]
		pv, emit, issues := f.Schema.parse(val, has)
		if len(issues) > 0 {
			fieldErrs = append(fieldErrs, httpx.KV{K: f.Key, V: issues})
			continue
		}
		if emit {
			out[f.Key] = pv
		}
	}
	return out, fieldErrs, true
}

// Validate runs an object schema on a JSON.parse value. On failure it returns
// the 400 {"error":"Validation failed","details":{...}} response, details
// being zod's flattenError().fieldErrors ({} when the body is not an object).
func Validate(raw any, schema *ObjectSchema) (map[string]any, *httpx.Response) {
	out, fieldErrs, ok := schema.parseFields(raw, true)
	if !ok {
		return nil, validationFailed(httpx.Obj{})
	}
	if len(fieldErrs) > 0 {
		return nil, validationFailed(fieldErrs)
	}
	return out, nil
}

func validationFailed(details httpx.Obj) *httpx.Response {
	return httpx.JSON(http.StatusBadRequest, httpx.Obj{{K: "error", V: "Validation failed"}, {K: "details", V: details}})
}

// ParseBody is parseBody(req, schema): read the body as JSON (400 Invalid
// JSON on failure), then Validate. The returned map holds only schema keys.
func ParseBody(r *http.Request, schema *ObjectSchema) (map[string]any, *httpx.Response) {
	raw, errRes := httpx.ReadJSON(r)
	if errRes != nil {
		return nil, errRes
	}
	return Validate(raw, schema)
}

// Bind copies a parsed body into a struct with json tags (via a JSON round
// trip), for handlers that prefer typed access.
func Bind(body map[string]any, dst any) error {
	b, err := json.Marshal(body)
	if err != nil {
		return err
	}
	return json.Unmarshal(b, dst)
}
