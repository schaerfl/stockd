package server

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/redisx"
)

// A Redis that answers only the connection handshake and never a command:
// the first GET times out, which starts the back-off. A logout invalidation during the back-off
// must still send DEL sess:<id> seen:<id> (Bun had no back-off).
func TestInvalidationAttemptedDuringRedisBackoff(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	received := make(chan []byte, 8)
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				buf := make([]byte, 4096)
				for {
					n, err := c.Read(buf)
					if err != nil {
						return
					}
					if bytes.Contains(bytes.ToLower(buf[:n]), []byte("hello")) {
						_, _ = c.Write([]byte("-ERR unknown command 'HELLO'\r\n")) // like Redis < 6
						continue
					}
					received <- append([]byte(nil), buf[:n]...) // never answered
				}
			}(conn)
		}
	}()

	rc := redisx.New("redis://"+ln.Addr().String()+"/0", false)
	t.Cleanup(func() { rc.Close() })
	d := &httpx.Deps{Redis: rc}
	ctx := context.Background()

	if _, ok := rc.Get(ctx, "sess:x"); ok {
		t.Fatal("GET against a silent Redis must fail")
	}
	<-received // the GET

	start := time.Now()
	if _, ok := rc.Get(ctx, "sess:x"); ok || time.Since(start) > 200*time.Millisecond {
		t.Fatalf("second GET should be skipped by the back-off (took %v)", time.Since(start))
	}

	auth.InvalidateSessionCache(ctx, d, "sid-1")
	select {
	case cmd := <-received:
		if !bytes.Contains(bytes.ToLower(cmd), []byte("del")) || !bytes.Contains(cmd, []byte("sess:sid-1")) || !bytes.Contains(cmd, []byte("seen:sid-1")) {
			t.Fatalf("expected DEL sess:sid-1 seen:sid-1, got %q", cmd)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("invalidation was not attempted during the back-off")
	}
}

// fakeRedis speaks just enough RESP2: HELLO is refused (like Redis < 6), the
// first non-HELLO command is never answered (its timeout starts the
// back-off), SCAN returns keys, GET returns values[key], DEL answers :n.
// Every answered command is sent to cmds as its lower-cased arguments.
func fakeRedis(t *testing.T, keys []string, values map[string]string) (string, <-chan []string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	cmds := make(chan []string, 32)
	var silenced atomic.Bool
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func(c net.Conn) {
				defer c.Close()
				r := bufio.NewReader(c)
				for {
					args, err := readRESPArray(r)
					if err != nil {
						return
					}
					name := strings.ToLower(args[0])
					if name == "hello" {
						_, _ = c.Write([]byte("-ERR unknown command 'HELLO'\r\n"))
						continue
					}
					if silenced.CompareAndSwap(false, true) {
						continue // first command: no answer → client timeout → back-off
					}
					cmds <- append([]string{name}, args[1:]...)
					var reply string
					switch name {
					case "scan":
						reply = fmt.Sprintf("*2\r\n$1\r\n0\r\n*%d\r\n", len(keys))
						for _, k := range keys {
							reply += fmt.Sprintf("$%d\r\n%s\r\n", len(k), k)
						}
					case "get":
						if v, ok := values[args[1]]; ok {
							reply = fmt.Sprintf("$%d\r\n%s\r\n", len(v), v)
						} else {
							reply = "$-1\r\n"
						}
					case "del":
						reply = fmt.Sprintf(":%d\r\n", len(args)-1)
					case "decr":
						reply = ":0\r\n"
					default:
						reply = "+OK\r\n"
					}
					_, _ = c.Write([]byte(reply))
				}
			}(conn)
		}
	}()
	return ln.Addr().String(), cmds
}

func readRESPArray(r *bufio.Reader) ([]string, error) {
	line, err := r.ReadString('\n')
	if err != nil {
		return nil, err
	}
	n, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(line, "*")))
	if err != nil {
		return nil, err
	}
	args := make([]string, 0, n)
	for i := 0; i < n; i++ {
		hdr, err := r.ReadString('\n')
		if err != nil {
			return nil, err
		}
		l, err := strconv.Atoi(strings.TrimSpace(strings.TrimPrefix(hdr, "$")))
		if err != nil {
			return nil, err
		}
		buf := make([]byte, l+2)
		if _, err := io.ReadFull(r, buf); err != nil {
			return nil, err
		}
		args = append(args, string(buf[:l]))
	}
	return args, nil
}

// Per-user invalidation (password reset, account deletion, kick, role
// change) during the back-off must still SCAN, GET each entry and DEL the
// user's entries only.
func TestUserInvalidationAttemptedDuringRedisBackoff(t *testing.T) {
	addr, cmds := fakeRedis(t,
		[]string{"sess:a", "sess:b"},
		map[string]string{"sess:a": `{"id":"user-1"}`, "sess:b": `{"id":"user-2"}`})
	rc := redisx.New("redis://"+addr+"/0", false)
	t.Cleanup(func() { rc.Close() })
	d := &httpx.Deps{Redis: rc}
	ctx := context.Background()

	if _, ok := rc.Get(ctx, "sess:x"); ok {
		t.Fatal("unanswered GET must fail")
	}
	start := time.Now()
	if _, ok := rc.Get(ctx, "sess:x"); ok || time.Since(start) > 200*time.Millisecond {
		t.Fatalf("second GET should be skipped by the back-off (took %v)", time.Since(start))
	}

	auth.InvalidateUserSessionCache(ctx, d, "user-1")
	drain := func() []string {
		var got []string
		for {
			select {
			case c := <-cmds:
				got = append(got, strings.Join(c, " "))
			default:
				return got
			}
		}
	}
	got := drain()
	want := []string{"scan 0 match sess:* count 100", "get sess:a", "del sess:a seen:a", "get sess:b"}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("commands during back-off:\n got %q\nwant %q", got, want)
	}
}

// A WebSocket disconnect during the back-off must still DECR wsip:<ip>, or
// the earlier INCR stays counted on every pod until the key expires.
func TestDecrAttemptedDuringRedisBackoff(t *testing.T) {
	addr, cmds := fakeRedis(t, nil, nil)
	rc := redisx.New("redis://"+addr+"/0", false)
	t.Cleanup(func() { rc.Close() })
	ctx := context.Background()

	if _, ok := rc.Get(ctx, "x"); ok {
		t.Fatal("unanswered GET must fail")
	}
	if _, ok := rc.Incr(ctx, "wsip:10.0.0.1"); ok {
		t.Fatal("INCR should be skipped by the back-off")
	}
	n, ok := rc.Decr(ctx, "wsip:10.0.0.1")
	if !ok || n != 0 {
		t.Fatalf("DECR during back-off = %d, %v; want 0, true", n, ok)
	}
	select {
	case c := <-cmds:
		if got := strings.Join(c, " "); got != "decr wsip:10.0.0.1" {
			t.Fatalf("command %q, want decr wsip:10.0.0.1", got)
		}
	default:
		t.Fatal("DECR was not sent during the back-off")
	}
}
