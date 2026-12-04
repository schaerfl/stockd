package middleware

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// newTimeoutServer serves every request through NewBody + RunWithTimeout,
// with a handler that reads the whole body when readBody is set.
func newTimeoutServer(t *testing.T, timeout time.Duration, readBody bool) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body := NewBody(w, r.Body)
		defer body.Finish()
		req := r.Clone(r.Context())
		req.Body = body
		res := RunWithTimeout(req, body, timeout, func(r *http.Request) *httpx.Response {
			if readBody {
				if _, err := io.ReadAll(r.Body); err != nil {
					return httpx.Error(http.StatusBadRequest, "Invalid JSON")
				}
			}
			return httpx.JSON(http.StatusOK, map[string]bool{"ok": true})
		}, func(p any) *httpx.Response { return httpx.Error(http.StatusInternalServerError, "panic") })
		res.WriteTo(w)
	}))
	t.Cleanup(srv.Close)
	return srv
}

// stalledPost sends a request promising 64 body bytes and sending 1, then
// reads one response.
func stalledPost(t *testing.T, srv *httptest.Server) (*http.Response, string, time.Duration) {
	t.Helper()
	conn, err := net.Dial("tcp", srv.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { conn.Close() })
	start := time.Now()
	if _, err := io.WriteString(conn, "POST /api/auth/login HTTP/1.1\r\nHost: x\r\nContent-Length: 64\r\n\r\n{"); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	res, err := http.ReadResponse(bufio.NewReader(conn), nil)
	if err != nil {
		t.Fatalf("no response: %v", err)
	}
	b, _ := io.ReadAll(res.Body)
	return res, string(b), time.Since(start)
}

func TestTimeoutAnswers408WhileBodyStalls(t *testing.T) {
	srv := newTimeoutServer(t, 300*time.Millisecond, true)
	res, body, elapsed := stalledPost(t, srv)
	if res.StatusCode != http.StatusRequestTimeout || body != "Request Timeout" {
		t.Fatalf("got %d %q, want 408 Request Timeout", res.StatusCode, body)
	}
	if ct := res.Header.Get("Content-Type"); ct != httpx.ContentTypeOctet {
		t.Errorf("content-type %q, want %q", ct, httpx.ContentTypeOctet)
	}
	if !res.Close {
		t.Error("408 must close the connection")
	}
	if elapsed < 250*time.Millisecond || elapsed > 2*time.Second {
		t.Errorf("answered after %v, want ≈300ms", elapsed)
	}
}

func TestAnswerWithoutReadingStalledBodyIsImmediate(t *testing.T) {
	srv := newTimeoutServer(t, 3*time.Second, false)
	res, body, elapsed := stalledPost(t, srv)
	if res.StatusCode != http.StatusOK || body != `{"ok":true}` {
		t.Fatalf("got %d %q", res.StatusCode, body)
	}
	if elapsed > time.Second {
		t.Errorf("answer took %v: net/http drained the stalled body first", elapsed)
	}
}

func TestBodySizeGuard(t *testing.T) {
	mk := func(body string, chunked bool) *http.Request {
		r := httptest.NewRequest(http.MethodPost, "/api/x", strings.NewReader(body))
		if chunked {
			r.Header.Del("Content-Length")
			r.ContentLength = -1
		} else {
			r.Header.Set("Content-Length", httpx.FormatInt(len(body)))
		}
		return r
	}
	for _, chunked := range []bool{false, true} {
		if _, res, err := BodySizeGuard(mk(strings.Repeat("a", 10), chunked), 10); res != nil || err != nil {
			t.Errorf("chunked=%v: exactly the cap must pass, got %v %v", chunked, res, err)
		}
		_, res, _ := BodySizeGuard(mk(strings.Repeat("a", 11), chunked), 10)
		if res == nil || res.Status != http.StatusRequestEntityTooLarge || string(res.Body) != "Payload Too Large" ||
			res.Header.Get("Content-Type") != httpx.ContentTypeText {
			t.Errorf("chunked=%v: one over must be 413 plain text, got %+v", chunked, res)
		}
	}
	r2, _, _ := BodySizeGuard(mk(`{"a":1}`, true), 10)
	if b, _ := io.ReadAll(r2.Body); string(b) != `{"a":1}` {
		t.Errorf("buffered chunked body = %q", b)
	}
}
