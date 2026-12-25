#!/usr/bin/env bash
# Run the black-box parity suite (tests/parity) against a live backend.
#
#   scripts/parity/run.sh go [--no-redis] [--demo] [-- <bun test args>]
#
#   go          build and start the Go backend: ${STOCKD_GO_BIN:-backend/bin/stockd}
#               (built with `cd backend && go build -o bin/stockd ./cmd/stockd`
#               unless STOCKD_GO_BIN is set). The only target: the TypeScript
#               backend this suite was written against has been deleted.
#   --no-redis  run without Redis (REDIS_URL unset; Redis is not started)
#   --demo      DEMO_MODE=true
#   -- ARGS     passed to `bun test`. Without a positional filter the suite
#               runs `bun test tests/parity ARGS`; with one (e.g. a file path)
#               only `bun test ARGS`, since bun ORs positional filters.
#
# Only one run at a time per PARITY_HOME: the script holds an exclusive flock
# on $PARITY_HOME/run.lock from start to exit and waits for it if another run
# holds it. The backend binds 80 and 443; the script refuses to start if
# either port is taken (after getting the lock). MySQL/Redis come from env.sh
# and keep running afterwards (stop them with `scripts/parity/env.sh down`).
#
# Env: PARITY_HOME (default /tmp/stockd-parity; run.lock, server.log and
#      smtp.log live there), PARITY_SMTP_PORT (2525), PARITY_SMTP_API_PORT
#      (2526), STOCKD_GO_BIN (prebuilt Go binary, skips the build).
set -euo pipefail

export PATH="$HOME/.local/bin:$PATH"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ENV_SH="$ROOT/scripts/parity/env.sh"
STATE="${PARITY_HOME:-/tmp/stockd-parity}"
export PARITY_HOME="$STATE"
SERVER_LOG="$STATE/server.log"
SMTP_LOG="$STATE/smtp.log"
SMTP_PORT="${PARITY_SMTP_PORT:-2525}"
SMTP_API_PORT="${PARITY_SMTP_API_PORT:-2526}"

# Backend settings the tests observe. Deliberately NOT the code defaults, so a
# server that ignores one of them fails. Each is passed to the backend as
# NAME and to the tests as PARITY_NAME (read via `parity.*` in support/env.ts).
CONTRACT_ENV=(
  SESSION_MAX_AGE_DAYS=29
  SESSION_INACTIVITY_DAYS=6
  RATE_LIMIT_RPS=150
  RATE_LIMIT_BLOCK_SECS=300
  LOGIN_MAX_PER_15MIN=4
  LOGIN_MAX_PER_HOUR=9
  LOGIN_MAX_PER_DAY=19
  LOGIN_IP_MAX_PER_15MIN=19
  MAX_BODY_BYTES=60000
  REQUEST_TIMEOUT_MS=3000
  # WebSocket re-validation interval (60 s by default): short, so tests see
  # a logged-out or removed member's socket close within ~2 s.
  WS_REVALIDATE_MS=500
  TRUSTED_PROXIES=127.0.0.0/8,::1
  TOTP_ISSUER=StockdParity
  CORS_ORIGIN=https://stockd.parity.test
  "SMTP_FROM=Stockd Parity <noreply@parity.test>"
  ADMIN_EMAIL=admin@parity.test
)

die() { echo "run.sh: $*" >&2; exit 1; }
usage() { die "usage: run.sh go [--no-redis] [--demo] [-- <bun test args>]"; }

target="${1:-}"; [ $# -gt 0 ] && shift
case "$target" in
  go) ;;
  bun) die "the Bun backend (src/api) has been deleted; 'go' is the only target" ;;
  *) usage ;;
esac

use_redis=1
demo=0
test_args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --no-redis) use_redis=0 ;;
    --demo) demo=1 ;;
    --) shift; test_args=("$@"); break ;;
    *) usage ;;
  esac
  shift
