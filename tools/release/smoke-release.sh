#!/usr/bin/env bash
# Smoke-tests a release archive the way the server will use it, against the LOCAL test stack:
# unpack in a Linux PHP 8.4 container, verify checksums, production caches (config/route/view), serve,
# then check from outside: "/" (Blade) == index.html, assets load, login + API calls work.
#
#   bash tools/release/smoke-release.sh <releases/rfab-release-XXXX.tar.gz> [--apache] [--port 8001] [--api-base-url URL]
#
# --apache: serve with Apache, web root = the release folder itself (as on Simply.com), so the root .htaccess
#   and public/.htaccess are exercised. Adds checks: nothing outside public/ is reachable (.env, logs, vendor),
#   storage/ files are served through the public/storage link, and no URL or redirect contains /public.
# Without it: php artisan serve (no .htaccess involved).
# Needs the local stack (docker compose up -d) and its .env; logs in as the snapshot member
# (tools/api-snapshot) and logs out again. Nothing on the server is involved.
set -euo pipefail

# In PowerShell, "bash" starts WSL, where Docker Desktop is usually not reachable (and the Windows checkout looks
# different). These scripts are meant for Git Bash; stop early with the right command instead of failing halfway.
if grep -qi microsoft /proc/version 2>/dev/null && ! docker info >/dev/null 2>&1; then
  echo "ERROR: this is WSL (PowerShell's 'bash' starts WSL), and Docker is not reachable from it." >&2
  echo "Run it with Git Bash instead. From PowerShell:" >&2
  echo "  & 'C:\\Program Files\\Git\\bin\\bash.exe' $0 $*" >&2
  exit 2
fi

backend="$(cd "$(dirname "$0")/../.." && pwd)"
archive="$1"; shift
port=8001
api_base_url="https://forum.rollespilsfabrikken.dk"
apache=0
while [ $# -gt 0 ]; do
  case "$1" in
    --port) port="$2"; shift 2 ;;
    --api-base-url) api_base_url="$2"; shift 2 ;;
    --apache) apache=1; shift ;;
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
export MSYS_NO_PATHCONV=1

if [ "$apache" = 1 ]; then
  # Apache + PHP 8.4 with mod_rewrite; the web root is /srv/site (the release folder), AllowOverride All.
  docker build -q -t rfab-php84-apache - >/dev/null <<'DOCKERFILE'
FROM php:8.4-apache
RUN docker-php-ext-install pdo_mysql \
 && a2enmod rewrite \
 && sed -i 's#/var/www/html#/srv/site#g' /etc/apache2/sites-available/000-default.conf \
 && printf '<Directory /srv/site>\n    Options FollowSymLinks\n    AllowOverride All\n    Require all granted\n</Directory>\n' \
      > /etc/apache2/conf-enabled/rfab-site.conf
DOCKERFILE
  image=rfab-php84-apache; appdir=/srv/site; inner_port=80
  unpack="tar xzf /releases/$name.tar.gz -C /srv && mv /srv/$name $appdir"
  serve="chown -R www-data:www-data storage bootstrap/cache && exec apache2-foreground"
else
  image=rfab-php84-base; appdir=/srv/$name; inner_port=$port
  unpack="tar xzf /releases/$name.tar.gz -C /srv"
  serve="exec php artisan serve --host=0.0.0.0 --port=$port"
fi

docker rm -f "$container" >/dev/null 2>&1 || true
docker run -d --name "$container" --network rollespilsfabrikken_backend_default -p "$port:$inner_port" \
  -v "$dir":/releases:ro -v "$(native "$backend")/.env":/env:ro \
  "$image" sh -c "
    set -e
    mkdir -p /srv && $unpack && cd $appdir
    sha256sum -c --quiet SHA256SUMS && echo 'SMOKE: checksums ok'
    test ! -e vendor/phpunit && test ! -e vendor/fakerphp/faker/tests && test ! -e tests && test ! -e storage && echo 'SMOKE: no dev/test files, no storage'
    # The server brings its own storage/; an empty skeleton is enough here (+ one public file for the link check).
    mkdir -p storage/app/public storage/framework/cache/data storage/framework/sessions storage/framework/views storage/logs
    echo smoke-public-file > storage/app/public/smoke.txt
    cp /env .env
    sed -i -e 's/^APP_ENV=.*/APP_ENV=production/' -e 's/^APP_DEBUG=.*/APP_DEBUG=false/' -e 's/^DB_HOST=.*/DB_HOST=rfab-db/' .env
    php artisan --version
    php artisan migrate:status | grep -q Pending && { echo 'SMOKE: PENDING MIGRATIONS'; exit 1; } || echo 'SMOKE: no pending migrations'
    php artisan storage:link >/dev/null
    php artisan config:cache && php artisan route:cache && php artisan view:cache && echo 'SMOKE: caches built'
    echo 'SMOKE: serving'
    $serve
  " >/dev/null

