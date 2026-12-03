# Software Stack

This document lists every major technology used in Stockd and the rationale for key choices.

---

## Runtime

| Technology | Version  | Role                                      |
|------------|----------|-------------------------------------------|
| Go         | 1.27     | Backend server (single static binary, `backend/`) |
| Bun        | 1.x      | Frontend build tooling, package manager, test runner |

The backend is a Go binary built with `CGO_ENABLED=0`; it replaced the original Bun/TypeScript server 1:1 (same API, database schema and Redis keys). Bun still builds the frontend and runs the test suites.

---

## Frontend

| Technology       | Version | Role                                                    |
|------------------|---------|---------------------------------------------------------|
| React            | 19      | UI component library                                    |
| React Router     | v7      | Client-side routing (file-system route conventions)     |
| TanStack Query   | v5      | Server-state management, caching, and background refetch |
| Tailwind CSS     | v4      | Utility-first CSS framework                             |

---

## Backend

| Technology | Version | Role                                                          |
|------------|---------|---------------------------------------------------------------|
| net/http (stdlib) | — | HTTP/HTTPS server with a hand-written router |
| go-sql-driver/mysql | 1.x | MySQL client |
| go-redis | v9 | Optional Redis cache, rate limiting and cross-pod WebSocket pub/sub |
| gorilla/websocket | 1.5 | WebSocket server |
| golang.org/x/crypto | latest | Argon2id password hashing |
| TOTP | — | RFC 6238 verification implemented in-house with the standard library (`backend/internal/routes/auth.go`) |

---

## Build

| Technology       | Version | Role                                                              |
|------------------|---------|-------------------------------------------------------------------|
| Vite             | 6       | Frontend bundler and dev server                                   |
| vite-plugin-pwa  | latest  | Progressive Web App manifest and service worker generation        |

---

## Database

| Technology | Version | Role                      |
|------------|---------|---------------------------|
| MySQL      | 8.0     | Relational data store     |

MySQL 8.0 is required for window functions, `WITH` (CTE) syntax, and default `utf8mb4` character set support.

---

## Containerization

| Technology           | Details                                              |
|----------------------|------------------------------------------------------|
| Docker (multi-stage) | Three-stage build: Bun frontend builder + Go builder (both native, cross-compiled to linux/arm64) + `alpine` runtime |
| docker-compose       | Local development orchestration (app + MySQL)        |

The multi-stage Dockerfile builds the frontend and the Go binary in throwaway stages, then copies only the binary and `dist/` into the final image to minimize image size.

---

## CI/CD

| Technology | Role                                                                       |
|------------|----------------------------------------------------------------------------|
| Jenkins    | Build, test, and push pipeline triggered on commits to `main`              |
| ghcr.io    | GitHub Container Registry — stores versioned Docker images                 |

The pipeline builds the multi-stage Docker image, runs the test suite inside the container, and pushes the tagged image to `ghcr.io` on success.
