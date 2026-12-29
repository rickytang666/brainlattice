#!/usr/bin/env bash
# dev.sh: runs the server and website with live reload, on a throwaway database and storage
# dev.sh cli [arguments]: builds the CLI and runs it against that server
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
# the website's port is also in compose.dev.yaml and frontend/vite.dev.config.ts
web_port=5300
api_port=5301
web_url=http://127.0.0.1:$web_port
api_url=http://127.0.0.1:$api_port/api
# owns the sample projects, and is shared so the website and the CLI show the same ones
user_id=00000000-0000-4000-8000-000000000001

fail() {
  echo "$1" >&2
  exit 1
}

run_cli() {
  local node home
  # resolved first, since a version manager's node may need the real HOME
  node=$(node -p process.execPath)
  # both addresses are set, so cli/.env has no effect and a leftover build can't reach the live service
  (cd "$root/cli" && BRAINLATTICE_DEFAULT_API_URL=$api_url BRAINLATTICE_FRONTEND_URL=$web_url DOTENV_CONFIG_QUIET=true \
    npm run --silent build -- --silent) >&2

  home=$(mktemp -d /tmp/brainlattice-cli.XXXXXX)
  # expanded now, since home is gone by the time the script exits
  trap "rm -rf '/tmp/brainlattice-cli.${home##*.}'" EXIT
  # the CLI handles Ctrl+C itself; this script only has to outlive it and clean up
  trap : INT
  trap 'trap "" TERM HUP; exit 143' TERM HUP
  mkdir "$home/.brainlattice"
  echo "{\"user_id\": \"$user_id\"}" >"$home/.brainlattice/config.json"
  HOME=$home BRAINLATTICE_API_URL=$api_url "$node" "$root/cli/dist/index.js" "$@"
}

compose() {
  docker compose --env-file /dev/null -p brainlattice-dev -f "$root/compose.yaml" -f "$root/compose.dev.yaml" "$@"
}

# drops exported variables like CLERK_JWKS_URL or VITE_CLERK_PUBLISHABLE_KEY, which would turn on live services
clean_env() {
  env -i PATH="$PATH" HOME="$HOME" TMPDIR="${TMPDIR:-/tmp}" LANG="${LANG:-C.UTF-8}" TERM="${TERM:-dumb}" "$@"
}

port_is_free() {
  "$python" -c '
import socket, sys
s = socket.socket()
s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind(("127.0.0.1", int(sys.argv[1])))
' "$1" 2>/dev/null
}

