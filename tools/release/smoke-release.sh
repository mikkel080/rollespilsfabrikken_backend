#!/usr/bin/env bash
# Smoke-tests a release archive the way the server will use it, against the LOCAL test stack:
# unpack in a Linux PHP 8.4 container, verify checksums, production caches (config/route/view), serve,
# then check from outside: "/" (Blade) == index.html, assets load, login + API calls work.
#
#   bash tools/release/smoke-release.sh <releases/rfab-release-XXXX.tar.gz> [--port 8001]
#
# Needs the local stack (docker compose up -d) and its .env; logs in as the snapshot member
# (tools/api-snapshot) and logs out again. Nothing on the server is involved.
set -euo pipefail

backend="$(cd "$(dirname "$0")/../.." && pwd)"
archive="$1"; shift
port=8001
api_base_url="https://forum.rollespilsfabrikken.dk"
while [ $# -gt 0 ]; do
  case "$1" in
    --port) port="$2"; shift 2 ;;
    --api-base-url) api_base_url="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
native() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
name="$(basename "$archive" .tar.gz)"
dir="$(native "$(dirname "$archive")")"
base="http://localhost:$port"
container=rfab-release-smoke
fail=0
check() { if eval "$2"; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }

docker rm -f "$container" >/dev/null 2>&1 || true
MSYS_NO_PATHCONV=1 docker run -d --name "$container" --network rollespilsfabrikken_backend_default -p "$port:$port" \
  -v "$dir":/releases:ro -v "$(native "$backend")/.env":/env:ro \
  rfab-php84-base sh -c "
    set -e
    mkdir -p /srv && cd /srv && tar xzf /releases/$name.tar.gz && cd $name
    sha256sum -c --quiet SHA256SUMS && echo 'SMOKE: checksums ok'
    test ! -e vendor/phpunit && test ! -e vendor/fakerphp/faker/tests && test ! -e tests && test ! -e storage && echo 'SMOKE: no dev/test files, no storage'
    # The server brings its own storage/; an empty skeleton is enough here.
    mkdir -p storage/app/public storage/framework/cache/data storage/framework/sessions storage/framework/views storage/logs
    cp /env .env
    sed -i -e 's/^APP_ENV=.*/APP_ENV=production/' -e 's/^APP_DEBUG=.*/APP_DEBUG=false/' -e 's/^DB_HOST=.*/DB_HOST=rfab-db/' .env
    php artisan --version
    php artisan migrate:status | grep -q Pending && { echo 'SMOKE: PENDING MIGRATIONS'; exit 1; } || echo 'SMOKE: no pending migrations'
    php artisan config:cache && php artisan route:cache && php artisan view:cache && echo 'SMOKE: caches built'
    echo 'SMOKE: serving'
    exec php artisan serve --host=0.0.0.0 --port=$port
  " >/dev/null

# grep -c (not -q): under pipefail, "docker logs | grep -q" can fail on SIGPIPE even when it matched.
for i in $(seq 1 60); do
  docker logs "$container" 2>&1 | grep -c "SMOKE: serving" >/dev/null && curl -s -o /dev/null "$base/index.html" && break
  if ! docker ps -q -f name="$container" | grep -c . >/dev/null; then break; fi
  sleep 1
done
echo "== Container setup"
docker logs "$container" 2>&1 | grep -E "SMOKE|Laravel Framework|FAIL|rror" || true

echo "== HTTP checks against $base"
root="$(curl -s "$base/")"
static="$(curl -s "$base/index.html")"
check "GET / renders welcome.blade.php identical to public/index.html" '[ -n "$root" ] && [ "$root" = "$static" ]'
js="$(printf '%s' "$static" | grep -o '/assets/index-[^"]*\.js' | head -1)"
css="$(printf '%s' "$static" | grep -o '/assets/index-[^"]*\.css' | head -1)"
for path in "$js" "$css" /main.css /favicon.ico /assets/icons/sidebar.svg /assets/icons/rollespilsfabrikken.svg /robots.txt; do
  check "GET $path -> 200" '[ "$(curl -s -o /dev/null -w "%{http_code}" "$base$path")" = 200 ]'
done
# Captured first: "curl | grep -q" fails under pipefail when grep exits early (SIGPIPE).
jsbody="$(curl -s "$base$js")"
check "built JS calls $api_base_url" 'grep -qF "$api_base_url" <<< "$jsbody"'

login="$(curl -s -H 'Accept: application/json' -H 'Content-Type: application/json' \
  -d '{"email":"mette@example.test","password":"Nyt-kodeord-1","remember_me":0}' "$base/api/auth/login")"
token="$(printf '%s' "$login" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).access_token||'')}catch(e){}})")"
check "POST /api/auth/login (snapshot member) returns a token" '[ -n "$token" ]'
auth=(-H 'Accept: application/json' -H "Authorization: Bearer $token")
check "GET /api/user -> 200" '[ "$(curl -s -o /dev/null -w "%{http_code}" "${auth[@]}" "$base/api/user")" = 200 ]'
forums="$(curl -s "${auth[@]}" "$base/api/forum")"
calendars="$(curl -s "${auth[@]}" "$base/api/calendar")"
check "GET /api/forum -> forums" 'grep -q "\"forums\"" <<< "$forums"'
check "GET /api/calendar -> calendars" 'grep -q "\"calendars\"" <<< "$calendars"'
check "unauthenticated GET /api/user -> 401" '[ "$(curl -s -o /dev/null -w "%{http_code}" -H "Accept: application/json" "$base/api/user")" = 401 ]'
check "GET /api/auth/logout -> 200" '[ "$(curl -s -o /dev/null -w "%{http_code}" "${auth[@]}" "$base/api/auth/logout")" = 200 ]'
check "no errors in storage/logs" '! docker exec "$container" sh -c "cat /srv/'"$name"'/storage/logs/*.log 2>/dev/null" | grep -q "\.ERROR"'

docker rm -f "$container" >/dev/null
if [ "$fail" = 0 ]; then echo "== SMOKE PASSED"; else echo "== SMOKE FAILED"; exit 1; fi
