package middleware

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// Bun server defaults the Go server reproduces (contract §10).
const (
	// IdleTimeout: a connection that sends nothing for this long is closed,
	// also in the middle of a request body.
	IdleTimeout = 10 * time.Second
	// MaxRequestBodySize is Bun's maxRequestBodySize (128 MiB).
	MaxRequestBodySize = 128 << 20
)

// ErrBodyCut is returned by Body reads after the request timed out.
var ErrBodyCut = errors.New("request body read after request timeout")

// ErrBodyTooLarge is returned once more than MaxRequestBodySize bytes were read.
var ErrBodyTooLarge = errors.New("request body exceeds 128 MiB")

// Body wraps the server's request body. Every read pushes the connection's
// read deadline IdleTimeout into the future (Bun's idleTimeout, so a stalled
// body cannot hold a goroutine forever), the total is capped at
// MaxRequestBodySize, and CutOff makes the body unreadable so the request
// timeout can answer while the handler goroutine is still blocked reading.
// Safe for one reader plus one CutOff caller.
type Body struct {
	src io.ReadCloser
	rc  *http.ResponseController

	dlMu sync.Mutex  // orders deadline changes between Read, CutOff and Finish
	cut  atomic.Bool // set once by CutOff (under dlMu)

	mu     sync.Mutex // held while src.Read runs
	remain int64      // guarded by mu
	eof    bool       // guarded by mu
}

// NewBody wraps r.Body for the connection behind w. It also switches the
// response to full duplex: like Bun, an answer is sent at once even when the
// handler never read the body (net/http would otherwise try to drain the
// body first and stall on a client that stopped sending).
func NewBody(w http.ResponseWriter, src io.ReadCloser) *Body {
	rc := http.NewResponseController(w)
	_ = rc.EnableFullDuplex() // unsupported only on HTTP/2, which is disabled
	return &Body{src: src, rc: rc, remain: MaxRequestBodySize}
}

// Read implements io.Reader.
func (b *Body) Read(p []byte) (int, error) {
	b.dlMu.Lock()
	if b.cut.Load() {
		b.dlMu.Unlock()
		return 0, ErrBodyCut
	}
	_ = b.rc.SetReadDeadline(time.Now().Add(IdleTimeout)) // unsupported only for non-net conns (tests)
	b.dlMu.Unlock()

	b.mu.Lock()
	defer b.mu.Unlock()
	if b.cut.Load() {
		return 0, ErrBodyCut
	}
	if b.remain <= 0 {
		return 0, ErrBodyTooLarge
	}
	if int64(len(p)) > b.remain {
		p = p[:b.remain]
	}
	n, err := b.src.Read(p)
	b.remain -= int64(n)
	if errors.Is(err, io.EOF) {
		// Body done: drop the idle deadline so Go's background read on the
		// keep-alive connection does not trip over it.
		b.eof = true
		_ = b.rc.SetReadDeadline(time.Time{})
	}
	return n, err
}

// Finish is called after the response was written. If the body was not read
// to the end, net/http discards the rest before reusing the connection; the
// idle deadline bounds that wait the way Bun's idleTimeout did.
func (b *Body) Finish() {
	b.dlMu.Lock()
	defer b.dlMu.Unlock()
	b.mu.Lock()
	eof := b.eof
	b.mu.Unlock()
	if !eof && !b.cut.Load() {
		_ = b.rc.SetReadDeadline(time.Now().Add(IdleTimeout))
	}
}

// Close implements io.Closer (the server closes the underlying body).
func (b *Body) Close() error { return nil }

// CutOff makes every later Read fail and unblocks a Read in progress by
// expiring the connection's read deadline; it returns once no Read is
// running. The connection must then be closed (Connection: close).
func (b *Body) CutOff() {
	b.dlMu.Lock()
	b.cut.Store(true)
	_ = b.rc.SetReadDeadline(time.Now())
	b.dlMu.Unlock()
	b.mu.Lock() // wait for an in-flight Read to return
	b.mu.Unlock()
}

// BodySizeGuard is bodySizeGuard from ddos.ts, run for every non-GET /api
// request except avatar and receipt uploads, before authentication.
//
//   - Content-Length (JS Number() of the header) > maxBytes → 413.
//   - No Content-Length but a body (chunked): the body is read; once the
//     running total exceeds maxBytes → 413. Otherwise it is buffered and
//     the returned request carries it.
//
// The 413 is "Payload Too Large", text/plain;charset=utf-8, no security
// headers. A read failure (client gone, idle timeout, 128 MiB cap) is
// returned as an error: the caller drops the connection without an answer.
func BodySizeGuard(r *http.Request, maxBytes float64) (*http.Request, *httpx.Response, error) {
	clHeader := r.Header.Get("Content-Length")
	contentLength := 0.0
	if clHeader != "" {
		contentLength = config.JSNumber(clHeader)
	}
	if contentLength > maxBytes {
		return nil, payloadTooLarge(), nil
	}
	// `!req.headers.get('content-length') && req.body`: only a chunked body
	// (net/http reports ContentLength -1) is streamed; a request without
	// Content-Length and Transfer-Encoding has no body.
	if clHeader != "" || r.ContentLength >= 0 || r.Body == nil {
		return r, nil, nil
	}

	var buf bytes.Buffer
	chunk := make([]byte, 32*1024)
	total := 0.0
	for {
		n, err := r.Body.Read(chunk)
		if n > 0 {
			total += float64(n)
			if total > maxBytes {
				return nil, payloadTooLarge(), nil
			}
			buf.Write(chunk[:n])
		}
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, nil, err
		}
	}
	r2 := r.Clone(r.Context())
	r2.Body = io.NopCloser(bytes.NewReader(buf.Bytes()))
	r2.ContentLength = int64(buf.Len())
	return r2, nil, nil
}

func payloadTooLarge() *httpx.Response {
	return httpx.PlainText(http.StatusRequestEntityTooLarge, "Payload Too Large")
}
