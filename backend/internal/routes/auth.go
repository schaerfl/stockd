// Package routes holds one Go handler per TypeScript route handler. Every
// handler here is a STUB until its area subtask replaces the body; the
// signatures and the router wiring (internal/server/router.go) are final.
// See backend/README.md for the handler pattern and file ownership.
//
// This file: src/api/routes/auth.ts (owner: subtask 04). Contract:
// tests/parity/contract/auth-households.md, part A.

package routes

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/base32"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"golang.org/x/crypto/argon2"

	"github.com/schaerfl/stockd/backend/internal/auth"
	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/email"
	"github.com/schaerfl/stockd/backend/internal/httpx"
	"github.com/schaerfl/stockd/backend/internal/middleware"
)

// ---- schemas (validate.ts) ----

var (
	authUsernameRE = regexp.MustCompile(`^[a-zA-Z0-9_\- ]+$`)
	authDigitsRE   = regexp.MustCompile(`^\d+$`)
)

const (
	authUsernamePattern = `/^[a-zA-Z0-9_\- ]+$/`
	authDigitsPattern   = `/^\d+$/`
)

func authCodeField() *middleware.StringSchema {
	return middleware.String().Length(6).Regex(authDigitsRE, authDigitsPattern)
}

func authUsernameField() *middleware.StringSchema {
	return middleware.String().Min(3).Max(32).Regex(authUsernameRE, authUsernamePattern)
}

var (
	authRegisterSchema = middleware.Object(
		middleware.Field("username", authUsernameField()),
		middleware.Field("email", middleware.String().Email().Max(255)),
		middleware.Field("password", middleware.String().Min(8).Max(128)),
	)
	authLoginSchema = middleware.Object(
		middleware.Field("email", middleware.String().Email()),
		middleware.Field("password", middleware.String().Min(1)),
	)
	authDeleteAccountSchema = middleware.Object(
		middleware.Field("password", middleware.String().Min(1)),
	)
	authUpdateProfileSchema = middleware.Object(
		middleware.Field("username", authUsernameField().Optional()),
		middleware.Field("email", middleware.String().Email().Max(255).Optional()),
	)
	authChangePasswordSchema = middleware.Object(
		middleware.Field("current_password", middleware.String().Min(1)),
		middleware.Field("new_password", middleware.String().Min(8).Max(128)),
		// Optional, default true: end every other session of the user.
		middleware.Field("sign_out_other_sessions", middleware.Bool().Optional()),
	)
	authTOTPVerifySchema = middleware.Object(
		middleware.Field("code", authCodeField()),
	)
	authTOTPChallengeSchema = middleware.Object(
		middleware.Field("tempToken", middleware.String().GUID()),
		middleware.Field("code", authCodeField()),
	)
	authTOTPDisableSchema = middleware.Object(
		middleware.Field("password", middleware.String().Min(1)),
		middleware.Field("code", authCodeField()),
	)
	authForgotPasswordSchema = middleware.Object(
		middleware.Field("email", middleware.String().Email()),
	)
	authResetPasswordSchema = middleware.Object(
		middleware.Field("token", middleware.String().GUID()),
		middleware.Field("new_password", middleware.String().Min(8).Max(128)),
	)
)

// ---- user rows and DTO ----

// authUserColumns are the columns of `SELECT * FROM users` that the handlers
// read (named explicitly so the scan does not depend on column order).
const authUserColumns = "id, username, email, password_hash, password_hash_raw, avatar_path, totp_secret, totp_enabled, is_locked, created_at"

type authUserRow struct {
	ID           string
	Username     string
	Email        string
	PasswordHash string
	// PasswordHashRaw is 1 when PasswordHash is the hash of the password as
	// typed (written by the Go server), 0 for a hash written by the Bun
	// backend's register, which hashed the SANITISED password.
	PasswordHashRaw int64
	AvatarPath      sql.NullString
	TOTPSecret      sql.NullString
	TOTPEnabled     int64
	IsLocked        int64
	CreatedAt       httpx.NullJSTime
}

// authLoadUser runs `SELECT * FROM users WHERE <where>`; nil when no row.
func authLoadUser(ctx context.Context, d *httpx.Deps, where string, arg any) (*authUserRow, error) {
	u := &authUserRow{}
	err := d.DB.QueryRowContext(ctx, "SELECT "+authUserColumns+" FROM users WHERE "+where, arg).Scan(
		&u.ID, &u.Username, &u.Email, &u.PasswordHash, &u.PasswordHashRaw, &u.AvatarPath, &u.TOTPSecret, &u.TOTPEnabled, &u.IsLocked, &u.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load user: %w", err)
	}
	return u, nil
}

// authUserDTO is userDTO(user) from auth.ts.
type authUserDTO struct {
	ID          string           `json:"id"`
	Username    string           `json:"username"`
	Email       string           `json:"email"`
	AvatarURL   *string          `json:"avatar_url"`
	TOTPEnabled bool             `json:"totp_enabled"`
	CreatedAt   httpx.NullJSTime `json:"created_at"`
}

func authToDTO(u *authUserRow) authUserDTO {
	dto := authUserDTO{
		ID:          u.ID,
		Username:    u.Username,
		Email:       u.Email,
		TOTPEnabled: u.TOTPEnabled == 1,
		CreatedAt:   u.CreatedAt,
	}
	if u.AvatarPath.Valid && u.AvatarPath.String != "" {
		url := "/api/avatars/" + u.ID
		dto.AvatarURL = &url
	}
	return dto
}

// authMeDTO is { ...userDTO(row), household_id, household_role }.
type authMeDTO struct {
	authUserDTO
	HouseholdID   *string `json:"household_id"`
	HouseholdRole *string `json:"household_role"`
}

type authOK struct {
	OK bool `json:"ok"`
}

type authOKTOTP struct {
	OK          bool `json:"ok"`
	TOTPEnabled bool `json:"totp_enabled"`
}

// ---- small helpers ----

// authNewUUID is crypto.randomUUID(): a random (version 4) UUID, lower case.
func authNewUUID() (string, error) {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", fmt.Errorf("random uuid: %w", err)
	}
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b[:])
	return h[0:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:32], nil
}

// authLower is String.prototype.toLowerCase for the validated (ASCII-only,
// see the zod email regex) email addresses it is applied to.
func authLower(s string) string { return strings.ToLower(s) }

