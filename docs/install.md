# Install

stockd ships as one container image: the Go server, the built web app and the
database migrations. It needs MySQL 8 or 9 (the bundled Compose stack runs
MySQL 8.4 LTS). Redis and Quickwit are optional.

The supported path is Docker Compose with the published image
`ghcr.io/schaerfl/stockd` (linux/amd64 and linux/arm64, for example a Raspberry
Pi). Tags: `v<version>` for each release and `latest`. You can also build the
image from source.

## Docker Compose

You need Docker with the Compose plugin (or Podman with `docker compose`).

```bash
git clone <this repository> stockd && cd stockd
cp .env.example .env
```

Edit `.env` and set at least these three values:

| Variable | How |
|---|---|
| `DB_PASSWORD` | any strong password; Compose creates the MySQL user with it |
| `MYSQL_ROOT_PASSWORD` | another strong password |
| `SESSION_SECRET` | `openssl rand -hex 32`. Keep it: it encrypts 2FA secrets, see [configuration](configuration.md#sessions-and-security) |

Also set `CORS_ORIGIN` to the URL people open, for example
`https://stockd.example.com`. Password-reset links are built from it.

Then build and start:

```bash
mkdir -p tls
docker compose pull             # or skip this and use `up -d --build` to build from source
docker compose up -d
docker compose logs -f app      # wait for "HTTPS server running"
```

`STOCKD_VERSION` in `.env` pins the image tag (for example `v0.1.3`); the
default is `latest`.

This starts three containers: `app`, `mysql` and `redis`. MySQL and Redis
publish their ports on `127.0.0.1` only. Data lives in two named volumes:
`mysql_data` (the database) and `uploads` (avatars and receipt photos).

Open `https://<your-host>`. Without a certificate the browser warns about a
self-signed one (see TLS below). Register an account. The first user creates
a household and invites the others with a code or a link.

Every setting is described in [configuration.md](configuration.md).

## TLS

The server listens on port 443 (HTTPS) and port 80 (plain HTTP) itself. Port 80
serves the same app and does not redirect.

- **Own certificate:** put `tls.crt` and `tls.key` (PEM) into `./tls` and set
  `TLS_CERT_PATH=/tls/tls.crt` and `TLS_KEY_PATH=/tls/tls.key` in `.env`. The
  directory is mounted read-only at `/tls`; `TLS_CERT_DIR` points it elsewhere.
  The certificate is read at startup, so restart `app` after renewing it.
- **No certificate:** the server generates a self-signed one at every start.
  Fine for a LAN, but browsers warn, and the service worker (offline use,
  install as an app) needs a certificate the device trusts.

With `NODE_ENV=production` (the Compose default) the session cookie is
`Secure`, so browsers keep it only over HTTPS (or on `localhost`).

### Behind a reverse proxy

Recommended for anything reachable from the internet. Point the proxy at the
app's port 443 (skip certificate verification for the self-signed one) or
port 80, and:

- forward WebSocket upgrades on `/api/ws`;
- set `X-Forwarded-For` or `X-Real-IP`.

stockd believes those headers only from `TRUSTED_PROXIES`, by default loopback
and private addresses, which covers proxies in Docker and Kubernetes. A proxy
on a public address must be added there. Without a proxy nothing needs
configuring: clients are identified by their own address. See
[SECURITY.md](SECURITY.md#client-ip).

## Optional services

**Redis** is part of the default stack. It caches sessions and queries, shares
rate-limit counters and fans WebSocket updates out across several app
replicas. It holds no data of its own and has no volume. Without `REDIS_URL`
everything falls back to in-memory or MySQL.

**Quickwit** narrows item-search candidates in large catalogues. MySQL search
with fuzzy ranking works without it. To enable it, set
`QUICKWIT_URL=http://quickwit:7280` in `.env`, then:

```bash
docker compose --profile search up -d
docker compose exec app /app/stockd reindex-quickwit   # index existing items once
```

## Demo

A database-free instance with sample data and no login:

```bash
docker run --rm -p 8443:443 -e DEMO_MODE=true ghcr.io/schaerfl/stockd
# or: docker compose -f docker-compose.demo.yml up   (ports 8080 and 8443)
```

Open `https://localhost:8443` (Compose also serves `http://localhost:8080`). Changes are not
saved. `DEMO_MODE` turns authentication off: never set it on an instance with
real data.

## Podman

Both Compose files set `net.ipv4.ip_unprivileged_port_start=0` on the app
container, because the image binds ports 80 and 443 as a non-root user (UID
10001). Docker allows that by default; Podman needs the sysctl.

`app` waits until MySQL and Redis report healthy. Podman runs health checks
through systemd timers; where it runs without systemd they never pass and
`docker compose up` hangs at "Waiting". Start the app once MySQL accepts
connections with `docker compose up -d --no-deps app`.

## Updating

```bash
docker compose pull && docker compose up -d     # published image
git pull && docker compose up -d --build        # built from source
```

Database migrations are embedded in the binary and run automatically at every
start. There are no down-migrations, so back up first. If MySQL is not
reachable at startup the server logs the failed migration and keeps running
without it; restart `app` once MySQL is up.

### MySQL version

The Compose stack ships **MySQL 8.4 LTS**. If you ran an earlier stack on MySQL
8.0, a `docker compose pull && up -d` upgrades the data directory in place to
8.4. That upgrade is one-way — you cannot downgrade — so **back up the database
(see Backups) before the first start on the new version**. Upgrading straight to
MySQL 9.x is not supported in place from 8.0; go through 8.4 first (pin
`image: mysql:8.4`, start once, then move to 9.x) if you want 9. stockd itself
runs on MySQL 8 or 9.

## Backups

Two things hold state: the MySQL database and the uploads volume. Redis and
Quickwit can be rebuilt.

```bash
# database
docker compose exec mysql sh -c \
  'exec mysqldump --single-transaction -uroot -p"$MYSQL_ROOT_PASSWORD" stockd' > stockd.sql
# uploads (avatars, receipt photos)
docker compose cp app:/app/src/uploads ./uploads-backup
```

Restore:

```bash
docker compose exec -T mysql sh -c \
  'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD" stockd' < stockd.sql
docker compose cp ./uploads-backup/. app:/app/src/uploads
docker compose exec -u 0 app chown -R 10001:10001 /app/src/uploads
docker compose restart app
```

## Kubernetes

There are no manifests in this repository. What a deployment needs:

- The image `ghcr.io/schaerfl/stockd:<version>` (or one built from the
  `Dockerfile`). It starts `/app/stockd` from `/app` and listens on 80 and 443.
- The environment variables from [configuration.md](configuration.md), at
  least `NODE_ENV=production`, `DB_*`, `SESSION_SECRET` (from a Secret) and
  `CORS_ORIGIN`.
- A persistent volume for `UPLOAD_DIR` (for example mounted at `/data/uploads`
  with `UPLOAD_DIR=/data/uploads`) and `securityContext.fsGroup: 10001`, so the
  app user can write to it.
- For your own certificate, a TLS Secret mounted read-only and
  `TLS_CERT_PATH`/`TLS_KEY_PATH`. If the Ingress terminates TLS, it can talk to
  port 443 (self-signed backend) or 80.
- Probes: `GET /health` on port 80. It answers `200
  {"status":"ok","db":"connected"|"disconnected","uptime":...}` even when the
  database is down, so it is a liveness check, not a readiness check.
- More than one replica needs `REDIS_URL`, otherwise WebSocket updates and rate
  limits stay per pod.
- Memory: every password hash (argon2id) takes 64 MiB and up to two run at
  once. The server sets its Go memory limit to 80 % of the container's cgroup
  limit; give it at least 256 MiB.
