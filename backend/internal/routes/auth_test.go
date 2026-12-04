package routes

import (
	"database/sql"
	"encoding/hex"
	"errors"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// Literals shared with the parity suite (contract auth-households.md,
// "Stored formats"): written by the Bun backend, must work under Go.
const (
	authTestRunnerSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	authTestLiteralPW    = "parity-literal-pw-1"
	authTestLiteralHash  = "$argon2id$v=19$m=65536,t=3,p=1$e2gr53c774d2ZgSXLyAnaQ$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s"
	authTestTOTPPlain    = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
	authTestTOTPCipher   = "ccabd94cb7744150de79cdbe:448c7360d4e35f3fb456e9e959167197:986f740c940bfd38a1e4cda80a9dd3dda5d489f5ee336aa5f6bcda225298efbc"
)

func TestAuthVerifyBunHash(t *testing.T) {
	tests := []struct {
		name     string
		password string
		want     bool
	}{
		{"correct", authTestLiteralPW, true},
		{"wrong", authTestLiteralPW + "x", false},
		{"empty", "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := authVerifyPassword(authTestLiteralHash, tt.password)
			if err != nil {
				t.Fatalf("verify: %v", err)
			}
			if got != tt.want {
				t.Fatalf("verify = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestAuthHashFormat(t *testing.T) {
	h, err := authHashPassword("some password")
	if err != nil {
		t.Fatal(err)
	}
	re := regexp.MustCompile(`^\$argon2id\$v=19\$m=65536,t=3,p=1\$[A-Za-z0-9+/]{22}\$[A-Za-z0-9+/]{43}$`)
	if !re.MatchString(h) {
		t.Fatalf("hash %q does not have the Bun PHC format", h)
	}
	ok, err := authVerifyPassword(h, "some password")
	if err != nil || !ok {
		t.Fatalf("round trip: ok=%v err=%v", ok, err)
	}
	h2, _ := authHashPassword("some password")
	if h == h2 {
		t.Fatal("two hashes share a salt")
	}
}

func TestAuthVerifyMalformedHash(t *testing.T) {
	for _, h := range []string{
		"",
		"plain",
		"$argon2id$v=19$m=65536,t=3,p=1$e2gr53c774d2ZgSXLyAnaQ",
		"$argon2d$v=19$m=65536,t=3,p=1$e2gr53c774d2ZgSXLyAnaQ$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s",
		"$argon2id$v=16$m=65536,t=3,p=1$e2gr53c774d2ZgSXLyAnaQ$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s",
		"$argon2id$v=19$m=65536,t=0,p=1$e2gr53c774d2ZgSXLyAnaQ$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s",
		"$argon2id$v=19$m=65536,t=3,p=0$e2gr53c774d2ZgSXLyAnaQ$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s",
		"$argon2id$v=19$m=4,t=3,p=1$e2gr53c774d2ZgSXLyAnaQ$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s",
		"$argon2id$v=19$m=65536,t=3,p=1$!!!$03bOr3Hy53T86yCdpYQramWybxRRE48RE5oQkKGLc1s",
	} {
		if _, err := authVerifyPassword(h, "x"); err == nil {
			t.Errorf("verify(%q) did not fail", h)
		}
	}
}

func TestAuthDecryptBunCiphertext(t *testing.T) {
	got, err := authDecryptTOTPSecret(authTestRunnerSecret, sql.NullString{String: authTestTOTPCipher, Valid: true})
	if err != nil {
		t.Fatalf("decrypt: %v", err)
	}
	if got != authTestTOTPPlain {
		t.Fatalf("decrypt = %q, want %q", got, authTestTOTPPlain)
	}
}

func TestAuthEncryptFormatAndRoundTrip(t *testing.T) {
	for _, secret := range []string{authTestRunnerSecret, "not-hex-secret", "abcd"} {
		enc, err := authEncryptTOTPSecret(secret, authTestTOTPPlain)
		if err != nil {
			t.Fatal(err)
		}
		if !regexp.MustCompile(`^[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]{64}$`).MatchString(enc) || len(enc) != 122 {
			t.Fatalf("ciphertext %q has the wrong layout", enc)
		}
		dec, err := authDecryptTOTPSecret(secret, sql.NullString{String: enc, Valid: true})
		if err != nil || dec != authTestTOTPPlain {
			t.Fatalf("round trip with %q: %q, %v", secret, dec, err)
		}
	}
}

func TestAuthDecryptFailures(t *testing.T) {
	tests := []struct {
		name   string
		secret string
		stored sql.NullString
	}{
		{"null", authTestRunnerSecret, sql.NullString{}},
		{"no session secret", "", sql.NullString{String: authTestTOTPCipher, Valid: true}},
		{"wrong key", strings.Repeat("ff", 32), sql.NullString{String: authTestTOTPCipher, Valid: true}},
		{"too few parts", authTestRunnerSecret, sql.NullString{String: "abc:def", Valid: true}},
		{"tampered", authTestRunnerSecret, sql.NullString{String: authTestTOTPCipher[:len(authTestTOTPCipher)-1] + "d", Valid: true}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if _, err := authDecryptTOTPSecret(tt.secret, tt.stored); err == nil {
				t.Fatal("decrypt did not fail")
			}
		})
	}
}

func TestAuthEncryptionKey(t *testing.T) {
	// Node Buffer.from(s, 'hex') stops at the first non-hex pair.
	if got := authNodeHex("abzz12"); string(got) != "\xab" {
		t.Fatalf("authNodeHex = %x", got)
	}
	if got := authNodeHex("abc"); string(got) != "\xab" {
		t.Fatalf("authNodeHex odd = %x", got)
	}
	k, _ := authEncryptionKey(authTestRunnerSecret + "zz")
	if len(k) != 32 || k[0] != 0x01 || k[31] != 0xef {
		t.Fatalf("hex key = %x", k)
	}
	k, _ = authEncryptionKey("short")
	if hex.EncodeToString(k) != authSHA256Hex("short") {
		t.Fatalf("sha key = %x", k)
	}
}

func TestAuthHOTPRFC4226(t *testing.T) {
	// RFC 4226 appendix D: secret "12345678901234567890".
	want := []string{"755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"}
	for i, w := range want {
		if got := authHOTP([]byte("12345678901234567890"), int64(i)); got != w {
			t.Errorf("HOTP(%d) = %s, want %s", i, got, w)
		}
	}
}

func TestAuthTOTPWindow(t *testing.T) {
	key, err := authBase32Decode(authTestTOTPPlain)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1_700_000_015, 0)
	counter := now.Unix() / 30
	tests := []struct {
		name  string
		delta int64
		want  bool
	}{
		{"current", 0, true},
		{"previous", -1, true},
		{"next", 1, true},
		{"two back", -2, false},
		{"two ahead", 2, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			code := authHOTP(key, counter+tt.delta)
			step, got, err := authTOTPValid(authTestTOTPPlain, code, now)
			if err != nil {
				t.Fatal(err)
			}
			if got != tt.want {
				t.Fatalf("valid = %v, want %v", got, tt.want)
			}
			// The matched step is returned for the replay claim.
			if got && step != counter+tt.delta {
				t.Fatalf("step = %d, want %d", step, counter+tt.delta)
			}
		})
	}
	if _, _, err := authTOTPValid("not base32!", "123456", now); err == nil {
		t.Fatal("invalid secret accepted")
	}
	// otpauth: lower case, spaces and padding are tolerated.
	step, got, err := authTOTPValid(" jbswy3dpehpk3pxpjbswy3dpehpk3pxp==", authHOTP(key, counter), now)
	if err != nil || !got || step != counter {
		t.Fatalf("lenient base32: %v, %v, %v", step, got, err)
	}
	if _, got, _ := authTOTPValid(authTestTOTPPlain, "12345", now); got {
		t.Fatal("5-digit code accepted")
	}
}

func TestAuthCheckPasswordLegacyFallback(t *testing.T) {
	const raw = "  <b>x</b>Abc123!!  "
	sanitised := "xAbc123!!" // tags stripped, trimmed: what the Bun register hashed
	legacyHash, err := authHashPassword(sanitised)
	if err != nil {
		t.Fatal(err)
	}
	rawHash, err := authHashPassword(raw)
	if err != nil {
		t.Fatal(err)
	}
	cleanHash, err := authHashPassword("Abc12345")
	if err != nil {
		t.Fatal(err)
	}
	tests := []struct {
		name    string
		hash    string
		hashRaw int64
		input   string
		want    bool
	}{
		{"raw flag: raw input", rawHash, 1, raw, true},
		{"raw flag: sanitised variant of the password is refused", cleanHash, 1, " Abc12345 ", false},
		{"raw flag: tag-wrapped variant is refused", cleanHash, 1, "<i>Abc12345", false},
		{"raw flag: sanitised-form hash gets no fallback", legacyHash, 1, raw, false},
		{"legacy flag: raw input verifies via the sanitised form", legacyHash, 0, raw, true},
		{"legacy flag: sanitised input verifies directly", legacyHash, 0, sanitised, true},
		{"legacy flag: wrong input", legacyHash, 0, "  <b>y</b>Abc123!!  ", false},
		{"legacy flag: wrong clean input (no fallback)", legacyHash, 0, "wrong-password", false},
		{"legacy flag: input sanitising to empty", legacyHash, 0, "<b></b>", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			u := &authUserRow{PasswordHash: tt.hash, PasswordHashRaw: tt.hashRaw}
			ok, err := authCheckPassword(u, tt.input)
			if err != nil {
				t.Fatal(err)
			}
			if ok != tt.want {
				t.Fatalf("ok=%v, want %v", ok, tt.want)
			}
			if u.PasswordHash != tt.hash {
				t.Fatal("stored hash changed")
			}
		})
	}
	if _, err := authCheckPassword(&authUserRow{PasswordHash: "plain"}, raw); err == nil {
		t.Fatal("malformed hash did not fail")
	}
}

func TestHHCheckSettingsName(t *testing.T) {
	if res := hhCheckSettingsName(strings.Repeat("a", 100)); res != nil {
		t.Fatalf("100 characters rejected: %d", res.Status)
	}
	// 100 emoji are 100 characters for MySQL (200 UTF-16 units): they fit.
	if res := hhCheckSettingsName(strings.Repeat("\U0001F600", 100)); res != nil {
		t.Fatalf("100 emoji rejected: %d", res.Status)
	}
	res := hhCheckSettingsName(strings.Repeat("a", 101))
	if res == nil || res.Status != 400 {
		t.Fatalf("101 characters: %v", res)
	}
	want := `{"error":"Validation failed","details":{"name":["Too big: expected string to have <=100 characters"]}}`
	if got := string(res.Body); got != want {
		t.Fatalf("body = %s, want %s", got, want)
	}
}

func TestAuthTOTPURI(t *testing.T) {
	tests := []struct {
		issuer, label, want string
	}{
		{"StockdParity", "a+b@x.test", "otpauth://totp/StockdParity:a%2Bb%40x.test?issuer=StockdParity&secret=" + authTestTOTPPlain + "&algorithm=SHA1&digits=6&period=30"},
		{"My App", "x@y.z", "otpauth://totp/My%20App:x%40y.z?issuer=My%20App&secret=" + authTestTOTPPlain + "&algorithm=SHA1&digits=6&period=30"},
		{"", "x@y.z", "otpauth://totp/x%40y.z?secret=" + authTestTOTPPlain + "&algorithm=SHA1&digits=6&period=30"},
		{"A!~*'()-_.", "ä", "otpauth://totp/A!~*'()-_.:%C3%A4?issuer=A!~*'()-_.&secret=" + authTestTOTPPlain + "&algorithm=SHA1&digits=6&period=30"},
	}
	for _, tt := range tests {
		if got := authTOTPURI(tt.issuer, tt.label, authTestTOTPPlain); got != tt.want {
			t.Errorf("uri(%q, %q) =\n %s\nwant\n %s", tt.issuer, tt.label, got, tt.want)
		}
	}
}

func TestAuthNewUUID(t *testing.T) {
	re := regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	for i := 0; i < 100; i++ {
		id, err := authNewUUID()
		if err != nil || !re.MatchString(id) {
			t.Fatalf("uuid %q, %v", id, err)
		}
	}
}

func TestAuthLogoutSessionID(t *testing.T) {
	tests := []struct{ header, want string }{
		{"session=abc", "abc"},
		{"a=1; session=abc; session=def", "abc"},
		{" session = x", ""}, // "session " does not start with "session="
		{"session=a=b", "a"},
		{"session=", ""},
		{"other=1", ""},
	}
	for _, tt := range tests {
		if got := authLogoutSessionID(tt.header); got != tt.want {
			t.Errorf("authLogoutSessionID(%q) = %q, want %q", tt.header, got, tt.want)
		}
	}
}

func TestHHInviteCode(t *testing.T) {
	re := regexp.MustCompile(`^[A-Z0-9]{8}$`)
	for i := 0; i < 200; i++ {
		c, err := hhInviteCode()
		if err != nil || !re.MatchString(c) {
			t.Fatalf("invite code %q, %v", c, err)
		}
	}
}

func TestHHJSNumber(t *testing.T) {
	tests := []struct {
		v    any
		want float64 // -999 = NaN
	}{
		{float64(0), 0}, {nil, 0}, {true, 1}, {false, 0}, {"", 0}, {" 7 ", 7}, {"1e2", 100},
		{"0x10", 16}, {"0b11", 3}, {[]any{float64(5)}, 5}, {[]any{"8"}, 8}, {[]any{}, 0},
		{"abc", -999}, {map[string]any{}, -999}, {[]any{float64(1), float64(2)}, -999},
		{"12px", -999}, {[]any{map[string]any{}}, -999}, {[]any{nil}, 0},
	}
	for _, tt := range tests {
		got := hhJSNumber(tt.v)
		if tt.want == -999 {
			if got == got { // not NaN
				t.Errorf("Number(%#v) = %v, want NaN", tt.v, got)
			}
			continue
		}
		if got != tt.want {
			t.Errorf("Number(%#v) = %v, want %v", tt.v, got, tt.want)
		}
	}
}

func TestAuthArgonConcurrencyCap(t *testing.T) {
	limit := cap(authArgonSlots)
	if limit < 1 || limit > 4 {
		t.Fatalf("slot count %d, want 1..4", limit)
	}
	var active, peak atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 4*limit+3; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			authArgon(func() []byte {
				n := active.Add(1)
				for {
					p := peak.Load()
					if n <= p || peak.CompareAndSwap(p, n) {
						break
					}
				}
				time.Sleep(5 * time.Millisecond)
				active.Add(-1)
				return nil
			})
		}()
	}
	wg.Wait()
	if got := peak.Load(); got > int32(limit) || got < 1 {
		t.Fatalf("peak concurrent argon2 computations = %d, cap %d", got, limit)
	}
}

