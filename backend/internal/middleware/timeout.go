package middleware

import (
	"context"
	"log"
	"math"
	"net/http"
	"runtime/debug"
	"time"

	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// RequestTimeout converts REQUEST_TIMEOUT_MS to the delay setTimeout really
// used: values that are NaN, < 1 or > 2^31-1 become 1 ms (Node/Bun timer
// semantics); fractions are truncated.
func RequestTimeout(ms float64) time.Duration {
	if !(ms >= 1 && ms <= math.MaxInt32) {
		ms = 1
	}
	return time.Duration(ms) * time.Millisecond
}

// RunWithTimeout is withTimeout from router.ts. It runs h in its own
// goroutine on a copy of r whose context is never cancelled (the TS handler
// was never cancelled either: it keeps running, and its writes still land,
// after the timeout answered). body is the connection's body wrapper (r.Body
// may be it or a buffered copy). It returns h's response, or after timeout the
// 408 "Request Timeout" (application/octet-stream, Connection: close) and
// cuts the body off so the server can finish the connection while h may still
// be running. A late response is discarded.
//
// h must not touch the http.ResponseWriter. A panic in h becomes a 500 via
// onPanic so it can never kill the process.
func RunWithTimeout(r *http.Request, body *Body, timeout time.Duration,
	h func(*http.Request) *httpx.Response, onPanic func(any) *httpx.Response) *httpx.Response {
	r2 := r.Clone(context.WithoutCancel(r.Context())) // keeps r.Body (the *Body or a buffered copy)

	done := make(chan *httpx.Response, 1) // buffered: a late handler never blocks
	go func() {
		defer func() {
			if p := recover(); p != nil {
				log.Printf("[router] panic: %v\n%s", p, debug.Stack())
				done <- onPanic(p)
			}
		}()
		done <- h(r2)
	}()

	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case res := <-done:
		return res
	case <-timer.C:
		body.CutOff()
		return httpx.RoutedText(http.StatusRequestTimeout, "Request Timeout").WithHeader("Connection", "close")
	}
}
