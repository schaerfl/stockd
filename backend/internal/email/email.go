// Package email is src/api/lib/email.ts: the password-reset mail, sent over
// SMTP with the same configuration semantics as the nodemailer transport
// (SMTP_HOST || 'localhost', Number(SMTP_PORT || 587), SMTP_SECURE ===
// 'true' for implicit TLS, opportunistic STARTTLS otherwise, AUTH only when
// SMTP_USER is non-empty and the server advertises AUTH, mechanism PLAIN or
// LOGIN chosen like nodemailer, From/envelope sender from SMTP_FROM).
//
// The message content (From, To, Subject, text and html parts of a
// multipart/alternative body) matches what nodemailer produced; transfer
// encoding, boundary, Message-ID and Date are not part of the contract
// (tests/parity/contract/auth-households.md, "POST /api/auth/forgot-password").
package email

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"strings"
	"time"

	"github.com/schaerfl/stockd/backend/internal/config"
)

// nodemailer's SMTP connection defaults: connectionTimeout 2 min for the TCP
// (and TLS) connect, socketTimeout 10 min for the whole conversation.
const (
	connectTimeout = 2 * time.Minute
	socketTimeout  = 10 * time.Minute
)

const resetSubject = "Reset your Stockd password"

// ResetText is the text/plain part of the reset mail.
func ResetText(resetURL string) string {
	return "You requested a password reset. Click the link below to set a new password:\n\n" + resetURL +
		"\n\nThis link expires in 1 hour.\n\nIf you didn't request this, you can safely ignore this email."
}

// ResetHTML is the text/html part of the reset mail (leading newline and
// trailing indentation included, as the TS template literal had them).
func ResetHTML(resetURL string) string {
	return `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px;">
        <h2 style="color: #14291a; margin-bottom: 16px;">Reset your password</h2>
        <p style="color: #555; line-height: 1.5;">You requested a password reset for your Stockd account. Click the button below to set a new password:</p>
        <a href="` + resetURL + `" style="display: inline-block; background: #14291a; color: white; padding: 14px 28px; border-radius: 12px; text-decoration: none; font-weight: bold; margin: 20px 0;">Reset Password</a>
        <p style="color: #888; font-size: 14px; line-height: 1.5;">This link expires in 1 hour. If you didn't request this, you can safely ignore this email.</p>
      </div>
    `
}

// SendPasswordResetEmail is sendPasswordResetEmail(to, resetUrl). It blocks
// until the SMTP server accepted the message (the TS handler awaited it).
func SendPasswordResetEmail(ctx context.Context, cfg *config.Config, to, resetURL string) error {
	from, err := mail.ParseAddress(cfg.SMTPFrom)
	if err != nil {
		return fmt.Errorf("parse SMTP_FROM: %w", err)
	}
	msg, err := buildMessage(from, to, resetSubject, ResetText(resetURL), ResetHTML(resetURL), time.Now())
	if err != nil {
		return err
	}
	return send(ctx, cfg, from.Address, to, msg)
}

// buildMessage renders the RFC 5322 message: headers, then a
// multipart/alternative body with a text/plain and a text/html part, both
// UTF-8 and quoted-printable. Line endings are CRLF.
func buildMessage(from *mail.Address, to, subject, text, html string, now time.Time) ([]byte, error) {
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	for _, p := range []struct{ ctype, content string }{
		{"text/plain; charset=utf-8", text},
		{"text/html; charset=utf-8", html},
	} {
		pw, err := mw.CreatePart(textproto.MIMEHeader{
			"Content-Type":              {p.ctype},
			"Content-Transfer-Encoding": {"quoted-printable"},
		})
		if err != nil {
			return nil, fmt.Errorf("mail part: %w", err)
		}
		qp := quotedprintable.NewWriter(pw)
		if _, err := qp.Write([]byte(p.content)); err != nil {
			return nil, fmt.Errorf("mail part: %w", err)
		}
		if err := qp.Close(); err != nil {
			return nil, fmt.Errorf("mail part: %w", err)
		}
	}
	if err := mw.Close(); err != nil {
		return nil, fmt.Errorf("mail body: %w", err)
	}

	msgID, err := messageID(from.Address)
	if err != nil {
		return nil, err
	}
	var msg bytes.Buffer
	header := func(name, value string) {
		msg.WriteString(name + ": " + value + "\r\n")
	}
	header("From", formatAddress(from))
	header("To", to)
	header("Subject", mime.QEncoding.Encode("utf-8", subject))
	header("Message-ID", msgID)
	header("Date", now.UTC().Format(time.RFC1123Z))
	header("MIME-Version", "1.0")
	header("Content-Type", `multipart/alternative; boundary="`+mw.Boundary()+`"`)
	msg.WriteString("\r\n")
	msg.Write(body.Bytes())
	return msg.Bytes(), nil
}

