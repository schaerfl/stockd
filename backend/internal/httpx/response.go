// Package httpx holds the request/response helpers every handler uses and
// the Deps struct handlers receive.
//
// Handlers do not write to http.ResponseWriter. They return a *Response (the
// TS handlers returned a Response object), so the router can race them
// against the request timeout, add the security headers and discard a late
// answer, exactly like router.ts.
package httpx

import (
	"net/http"
	"strconv"
)

// Exact Content-Type strings of the contract (no space before charset).
const (
	ContentTypeJSON  = "application/json;charset=utf-8" // Response.json
	ContentTypeText  = "text/plain;charset=utf-8"       // plain strings that skip the router
	ContentTypeOctet = "application/octet-stream"       // plain strings re-wrapped by the router (quirk)
	// ContentTypeJSONNoCharset is what the Redis query cache path sends.
	ContentTypeJSONNoCharset = "application/json"
)

// Response is a complete HTTP answer. Body nil means no body.
type Response struct {
	Status int
	Header http.Header
	Body   []byte
}

// JSON is Response.json(v, {status}): body JSON.stringify(v), content type
// application/json;charset=utf-8. It panics only if v cannot be encoded,
// which is a programming error (the router turns the panic into a 500).
func JSON(status int, v any) *Response {
	b, err := Marshal(v)
	if err != nil {
		panic("httpx.JSON: " + err.Error())
	}
	return &Response{Status: status, Header: http.Header{"Content-Type": {ContentTypeJSON}}, Body: b}
}

type errorBody struct {
	Error string `json:"error"`
}

// Error is Response.json({ error: msg }, { status }).
func Error(status int, msg string) *Response { return JSON(status, errorBody{Error: msg}) }

// RoutedText is `new Response(text, { status })` returned by a handler: once
// the router re-wraps it, Bun sends application/octet-stream (contract quirk:
// 408 "Request Timeout", avatar 404 "Not found").
func RoutedText(status int, text string) *Response {
	return &Response{Status: status, Header: http.Header{"Content-Type": {ContentTypeOctet}}, Body: []byte(text)}
}

// PlainText is a plain string answered before the router (413, DDoS 429,
// WebSocket refusals): text/plain;charset=utf-8, no security headers.
func PlainText(status int, text string) *Response {
	return &Response{Status: status, Header: http.Header{"Content-Type": {ContentTypeText}}, Body: []byte(text)}
}

// NotImplemented marks a handler stub that a later subtask replaces:
// 501 {"error":"Not implemented: <name>"}. Never shipped.
func NotImplemented(name string) *Response {
	return Error(http.StatusNotImplemented, "Not implemented: "+name)
}

// Empty is a response without body or content type (e.g. the 204 preflight).
func Empty(status int) *Response { return &Response{Status: status, Header: http.Header{}} }

// WithHeader sets a header and returns r, for chaining:
// httpx.JSON(200, body).WithHeader("Set-Cookie", cookie).
func (r *Response) WithHeader(name, value string) *Response {
	if r.Header == nil {
		r.Header = http.Header{}
	}
	r.Header.Set(name, value)
	return r
}

// AddHeader appends a header value (e.g. a second Set-Cookie) and returns r.
func (r *Response) AddHeader(name, value string) *Response {
	if r.Header == nil {
		r.Header = http.Header{}
	}
	r.Header.Add(name, value)
	return r
}

// WriteTo sends the response. A body without a Content-Type is sent as
// application/octet-stream (Bun's default; also stops Go from sniffing).
func (r *Response) WriteTo(w http.ResponseWriter) {
	h := w.Header()
	for k, v := range r.Header {
		h[k] = v
	}
	if r.Body != nil && h.Get("Content-Type") == "" {
		h.Set("Content-Type", ContentTypeOctet)
	}
	if r.Body != nil {
		h.Set("Content-Length", strconv.Itoa(len(r.Body)))
	}
	w.WriteHeader(r.Status)
	if len(r.Body) > 0 {
		_, _ = w.Write(r.Body) // a write error means the client is gone; nothing to do
	}
}
