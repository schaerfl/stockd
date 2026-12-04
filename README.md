# stockd
Self hosted bring-like app which runs in docker and kubernetes cluster. Has a intuitive interface and runs in the browser optimized for mobile devices.

## Stack

- **Backend:** Go (`backend/`), one static binary that serves the HTTP API, WebSocket and the built frontend. MySQL for data; Redis (session cache, WebSocket fan-out across pods, rate limiting) and Quickwit (search) are optional.
- **Frontend:** React + Vite + TypeScript (`src/frontend`), built with Bun.
- **Image:** `Dockerfile` builds the frontend with Bun and cross-compiles the backend (linux/arm64 and linux/amd64).
- **Tests:** `bun test` for the frontend/shared code; the black-box suite in `tests/parity` checks a running backend (`bash scripts/parity/run.sh go`).

## Run locally

Two Compose files:

| File | What |
|---|---|
| `docker-compose.yml` | The full stack: app, MySQL, Redis, and Quickwit search with `--profile search`. Configured by `.env`. |
| `docker-compose.demo.yml` | Database-free demo: no login, in-memory sample data. |

Run the whole stack in containers:

```bash
cp .env.example .env             # set DB_PASSWORD, MYSQL_ROOT_PASSWORD, SESSION_SECRET
docker compose up -d --build     # https://localhost (self-signed unless ./tls has a cert)
docker compose --profile search up -d --build   # same, plus Quickwit (set QUICKWIT_URL in .env)
docker compose -f docker-compose.demo.yml up --build   # demo on https://localhost:8443
```

Develop with the Go server running natively (needs Go, Bun and Docker):

```bash
bun install
bun run build                    # frontend -> dist/
docker compose up -d mysql redis # backing services only, on 127.0.0.1
set -a; . ./.env; set +a         # DB_HOST=localhost etc. from .env
export REDIS_URL=redis://127.0.0.1:6379/0
bun run dev                      # Go backend (:80/:443) + Vite dev server
```

The Go server itself reads its configuration from the environment only (it never opens `.env`); see [`backend/README.md`](backend/README.md) for the layout and the `migrate` / `reindex-quickwit` subcommands.

## Architecture

Browse the [architecture graph](ARCHITECTURE.md) for components, dependencies and source links.