// formatAddress renders a mailbox the way nodemailer does: a display name
// made of atext and spaces is written bare (`Stockd <noreply@x>`), other
// ASCII names are quoted, non-ASCII names are RFC 2047 encoded.
func formatAddress(a *mail.Address) string {
	if a.Name == "" {
		return a.Address
	}
	name := a.Name
	switch {
	case !isASCII(name):
		name = mime.QEncoding.Encode("utf-8", name)
	case !isAtextPhrase(name):
		name = `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(name) + `"`
	}
	return name + " <" + a.Address + ">"
}

func isASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] >= 0x80 || s[i] < 0x20 || s[i] == 0x7f {
			return false
		}
	}
	return true
}

// isAtextPhrase reports whether s consists of RFC 5322 atext and spaces only.
func isAtextPhrase(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == ' ':
		case strings.IndexByte("!#$%&'*+-/=?^_`{|}~", c) >= 0:
		default:
			return false
		}
	}
	return true
}

func messageID(fromAddr string) (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("message id: %w", err)
	}
	domain := "localhost"
	if i := strings.LastIndexByte(fromAddr, '@'); i >= 0 && i+1 < len(fromAddr) {
		domain = fromAddr[i+1:]
	}
	return "<" + hex.EncodeToString(b[:]) + "@" + domain + ">", nil
}

// port is nodemailer's `Number(options.port) || (secure ? 465 : 587)`.
func port(cfg *config.Config) string {
	p := cfg.SMTPPort
	if math.IsNaN(p) || p == 0 {
		if cfg.SMTPSecure {
			return "465"
		}
		return "587"
	}
	return config.FormatJSNumber(p)
}

// send delivers msg in one SMTP session.
func send(ctx context.Context, cfg *config.Config, from, to string, msg []byte) error {
	host := cfg.SMTPHost
	addr := net.JoinHostPort(host, port(cfg))
	tlsConfig := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}

	dialer := &net.Dialer{Timeout: connectTimeout}
	var conn net.Conn
	var err error
	if cfg.SMTPSecure {
		td := &tls.Dialer{NetDialer: dialer, Config: tlsConfig}
		conn, err = td.DialContext(ctx, "tcp", addr)
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return fmt.Errorf("smtp connect %s: %w", addr, err)
	}
	if err := conn.SetDeadline(time.Now().Add(socketTimeout)); err != nil {
		conn.Close()
		return fmt.Errorf("smtp deadline: %w", err)
	}

	c, err := smtp.NewClient(conn, host)
	if err != nil {
		conn.Close()
		return fmt.Errorf("smtp greeting: %w", err)
	}
	defer c.Close()

	if !cfg.SMTPSecure {
		// nodemailer upgrades with STARTTLS whenever the server offers it.
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(tlsConfig); err != nil {
				return fmt.Errorf("smtp starttls: %w", err)
			}
		}
	}
	if cfg.SMTPUser != "" {
		// nodemailer logs in only when the server advertises AUTH.
		if mechs, advertised := authMechanisms(c); advertised {
			a, err := chooseAuth(mechs, cfg.SMTPUser, cfg.SMTPPass)
			if err != nil {
				return fmt.Errorf("smtp auth: %w", err)
			}
			if err := c.Auth(a); err != nil {
				return fmt.Errorf("smtp auth: %w", err)
			}
		}
	}
	if err := c.Mail(from); err != nil {
		return fmt.Errorf("smtp MAIL FROM: %w", err)
	}
	if err := c.Rcpt(to); err != nil {
		return fmt.Errorf("smtp RCPT TO: %w", err)
	}
	w, err := c.Data()
	if err != nil {
		return fmt.Errorf("smtp DATA: %w", err)
	}
	if _, err := w.Write(msg); err != nil {
		_ = w.Close() // already failing; the write error is the one to report
		return fmt.Errorf("smtp DATA write: %w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("smtp DATA end: %w", err)
	}
	// The message is accepted once DATA ended with 250; a failing QUIT does
	// not undo that, so its error is deliberately ignored.
	_ = c.Quit()
	return nil
}