func authSHA256Hex(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

// authTooManyAttempts is the 429 of login and the 2FA challenge.
func authTooManyAttempts(retryAfter int) *httpx.Response {
	return httpx.Error(http.StatusTooManyRequests, "Too many login attempts. Please try again later.").
		WithHeader("Retry-After", strconv.Itoa(retryAfter))
}

func authStrPtr(s string) *string { return &s }

// ---- password hashing (@node-rs/argon2 with ARGON2_OPTIONS) ----

// ARGON2_OPTIONS = { memoryCost: 65536, timeCost: 3, parallelism: 1 } plus
// the library defaults: argon2id, version 0x13, 32-byte output, 16-byte salt.
const (
	authArgonMemory  = 65536
	authArgonTime    = 3
	authArgonThreads = 1
	authArgonKeyLen  = 32
	authArgonSaltLen = 16
)

var authB64 = base64.RawStdEncoding

// authArgonSlots bounds concurrent argon2 computations. Each one allocates
// its memory cost (64 MiB with ARGON2_OPTIONS); unbounded, a burst of
// unauthenticated logins would exhaust the pod's memory. @node-rs/argon2 ran
// on libuv's bounded worker pool; here requests simply queue for a slot.
// Two slots, not one per CPU: Go frees the 64 MiB blocks only at the next GC,
// so four concurrent hashes measured >500 MB RSS, over the pod's 256Mi limit.
// main.go also sets a soft memory limit from the cgroup (see memlimit.go).
var authArgonSlots = make(chan struct{}, min(runtime.NumCPU(), 2))

// authArgon runs fn (one argon2 computation) while holding a slot. The slot
// is taken before fn allocates anything and released when fn returns.
func authArgon(fn func() []byte) []byte {
	authArgonSlots <- struct{}{}
	defer func() { <-authArgonSlots }()
	return fn()
}

// authHashPassword is hash(password, ARGON2_OPTIONS): a PHC string
// $argon2id$v=19$m=65536,t=3,p=1$<salt>$<hash> (unpadded standard base64).
func authHashPassword(password string) (string, error) {
	salt := make([]byte, authArgonSaltLen)
	if _, err := rand.Read(salt); err != nil {
		return "", fmt.Errorf("argon2 salt: %w", err)
	}
	key := authArgon(func() []byte {
		return argon2.IDKey([]byte(password), salt, authArgonTime, authArgonMemory, authArgonThreads, authArgonKeyLen)
	})
	return fmt.Sprintf("$argon2id$v=%d$m=%d,t=%d,p=%d$%s$%s",
		argon2.Version, authArgonMemory, authArgonTime, authArgonThreads, authB64.EncodeToString(salt), authB64.EncodeToString(key)), nil
}

// authPHC is a parsed argon2 PHC string.
type authPHC struct {
	variant      string
	memory, time uint32
	threads      uint8
	salt, hash   []byte
}

// authParsePHC parses $argon2{id,i}$v=19$m=..,t=..,p=..$salt$hash. The
// parameters are read from the string (any order, keyid/data ignored), like
// the Bun library. Version 0x13 only; argon2d is not supported.
func authParsePHC(phc string) (*authPHC, error) {
	parts := strings.Split(phc, "$")
	if len(parts) != 6 || parts[0] != "" {
		return nil, errors.New("argon2: invalid PHC string")
	}
	p := &authPHC{variant: parts[1]}
	if p.variant != "argon2id" && p.variant != "argon2i" {
		return nil, fmt.Errorf("argon2: unsupported algorithm %q", p.variant)
	}
	if parts[2] != "v=19" {
		return nil, errors.New("argon2: unsupported version")
	}
	var haveM, haveT, haveP bool
	for _, kv := range strings.Split(parts[3], ",") {
		k, v, ok := strings.Cut(kv, "=")
		if !ok {
			return nil, errors.New("argon2: invalid parameter")
		}
		switch k {
		case "m":
			n, err := strconv.ParseUint(v, 10, 32)
			if err != nil {
				return nil, errors.New("argon2: invalid m")
			}
			p.memory, haveM = uint32(n), true
		case "t":
			n, err := strconv.ParseUint(v, 10, 32)
			if err != nil || n < 1 {
				return nil, errors.New("argon2: invalid t")
			}
			p.time, haveT = uint32(n), true
		case "p":
			n, err := strconv.ParseUint(v, 10, 8)
			if err != nil || n < 1 {
				return nil, errors.New("argon2: invalid p")
			}
			p.threads, haveP = uint8(n), true
		case "keyid", "data":
		default:
			return nil, fmt.Errorf("argon2: unknown parameter %q", k)
		}
	}
	if !haveM || !haveT || !haveP || p.memory < 8*uint32(p.threads) {
		return nil, errors.New("argon2: missing or invalid parameters")
	}
	var err error
	if p.salt, err = authB64.DecodeString(parts[4]); err != nil || len(p.salt) < 4 {
		return nil, errors.New("argon2: invalid salt")
	}
	if p.hash, err = authB64.DecodeString(parts[5]); err != nil || len(p.hash) < 4 {
		return nil, errors.New("argon2: invalid hash")
	}
	return p, nil
}

// authVerifyPassword is verify(hash, password): false on mismatch, an error
// (the TS throw → 500) when the stored string is not a usable argon2 hash.
func authVerifyPassword(phc, password string) (bool, error) {
	p, err := authParsePHC(phc)
	if err != nil {
		return false, err
	}
	keyLen := uint32(len(p.hash))
	key := authArgon(func() []byte {
		if p.variant == "argon2id" {
			return argon2.IDKey([]byte(password), p.salt, p.time, p.memory, p.threads, keyLen)
		}
		return argon2.Key([]byte(password), p.salt, p.time, p.memory, p.threads, keyLen)
	})
	return subtle.ConstantTimeCompare(key, p.hash) == 1, nil
}

// ---- TOTP secret encryption (getEncryptionKey / encrypt / decrypt) ----

// authNodeHex is Buffer.from(s, 'hex'): decode hex pairs from the start and
// stop at the first pair that is not two hex digits (odd tail ignored).
func authNodeHex(s string) []byte {
	out := make([]byte, 0, len(s)/2)
	for i := 0; i+1 < len(s); i += 2 {
		b, err := hex.DecodeString(s[i : i+2])
		if err != nil {
			break
		}
		out = append(out, b[0])
	}
	return out
}

// authEncryptionKey is getEncryptionKey(): SESSION_SECRET's leading hex
// bytes when there are at least 32 (first 32 used), else SHA-256 of it.
func authEncryptionKey(secret string) ([]byte, error) {
	if secret == "" {
		return nil, errors.New("SESSION_SECRET not set")
	}
	if b := authNodeHex(secret); len(b) >= 32 {
		return b[:32], nil
	}
	sum := sha256.Sum256([]byte(secret))
	return sum[:], nil
}

// authEncryptTOTPSecret is encryptTotpSecret: AES-256-GCM, random 12-byte
// IV, stored as hex(iv):hex(tag):hex(ciphertext).
func authEncryptTOTPSecret(sessionSecret, plain string) (string, error) {
	key, err := authEncryptionKey(sessionSecret)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", fmt.Errorf("totp encrypt: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", fmt.Errorf("totp encrypt: %w", err)
	}
	iv := make([]byte, gcm.NonceSize())
	if _, err := rand.Read(iv); err != nil {
		return "", fmt.Errorf("totp encrypt iv: %w", err)
	}
	sealed := gcm.Seal(nil, iv, []byte(plain), nil)
	ct, tag := sealed[:len(sealed)-gcm.Overhead()], sealed[len(sealed)-gcm.Overhead():]
	return hex.EncodeToString(iv) + ":" + hex.EncodeToString(tag) + ":" + hex.EncodeToString(ct), nil
}