check_docker() {
  command -v docker >/dev/null || fail "make dev needs Docker: https://docs.docker.com/get-started/get-docker/"
  docker info >/dev/null 2>&1 || fail "Docker isn't running. Start it, then run make dev again."
  local version
  version=$(docker compose version --short 2>/dev/null) || fail "make dev needs Docker Compose."
  # older versions ignore !override and would publish the self-hosting ports too
  [ "$(printf '%s\n' 2.24.4 "${version#v}" | sort -V | head -n 1)" = 2.24.4 ] ||
    fail "make dev needs Docker Compose 2.24.4 or newer. This is $version."
}

web_pid=
api_pid=
owns_containers=
cleanup() {
  trap '' INT TERM HUP PIPE
  # with the terminal closed, printing fails, and that must not end the cleanup early
  set +e
  [ -z "$api_pid" ] || stop "$api_pid"
  if [ -n "$owns_containers" ]; then
    echo "Stopping, and deleting the local data" >&2
    # Docker still reacts to a second Ctrl+C, whatever this script ignores
    in_own_group compose down --volumes --timeout 2 >/dev/null 2>&1
    wait "$job_pid" ||
      echo "The Docker project brainlattice-dev could not be removed. The next make dev removes it." >&2
  fi
  # last, since holding its port keeps a second make dev away from the containers
  [ -z "$web_pid" ] || stop "$web_pid"
  rm -rf "/tmp/brainlattice-dev.${run_dir##*.}"
}

# runs it in the background, where Ctrl+C can't reach it, and sets job_pid
in_own_group() {
  set -m
  "$@" </dev/null &
  job_pid=$!
  # left on, later commands would take the terminal from a shell that ran make dev &
  set +m
}

# the whole process group, which also holds the server's reloaded child, and only returns once it is gone
stop() {
  local tries=0
  kill -TERM -- "-$1" 2>/dev/null
  while kill -0 -- "-$1" 2>/dev/null && [ "$tries" -lt 40 ]; do
    tries=$((tries + 1))
    sleep 0.1
  done
  kill -KILL -- "-$1" 2>/dev/null
}

add_samples() {
  compose exec -T db psql -qU postgres -v ON_ERROR_STOP=1 -v owner="$user_id" <<'SQL'
insert into projects (id, user_id, title, status) values
  ('a0000000-0000-4000-8000-000000000000', :'owner', 'Sample calculus', 'complete'),
  ('b0000000-0000-4000-8000-000000000000', :'owner', 'Sample linear algebra', 'complete');
insert into graph_nodes (project_id, concept_id, outbound_links, inbound_links, content) values
  ('a0000000-0000-4000-8000-000000000000', 'limit', '{derivative,integral}', '{}',
   'The value a function approaches. A [[derivative]] and an [[integral]] are both limits.'),
  ('a0000000-0000-4000-8000-000000000000', 'derivative', '{integral}', '{limit}',
   'The rate of change of a function, $f''(x)$. The [[integral]] undoes it.'),
  ('a0000000-0000-4000-8000-000000000000', 'integral', '{}', '{limit,derivative}',
   'The signed area under a curve, $\int_a^b f(x)\,dx$.'),
  ('b0000000-0000-4000-8000-000000000000', 'matrix', '{determinant,eigenvalue}', '{}',
   'A grid of numbers. A square one has a [[determinant]] and at least one [[eigenvalue]].'),
  ('b0000000-0000-4000-8000-000000000000', 'determinant', '{eigenvalue}', '{matrix}',
   'How much a [[matrix]] scales area or volume. It is the product of every [[eigenvalue]].'),
  ('b0000000-0000-4000-8000-000000000000', 'eigenvalue', '{}', '{matrix,determinant}',
   'A number $\lambda$ where $Av = \lambda v$ for some vector $v$ that is not zero.');
SQL
}

start_website() {
  cd "$root/frontend"
  clean_env VITE_API_BASE_URL="$api_url" DEV_USER_ID="$user_id" DEV_READY_FILE="$run_dir/ready" \
    node_modules/.bin/vite --config vite.dev.config.ts --clearScreen false
}

start_server() {
  # an empty folder, since the server reads .env from the current one, and backend/.env can hold live settings
  cd "$run_dir/empty"
  clean_env DATABASE_URL="$database_url" CORS_ALLOW_ORIGINS="$web_url" \
    R2_S3_API_URL="$storage_url" R2_BUCKET=brainlattice R2_ACCESS_KEY_ID=brainlattice R2_SECRET_ACCESS_KEY=brainlattice \
    "$python" -m uvicorn main:app --app-dir "$root/backend" --reload --reload-dir "$root/backend" \
    --host 127.0.0.1 --port "$api_port" --timeout-graceful-shutdown 2
}

run_dev() {
  python=$root/backend/.venv/bin/python
  [ -x "$python" ] && [ -d "$root/frontend/node_modules" ] || fail "Packages are missing, run: make setup"
  local port
  for port in $web_port $api_port; do
    port_is_free "$port" || fail "Port $port is taken, maybe by make dev in another checkout. Stop that first. To see what uses it: lsof -i :$port"
  done
  check_docker

  run_dir=$(mktemp -d /tmp/brainlattice-dev.XXXXXX)
  mkdir "$run_dir/empty"
  trap cleanup EXIT
  # a second signal right after the first would otherwise skip the cleanup
  trap 'trap "" INT TERM HUP; exit 130' INT
  trap 'trap "" INT TERM HUP; exit 143' TERM HUP

  # before Docker: whoever holds the website's port owns the containers, so a second start can't delete them
  in_own_group start_website
  web_pid=$job_pid
  until [ -e "$run_dir/ready" ]; do
    kill -0 "$web_pid" 2>/dev/null || fail "The website didn't start. If port $web_port is taken, stop what uses it."
    sleep 0.2
  done

  owns_containers=1
  # a run that was killed can leave its data behind
  compose down --volumes --timeout 2 >/dev/null 2>&1 || true
  compose up --detach --wait db storage

  local database_url storage_url
  database_url=postgresql://postgres:postgres@$(compose port db 5432)/postgres
  storage_url=http://$(compose port storage 9000)
  (cd "$run_dir/empty" && clean_env DATABASE_URL="$database_url" "$python" "$root/backend/scripts/migrate.py" --no-baseline)
  add_samples

  in_own_group start_server
  api_pid=$job_pid
  local tries=0
  # not urllib, which would send this through a proxy set on the computer
  until "$python" -c '
import http.client, sys
c = http.client.HTTPConnection("127.0.0.1", int(sys.argv[1]), timeout=5)
c.request("GET", "/health")
sys.exit(c.getresponse().status != 200)
' "$api_port" 2>/dev/null; do
    tries=$((tries + 1))
    { [ "$tries" -lt 60 ] && kill -0 "$api_pid" 2>/dev/null; } || fail "The server didn't start."
    sleep 1
  done

  cat <<EOF

Ready, with two sample projects.
  Website: $web_url
  Server:  $api_url
  CLI:     make dev-cli ARGS="list"
Ctrl+C stops it and deletes the local data.

EOF
  while kill -0 "$web_pid" 2>/dev/null && kill -0 "$api_pid" 2>/dev/null; do sleep 1; done
  fail "The server or the website stopped."
}

if [ "${1:-}" = cli ]; then
  shift
  run_cli "$@"
else
  run_dev
fi
