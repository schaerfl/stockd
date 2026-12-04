package email

import (
	"bufio"
	"context"
	"encoding/base64"
	"net"
	"net/smtp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// fakeSMTP is a minimal SMTP server for one session. It advertises the
// given EHLO extension lines (no STARTTLS) and records every client line.
type fakeSMTP struct {
	ln    net.Listener
	lines chan []string
}

func startFakeSMTP(t *testing.T, ext []string) *fakeSMTP {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	f := &fakeSMTP{ln: ln, lines: make(chan []string, 1)}
	t.Cleanup(func() { ln.Close() })
	go f.serve(ext)
	return f
}

func (f *fakeSMTP) serve(ext []string) {
	var got []string
	defer func() { f.lines <- got }()
	conn, err := f.ln.Accept()
	if err != nil {
		return
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	r := bufio.NewReader(conn)
	w := func(s string) { _, _ = conn.Write([]byte(s + "\r\n")) }
	w("220 fake ESMTP")
	inData, authStep := false, ""
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		got = append(got, line)
		if inData {
			if line == "." {
				inData = false
				w("250 queued")
			}
			continue
		}
		switch {
		case authStep == "user":
			authStep = "pass"
			w("334 UGFzc3dvcmQ6")
		case authStep == "pass":
			authStep = ""
			w("235 ok")
		case strings.HasPrefix(line, "EHLO"):
			all := append([]string{"fake"}, ext...)
			for i, e := range all {
				sep := "-"
				if i == len(all)-1 {
					sep = " "
				}
				w("250" + sep + e)
			}
		case line == "AUTH LOGIN":
			authStep = "user"
			w("334 VXNlcm5hbWU6")
		case strings.HasPrefix(line, "AUTH PLAIN "):
			w("235 ok")
		case strings.HasPrefix(line, "AUTH"):
			w("504 unsupported")
		case line == "DATA":
			inData = true
			w("354 go ahead")
		case line == "QUIT":
			w("221 bye")
			return
		default:
			w("250 ok")
		}
	}
}

func (f *fakeSMTP) cfg(user, pass string) *config.Config {
	port := f.ln.Addr().(*net.TCPAddr).Port
	return &config.Config{
		SMTPHost: "127.0.0.1",
		SMTPPort: float64(port),
		SMTPUser: user,
		SMTPPass: pass,
		SMTPFrom: "Stockd Test <noreply@test.example>",
	}
}

func b64(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func contains(lines []string, want string) bool {
	for _, l := range lines {
		if l == want {
			return true
		}
	}
	return false
}

func TestSendAuthMechanism(t *testing.T) {
	tests := []struct {
		name       string
		ext        []string
		user, pass string
		want       []string // lines the client must send
		notWant    []string
	}{
		{
			name: "only LOGIN advertised", ext: []string{"AUTH LOGIN"}, user: "mailer", pass: "s3cret",
			want: []string{"AUTH LOGIN", b64("mailer"), b64("s3cret")},
		},
		{
			name: "old AUTH=LOGIN form", ext: []string{"AUTH=LOGIN"}, user: "mailer", pass: "s3cret",
			want: []string{"AUTH LOGIN", b64("mailer"), b64("s3cret")},
		},
		{
			name: "PLAIN preferred over LOGIN", ext: []string{"AUTH LOGIN PLAIN"}, user: "mailer", pass: "s3cret",
			want:    []string{"AUTH PLAIN " + b64("\x00mailer\x00s3cret")},
			notWant: []string{"AUTH LOGIN"},
		},
		{
			name: "no AUTH advertised: send without logging in", ext: []string{"8BITMIME"}, user: "mailer", pass: "s3cret",
			notWant: []string{"AUTH LOGIN", "AUTH PLAIN " + b64("\x00mailer\x00s3cret")},
		},
		{
			name: "no SMTP_USER: no AUTH", ext: []string{"AUTH PLAIN LOGIN"},
			notWant: []string{"AUTH LOGIN", "AUTH PLAIN " + b64("\x00\x00")},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			f := startFakeSMTP(t, tt.ext)
			err := SendPasswordResetEmail(context.Background(), f.cfg(tt.user, tt.pass), "bob@test.example", "https://x.test/reset-password?token=t")
			if err != nil {
				t.Fatalf("send: %v", err)
			}
			lines := <-f.lines
			for _, w := range tt.want {
				if !contains(lines, w) {
					t.Errorf("client never sent %q; got %q", w, lines)
				}
			}
			for _, w := range tt.notWant {
				if contains(lines, w) {
					t.Errorf("client sent %q", w)
				}
			}
			if !contains(lines, "MAIL FROM:<noreply@test.example> BODY=8BITMIME") && !contains(lines, "MAIL FROM:<noreply@test.example>") {
				t.Errorf("no MAIL FROM for the SMTP_FROM address: %q", lines)
			}
			if !contains(lines, "RCPT TO:<bob@test.example>") || !contains(lines, "From: Stockd Test <noreply@test.example>") {
				t.Errorf("envelope or From header wrong: %q", lines)
			}
		})
	}
}

func TestSendLoginWithoutPassword(t *testing.T) {
	f := startFakeSMTP(t, []string{"AUTH LOGIN"})
	if err := SendPasswordResetEmail(context.Background(), f.cfg("mailer", ""), "bob@test.example", "u"); err == nil {
		t.Fatal("missing SMTP_PASS was accepted")
	}
}

func TestAuthSendsCredentialsWithoutTLS(t *testing.T) {
	// net/smtp's PlainAuth refuses this server (not TLS, not localhost);
	// nodemailer, and these mechanisms, do not.
	info := &smtp.ServerInfo{Name: "smtp.example.net", TLS: false}
	for _, a := range []smtp.Auth{&plainAuth{"u", "p"}, &loginAuth{user: "u", pass: "p"}} {
		if _, _, err := a.Start(info); err != nil {
			t.Fatalf("%T refused a plaintext connection: %v", a, err)
		}
	}
}

func TestBuildMessageContent(t *testing.T) {
	from := "Stockd Parity <noreply@parity.test>"
	f := startFakeSMTP(t, nil)
	cfg := f.cfg("", "")
	cfg.SMTPFrom = from
	url := "https://stockd.parity.test/reset-password?token=" + strconv.Itoa(42)
	if err := SendPasswordResetEmail(context.Background(), cfg, "a@b.test", url); err != nil {
		t.Fatal(err)
	}
	raw := strings.Join(<-f.lines, "\n")
	if !strings.Contains(raw, "From: "+from) || !strings.Contains(raw, "Subject: Reset your Stockd password") {
		t.Fatalf("headers wrong:\n%s", raw)
	}
	if !strings.Contains(raw, "multipart/alternative") {
		t.Fatalf("not multipart/alternative:\n%s", raw)
	}
}