// authDecryptTOTPSecret is decryptTotpSecret. Any malformed value, a wrong
// key or a failed tag check is an error (the TS throw → 500).
func authDecryptTOTPSecret(sessionSecret string, stored sql.NullString) (string, error) {
	if !stored.Valid {
		return "", errors.New("totp decrypt: secret is NULL")
	}
	parts := strings.Split(stored.String, ":")
	if len(parts) < 3 {
		return "", errors.New("totp decrypt: malformed secret")
	}
	iv, tag, ct := authNodeHex(parts[0]), authNodeHex(parts[1]), authNodeHex(parts[2])
	key, err := authEncryptionKey(sessionSecret)
	if err != nil {
		return "", err
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return "", fmt.Errorf("totp decrypt: %w", err)
	}
	var gcm cipher.AEAD
	switch {
	case len(iv) == 12 && len(tag) >= 12 && len(tag) <= 16:
		gcm, err = cipher.NewGCMWithTagSize(block, len(tag))
	case len(iv) > 0 && len(tag) == 16:
		gcm, err = cipher.NewGCMWithNonceSize(block, len(iv))
	default:
		return "", errors.New("totp decrypt: invalid iv or tag length")
	}
	if err != nil {
		return "", fmt.Errorf("totp decrypt: %w", err)
	}
	plain, err := gcm.Open(nil, iv, append(append([]byte(nil), ct...), tag...), nil)
	if err != nil {
		return "", fmt.Errorf("totp decrypt: %w", err)
	}
	return string(plain), nil
}

// ---- TOTP (otpauth: SHA1, 6 digits, 30 s, window 1) ----

const (
	authTOTPDigits = 6
	authTOTPPeriod = 30
	authTOTPWindow = 1
)

var authBase32 = base32.StdEncoding.WithPadding(base32.NoPadding)

const authBase32Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

// authBase32Decode is otpauth's base32Decode: spaces removed, upper-cased,
// trailing '=' stripped, any other non-alphabet character is an error,
// leftover bits ignored.
func authBase32Decode(s string) ([]byte, error) {
	s = strings.ToUpper(strings.ReplaceAll(s, " ", ""))
	s = strings.TrimRight(s, "=")
	out := make([]byte, 0, len(s)*5/8)
	var value uint32
	bits := 0
	for i := 0; i < len(s); i++ {
		idx := strings.IndexByte(authBase32Alphabet, s[i])
		if idx < 0 {
			return nil, fmt.Errorf("invalid base32 character %q", s[i])
		}
		value = value<<5 | uint32(idx)
		bits += 5
		if bits >= 8 {
			bits -= 8
			out = append(out, byte(value>>bits))
		}
	}
	return out, nil
}

// authHOTP is HOTP.generate: HMAC-SHA1 over the 8-byte big-endian counter,
// dynamic truncation, 6 digits zero-padded.
func authHOTP(key []byte, counter int64) string {
	var msg [8]byte
	binary.BigEndian.PutUint64(msg[:], uint64(counter))
	mac := hmac.New(sha1.New, key)
	mac.Write(msg[:])
	sum := mac.Sum(nil)
	off := sum[len(sum)-1] & 15
	code := (uint32(sum[off])&0x7f)<<24 | uint32(sum[off+1])<<16 | uint32(sum[off+2])<<8 | uint32(sum[off+3])
	s := strconv.FormatUint(uint64(code%1000000), 10)
	return strings.Repeat("0", authTOTPDigits-len(s)) + s
}

// authTOTPValid is `new TOTP({ secret }).validate({ token, window: 1 }) !==
// null` at time now: counters current, -1, +1, constant-time compared. It
// also returns the matched time step (the HOTP counter), which the caller
// claims against replay (authClaimTOTPStep). A secret that is not base32 is
// an error (Secret.fromBase32 threw).
func authTOTPValid(secretB32, token string, now time.Time) (step int64, ok bool, err error) {
	key, err := authBase32Decode(secretB32)
	if err != nil {
		return 0, false, fmt.Errorf("totp secret: %w", err)
	}
	if httpx.JSLength(token) != authTOTPDigits {
		return 0, false, nil
	}
	counter := now.UnixMilli() / 1000 / authTOTPPeriod // Math.floor(Date.now() / 1000 / period); now > epoch
	if subtle.ConstantTimeCompare([]byte(token), []byte(authHOTP(key, counter))) == 1 {
		return counter, true, nil
	}
	for i := int64(1); i <= authTOTPWindow; i++ {
		if subtle.ConstantTimeCompare([]byte(token), []byte(authHOTP(key, counter-i))) == 1 {
			return counter - i, true, nil
		}
		if subtle.ConstantTimeCompare([]byte(token), []byte(authHOTP(key, counter+i))) == 1 {
			return counter + i, true, nil
		}
	}
	return 0, false, nil
}

// authEncodeURIComponent is JavaScript's encodeURIComponent (UTF-8; leaves
// A-Z a-z 0-9 - _ . ! ~ * ' ( ) unescaped).
func authEncodeURIComponent(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("-_.!~*'()", c) >= 0 {
			b.WriteByte(c)
			continue
		}
		fmt.Fprintf(&b, "%%%02X", c)
	}
	return b.String()
}

