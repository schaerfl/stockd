package server

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/schaerfl/stockd/backend/internal/config"
	"github.com/schaerfl/stockd/backend/internal/httpx"
)

func TestRequestPathname(t *testing.T) {
	tests := map[string]string{ // raw request target → new URL(...).pathname
		"/":                              "/",
		"/index.html?v=1":                "/index.html",
		"/../package.json":               "/package.json",
		"/assets/../../package.json":     "/package.json",
		"/%2e%2e/package.json":           "/package.json",
		"/%2E./x":                        "/x",
		"/..%2fpackage.json":             "/..%2fpackage.json",
		"/assets/..%2f..%2fpackage.json": "/assets/..%2f..%2fpackage.json",
		"/..%5cpackage.json":             "/..%5cpackage.json",
		`/a\b`:                           "/a/b",
		"/a/./b/.":                       "/a/b/",
		"/a/b/..":                        "/a/",
		"/a//b":                          "/a//b",
		"/api/ws":                        "/api/ws",
		"/x y":                           "/x%20y",
		"http://host/api/x?q":            "/api/x",
	}
	for raw, want := range tests {
		r := &http.Request{RequestURI: raw}
		if got := requestPathname(r); got != want {
			t.Errorf("requestPathname(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestServeFrontend(t *testing.T) {
	root := t.TempDir()
	dist := filepath.Join(root, "dist")
	for name, body := range map[string]string{
		"index.html":           "<html>",
		"assets/app-1.js":      "js",
		"sw.js":                "sw",
		"manifest.webmanifest": "{}",
		"icons/a.PNG":          "png",
	} {
		p := filepath.Join(dist, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "secret.txt"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg := config.FromLookup(func(string) (string, bool) { return "", false }, root)
	s := &Server{deps: &httpx.Deps{Cfg: cfg}}

	tests := []struct{ path, body, ct, cache string }{
		{"/", "<html>", "text/html;charset=utf-8", "no-store, no-cache, must-revalidate"},
		{"/assets/app-1.js", "js", "text/javascript;charset=utf-8", "public, max-age=31536000, immutable"},
		{"/sw.js", "sw", "text/javascript;charset=utf-8", "no-store, no-cache, must-revalidate"},
		{"/manifest.webmanifest", "{}", "application/manifest+json", "no-store, no-cache, must-revalidate"},
		{"/icons/a.PNG", "png", "image/png", "public, max-age=3600, must-revalidate"},
		{"/icons/", "<html>", "text/html;charset=utf-8", "no-store, no-cache, must-revalidate"},
		{"/assets", "<html>", "text/html;charset=utf-8", "no-store, no-cache, must-revalidate"},
		{"/../secret.txt", "<html>", "text/html;charset=utf-8", "no-store, no-cache, must-revalidate"},
		{"/..%2fsecret.txt", "<html>", "text/html;charset=utf-8", "no-store, no-cache, must-revalidate"},
	}
	for _, tt := range tests {
		w := httptest.NewRecorder()
		s.serveFrontend(w, requestPathname(&http.Request{RequestURI: tt.path}))
		if w.Code != 200 || w.Body.String() != tt.body || w.Header().Get("Content-Type") != tt.ct ||
			w.Header().Get("Cache-Control") != tt.cache || w.Header().Get("X-Frame-Options") != "DENY" {
			t.Errorf("%s: %d %q %v", tt.path, w.Code, w.Body.String(), w.Header())
		}
	}

	if err := os.Remove(filepath.Join(dist, "index.html")); err != nil {
		t.Fatal(err)
	}
	w := httptest.NewRecorder()
	s.serveFrontend(w, "/missing")
	if w.Code != 404 || w.Body.String() != "Not found" || w.Header().Get("Content-Type") != httpx.ContentTypeOctet {
		t.Errorf("no index.html: %d %q %v", w.Code, w.Body.String(), w.Header())
	}
}
