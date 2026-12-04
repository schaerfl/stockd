#!/usr/bin/env bash
# Throwaway MySQL 8.0 + Redis 7 for parity testing. No Docker, no root.
#
#   env.sh up [--no-redis]    start services (idempotent)
#   env.sh reset-db           drop + recreate empty `stockd` database, FLUSHALL redis
#   env.sh down               stop services (succeeds if nothing runs)
#   env.sh status             one line per service, exit 0 only if all started ones answer
#   env.sh env [--no-redis]   print `export` lines for the backend
#
# up, down and reset-db hold an exclusive flock on $PARITY_HOME/env.lock;
# down and reset-db additionally wait for $PARITY_HOME/run.lock (no parity run
# in progress) unless PARITY_RUN_LOCK_HELD=1 (set by run.sh, which holds it).
#
# Env: PARITY_HOME (default /tmp/stockd-parity), PARITY_MYSQL_PORT (33306),
#      PARITY_REDIS_PORT (36379).
set -euo pipefail

OPT="${PARITY_OPT:-$HOME/.local/opt}"
STATE="${PARITY_HOME:-/tmp/stockd-parity}"
MYSQL_PORT="${PARITY_MYSQL_PORT:-33306}"
REDIS_PORT="${PARITY_REDIS_PORT:-36379}"

MYSQL_BASE="$OPT/mysql"
MYSQLD="$MYSQL_BASE/bin/mysqld"
MYSQL="$MYSQL_BASE/bin/mysql"
MYSQLADMIN="$MYSQL_BASE/bin/mysqladmin"
REDIS_SERVER="$OPT/redis/bin/redis-server"
REDIS_CLI="$OPT/redis/bin/redis-cli"

# Shared libs (libaio, libnuma, libncurses) extracted without root.
export LD_LIBRARY_PATH="$MYSQL_BASE/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"

DATADIR="$STATE/mysql-data"
SOCKET="$STATE/mysql.sock"
MYSQL_PID="$STATE/mysql.pid"
MYSQL_LOG="$STATE/mysql-error.log"
REDIS_PID="$STATE/redis.pid"
REDIS_LOG="$STATE/redis.log"

DB_NAME=stockd
DB_USER=stockd_app
DB_PASSWORD=parity

die() { echo "env.sh: $*" >&2; exit 1; }

need() {
  [ -x "$1" ] || die "missing tool: $1 ($2 not installed under $OPT)"
}

root_sql() { "$MYSQL" --no-defaults -uroot -S "$SOCKET" "$@"; }

mysql_up() { [ -S "$SOCKET" ] && "$MYSQLADMIN" --no-defaults -uroot -S "$SOCKET" ping >/dev/null 2>&1; }
redis_up() { "$REDIS_CLI" -h 127.0.0.1 -p "$REDIS_PORT" ping >/dev/null 2>&1; }

# Redis is "started" if it answers or has a live pid file.
redis_started() { redis_up || { [ -f "$REDIS_PID" ] && kill -0 "$(cat "$REDIS_PID" 2>/dev/null)" 2>/dev/null; }; }
mysql_started() { mysql_up || { [ -f "$MYSQL_PID" ] && kill -0 "$(cat "$MYSQL_PID" 2>/dev/null)" 2>/dev/null; }; }