done

# Does test_args contain a positional filter? Flags that take a separate value
# argument (-t PATTERN, --timeout N, …) are skipped together with the value;
# write other flags as --flag=value.
has_filter=0
skip_next=0
for a in ${test_args[@]+"${test_args[@]}"}; do
  if [ "$skip_next" = 1 ]; then skip_next=0; continue; fi
  case "$a" in
    -t|--test-name-pattern|--timeout|--rerun-each|--max-concurrency|--parallel|--preload|-r|--reporter|--reporter-outfile|--coverage-dir|--coverage-reporter|--seed)
      skip_next=1 ;;
    -*) ;;
    *) has_filter=1 ;;
  esac
done
test_cmd=(bun --no-env-file test)
[ "$has_filter" = 0 ] && test_cmd+=(tests/parity)
test_cmd+=(${test_args[@]+"${test_args[@]}"})

# ---- exclusive lock for the whole run ---------------------------------------
# fd 9 holds the lock until this script exits. Every child gets 9>&- so no
# leftover process (server, daemon) can keep it.
mkdir -p "$STATE"
exec 9>"$STATE/run.lock"
if ! flock -n 9; then
  echo "run.sh: waiting for parity lock ($STATE/run.lock)"
  flock 9
fi

# True if something accepts TCP connections on 127.0.0.1:$1.
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

for p in 80 443 "$SMTP_PORT" "$SMTP_API_PORT"; do
  port_busy "$p" && die "port $p is already in use — stop whatever listens there first"
done

redis_flag=()
[ "$use_redis" = 0 ] && redis_flag=(--no-redis)
# PARITY_RUN_LOCK_HELD=1: we hold run.lock, so env.sh must not wait for it.
PARITY_RUN_LOCK_HELD=1 bash "$ENV_SH" up ${redis_flag[@]+"${redis_flag[@]}"} 9>&-
PARITY_RUN_LOCK_HELD=1 bash "$ENV_SH" reset-db 9>&-
eval "$(bash "$ENV_SH" env ${redis_flag[@]+"${redis_flag[@]}"} 9>&-)"
[ "$use_redis" = 0 ] && unset REDIS_URL

if [ ! -f "$ROOT/dist/index.html" ]; then
  echo "run.sh: dist/index.html missing — building the frontend"
  (cd "$ROOT" && bun run build) >/dev/null 9>&- || die "frontend build failed (bun run build)"
fi

if [ -z "${STOCKD_GO_BIN:-}" ]; then
  (cd "$ROOT/backend" && go build -o bin/stockd ./cmd/stockd) 9>&- || die "go build failed"
fi
server_cmd=("${STOCKD_GO_BIN:-$ROOT/backend/bin/stockd}")
[ -x "${server_cmd[0]}" ] || die "Go binary not found or not executable: ${server_cmd[0]}"

UPLOAD_DIR="$(mktemp -d "$STATE/uploads.XXXXXX")"

if [ "$demo" = 1 ]; then mode=demo
elif [ "$use_redis" = 1 ]; then mode=redis
else mode=noredis; fi

# Fixed backend environment, documented in tests/parity/README.md. env -i
# below means the backend sees exactly this (plus PATH/HOME).
backend_env=(
  NODE_ENV=production
  SESSION_SECRET=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
  "${CONTRACT_ENV[@]}"
  UPLOAD_DIR="$UPLOAD_DIR"
  SMTP_HOST=127.0.0.1
  SMTP_PORT="$SMTP_PORT"
  SMTP_SECURE=false
  # Explicitly empty: optional integrations that must stay off in the suite.
  SMTP_USER= SMTP_PASS= QUICKWIT_URL= PRODUCT_LOOKUP=off TLS_CERT_PATH= TLS_KEY_PATH=
  DB_HOST="$DB_HOST" DB_PORT="$DB_PORT" DB_NAME="$DB_NAME"
  DB_USER="$DB_USER" DB_PASSWORD="$DB_PASSWORD"
)
[ "$use_redis" = 1 ] && backend_env+=(REDIS_URL="$REDIS_URL")
[ "$demo" = 1 ] && backend_env+=(DEMO_MODE=true)

