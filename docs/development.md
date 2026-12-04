# Development

## Requirements

- Go (version in [`backend/go.mod`](../backend/go.mod))
- [Bun](https://bun.sh) 1.x for the frontend, the tests and the scripts
- Docker or Podman for MySQL and Redis

## Run locally

The Go server runs natively; MySQL and Redis come from the Compose file.

```bash
bun install
cp .env.example .env                 # set DB_PASSWORD, MYSQL_ROOT_PASSWORD, SESSION_SECRET
docker compose up -d mysql redis     # published on 127.0.0.1:3306 and :6379

set -a; . ./.env; set +a             # the server reads no .env file itself
export NODE_ENV=development REDIS_URL=redis://127.0.0.1:6379/0
bun run dev
```

`bun run dev` builds `backend/bin/stockd`, starts it from the repo root and
starts the Vite dev server on `http://localhost:5173`, which proxies `/api` to
the Go server. Migrations run at startup. The Go server has no file watcher:
restart it after a backend change. `bun run dev:api` starts only the backend.
It serves the last `bun run build` from `dist/` on `https://localhost`.

The server always binds ports 80 and 443. On Linux a normal user needs
`sudo sysctl net.ipv4.ip_unprivileged_port_start=80` for that.

Other scripts: `bun run migrate` (migrations only), `bun run reindex:quickwit`,
`bun run type-check`, `bun run build`.

## Project layout

```
backend/                Go server
  cmd/stockd/           entry point, subcommands migrate and reindex-quickwit
  internal/config/      every environment variable
  internal/server/      listeners, request pipeline, route table, static files
  internal/routes/      one handler per endpoint, WebSocket hub
  internal/middleware/  rate limit, body limit, timeout, headers, validation
  internal/db/          MySQL pool, migration runner, migrations/*.sql
src/frontend/           React 19 + TypeScript app (Vite), changelog.ts
src/shared/             TypeScript used by the app and the tests (fuzzy matching, currency)
tests/parity/           black-box API test suite and the backend contract
scripts/parity/         runner for that suite
docs/                   this documentation
```

[`ARCHITECTURE.md`](../ARCHITECTURE.md) maps components to source files.
[`backend/README.md`](../backend/README.md) covers the Go code in more depth.

## Tests

| Command | What |
|---|---|
| `bun test` | Frontend and shared unit tests (the parity suite is skipped without a server) |
| `cd backend && go vet ./... && go test ./...` | Go unit tests |
| `bash scripts/parity/run.sh go` | Builds and starts the server with a throwaway MySQL, Redis and fake SMTP server, runs the black-box API suite against it |
| `bash scripts/parity/run.sh go --no-redis` | Same without Redis |
| `bash scripts/parity/run.sh go --demo` | Same in demo mode |

The parity suite runs MySQL 8 and Redis from local binaries, not containers:
it expects them under `~/.local/opt/mysql` and `~/.local/opt/redis`
(`PARITY_OPT` changes the base). It needs ports 80, 443, 2525 and 2526. Details:
[`tests/parity/README.md`](../tests/parity/README.md). The expected behaviour
of every endpoint is written down in
[`tests/parity/contract/`](../tests/parity/contract/README.md).

## How the image is built

The [`Dockerfile`](../Dockerfile) has three stages:

1. **frontend** (Bun): `bun install --frozen-lockfile`, `bun run build` into `dist/`.
2. **gobuild** (Go): a static binary, `CGO_ENABLED=0`, migrations embedded.
3. **runner** (Alpine): the binary and `dist/`, user `appuser` (UID/GID 10001),
   working directory `/app`, command `/app/stockd`.

The first two stages run on the build host's platform and cross-compile, so a
multi-arch build only emulates the small last stage:

```bash
docker build -t stockd .                     # local, own architecture
docker buildx build --platform linux/amd64,linux/arm64 -t <registry>/stockd:<tag> --push .
```

## Changelog and versions

- A user-visible change gets an entry at the top of `CHANGELOG` in
  [`src/frontend/changelog.ts`](../src/frontend/changelog.ts), with bullets in
  both `en` and `de`, and the same version in `package.json`. `bun test` checks both.
- Versions are `0.MINOR.PATCH`: MINOR for features or changes to stored data,
  PATCH for fixes. Internal work (refactors, CI, dependencies) gets no entry.

## Contributing

- Open an issue first for larger changes.
- Keep backend behaviour and [`tests/parity/contract/`](../tests/parity/contract/README.md)
  in step: change the contract and the tests together with the code.
- Before a pull request: `bun test`, `bun run type-check`, `go test ./...`
  and the parity suite.