// authMechanisms returns the SASL mechanisms the server advertised
// (upper-case) and whether it advertised AUTH at all, from "AUTH PLAIN LOGIN"
// and the old "AUTH=LOGIN" form.
func authMechanisms(c *smtp.Client) (map[string]bool, bool) {
	mechs := map[string]bool{}
	advertised := false
	add := func(list string) {
		for _, m := range strings.Fields(list) {
			mechs[strings.ToUpper(m)] = true
		}
	}
	if ok, params := c.Extension("AUTH"); ok {
		advertised = true
		add(params)
	}
	for _, m := range []string{"PLAIN", "LOGIN", "CRAM-MD5", "XOAUTH2"} {
		if ok, params := c.Extension("AUTH=" + m); ok {
			advertised = true
			mechs[m] = true
			add(params)
		}
	}
	return mechs, advertised
}

// chooseAuth picks the mechanism like nodemailer's login(): PLAIN if
// advertised, else LOGIN, else CRAM-MD5, and PLAIN when the server listed
// none it knows. Like nodemailer (and unlike net/smtp's PlainAuth) the
// credentials are sent whether or not the connection is encrypted:
// SMTP_SECURE / STARTTLS decide that, as before.
func chooseAuth(mechs map[string]bool, user, pass string) (smtp.Auth, error) {
	var mech string
	switch {
	case mechs["PLAIN"]:
		mech = "PLAIN"
	case mechs["LOGIN"]:
		mech = "LOGIN"
	case mechs["CRAM-MD5"]:
		mech = "CRAM-MD5"
	case mechs["XOAUTH2"]:
		return nil, errors.New("XOAUTH2 is the only advertised mechanism and is not configured")
	default:
		mech = "PLAIN"
	}
	if pass == "" {
		return nil, fmt.Errorf("missing credentials for %q", mech)
	}
	switch mech {
	case "LOGIN":
		return &loginAuth{user: user, pass: pass}, nil
	case "CRAM-MD5":
		return smtp.CRAMMD5Auth(user, pass), nil
	default:
		return &plainAuth{user: user, pass: pass}, nil
	}
}

// plainAuth is AUTH PLAIN with an empty authorization identity, sent as an
// initial response (nodemailer's format).
type plainAuth struct{ user, pass string }

func (a *plainAuth) Start(*smtp.ServerInfo) (string, []byte, error) {
	return "PLAIN", []byte("\x00" + a.user + "\x00" + a.pass), nil
}

func (a *plainAuth) Next(_ []byte, more bool) ([]byte, error) {
	if more {
		return nil, errors.New("unexpected server challenge after AUTH PLAIN")
	}
	return nil, nil
}

// loginAuth is AUTH LOGIN: the user name answers the first 334 challenge,
// the password the second, whatever their text (as nodemailer does).
type loginAuth struct {
	user, pass string
	step       int
}

func (a *loginAuth) Start(*smtp.ServerInfo) (string, []byte, error) {
	a.step = 0
	return "LOGIN", nil, nil
}

func (a *loginAuth) Next(_ []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	a.step++
	switch a.step {
	case 1:
		return []byte(a.user), nil
	case 2:
		return []byte(a.pass), nil
	default:
		return nil, errors.New("unexpected server challenge after AUTH LOGIN")
	}
}
