#!/usr/bin/env bash
# Reset the dockerised backend to a fresh, deterministic state before a snapshot run.
# Usage (from the backend repo root): tools/api-snapshot/reset.sh [compose-service]
set -euo pipefail
SERVICE="${1:-rfab-web}"
# TNT index files survive migrate:fresh and would return stale ids, so delete them.
docker compose exec -T "$SERVICE" sh -c '
  rm -f storage/*.index &&
  php artisan migrate:fresh --force &&
  (php artisan storage:link >/dev/null 2>&1 || true) &&
  php artisan cache:clear >/dev/null
'
echo "reset done"
