# Software Stack

This document lists every major technology used in Stockd and the rationale for key choices.

---

## Runtime

| Technology | Version  | Role                                      |
|------------|----------|-------------------------------------------|
| Bun        | 1.2.x    | JavaScript runtime, package manager, test runner, and HTTP server |

Bun is used end-to-end: it runs the backend server, executes the build tooling, and manages dependencies. Its built-in SQLite, WebSocket, and fetch implementations reduce the number of native dependencies.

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
| Bun HTTP   | —       | Built-in HTTP/HTTPS server (no Express or Fastify dependency) |
| mysql2     | latest  | MySQL client with prepared-statement support                  |
| Zod        | latest  | Runtime schema validation and type inference for request bodies |
| argon2     | latest  | Argon2id password hashing                                     |
| otpauth    | latest  | TOTP generation and verification (RFC 6238)                   |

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
| Docker (multi-stage) | Two-stage build: `oven/bun:1-alpine` builder + minimal runtime image |
| docker-compose       | Local development orchestration (app + MySQL)        |

The multi-stage Dockerfile installs dependencies and builds the frontend in a throwaway stage, then copies only the production artefacts into the final image to minimize image size.

---

## CI/CD

| Technology | Role                                                                       |
|------------|----------------------------------------------------------------------------|
| Jenkins    | Build, test, and push pipeline triggered on commits to `main`              |
| ghcr.io    | GitHub Container Registry — stores versioned Docker images                 |

The pipeline builds the multi-stage Docker image, runs the test suite inside the container, and pushes the tagged image to `ghcr.io` on success.