// authTOTPURI is TOTP.toString() with issuerInLabel (the default).
func authTOTPURI(issuer, label, secretB32 string) string {
	e := authEncodeURIComponent
	uri := "otpauth://totp/"
	if issuer != "" {
		uri += e(issuer) + ":" + e(label) + "?issuer=" + e(issuer) + "&"
	} else {
		uri += e(label) + "?"
	}
	return uri + "secret=" + e(secretB32) + "&algorithm=SHA1&digits=" + strconv.Itoa(authTOTPDigits) + "&period=" + strconv.Itoa(authTOTPPeriod)
}

// authCheckTOTP decrypts a stored secret, validates code against it now and
// claims the matched time step for the user (replay protection): a code is
// accepted once, and never one of a step at or before the last accepted one.
// false (no error) means "invalid code", also when the step was already used.
func authCheckTOTP(ctx context.Context, d *httpx.Deps, userID string, stored sql.NullString, code string) (bool, error) {
	secret, err := authDecryptTOTPSecret(d.Cfg.SessionSecret, stored)
	if err != nil {
		return false, err
	}
	step, valid, err := authTOTPValid(secret, code, time.Now())
	if err != nil || !valid {
		return false, err
	}
	return authClaimTOTPStep(ctx, d, userID, stored.String, step)
}

// authClaimTOTPStep atomically records step as the user's last accepted TOTP
// step, only if it is newer than the stored one and the secret is still the
// one the code was checked against. false when another request claimed this
// (or a later) step first, or the secret changed in between.
func authClaimTOTPStep(ctx context.Context, d *httpx.Deps, userID, storedSecret string, step int64) (bool, error) {
	res, err := d.DB.ExecContext(ctx,
		"UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_secret = ? AND (totp_last_step IS NULL OR totp_last_step < ?)",
		step, userID, storedSecret, step)
	if err != nil {
		return false, fmt.Errorf("totp claim step: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, fmt.Errorf("totp claim step: %w", err)
	}
	return n == 1, nil
}

// authCheckPassword verifies a login or current-password input against the
// user's stored hash. A legacy hash (password_hash_raw = 0, written by the
// Bun backend's register) is the hash of the SANITISED password: when the raw
// input does not verify and sanitising changes it, the sanitised form is
// tried too. A raw hash (password_hash_raw = 1) verifies the raw input only.
// The stored hash is never rewritten here.
func authCheckPassword(u *authUserRow, raw string) (bool, error) {
	ok, err := authVerifyPassword(u.PasswordHash, raw)
	if err != nil || ok || u.PasswordHashRaw != 0 {
		return ok, err
	}
	sanitised := middleware.SanitiseString(raw)
	if sanitised == raw {
		return false, nil
	}
	return authVerifyPassword(u.PasswordHash, sanitised)
}

// ---- handlers ----

// HandleRegister is handleRegister: POST /api/auth/register (public).
func HandleRegister(d *httpx.Deps, r *http.Request) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authRegisterSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	// sanitiseStrings runs on username and email; the password is hashed
	// exactly as typed (sanitising it was a bug fixed after the Go port).
	username := middleware.SanitiseString(body["username"].(string))
	emailAddr := authLower(middleware.SanitiseString(body["email"].(string)))
	password := body["password"].(string)

	var existing string
	err := d.DB.QueryRowContext(ctx, "SELECT id FROM users WHERE email = ?", emailAddr).Scan(&existing)
	if err == nil {
		return httpx.Error(http.StatusConflict, "Email already taken"), nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("register lookup: %w", err)
	}

	id, err := authNewUUID()
	if err != nil {
		return nil, err
	}
	passwordHash, err := authHashPassword(password)
	if err != nil {
		return nil, err
	}
	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO users (id, username, email, password_hash, password_hash_raw) VALUES (?, ?, ?, ?, 1)",
		id, username, emailAddr, passwordHash); err != nil {
		return nil, fmt.Errorf("register insert: %w", err)
	}

	u, err := authLoadUser(ctx, d, "id = ?", id)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return nil, errors.New("register: user row missing after insert")
	}
	return httpx.JSON(http.StatusCreated, authToDTO(u)), nil
}

// HandleLogin is handleLogin: POST /api/auth/login (public).
func HandleLogin(d *httpx.Deps, r *http.Request) (*httpx.Response, error) {
	// The body is read first, before any query (the global 408 test).
	body, errRes := middleware.ParseBody(r, authLoginSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	ip := middleware.ClientIP(r)
	ua := httpx.OptionalHeader(r, "User-Agent")
	emailAddr := authLower(body["email"].(string))
	password := body["password"].(string)

	u, err := authLoadUser(ctx, d, "email = ?", emailAddr)
	if err != nil {
		return nil, err
	}
	var userID *string
	if u != nil {
		userID = &u.ID
	}

	lockout, err := middleware.CheckLoginLockout(ctx, d.DB, d.Cfg, userID, ip)
	if err != nil {
		return nil, err
	}
	if lockout.Locked {
		if err := middleware.LogLoginAttempt(ctx, d.DB, userID, ip, false, authStrPtr(lockout.Reason), ua); err != nil {
			return nil, err
		}
		return authTooManyAttempts(lockout.RetryAfter), nil
	}

	invalid := httpx.Error(http.StatusUnauthorized, "Invalid credentials")
	if u == nil {
		// Timing equalisation: hash a dummy password like the TS did.
		if _, err := authHashPassword("dummy-password-for-timing"); err != nil {
			return nil, err
		}
		if err := middleware.LogLoginAttempt(ctx, d.DB, nil, ip, false, authStrPtr("not_found"), ua); err != nil {
			return nil, err
		}
		return invalid, nil
	}
	if u.IsLocked != 0 {
		if err := middleware.LogLoginAttempt(ctx, d.DB, userID, ip, false, authStrPtr("account_locked"), ua); err != nil {
			return nil, err
		}
		return invalid, nil
	}
	valid, err := authCheckPassword(u, password)
	if err != nil {
		return nil, err
	}
	if !valid {
		if err := middleware.LogLoginAttempt(ctx, d.DB, userID, ip, false, authStrPtr("wrong_password"), ua); err != nil {
			return nil, err
		}
		return invalid, nil
	}

	sessionID, err := authNewUUID()
	if err != nil {
		return nil, err
	}
	pending := u.TOTPEnabled == 1
	expiresMinutes, pendingFlag := d.Cfg.SessionMaxAgeDays*24*60, 0
	if pending {
		expiresMinutes, pendingFlag = 5, 1
	}
	// Without a User-Agent header the session stores NULL (the Bun backend
	// failed here with a 500; fixed after the Go port).
	var sessionUA any
	if ua != nil {
		sessionUA = httpx.JSSubstring(*ua, 512)
	}
	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO sessions (id, user_id, ip_address, user_agent, is_pending_2fa, expires_at) VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE))",
		sessionID, u.ID, ip, sessionUA, pendingFlag, expiresMinutes); err != nil {
		return nil, fmt.Errorf("create session: %w", err)
	}
	if err := middleware.LogLoginAttempt(ctx, d.DB, userID, ip, true, nil, ua); err != nil {
		return nil, err
	}

	if pending {
		return httpx.JSON(http.StatusAccepted, struct {
			Requires2fa bool   `json:"requires2fa"`
			TempToken   string `json:"tempToken"`
		}{true, sessionID}), nil
	}
	return httpx.JSON(http.StatusOK, authToDTO(u)).WithHeader("Set-Cookie", httpx.SessionCookie(d.Cfg, sessionID)), nil
}

