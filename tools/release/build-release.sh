#!/usr/bin/env bash
# Builds one deployable release of the forum: the backend (composer --no-dev, optimised autoloader, PHP 8.4)
# with the built Vue frontend in public/ and welcome.blade.php generated from the built index.html.
#
#   bash tools/release/build-release.sh [--frontend <frontend repo>] [--out <dir>] [--api-base-url <url>] [--allow-dirty]
#
# Builds from the COMMITTED code (HEAD) of both repos; uncommitted changes are never included.
# --api-base-url: only for a staging build (VITE_API_BASE_URL); production builds leave it out.
# Output: <out>/rfab-release-<stamp>.tar.gz (one top-level folder) + .manifest.txt next to it.
# Not in the release, on purpose: .env, storage/ (uploads live there: the server keeps its own), dev/test tooling.
# Needs: git, docker, tar, sha256sum. See tools/release/README.md and docs/CUTOVER.md.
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
frontend="$backend/../rollespilsfabrikken-forum-calendar-frontend"
out="$backend/../releases"
api_base_url=""
allow_dirty=0
while [ $# -gt 0 ]; do
  case "$1" in
    --frontend) frontend="$2"; shift 2 ;;
    --out) out="$2"; shift 2 ;;
    --api-base-url) api_base_url="$2"; shift 2 ;;
    --allow-dirty) allow_dirty=1; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

# Native path for docker.exe on Git Bash (pwd -W); plain path elsewhere.
native() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
say() { printf '\n== %s\n' "$*"; }

frontend="$(cd "$frontend" && pwd)"
mkdir -p "$out"; out="$(cd "$out" && pwd)"

for repo in "$backend" "$frontend"; do
  # autocrlf=true: line-ending-only differences (e.g. a Windows checkout seen from another git) are not changes.
  if [ -n "$(git -C "$repo" -c core.autocrlf=true status --porcelain)" ]; then
    if [ "$allow_dirty" = 1 ]; then
      echo "WARNING: $repo has uncommitted changes; they are NOT in the release (built from HEAD)."
    else
      echo "ERROR: $repo has uncommitted changes. Commit them, or pass --allow-dirty to build HEAD anyway." >&2
      exit 1
    fi
  fi
done

stamp="$(date -u +%Y%m%d-%H%M%S)"
name="rfab-release-$stamp"
work="$out/.work-$stamp"
app="$work/$name"
fe="$work/frontend"
mkdir -p "$app" "$fe"

say "Backend: $(git -C "$backend" rev-parse --abbrev-ref HEAD) @ $(git -C "$backend" rev-parse --short HEAD)"
# core.autocrlf=false: ship the repository's LF line endings, also when built on Windows.
git -C "$backend" -c core.autocrlf=false archive HEAD | tar -x -C "$app"
# Development and test tooling, and storage/ (the server's storage/ is moved into the new release instead).
for p in tests tools storage Dockerfile docker-compose.yml .dockerignore phpunit.xml .idea .styleci.yml .editorconfig perms.sh; do
  rm -rf "${app:?}/$p"
done

say "Composer install (no dev, optimised) in the PHP 8.4 image"
MSYS_NO_PATHCONV=1 docker build -q --target base -t rfab-php84-base "$(native "$backend")" >/dev/null
MSYS_NO_PATHCONV=1 docker run --rm \
  -v "$(native "$app")":/app -w /app \
  -v rfab-composer-cache:/composer-cache -e COMPOSER_CACHE_DIR=/composer-cache \
  rfab-php84-base \
  sh -c 'composer install --no-dev --optimize-autoloader --no-interaction --prefer-dist --no-progress \
         && php artisan --version'

say "Frontend: $(git -C "$frontend" rev-parse --abbrev-ref HEAD) @ $(git -C "$frontend" rev-parse --short HEAD)"
git -C "$frontend" -c core.autocrlf=false archive HEAD | tar -x -C "$fe"
MSYS_NO_PATHCONV=1 docker run --rm \
  -v "$(native "$fe")":/app -w /app \
  -e VITE_API_BASE_URL="$api_base_url" \
  node:24 \
  sh -c 'npm ci --no-audit --no-fund --loglevel=error && node bumpVersion.js && npm run build'
version="$(cat "$fe/src/assets/VERSION.txt")"

say "Assemble public/ and welcome.blade.php"
# Same as the old manual deploy: dist/* goes into public/ (frontend files win, e.g. favicon.ico).
cp -R "$fe/dist/." "$app/public/"
# Blade must output the built index.html unchanged: refuse anything Blade would interpret.
if grep -qE '\{\{|\{!!|@(php|if|else|endif|foreach|for|while|include|yield|section|extends|verbatim|csrf|json|vite)\b' "$fe/dist/index.html"; then
  echo "ERROR: dist/index.html contains Blade syntax; wrap it in @verbatim before shipping." >&2
  exit 1
fi
cp "$fe/dist/index.html" "$app/resources/views/welcome.blade.php"
if [ -n "$api_base_url" ]; then
  grep -q "$api_base_url" "$app"/public/assets/*.js || { echo "ERROR: API base URL not in the bundle" >&2; exit 1; }
else
  grep -q 'https://forum.rollespilsfabrikken.dk' "$app"/public/assets/*.js || { echo "ERROR: production API URL not in the bundle" >&2; exit 1; }
fi

say "Checksums and manifest"
(cd "$app" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
manifest="$out/$name.manifest.txt"
{
  echo "release:        $name"
  echo "built (UTC):    $stamp"
  echo "backend:        $(git -C "$backend" rev-parse --abbrev-ref HEAD) $(git -C "$backend" rev-parse HEAD)"
  echo "frontend:       $(git -C "$frontend" rev-parse --abbrev-ref HEAD) $(git -C "$frontend" rev-parse HEAD)"
  echo "frontend ver.:  $version (shown in the footer)"
  echo "API base URL:   ${api_base_url:-https://forum.rollespilsfabrikken.dk (production default)}"
  echo "laravel:        $(grep -A1 '"name": "laravel/framework"' "$backend/composer.lock" | grep -o '"version": "[^"]*"' | cut -d'"' -f4)"
  echo "php required:   $(node -p "require(process.argv[1]).require.php" "$(native "$backend")/composer.json" 2>/dev/null || echo '^8.4')"
  echo "files:          $(wc -l < "$app/SHA256SUMS")"
  echo "not included:   .env, storage/ (keep the server's), tests/, tools/, Docker files"
  echo "verify on the server after unpacking:  cd $name && sha256sum -c --quiet SHA256SUMS"
} > "$manifest"

tar -czf "$out/$name.tar.gz" -C "$work" "$name"
(cd "$out" && sha256sum "$name.tar.gz" >> "$manifest")
rm -rf "${work:?}"

say "Done"
cat "$manifest"
echo
echo "Release: $out/$name.tar.gz"
