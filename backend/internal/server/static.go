package server

import (
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/schaerfl/stockd/backend/internal/httpx"
)

// requestPathname is `new URL(req.url).pathname` for the raw request target:
// the WHATWG URL path of a special (http) URL. Backslashes count as slashes,
// "." / "%2e" segments are dropped and ".." / "%2e%2e" (any case, any mix)
// segments pop the previous one, never above the root; percent-escapes stay
// encoded (so "%2f" and "%5c" are literal text, not separators); bytes in
// the path percent-encode set are encoded. The query string is ignored.
func requestPathname(r *http.Request) string {
	raw := r.RequestURI
	if !strings.HasPrefix(raw, "/") {
		// absolute-form ("http://host/p") or "*": take the path after the authority.
		if u, err := url.Parse(raw); err == nil && u.Host != "" {
			raw = u.EscapedPath()
		} else {
			raw = "/" + raw
		}
	}
	if i := strings.IndexAny(raw, "?#"); i >= 0 {
		raw = raw[:i]
	}
	raw = strings.ReplaceAll(raw, `\`, "/")
	if !strings.HasPrefix(raw, "/") {
		raw = "/" + raw
	}

	parts := strings.Split(raw[1:], "/") // raw starts with "/"
	var out []string
	for i, seg := range parts {
		last := i == len(parts)-1
		switch {
		case isDoubleDot(seg):
			if len(out) > 0 {
				out = out[:len(out)-1]
			}
			if last {
				out = append(out, "")
			}
		case isSingleDot(seg):
			if last {
				out = append(out, "")
			}
		default:
			out = append(out, percentEncodePath(seg))
		}
	}
	return "/" + strings.Join(out, "/")
}

func isSingleDot(s string) bool { return s == "." || strings.EqualFold(s, "%2e") }

func isDoubleDot(s string) bool {
	switch strings.ToLower(s) {
	case "..", ".%2e", "%2e.", "%2e%2e":
		return true
	}
	return false
}

// percentEncodePath applies the WHATWG path percent-encode set.
func percentEncodePath(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		c := s[i]
		if c <= 0x20 || c >= 0x7f || strings.IndexByte("\"#<>?`{}", c) >= 0 {
			fmt.Fprintf(&b, "%%%02X", c)
			continue
		}
		b.WriteByte(c)
	}
	return b.String()
}

// cacheHeadersFor is cacheHeadersFor from router.ts.
func cacheHeadersFor(filePath string) http.Header {
	switch {
	case strings.HasPrefix(filePath, "/assets/"):
		return http.Header{"Cache-Control": {"public, max-age=31536000, immutable"}}
	case filePath == "/index.html" || strings.HasSuffix(filePath, ".webmanifest") || strings.HasSuffix(filePath, "/sw.js"):
		return http.Header{
			"Cache-Control": {"no-store, no-cache, must-revalidate"},
			"Pragma":        {"no-cache"},
			"Expires":       {"0"},
		}
	default:
		return http.Header{"Cache-Control": {"public, max-age=3600, must-revalidate"}}
	}
}

// bunMimeTypes is Bun.file(path).type for the extensions a Vite build emits
// (checked against Bun 1.4). Anything else is application/octet-stream.
var bunMimeTypes = map[string]string{
	"html": "text/html;charset=utf-8", "htm": "text/html;charset=utf-8",
	"js": "text/javascript;charset=utf-8", "mjs": "text/javascript;charset=utf-8", "cjs": "text/javascript;charset=utf-8",
	"css": "text/css;charset=utf-8", "json": "application/json;charset=utf-8", "map": "application/json;charset=utf-8",
	"txt": "text/plain;charset=utf-8", "md": "text/markdown", "csv": "text/csv", "xml": "application/xml",
	"webmanifest": "application/manifest+json",
	"svg":         "image/svg+xml", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "gif": "image/gif",
	"webp": "image/webp", "avif": "image/avif", "ico": "image/x-icon", "bmp": "image/x-ms-bmp", "tiff": "image/tiff", "heic": "image/heic",
	"woff": "font/woff", "woff2": "font/woff2", "ttf": "font/ttf", "otf": "font/otf", "eot": "application/vnd.ms-fontobject",
	"wasm": "application/wasm", "gz": "application/gzip", "zip": "application/zip", "tar": "application/x-tar", "pdf": "application/pdf",
	"mp3": "audio/mpeg", "wav": "audio/x-wav", "ogg": "audio/ogg", "mp4": "video/mp4", "webm": "video/webm",
}

func contentTypeFor(filePath string) string {
	base := filePath[strings.LastIndexByte(filePath, '/')+1:]
	if i := strings.LastIndexByte(base, '.'); i >= 0 {
		if ct, ok := bunMimeTypes[strings.ToLower(base[i+1:])]; ok {
			return ct
		}
	}
	return httpx.ContentTypeOctet
}

// openDistFile opens dist+filePath when it is a regular file inside dist.
// Directories and anything missing count as "does not exist".
func (s *Server) openDistFile(filePath string) (*os.File, os.FileInfo, bool) {
	full := filepath.Clean(s.deps.Cfg.DistDir + filePath)
	dist := filepath.Clean(s.deps.Cfg.DistDir)
	if full != dist && !strings.HasPrefix(full, dist+string(filepath.Separator)) {
		return nil, nil, false // defense in depth: requestPathname already resolved every ".."
	}
	f, err := os.Open(full)
	if err != nil {
		return nil, nil, false
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		_ = f.Close() // read-only file; nothing to report
		return nil, nil, false
	}
	return f, info, true
}

// serveFrontend is serveFrontend from router.ts, plus the security headers
// the router adds: the file at dist+path ("/" → "/index.html"), else
// index.html as SPA fallback (200, no-store), else 404 "Not found".
// Any method is answered; HEAD gets the headers only.
func (s *Server) serveFrontend(w http.ResponseWriter, path string) {
	filePath := path
	if path == "/" {
		filePath = "/index.html"
	}
	f, info, ok := s.openDistFile(filePath)
	if !ok {
		filePath = "/index.html"
		f, info, ok = s.openDistFile(filePath)
	}
	if !ok {
		s.writeRouted(w, httpx.RoutedText(http.StatusNotFound, "Not found"))
		return
	}
	defer f.Close()

	h := w.Header()
	for k, v := range cacheHeadersFor(filePath) {
		h[k] = v
	}
	h.Set("Content-Type", contentTypeFor(filePath))
	h.Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	s.setSecurityHeaders(h)
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, f) // discarded for HEAD by net/http; a write error means the client left
}