// authLogoutSessionID is the cookie parsing of handleLogout:
// split(';').find(c => c.trim().startsWith('session='))?.split('=')[1]?.trim().
// The first matching pair wins and the value ends at the next '='.
func authLogoutSessionID(header string) string {
	for _, c := range strings.Split(header, ";") {
		if strings.HasPrefix(strings.TrimLeft(c, config.JSWhitespace), "session=") {
			parts := strings.Split(c, "=")
			return strings.Trim(parts[1], config.JSWhitespace)
		}
	}
	return ""
}

// HandleLogout is handleLogout: POST /api/auth/logout (session required (checked by the router; the handler re-reads the cookie)).
func HandleLogout(d *httpx.Deps, r *http.Request) (*httpx.Response, error) {
	vals := r.Header.Values("Cookie")
	if header := strings.Join(vals, ", "); header != "" {
		if sessionID := authLogoutSessionID(header); sessionID != "" {
			ctx := r.Context()
			if _, err := d.DB.ExecContext(ctx, "DELETE FROM sessions WHERE id = ?", sessionID); err != nil {
				return nil, fmt.Errorf("logout: %w", err)
			}
			auth.InvalidateSessionCache(ctx, d, sessionID)
		}
	}
	return httpx.JSON(http.StatusOK, authOK{true}).WithHeader("Set-Cookie", httpx.ClearSessionCookie), nil
}

// HandleMe is handleMe: GET /api/auth/me (session required).
func HandleMe(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	u, err := authLoadUser(r.Context(), d, "id = ?", user.ID)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return httpx.Error(http.StatusNotFound, "Not found"), nil
	}
	return httpx.JSON(http.StatusOK, authMeDTO{
		authUserDTO:   authToDTO(u),
		HouseholdID:   user.HouseholdID,
		HouseholdRole: user.HouseholdRole,
	}), nil
}

// Handle2faChallenge is handle2faChallenge: POST /api/auth/2fa/challenge (public).
func Handle2faChallenge(d *httpx.Deps, r *http.Request) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authTOTPChallengeSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	tempToken := body["tempToken"].(string)
	code := body["code"].(string)

	var userID string
	var totpSecret sql.NullString
	err := d.DB.QueryRowContext(ctx,
		"SELECT s.user_id, u.totp_secret FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.is_pending_2fa = 1 AND s.expires_at > NOW()",
		tempToken).Scan(&userID, &totpSecret)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.Error(http.StatusUnauthorized, "Invalid or expired 2FA session"), nil
	}
	if err != nil {
		return nil, fmt.Errorf("2fa challenge lookup: %w", err)
	}

	valid, err := authCheckTOTP(ctx, d, userID, totpSecret, code)
	if err != nil {
		return nil, err
	}
	if !valid {
		// Failed 2FA codes count toward the same lockout as bad passwords.
		ip := middleware.ClientIP(r)
		ua := httpx.OptionalHeader(r, "User-Agent")
		if err := middleware.LogLoginAttempt(ctx, d.DB, &userID, ip, false, authStrPtr("2fa_failed"), ua); err != nil {
			return nil, err
		}
		lockout, err := middleware.CheckLoginLockout(ctx, d.DB, d.Cfg, &userID, ip)
		if err != nil {
			return nil, err
		}
		if lockout.Locked {
			if _, err := d.DB.ExecContext(ctx, "DELETE FROM sessions WHERE id = ?", tempToken); err != nil {
				return nil, fmt.Errorf("2fa challenge: %w", err)
			}
			return authTooManyAttempts(lockout.RetryAfter), nil
		}
		return httpx.Error(http.StatusUnauthorized, "Invalid 2FA code"), nil
	}

	// Promote the session: clear the pending flag, extend the expiry.
	if _, err := d.DB.ExecContext(ctx,
		"UPDATE sessions SET is_pending_2fa = 0, expires_at = DATE_ADD(NOW(), INTERVAL ? DAY) WHERE id = ?",
		d.Cfg.SessionMaxAgeDays, tempToken); err != nil {
		return nil, fmt.Errorf("2fa challenge promote: %w", err)
	}
	u, err := authLoadUser(ctx, d, "id = ?", userID)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return nil, errors.New("2fa challenge: user row missing")
	}
	return httpx.JSON(http.StatusOK, authToDTO(u)).WithHeader("Set-Cookie", httpx.SessionCookie(d.Cfg, tempToken)), nil
}

// Handle2faDisable is handle2faDisable: DELETE /api/auth/2fa (session required).
func Handle2faDisable(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authTOTPDisableSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	u, err := authLoadUser(ctx, d, "id = ?", user.ID)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return httpx.Error(http.StatusNotFound, "Not found"), nil
	}
	if u.TOTPEnabled == 0 {
		return httpx.Error(http.StatusBadRequest, "2FA is not enabled"), nil
	}
	valid, err := authCheckPassword(u, body["password"].(string))
	if err != nil {
		return nil, err
	}
	if !valid {
		return httpx.Error(http.StatusUnauthorized, "Invalid password"), nil
	}
	valid, err = authCheckTOTP(ctx, d, user.ID, u.TOTPSecret, body["code"].(string))
	if err != nil {
		return nil, err
	}
	if !valid {
		return httpx.Error(http.StatusUnauthorized, "Invalid 2FA code"), nil
	}
	if _, err := d.DB.ExecContext(ctx, "UPDATE users SET totp_enabled = 0, totp_secret = NULL, totp_last_step = NULL WHERE id = ?", user.ID); err != nil {
		return nil, fmt.Errorf("2fa disable: %w", err)
	}
	return httpx.JSON(http.StatusOK, authOKTOTP{OK: true, TOTPEnabled: false}), nil
}

