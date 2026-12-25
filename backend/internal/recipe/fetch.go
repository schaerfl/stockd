// Package recipe reads recipes from the web: it downloads a page the user
// named and takes the schema.org data out of it that most recipe sites embed.
package recipe

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"strings"
	"syscall"
	"time"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
)

var (
	// ErrBadURL: not an absolute http(s) URL a browser would open.
	ErrBadURL = errors.New("recipe: not a web address")
	// ErrUnreachable: the page could not be downloaded. Addresses the server
	// refuses to contact give the same error, so an answer never tells
	// whether something in the server's own network exists.
	ErrUnreachable = errors.New("recipe: page could not be loaded")
	// ErrNoRecipe: the page has no recipe with ingredients in it.
	ErrNoRecipe = errors.New("recipe: no recipe on this page")
)

const (
	fetchTimeout = 8 * time.Second // below REQUEST_TIMEOUT_MS's default of 10 s
	maxPageBytes = 4 << 20
	maxRedirects = 5
	maxAtOnce    = 3 // reading a page of the full size takes a lot of memory for a moment
	maxURLLength = 2048
	userAgent    = "Mozilla/5.0 (compatible; Stockd recipe import)"
)

// Address ranges that are not the public internet although netip's own
// predicates do not say so.
var reserved = func() []netip.Prefix {
	var out []netip.Prefix
	for _, s := range []string{
		"0.0.0.0/8", "100.64.0.0/10", "192.0.0.0/24", "192.0.2.0/24", "192.88.99.0/24", "198.18.0.0/15",
		"198.51.100.0/24", "203.0.113.0/24", "240.0.0.0/4",
	} {
		out = append(out, netip.MustParsePrefix(s))
	}
	return out
}()

// publicAddr reports whether ip is an ordinary IPv4 address on the internet.
//
// IPv6 is refused altogether: devices in a home network usually have global
// IPv6 addresses, so the address does not tell whether the router's firewall
// protects it from outside, and this server may be on the inside.
func publicAddr(ip netip.Addr) bool {
	ip = ip.Unmap()
	if !ip.Is4() || !ip.IsGlobalUnicast() || ip.IsPrivate() {
		return false
	}
	for _, p := range reserved {
		if p.Contains(ip) {
			return false
		}
	}
	return true
}

// guardDial runs after DNS resolution and right before each connect, so a
// name that resolves to a private address, a redirect to one and DNS
// rebinding are all stopped here.
func guardDial(_, address string, _ syscall.RawConn) error {
	ap, err := netip.ParseAddrPort(address)
	if err != nil {
		return err
	}
	if !publicAddr(ap.Addr()) || (ap.Port() != 80 && ap.Port() != 443) {
		return errors.New("recipe: address not allowed")
	}
	return nil
}

// newClient builds the HTTP client. control is guardDial except in tests.
func newClient(control func(network, address string, c syscall.RawConn) error) *http.Client {
	dialer := &net.Dialer{Timeout: fetchTimeout, Control: control}
	return &http.Client{
		Timeout: fetchTimeout,
		Transport: &http.Transport{
			Proxy: nil, // a proxy would connect on our behalf, past the guard
			DialContext: func(ctx context.Context, _, address string) (net.Conn, error) {
				return dialer.DialContext(ctx, "tcp4", address) // see publicAddr
			},
			ForceAttemptHTTP2:      true,
			MaxIdleConns:           4,
			IdleConnTimeout:        10 * time.Second,
			MaxResponseHeaderBytes: 64 << 10,
		},
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= maxRedirects {
				return errors.New("recipe: too many redirects")
			}
			req.Header.Del("Referer")
			return nil // the scheme is checked by the transport, the address by guardDial
		},
	}
}

var (
	client = newClient(guardDial)
	slots  = make(chan struct{}, maxAtOnce)
)

// ParseURL accepts what people paste: a link with or without its scheme.
func ParseURL(raw string) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" || len(raw) > maxURLLength {
		return nil, ErrBadURL
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || !strings.Contains(u.Hostname(), ".") {
		return nil, ErrBadURL
	}
	u.Fragment = ""
	return u, nil
}

// Import downloads the page at u and reads its recipe.
func Import(ctx context.Context, u *url.URL) (*Recipe, error) {
	return importWith(ctx, client, u)
}

func importWith(ctx context.Context, c *http.Client, u *url.URL) (*Recipe, error) {
	// Waiting for a turn counts towards the time limit as well.
	ctx, cancel := context.WithTimeout(ctx, fetchTimeout)
	defer cancel()
	select {
	case slots <- struct{}{}:
		defer func() { <-slots }()
	case <-ctx.Done():
		return nil, ErrUnreachable
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, ErrBadURL
	}
	req.Header.Set("User-Agent", userAgent)
	req.Header.Set("Accept", "text/html,application/xhtml+xml;q=0.9")
	req.Header.Set("Accept-Language", "de,en;q=0.8")
	res, err := c.Do(req)
	if err != nil {
		return nil, ErrUnreachable
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, ErrUnreachable
	}
	body, err := io.ReadAll(io.LimitReader(res.Body, maxPageBytes))
	if err != nil {
		return nil, ErrUnreachable
	}
	if !utf8.Valid(body) {
		// The limit may have cut a character in half; otherwise it is one of
		// the old single-byte pages.
		if len(body) == maxPageBytes {
			body = []byte(strings.ToValidUTF8(string(body), ""))
		} else if dec, err := charmap.Windows1252.NewDecoder().Bytes(body); err == nil {
			body = dec
		}
	}
	if r := Parse(string(body)); r != nil {
		return r, nil
	}
	return nil, ErrNoRecipe
}
