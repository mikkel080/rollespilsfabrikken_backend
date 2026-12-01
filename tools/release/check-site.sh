#!/usr/bin/env bash
# Checks a deployed site from the outside, read-only and without logging in: the SPA and its assets load,
# the API answers like the old one, nothing outside public/ is reachable, no debug endpoints, no /public in URLs.
#
#   bash tools/release/check-site.sh https://test.rollespilsfabrikken.dk
#   bash tools/release/check-site.sh https://forum.rollespilsfabrikken.dk      (after the cutover)
set -uo pipefail

base="${1:?usage: check-site.sh <https://site>}"; base="${base%/}"
fail=0
check() { if eval "$2"; then echo "  ok   $1"; else echo "  FAIL $1"; fail=1; fi; }
code() { curl -s -o /dev/null -w "%{http_code}" "$@"; }

echo "== $base"
front="$(curl -s "$base/")"
check "GET / -> the forum's page (title, built script)" 'grep -q "<title>Rollespilsfabrikken" <<< "$front" && grep -q "/assets/index-" <<< "$front"'
js="$(grep -o '/assets/index-[^"]*\.js' <<< "$front" | head -1)"
css="$(grep -o '/assets/index-[^"]*\.css' <<< "$front" | head -1)"
for path in "$js" "$css" /main.css /favicon.ico /assets/icons/sidebar.svg; do
  check "GET $path -> 200" '[ -n "$path" ] && [ "$(code "$base$path")" = 200 ]'
done
jsbody="$(curl -s "$base$js")"
check "the built JS calls this site's API ($base)" 'grep -qF "$base" <<< "$jsbody"'
version="$(grep -oE 'v[0-9]{8}' <<< "$jsbody" | head -1)"
echo "       frontend version in the footer: ${version:-?}"

unauth="$(curl -s -H 'Accept: application/json' "$base/api/user")"
check "GET /api/user without login -> 401 {\"message\":\"Unauthenticated.\"}" '[ "$(code -H "Accept: application/json" "$base/api/user")" = 401 ] && [ "$unauth" = "{\"message\":\"Unauthenticated.\"}" ]'
slash="$(curl -s -o /dev/null -w "%{http_code} %{redirect_url}" -H 'Accept: application/json' "$base/api/forum/")"
check "GET /api/forum/ -> 401, no redirect to /public (got: $slash)" '[ "$slash" = "401 " ]'
check "GET /_ignition/health-check -> not 200 (no debug endpoints)" '[ "$(code "$base/_ignition/health-check")" != 200 ]'
for path in /.env /.git/config /composer.json /artisan /server.php /storage/logs/laravel.log /vendor/autoload.php /config/app.php; do
  body="$(curl -s "$base$path")"
  check "GET $path is not served ($(code "$base$path"))" '[ "$(code "$base$path")" != 200 ] && ! grep -q "APP_KEY\|<?php" <<< "$body"'
done
powered="$(curl -sI -H "Accept: application/json" "$base/api/user" | tr -d '\r' | grep -i '^x-powered-by:' | cut -d' ' -f2-)"
echo "       X-Powered-By: ${powered:-(not sent)}"

if [ "$fail" = 0 ]; then echo "== ALL CHECKS PASSED"; else echo "== SOME CHECKS FAILED"; exit 1; fi