// HandleDeleteAccount is handleDeleteAccount: DELETE /api/auth/account (session required).
func HandleDeleteAccount(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authDeleteAccountSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	u, err := authLoadUser(ctx, d, "id = ?", user.ID)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return httpx.Error(http.StatusNotFound, "Not found"), nil
	}
	valid, err := authCheckPassword(u, body["password"].(string))
	if err != nil {
		return nil, err
	}
	if !valid {
		return httpx.Error(http.StatusUnauthorized, "Invalid password"), nil
	}

	if err := authDeleteAccount(ctx, d, user); err != nil {
		log.Printf("[deleteAccount] Failed: %v", err)
		return httpx.Error(http.StatusInternalServerError, "Failed to delete account"), nil
	}
	return httpx.JSON(http.StatusOK, authOK{true}).WithHeader("Set-Cookie", httpx.ClearSessionCookie), nil
}

// authDeleteAccount is the try block of handleDeleteAccount (no transaction,
// as in TS).
func authDeleteAccount(ctx context.Context, d *httpx.Deps, user *auth.SessionUser) error {
	if user.HasHousehold() {
		rows, err := d.DB.QueryContext(ctx,
			"SELECT user_id FROM household_members WHERE household_id = ? AND user_id != ?",
			*user.HouseholdID, user.ID)
		if err != nil {
			return err
		}
		others := rows.Next()
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if _, err := d.DB.ExecContext(ctx, "DELETE FROM household_members WHERE user_id = ?", user.ID); err != nil {
			return err
		}
		if !others {
			// Sole member: the household goes too (FK cascades).
			if _, err := d.DB.ExecContext(ctx, "DELETE FROM households WHERE id = ?", *user.HouseholdID); err != nil {
				return err
			}
		} else {
			// Other members remain. Account deletion is irreversible and must
			// never be blocked, so unlike leaving (which asks a sole admin to
			// promote someone first) we hand admin over automatically: if
			// removing this user left the household with no admin, the
			// earliest-joined remaining member is promoted so the household
			// stays manageable. (tie-break on user_id for a deterministic pick.)
			hasAdmin, err := hhExists(ctx, d,
				"SELECT user_id FROM household_members WHERE household_id = ? AND role = ?", *user.HouseholdID, "admin")
			if err != nil {
				return err
			}
			if !hasAdmin {
				var successor string
				if err := d.DB.QueryRowContext(ctx,
					"SELECT user_id FROM household_members WHERE household_id = ? ORDER BY joined_at ASC, user_id ASC LIMIT 1",
					*user.HouseholdID).Scan(&successor); err != nil {
					return err
				}
				if _, err := d.DB.ExecContext(ctx,
					"UPDATE household_members SET role = 'admin' WHERE household_id = ? AND user_id = ?",
					*user.HouseholdID, successor); err != nil {
					return err
				}
				// The promoted member's cached session still shows the old role
				// until its TTL; drop it so the new admin takes effect at once.
				auth.InvalidateUserSessionCache(ctx, d, successor)
			}
		}
	}
	if _, err := d.DB.ExecContext(ctx, "DELETE FROM sessions WHERE user_id = ?", user.ID); err != nil {
		return err
	}
	auth.InvalidateUserSessionCache(ctx, d, user.ID)
	if _, err := d.DB.ExecContext(ctx, "DELETE FROM users WHERE id = ?", user.ID); err != nil {
		return err
	}
	return nil
}

// HandleUpdateProfile is handleUpdateProfile: PATCH /api/auth/profile (session required).
func HandleUpdateProfile(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authUpdateProfileSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	data := middleware.SanitiseStrings(body).(map[string]any)

	if emailAddr, _ := data["email"].(string); emailAddr != "" {
		emailAddr = authLower(emailAddr)
		var existing string
		err := d.DB.QueryRowContext(ctx, "SELECT id FROM users WHERE email = ? AND id != ?", emailAddr, user.ID).Scan(&existing)
		if err == nil {
			return httpx.Error(http.StatusConflict, "Email already taken"), nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("profile email lookup: %w", err)
		}
		if _, err := d.DB.ExecContext(ctx, "UPDATE users SET email = ? WHERE id = ?", emailAddr, user.ID); err != nil {
			return nil, fmt.Errorf("profile email update: %w", err)
		}
	}
	if username, _ := data["username"].(string); username != "" {
		if _, err := d.DB.ExecContext(ctx, "UPDATE users SET username = ? WHERE id = ?", username, user.ID); err != nil {
			return nil, fmt.Errorf("profile username update: %w", err)
		}
	}

	u, err := authLoadUser(ctx, d, "id = ?", user.ID)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return nil, errors.New("profile: user row missing")
	}
	return httpx.JSON(http.StatusOK, authToDTO(u)), nil
}

// HandleChangePassword is handleChangePassword: POST /api/auth/password (session required).
func HandleChangePassword(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authChangePasswordSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	u, err := authLoadUser(ctx, d, "id = ?", user.ID)
	if err != nil {
		return nil, err
	}
	if u == nil {
		return httpx.Error(http.StatusNotFound, "Not found"), nil
	}
	valid, err := authCheckPassword(u, body["current_password"].(string))
	if err != nil {
		return nil, err
	}
	if !valid {
		return httpx.Error(http.StatusUnauthorized, "Current password is incorrect"), nil
	}
	newHash, err := authHashPassword(body["new_password"].(string))
	if err != nil {
		return nil, err
	}
	if _, err := d.DB.ExecContext(ctx, "UPDATE users SET password_hash = ?, password_hash_raw = 1 WHERE id = ?", newHash, user.ID); err != nil {
		return nil, fmt.Errorf("change password: %w", err)
	}
	// Every other session of the user ends (the caller's stays), unless the
	// client explicitly sent sign_out_other_sessions: false.
	if signOut, ok := body["sign_out_other_sessions"].(bool); !ok || signOut {
		if err := authEndOtherSessions(ctx, d, user.ID, auth.SessionID(r)); err != nil {
			return nil, err
		}
	}
	return httpx.JSON(http.StatusOK, authOK{true}), nil
}

