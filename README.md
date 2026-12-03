# stockd
Self hosted bring-like app which runs in docker and kubernetes cluster. Has a intuitive interface and runs in the browser optimized for mobile devices.

## Stack

- **Backend:** Go (`backend/`), one static binary that serves the HTTP API, WebSocket and the built frontend. MySQL for data; Redis (session cache, WebSocket fan-out across pods, rate limiting) and Quickwit (search) are optional.
- **Frontend:** React + Vite + TypeScript (`src/frontend`), built with Bun.
- **Image:** `Dockerfile` builds the frontend with Bun and cross-compiles the backend (linux/arm64 and linux/amd64).
- **Tests:** `bun test` for the frontend/shared code; the black-box suite in `tests/parity` checks a running backend (`bash scripts/parity/run.sh go`).

## Run locally

Needs Go, Bun and Docker (for MySQL).

```bash
bun install
bun run build                                # frontend -> dist/
docker compose -f docker-compose.db.yml up -d   # MySQL on :3306
export DB_HOST=127.0.0.1 DB_NAME=stockd DB_USER=stockd_app DB_PASSWORD=devpassword \
       SESSION_SECRET=$(openssl rand -hex 32)
bun run dev                                  # Go backend (:80/:443) + Vite dev server
```

Or run everything in containers: `docker compose -f docker-compose.dev.yml up --build` (rebuild after each code change), or `docker compose -f docker-compose.demo.yml up --build` for a database-free demo. The backend reads its configuration from the environment only (no `.env` file); see [`backend/README.md`](backend/README.md) for the layout and the `migrate` / `reindex-quickwit` subcommands.

## Architecture

Browse the [architecture graph](ARCHITECTURE.md) for components, dependencies and source links.