func TestAuthHashAndVerifyWaitForASlot(t *testing.T) {
	// Hold every slot: hashing and verifying must queue, not fail.
	for i := 0; i < cap(authArgonSlots); i++ {
		authArgonSlots <- struct{}{}
	}
	released := false
	t.Cleanup(func() {
		if !released {
			for i := 0; i < cap(authArgonSlots); i++ {
				<-authArgonSlots
			}
		}
	})
	hashDone := make(chan error, 1)
	verifyDone := make(chan error, 1)
	go func() {
		_, err := authHashPassword("queued")
		hashDone <- err
	}()
	go func() {
		ok, err := authVerifyPassword(authTestLiteralHash, authTestLiteralPW)
		if err == nil && !ok {
			err = errors.New("literal hash did not verify")
		}
		verifyDone <- err
	}()
	select {
	case <-hashDone:
		t.Fatal("hash ran while all slots were taken")
	case <-verifyDone:
		t.Fatal("verify ran while all slots were taken")
	case <-time.After(100 * time.Millisecond):
	}
	for i := 0; i < cap(authArgonSlots); i++ {
		<-authArgonSlots
	}
	released = true
	for _, ch := range []chan error{hashDone, verifyDone} {
		select {
		case err := <-ch:
			if err != nil {
				t.Fatal(err)
			}
		case <-time.After(30 * time.Second):
			t.Fatal("argon2 did not run after the slots were released")
		}
	}
}