// authEndOtherSessions deletes every session row of userID except
// keepSessionID, and drops their Redis cache entries so that no pod can still
// authenticate them from the cache. Cache deletion ignores the Redis back-off.
func authEndOtherSessions(ctx context.Context, d *httpx.Deps, userID, keepSessionID string) error {
	rows, err := d.DB.QueryContext(ctx, "SELECT id FROM sessions WHERE user_id = ? AND id != ?", userID, keepSessionID)
	if err != nil {
		return fmt.Errorf("end other sessions: %w", err)
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return fmt.Errorf("end other sessions: %w", err)
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("end other sessions: %w", err)
	}
	if _, err := d.DB.ExecContext(ctx, "DELETE FROM sessions WHERE user_id = ? AND id != ?", userID, keepSessionID); err != nil {
		return fmt.Errorf("end other sessions: %w", err)
	}
	for _, id := range ids {
		auth.InvalidateSessionCache(ctx, d, id)
	}
	// Also entries whose row was already gone (or appeared after the SELECT).
	auth.InvalidateUserSessionCacheExcept(ctx, d, userID, keepSessionID)
	authScheduleSessionResweep(d, userID, keepSessionID)
	return nil
}

// authSessionResweepDelay is how long after ending sessions the Redis session
// cache is swept a second time (see authScheduleSessionResweep).
const authSessionResweepDelay = 2 * time.Second

// authScheduleSessionResweep sweeps the user's Redis session-cache entries
// (except keepSessionID) once more after authSessionResweepDelay. A request on
// another pod that read a session row just before it was deleted can write its
// sess: entry back after the first invalidation; the second sweep removes it.
func authScheduleSessionResweep(d *httpx.Deps, userID, keepSessionID string) {
	time.AfterFunc(authSessionResweepDelay, func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		auth.InvalidateUserSessionCacheExcept(ctx, d, userID, keepSessionID)
	})
}

// authMaxAvatarBytes is the 5 MB avatar limit.
const authMaxAvatarBytes = 5 * 1024 * 1024

// HandleUploadAvatar is handleUploadAvatar: POST /api/auth/avatar (session required).
func HandleUploadAvatar(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	contentType := ""
	if v := httpx.OptionalHeader(r, "Content-Type"); v != nil {
		contentType = *v
	}
	if !strings.HasPrefix(contentType, "image/") {
		return httpx.Error(http.StatusBadRequest, "Must be an image"), nil
	}
	ext := "jpg"
	if strings.Contains(contentType, "png") {
		ext = "png"
	} else if strings.Contains(contentType, "webp") {
		ext = "webp"
	}

	// req.arrayBuffer(): the whole body is read before the size check. Only
	// the first max+1 bytes are kept; the rest is read and discarded.
	data, err := io.ReadAll(io.LimitReader(r.Body, authMaxAvatarBytes+1))
	if err != nil {
		return nil, fmt.Errorf("avatar body: %w", err)
	}
	if len(data) > authMaxAvatarBytes {
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			return nil, fmt.Errorf("avatar body: %w", err)
		}
		return httpx.Error(http.StatusRequestEntityTooLarge, "Image too large (max 5MB)"), nil
	}

	dir := d.Cfg.AvatarDir()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		log.Printf("[avatar] Cannot create upload directory %s: %v", dir, err)
		return httpx.Error(http.StatusInternalServerError, "Avatar storage is unavailable on the server"), nil
	}
	filename := user.ID + "." + ext
	if err := os.WriteFile(dir+"/"+filename, data, 0o644); err != nil {
		return nil, fmt.Errorf("avatar write: %w", err)
	}
	if _, err := d.DB.ExecContext(r.Context(), "UPDATE users SET avatar_path = ? WHERE id = ?", filename, user.ID); err != nil {
		return nil, fmt.Errorf("avatar update: %w", err)
	}
	return httpx.JSON(http.StatusOK, struct {
		AvatarURL string `json:"avatar_url"`
	}{"/api/avatars/" + user.ID}), nil
}

// authAvatarTypes is the Content-Type Bun.file derived from the extensions
// the upload handler writes.
var authAvatarTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
}

// HandleGetAvatar is handleGetAvatar: GET /api/avatars/:id (session required (checked by the router)).
func HandleGetAvatar(d *httpx.Deps, r *http.Request, userID string) (*httpx.Response, error) {
	var avatarPath sql.NullString
	err := d.DB.QueryRowContext(r.Context(), "SELECT avatar_path FROM users WHERE id = ?", userID).Scan(&avatarPath)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("avatar lookup: %w", err)
	}
	if !avatarPath.Valid || avatarPath.String == "" {
		return httpx.RoutedText(http.StatusNotFound, "Not found"), nil
	}

	// avatar_path is only ever written by the upload handler as
	// "<user id>.<ext>"; path.Base keeps a tampered value inside the dir.
	file := d.Cfg.AvatarDir() + "/" + path.Base(avatarPath.String)
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() {
		return httpx.RoutedText(http.StatusNotFound, "Not found"), nil
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, fmt.Errorf("avatar read: %w", err)
	}
	ext := strings.ToLower(path.Ext(file))
	ctype, ok := authAvatarTypes[ext]
	if !ok {
		if ctype = mime.TypeByExtension(ext); ctype == "" {
			ctype = httpx.ContentTypeOctet
		}
	}
	return &httpx.Response{
		Status: http.StatusOK,
		Header: http.Header{"Content-Type": {ctype}, "Cache-Control": {"public, max-age=3600"}},
		Body:   data,
	}, nil
}

// HandleForgotPassword is handleForgotPassword: POST /api/auth/forgot-password (public).
func HandleForgotPassword(d *httpx.Deps, r *http.Request) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authForgotPasswordSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	emailAddr := authLower(body["email"].(string))

	var userID string
	err := d.DB.QueryRowContext(ctx, "SELECT id FROM users WHERE email = ?", emailAddr).Scan(&userID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		// Timing equalisation: still hash something (result unused on purpose).
		if dummy, err := authNewUUID(); err == nil {
			_ = authSHA256Hex(dummy)
		}
	case err != nil:
		return nil, fmt.Errorf("forgot password lookup: %w", err)
	default:
		if err := authCreateReset(ctx, d, r, userID, emailAddr); err != nil {
			return nil, err
		}
	}
	return httpx.JSON(http.StatusOK, struct {
		OK      bool   `json:"ok"`
		Message string `json:"message"`
	}{true, "If an account exists with that email, a reset link has been sent."}), nil
}