start_mysql() {
  need "$MYSQLD" mysql; need "$MYSQL" mysql; need "$MYSQLADMIN" mysql
  mkdir -p "$STATE"
  local common=(--no-defaults --basedir="$MYSQL_BASE" --datadir="$DATADIR"
    --socket="$SOCKET" --pid-file="$MYSQL_PID" --log-error="$MYSQL_LOG")
  if [ ! -d "$DATADIR" ]; then
    # Initialise into a scratch dir and move it into place only when complete,
    # so an interrupted --initialize never leaves a half-built datadir behind.
    rm -f "$MYSQL_LOG"
    rm -rf "$DATADIR".init.*
    local tmpdata="$DATADIR.init.$$"
    "$MYSQLD" --no-defaults --basedir="$MYSQL_BASE" --datadir="$tmpdata" \
      --log-error="$MYSQL_LOG" --mysqlx=OFF --initialize-insecure 7>&- 8>&- \
      || { tail -n 30 "$MYSQL_LOG" >&2; rm -rf "$tmpdata"; die "mysqld --initialize-insecure failed"; }
    mv "$tmpdata" "$DATADIR"
  fi
  if ! mysql_up; then
    # 7>&- 8>&-: daemons must not inherit env.sh's lock fds (they would hold the locks forever).
    "$MYSQLD" "${common[@]}" --daemonize --mysqlx=OFF 7>&- 8>&- \
      --bind-address=127.0.0.1 --port="$MYSQL_PORT" \
      --character-set-server=utf8mb4 --default-time-zone=+00:00 \
      --innodb-flush-log-at-trx-commit=0 --skip-log-bin \
      || { tail -n 30 "$MYSQL_LOG" >&2; die "mysqld failed to start"; }
    local i
    for i in $(seq 1 120); do mysql_up && break; sleep 0.5; done
    mysql_up || { tail -n 30 "$MYSQL_LOG" >&2; die "mysql did not answer within 60s"; }
  fi
  root_sql <<SQL
CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4;
CREATE USER IF NOT EXISTS '$DB_USER'@'%' IDENTIFIED BY '$DB_PASSWORD';
CREATE USER IF NOT EXISTS '$DB_USER'@'127.0.0.1' IDENTIFIED BY '$DB_PASSWORD';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'%';
GRANT ALL PRIVILEGES ON \`$DB_NAME\`.* TO '$DB_USER'@'127.0.0.1';
SQL
  echo "mysql: up on 127.0.0.1:$MYSQL_PORT"
}

start_redis() {
  need "$REDIS_SERVER" redis; need "$REDIS_CLI" redis
  mkdir -p "$STATE"
  if ! redis_up; then
    "$REDIS_SERVER" --bind 127.0.0.1 --port "$REDIS_PORT" --daemonize yes \
      --save "" --appendonly no --dir "$STATE" \
      --pidfile "$REDIS_PID" --logfile "$REDIS_LOG" 7>&- 8>&-
    local i
    for i in $(seq 1 60); do redis_up && break; sleep 0.5; done
    redis_up || { tail -n 30 "$REDIS_LOG" >&2; die "redis did not answer within 30s"; }
  fi
  echo "redis: up on 127.0.0.1:$REDIS_PORT"
}

wait_gone() { # pidfile
  local i pid
  pid="$(cat "$1" 2>/dev/null || true)"
  [ -n "$pid" ] || return 0
  for i in $(seq 1 120); do kill -0 "$pid" 2>/dev/null || return 0; sleep 0.5; done
  die "process $pid ($1) did not exit within 60s"
}

stop_mysql() {
  if mysql_up; then
    "$MYSQLADMIN" --no-defaults -uroot -S "$SOCKET" shutdown
    wait_gone "$MYSQL_PID"
  elif mysql_started; then
    kill "$(cat "$MYSQL_PID")" 2>/dev/null || true
    wait_gone "$MYSQL_PID"
  fi
  echo "mysql: down"
}

stop_redis() {
  if redis_up; then
    local pid; pid="$(cat "$REDIS_PID" 2>/dev/null || true)"
    "$REDIS_CLI" -h 127.0.0.1 -p "$REDIS_PORT" shutdown nosave >/dev/null 2>&1 || true
    [ -n "$pid" ] && wait_gone "$REDIS_PID"
  fi
  echo "redis: down"
}

cmd="${1:-}"; [ $# -gt 0 ] && shift
use_redis=1
for a in "$@"; do
  case "$a" in
    --no-redis) use_redis=0 ;;
    *) die "unknown argument: $a" ;;
  esac
done

# Serialise state-changing commands (up, down, reset-db) across callers. A
# separate lock from run.sh's run.lock, so run.sh can call env.sh while it
# holds its own lock without deadlocking.
lock_env() {
  mkdir -p "$STATE"
  exec 8>"$STATE/env.lock"
  if ! flock -n 8; then
    echo "env.sh: waiting for $STATE/env.lock" >&2
    flock 8
  fi
}

# `down` and `reset-db` also wait for run.sh's run.lock, so a direct call never
# stops or wipes MySQL/Redis under a running suite. run.sh itself holds
# run.lock and calls env.sh with PARITY_RUN_LOCK_HELD=1, which skips this
# wait (otherwise run.sh's own reset-db would deadlock on its own lock).
lock_run() {
  [ "${PARITY_RUN_LOCK_HELD:-}" = 1 ] && return 0
  mkdir -p "$STATE"
  exec 7>"$STATE/run.lock"
  if ! flock -n 7; then
    echo "env.sh: waiting for $STATE/run.lock (a parity run is in progress)" >&2
    flock 7
  fi
}

case "$cmd" in
  up) lock_env ;;
  down|reset-db) lock_run; lock_env ;;
esac

case "$cmd" in
  up)
    start_mysql
    [ "$use_redis" = 1 ] && start_redis
    exit 0
    ;;
  reset-db)
    mysql_up || die "mysql is not running (run: env.sh up)"
    root_sql -e "DROP DATABASE IF EXISTS \`$DB_NAME\`; CREATE DATABASE \`$DB_NAME\` CHARACTER SET utf8mb4;"
    echo "mysql: database $DB_NAME reset"
    if redis_up; then
      "$REDIS_CLI" -h 127.0.0.1 -p "$REDIS_PORT" flushall >/dev/null
      echo "redis: flushed"
    fi
    ;;
  down)
    if [ -x "$MYSQLADMIN" ]; then stop_mysql; else echo "mysql: down"; fi
    if [ -x "$REDIS_CLI" ]; then stop_redis; else echo "redis: down"; fi
    ;;
  status)
    rc=0
    if mysql_up; then echo "mysql: up (127.0.0.1:$MYSQL_PORT)"
    elif mysql_started; then echo "mysql: not responding"; rc=1
    else echo "mysql: stopped"; rc=1; fi
    if redis_up; then echo "redis: up (127.0.0.1:$REDIS_PORT)"
    elif redis_started; then echo "redis: not responding"; rc=1
    else echo "redis: stopped"; fi
    exit "$rc"
    ;;
  env)
    echo "export DB_HOST=127.0.0.1"
    echo "export DB_PORT=$MYSQL_PORT"
    echo "export DB_NAME=$DB_NAME"
    echo "export DB_USER=$DB_USER"
    echo "export DB_PASSWORD=$DB_PASSWORD"
    [ "$use_redis" = 1 ] && echo "export REDIS_URL=redis://127.0.0.1:$REDIS_PORT/0"
    exit 0
    ;;
  *)
    die "usage: env.sh {up|down|status|reset-db|env} [--no-redis]"
    ;;
esac