test_env=(
  PARITY_BASE_URL=http://127.0.0.1
  PARITY_TLS_URL=https://127.0.0.1
  PARITY_MODE="$mode"
  PARITY_TARGET="$target"
  PARITY_SMTP_API_URL="http://127.0.0.1:$SMTP_API_PORT"
  PARITY_DIST_DIR="$ROOT/dist"
  PARITY_UPLOAD_DIR="$UPLOAD_DIR"
  PARITY_DB_HOST="$DB_HOST" PARITY_DB_PORT="$DB_PORT" PARITY_DB_NAME="$DB_NAME"
  PARITY_DB_USER="$DB_USER" PARITY_DB_PASSWORD="$DB_PASSWORD"
)
for kv in "${CONTRACT_ENV[@]}"; do test_env+=("PARITY_$kv"); done
# The backend's Redis, for tests that inspect it (parity.redisUrl / redis()).
# Only in redis mode: without Redis, and in demo mode (the backend never
# touches Redis there), tests must see no URL. REDIS_URL itself stays
# exported as before for tests that read it directly.
[ "$mode" = redis ] && test_env+=(PARITY_REDIS_URL="$REDIS_URL")

server_pid=""
smtp_pid=""
cleanup() {
  local pid
  for pid in "$server_pid" "$smtp_pid"; do
    [ -n "$pid" ] || continue
    kill "$pid" 2>/dev/null || true
  done
  for pid in "$server_pid" "$smtp_pid"; do
    [ -n "$pid" ] || continue
    for _ in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done
    kill -9 "$pid" 2>/dev/null || true
  done
  rm -rf "$UPLOAD_DIR"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# SMTP fake first, so the backend can deliver mail from its first request on.
PARITY_SMTP_PORT="$SMTP_PORT" PARITY_SMTP_API_PORT="$SMTP_API_PORT" \
  bun --no-env-file "$ROOT/tests/parity/support/smtp-fake.ts" >"$SMTP_LOG" 2>&1 9>&- &
smtp_pid=$!

(cd "$ROOT" && exec env -i PATH="$PATH" HOME="$HOME" "${backend_env[@]}" "${server_cmd[@]}") \
  >"$SERVER_LOG" 2>&1 9>&- &
server_pid=$!

echo "run.sh: $target backend started (pid $server_pid, mode $mode, log $SERVER_LOG)"

up=0
for _ in $(seq 1 240); do
  if ! kill -0 "$server_pid" 2>/dev/null; then
    echo "run.sh: backend exited during startup — last log lines:" >&2
    tail -n 40 "$SERVER_LOG" >&2
    exit 1
  fi
  if curl -fsS -o /dev/null --max-time 2 http://127.0.0.1/health 2>/dev/null \
     && curl -sS -o /dev/null --max-time 2 "http://127.0.0.1:$SMTP_API_PORT/messages" 2>/dev/null; then
    up=1; break
  fi
  sleep 0.25
done
if [ "$up" != 1 ]; then
  echo "run.sh: backend (or SMTP fake) did not answer within 60s — last server log lines:" >&2
  tail -n 40 "$SERVER_LOG" >&2
  echo "run.sh: last SMTP fake log lines:" >&2
  tail -n 10 "$SMTP_LOG" >&2
  exit 1
fi

echo "run.sh: ${test_cmd[*]}"
set +e
(cd "$ROOT" && env "${test_env[@]}" "${test_cmd[@]}") 9>&-
rc=$?
set -e

echo "run.sh: tests exited with $rc ($target, mode $mode); server log: $SERVER_LOG"
exit "$rc"