// authCreateReset retires the user's unused tokens, stores a new token hash
// and mails the link.
func authCreateReset(ctx context.Context, d *httpx.Deps, r *http.Request, userID, emailAddr string) error {
	if _, err := d.DB.ExecContext(ctx,
		"UPDATE password_resets SET used_at = NOW() WHERE user_id = ? AND used_at IS NULL", userID); err != nil {
		return fmt.Errorf("forgot password retire: %w", err)
	}
	token, err := authNewUUID()
	if err != nil {
		return err
	}
	id, err := authNewUUID()
	if err != nil {
		return err
	}
	if _, err := d.DB.ExecContext(ctx,
		"INSERT INTO password_resets (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))",
		id, userID, authSHA256Hex(token)); err != nil {
		return fmt.Errorf("forgot password insert: %w", err)
	}

	// The link must use the configured public origin; the Host header
	// fallback exists only outside production.
	origin := d.Cfg.CORSOrigin
	if origin == "" && !d.Cfg.Production {
		host := r.Host
		if host == "" {
			host = "localhost"
		}
		origin = "https://" + host
	}
	if origin == "" {
		log.Print("[forgotPassword] CORS_ORIGIN is not set — refusing to build a reset link from the Host header")
		return nil
	}
	resetURL := origin + "/reset-password?token=" + token
	if err := email.SendPasswordResetEmail(ctx, d.Cfg, emailAddr, resetURL); err != nil {
		log.Printf("[forgotPassword] Email send failed: %v", err)
	}
	return nil
}

// HandleResetPassword is handleResetPassword: POST /api/auth/reset-password (public).
func HandleResetPassword(d *httpx.Deps, r *http.Request) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authResetPasswordSchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	tokenHash := authSHA256Hex(body["token"].(string))

	var resetID, userID string
	err := d.DB.QueryRowContext(ctx,
		"SELECT id, user_id FROM password_resets WHERE token_hash = ? AND expires_at > NOW() AND used_at IS NULL",
		tokenHash).Scan(&resetID, &userID)
	if errors.Is(err, sql.ErrNoRows) {
		return httpx.Error(http.StatusBadRequest, "Invalid or expired reset link"), nil
	}
	if err != nil {
		return nil, fmt.Errorf("reset lookup: %w", err)
	}

	if _, err := d.DB.ExecContext(ctx, "UPDATE password_resets SET used_at = NOW() WHERE id = ?", resetID); err != nil {
		return nil, fmt.Errorf("reset mark used: %w", err)
	}
	newHash, err := authHashPassword(body["new_password"].(string))
	if err != nil {
		return nil, err
	}
	if _, err := d.DB.ExecContext(ctx, "UPDATE users SET password_hash = ?, password_hash_raw = 1 WHERE id = ?", newHash, userID); err != nil {
		return nil, fmt.Errorf("reset update password: %w", err)
	}
	// Force re-login everywhere.
	if _, err := d.DB.ExecContext(ctx, "DELETE FROM sessions WHERE user_id = ?", userID); err != nil {
		return nil, fmt.Errorf("reset delete sessions: %w", err)
	}
	auth.InvalidateUserSessionCache(ctx, d, userID)
	authScheduleSessionResweep(d, userID, "")
	return httpx.JSON(http.StatusOK, authOK{true}), nil
}

// Handle2faSetup is handle2faSetup: POST /api/auth/2fa/setup (session required).
func Handle2faSetup(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	raw := make([]byte, 20) // new Secret(): 20 random bytes
	if _, err := rand.Read(raw); err != nil {
		return nil, fmt.Errorf("totp secret: %w", err)
	}
	secret := authBase32.EncodeToString(raw)
	encrypted, err := authEncryptTOTPSecret(d.Cfg.SessionSecret, secret)
	if err != nil {
		return nil, err
	}
	// Only while 2FA is off: an enabled 2FA is changed by disabling it first
	// (password + code), never silently by a new setup.
	ctx := r.Context()
	res, err := d.DB.ExecContext(ctx,
		"UPDATE users SET totp_secret = ?, totp_enabled = 0, totp_last_step = NULL WHERE id = ? AND totp_enabled = 0",
		encrypted, user.ID)
	if err != nil {
		return nil, fmt.Errorf("2fa setup: %w", err)
	}
	n, err := res.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("2fa setup: %w", err)
	}
	if n == 0 {
		var enabled int64
		err := d.DB.QueryRowContext(ctx, "SELECT totp_enabled FROM users WHERE id = ?", user.ID).Scan(&enabled)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, fmt.Errorf("2fa setup lookup: %w", err)
		}
		if err == nil && enabled != 0 {
			return httpx.Error(http.StatusConflict, "2FA is already enabled"), nil
		}
	}
	return httpx.JSON(http.StatusOK, struct {
		URI    string `json:"uri"`
		Secret string `json:"secret"`
	}{authTOTPURI(d.Cfg.TOTPIssuer, user.Email, secret), secret}), nil
}

// Handle2faVerify is handle2faVerify: POST /api/auth/2fa/verify (session required).
func Handle2faVerify(d *httpx.Deps, r *http.Request, user *auth.SessionUser) (*httpx.Response, error) {
	body, errRes := middleware.ParseBody(r, authTOTPVerifySchema)
	if errRes != nil {
		return errRes, nil
	}
	ctx := r.Context()
	var stored sql.NullString
	err := d.DB.QueryRowContext(ctx, "SELECT totp_secret FROM users WHERE id = ?", user.ID).Scan(&stored)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return nil, fmt.Errorf("2fa verify lookup: %w", err)
	}
	if !stored.Valid || stored.String == "" {
		return httpx.Error(http.StatusBadRequest, "2FA not set up"), nil
	}
	valid, err := authCheckTOTP(ctx, d, user.ID, stored, body["code"].(string))
	if err != nil {
		return nil, err
	}
	if !valid {
		return httpx.Error(http.StatusBadRequest, "Invalid code"), nil
	}
	if _, err := d.DB.ExecContext(ctx, "UPDATE users SET totp_enabled = 1 WHERE id = ?", user.ID); err != nil {
		return nil, fmt.Errorf("2fa verify: %w", err)
	}
	return httpx.JSON(http.StatusOK, authOKTOTP{OK: true, TOTPEnabled: true}), nil
}
