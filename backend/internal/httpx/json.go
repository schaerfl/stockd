package httpx

import (
	"bytes"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"time"
)

// Marshal encodes v like JavaScript's JSON.stringify as far as the API needs:
// no HTML escaping (<, >, & stay literal) and U+2028/U+2029 unescaped, no
// trailing newline. Go's own rules still apply otherwise, so:
//
//   - object key order is struct field order (use structs or Obj, never a
//     map with more than one key: Go sorts map keys, JS keeps insertion order);
//   - nil slices encode as null: initialise list results to an empty slice;
//   - time.Time must be wrapped in JSTime / NullJSTime to get the JS
//     Date.toJSON format (2026-12-02T10:11:12.000Z).
func Marshal(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return unescapeLineSeparators(bytes.TrimSuffix(buf.Bytes(), []byte{'\n'})), nil
}

// unescapeLineSeparators turns the \u2028 / \u2029 escapes Go always emits
// back into the raw characters, as JSON.stringify leaves them. Escape
// sequences are consumed pairwise so an escaped backslash followed by the
// text "u2028" is left alone.
func unescapeLineSeparators(b []byte) []byte {
	if !bytes.Contains(b, []byte(`\u202`)) {
		return b
	}
	out := make([]byte, 0, len(b))
	for i := 0; i < len(b); i++ {
		if b[i] != '\\' || i+1 >= len(b) {
			out = append(out, b[i])
			continue
		}
		if b[i+1] == 'u' && i+5 < len(b) && string(b[i+2:i+5]) == "202" && (b[i+5] == '8' || b[i+5] == '9') {
			if b[i+5] == '8' {
				out = append(out, "\u2028"...)
			} else {
				out = append(out, "\u2029"...)
			}
			i += 5
			continue
		}
		out = append(out, b[i], b[i+1])
		i++
	}
	return out
}

// KV is one member of an Obj.
type KV struct {
	K string
	V any
}

// Obj is a JSON object that keeps its key order (JS insertion order). Use it
// where the keys are dynamic, e.g. validation details.
type Obj []KV

// MarshalJSON implements json.Marshaler.
func (o Obj) MarshalJSON() ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteByte('{')
	for i, kv := range o {
		if i > 0 {
			buf.WriteByte(',')
		}
		k, err := Marshal(kv.K)
		if err != nil {
			return nil, err
		}
		v, err := Marshal(kv.V)
		if err != nil {
			return nil, fmt.Errorf("key %q: %w", kv.K, err)
		}
		buf.Write(k)
		buf.WriteByte(':')
		buf.Write(v)
	}
	buf.WriteByte('}')
	return buf.Bytes(), nil
}

// jsTimeLayout is Date.prototype.toJSON: UTC, milliseconds, Z.
const jsTimeLayout = "2006-01-02T15:04:05.000Z"

// JSTime is a time.Time that encodes like a JS Date (mysql2 returns DATETIME
// columns as Date objects, which Response.json renders with toJSON). It can be
// scanned from a DATETIME column directly.
type JSTime time.Time

// MarshalJSON implements json.Marshaler.
func (t JSTime) MarshalJSON() ([]byte, error) {
	return []byte(`"` + time.Time(t).UTC().Format(jsTimeLayout) + `"`), nil
}

// Scan implements sql.Scanner.
func (t *JSTime) Scan(src any) error {
	tm, ok := src.(time.Time)
	if !ok {
		return fmt.Errorf("JSTime: cannot scan %T", src)
	}
	*t = JSTime(tm)
	return nil
}

// Value implements driver.Valuer.
func (t JSTime) Value() (driver.Value, error) { return time.Time(t), nil }

// NullJSTime is a nullable JSTime: null in JSON when !Valid.
type NullJSTime struct {
	Time  time.Time
	Valid bool
}

// MarshalJSON implements json.Marshaler.
func (t NullJSTime) MarshalJSON() ([]byte, error) {
	if !t.Valid {
		return []byte("null"), nil
	}
	return JSTime(t.Time).MarshalJSON()
}

// Scan implements sql.Scanner.
func (t *NullJSTime) Scan(src any) error {
	if src == nil {
		*t = NullJSTime{}
		return nil
	}
	tm, ok := src.(time.Time)
	if !ok {
		return fmt.Errorf("NullJSTime: cannot scan %T", src)
	}
	*t = NullJSTime{Time: tm, Valid: true}
	return nil
}
