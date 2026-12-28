#!/usr/bin/env bash
# with_postgres.sh <command>: runs it with MIGRATE_TEST_DATABASE_URL set to a throwaway Postgres
set -euo pipefail

if [ -n "${MIGRATE_TEST_DATABASE_URL:-}" ]; then
  exec "$@"
fi

if ! command -v initdb >/dev/null || ! command -v pg_ctl >/dev/null; then
  cat >&2 <<'EOF'
The server tests need Postgres, with initdb and pg_ctl on your PATH.
  macOS: brew install postgresql@17
  Debian and Ubuntu: sudo apt install postgresql, then add /usr/lib/postgresql/<version>/bin to your PATH
Or set MIGRATE_TEST_DATABASE_URL to a throwaway database.
EOF
  exit 1
fi

# directly in /tmp, since a socket path over about 100 characters doesn't work
dir=$(mktemp -d /tmp/brainlattice-pg.XXXXXX)
cleanup() {
  pg_ctl -D "$dir/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "/tmp/brainlattice-pg.${dir##*.}"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# LC_ALL=C because Postgres won't start on macOS without a valid locale
# a socket and no port, so runs in several worktrees can't clash
if ! {
  LC_ALL=C initdb -D "$dir/data" -U postgres --auth=trust --encoding=UTF8 --no-sync &&
    LC_ALL=C pg_ctl -D "$dir/data" -o "-k $dir -c listen_addresses='' -c fsync=off" -l "$dir/server.log" -w start
} >"$dir/start.log" 2>&1; then
  echo "The throwaway Postgres didn't start:" >&2
  cat "$dir/start.log" "$dir/server.log" >&2 2>/dev/null || true
  exit 1
fi

MIGRATE_TEST_DATABASE_URL="postgresql://postgres@/postgres?host=$dir" "$@"