# grep -c (not -q): under pipefail, "docker logs | grep -q" can fail on SIGPIPE even when it matched.
for i in $(seq 1 60); do
  docker logs "$container" 2>&1 | grep -c "SMOKE: serving" >/dev/null && curl -s -o /dev/null "$base/index.html" && break
  if ! docker ps -q -f name="$container" | grep -c . >/dev/null; then break; fi
  sleep 1
done
echo "== Container setup ($([ "$apache" = 1 ] && echo 'Apache, web root = release folder' || echo 'php artisan serve'))"
docker logs "$container" 2>&1 | grep -E "SMOKE|Laravel Framework|FAIL|rror" || true

code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }
echo "== HTTP checks against $base"
root="$(curl -s "$base/")"
static="$(curl -s "$base/index.html")"
check "GET / renders welcome.blade.php identical to public/index.html" '[ -n "$root" ] && [ "$root" = "$static" ]'
js="$(printf '%s' "$static" | grep -o '/assets/index-[^"]*\.js' | head -1)"
css="$(printf '%s' "$static" | grep -o '/assets/index-[^"]*\.css' | head -1)"
for path in "$js" "$css" /main.css /favicon.ico /assets/icons/sidebar.svg /assets/icons/rollespilsfabrikken.svg /robots.txt; do
  check "GET $path -> 200" '[ "$(code "$base$path")" = 200 ]'
done
# Captured first: "curl | grep -q" fails under pipefail when grep exits early (SIGPIPE).
jsbody="$(curl -s "$base$js")"
check "built JS calls $api_base_url" 'grep -qF "$api_base_url" <<< "$jsbody"'

login="$(curl -s -H 'Accept: application/json' -H 'Content-Type: application/json' \
  -d '{"email":"mette@example.test","password":"Nyt-kodeord-1","remember_me":0}' "$base/api/auth/login")"
token="$(printf '%s' "$login" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{process.stdout.write(JSON.parse(s).access_token||'')}catch(e){}})")"
check "POST /api/auth/login (snapshot member) returns a token" '[ -n "$token" ]'
auth=(-H 'Accept: application/json' -H "Authorization: Bearer $token")
user="$(curl -s "${auth[@]}" "$base/api/user")"
check "GET /api/user with the token -> the user (Authorization header reaches Laravel)" 'grep -q "\"username\"" <<< "$user"'
forums="$(curl -s "${auth[@]}" "$base/api/forum")"
calendars="$(curl -s "${auth[@]}" "$base/api/calendar")"
check "GET /api/forum -> forums" 'grep -q "\"forums\"" <<< "$forums"'
check "GET /api/calendar -> calendars" 'grep -q "\"calendars\"" <<< "$calendars"'
check "unauthenticated GET /api/user -> 401" '[ "$(code -H "Accept: application/json" "$base/api/user")" = 401 ]'

if [ "$apache" = 1 ]; then
  echo "== Web-root checks (Apache)"
  for path in /.env /.htaccess /composer.json /artisan /storage/logs/laravel.log /vendor/autoload.php /config/app.php /bootstrap/app.php /server.php; do
    body="$(curl -s "$base$path")"
    check "GET $path is not served (status $(code "$base$path"))" '[ "$(code "$base$path")" != 200 ] && ! grep -q "APP_KEY\|<?php" <<< "$body"'
  done
  check "GET /storage/smoke.txt -> served through public/storage" '[ "$(curl -s "$base/storage/smoke.txt")" = smoke-public-file ]'
  check "avatar_url and other URLs contain no /public/" '! grep -q "/public/" <<< "$user$forums$calendars"'
  # Laravel 7 (server.php) answered /api/forum/ directly; a redirect to /public/... must never happen.
  slash="$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" "${auth[@]}" "$base/api/forum/" || true)"
  check "GET /api/forum/ (trailing slash) -> 200, no redirect (got: $slash)" '[ "$slash" = "200 " ]'
fi

check "GET /api/auth/logout -> 200" '[ "$(code "${auth[@]}" "$base/api/auth/logout")" = 200 ]'
check "root .htaccess selects PHP 8.4 (the line Simply.com's panel uses)" 'docker exec "$container" grep -q "^AddType application/x-httpd-php84 .php" '"$appdir"'/.htaccess'
check "no errors in storage/logs" '! docker exec "$container" sh -c "cat '"$appdir"'/storage/logs/*.log 2>/dev/null" | grep -q "\.ERROR"'

docker rm -f "$container" >/dev/null
if [ "$fail" = 0 ]; then echo "== SMOKE PASSED"; else echo "== SMOKE FAILED"; exit 1; fi
