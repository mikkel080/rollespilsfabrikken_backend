#!/usr/bin/env bash
# Phase 3.1: rehearse the upgrade on a LOCAL copy of production. Nothing on the server is touched.
#
#   bash tools/prod-copy/rehearse.sh --dump <prod.sql|prod.sql.gz> --storage <copy of storage/app> \
#        --prod-env <copy of the production .env> --release <releases/rfab-release-XXXX.tar.gz> \
#        [--work <dir>] [--keep] [--show-values]
#
# 1. Loads the dump into a separate database, rfab_prodcopy (never the test database).
# 2. Runs the legacy backend (Laravel 7, image rfab-legacy-backend) and the NEW RELEASE side by side on it,
#    with the production APP_KEY and the storage copy mounted READ-ONLY. Mail goes to the log only.
# 3. New release: shows pending migrations (expect only the Sanctum one), migrates, rebuilds search indexes (timed).
# 4. Crawls every read-only endpoint as a superuser and one user per role set, on both, and diffs (crawl.mjs);
#    downloads every attachment through both apps (proves APP_KEY + storage layout); checks avatars.
# 5. Markdown parity on every post and comment body (frontend tools/markdown-parity), if the frontend repo is there.
# --keep leaves both backends running (new: http://localhost:8012, legacy: http://localhost:8013) for a manual
#   click-through, see tools/prod-copy/README.md. Without it, containers, the env files (APP_KEY) and the
#   database copy are removed at the end.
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
work="$backend/../prodcopy-work"
dump="" storage="" prod_env="" release="" keep=0 show="" cleanup_only=0
while [ $# -gt 0 ]; do
  case "$1" in
    --cleanup-only) cleanup_only=1; shift ;;
    --dump) dump="$2"; shift 2 ;;
    --storage) storage="$2"; shift 2 ;;
    --prod-env) prod_env="$2"; shift 2 ;;
    --release) release="$2"; shift 2 ;;
    --work) work="$2"; shift 2 ;;
    --keep) keep=1; shift ;;
    --show-values) show="--show-values"; shift ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done
native() { (cd "$1" && (pwd -W 2>/dev/null || pwd)); }
say() { printf '\n== %s\n' "$*"; }
# grep -c reads all input: "docker logs | grep -q" can fail under pipefail (SIGPIPE) even when it matches.
logs_have() { docker logs "$1" 2>&1 | grep -c "$2" >/dev/null; }
running() { docker ps -q -f name="$1" | grep -c . >/dev/null; }
# MYSQL_PWD instead of -p: no password warning, real errors stay visible.
sql() { docker exec -i rfab-db sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot --default-character-set=utf8mb4 '"$*"; }
export MSYS_NO_PATHCONV=1
mkdir -p "$work"; work="$(cd "$work" && pwd)"; work_native="$(native "$work")"

if [ "$cleanup_only" = 1 ]; then
  docker rm -f rfab-prodcopy-new rfab-prodcopy-legacy >/dev/null 2>&1 || true
  echo "DROP DATABASE IF EXISTS rfab_prodcopy;" | sql ""
  rm -f "$work/new.env" "$work/legacy.env" "$work/bodies.json"
  echo "Removed the rehearsal containers, env files and the rfab_prodcopy database. Reports remain in $work."
  exit 0
fi

for v in dump storage prod_env release; do
  [ -n "${!v}" ] || { echo "missing --${v/_/-}" >&2; exit 2; }
done
[ -f "$dump" ] && [ -d "$storage" ] && [ -f "$prod_env" ] && [ -f "$release" ] || { echo "a given path does not exist" >&2; exit 2; }
[ -d "$storage/uploads" ] || echo "WARNING: $storage/uploads not found: --storage should be the server's storage/app folder"
db_user="$(grep -E '^DB_USERNAME=' "$backend/.env" | cut -d= -f2-)"
db_pass="$(grep -E '^DB_PASSWORD=' "$backend/.env" | cut -d= -f2-)"
db_port="$(grep -E '^DB_PORT=' "$backend/.env" | cut -d= -f2-)"
app_key="$(grep -E '^APP_KEY=' "$prod_env" | head -1 | cut -d= -f2- | tr -d '"'"'"' \r')"
case "$app_key" in base64:*) ;; *) echo "APP_KEY in $prod_env does not look like base64:..." >&2; exit 2 ;; esac
release_name="$(basename "$release" .tar.gz)"

cleanup() {
  if [ "$keep" = 0 ]; then
    docker rm -f rfab-prodcopy-new rfab-prodcopy-legacy >/dev/null 2>&1 || true
    echo "DROP DATABASE IF EXISTS rfab_prodcopy;" | sql "" >/dev/null 2>&1 || true
    rm -f "$work/new.env" "$work/legacy.env" "$work/bodies.json"
  fi
}
trap cleanup EXIT

say "Loading the dump into rfab_prodcopy"
start=$(date +%s)
printf "DROP DATABASE IF EXISTS rfab_prodcopy; CREATE DATABASE rfab_prodcopy CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; GRANT ALL ON rfab_prodcopy.* TO '%s'@'%%';" "$db_user" | sql ""
# Dumps may name the production database or carry GTID settings; load everything into rfab_prodcopy instead.
case "$dump" in *.gz) gzip -dc "$dump" ;; *) cat "$dump" ;; esac \
  | sed -E '/^(CREATE DATABASE|USE )/d; /GTID_PURGED/d; /SQL_LOG_BIN/d' \
  | sql rfab_prodcopy
echo "loaded in $(( $(date +%s) - start ))s"
echo "SELECT (SELECT COUNT(*) FROM users) users, (SELECT COUNT(*) FROM posts) posts, (SELECT COUNT(*) FROM comments) comments,
  (SELECT COUNT(*) FROM events) events, (SELECT COUNT(*) FROM files) files, (SELECT COUNT(*) FROM personal_access_tokens) tokens,
  (SELECT COUNT(*) FROM jobs) jobs_pending, (SELECT COUNT(*) FROM failed_jobs) failed_jobs, (SELECT COUNT(*) FROM migrations) migrations;" | sql rfab_prodcopy

say "Environment files (APP_KEY from the production .env; mail to the log; no rate limiting for the crawl)"
umask 077
for side in new legacy; do
  port=$([ "$side" = new ] && echo 8012 || echo 8013)
  cat > "$work/$side.env" <<EOF
APP_NAME=Rollespilsfabrikken
APP_ENV=production
APP_DEBUG=false
APP_KEY=$app_key
APP_URL=http://localhost:$port
DB_CONNECTION=mysql
DB_HOST=rfab-db
DB_PORT=3306
DB_DATABASE=rfab_prodcopy
DB_USERNAME=$db_user
DB_PASSWORD=$db_pass
CACHE_DRIVER=array
CACHE_STORE=array
SESSION_DRIVER=file
QUEUE_CONNECTION=sync
SCOUT_DRIVER=tntsearch
SCOUT_QUEUE=false
MAIL_DRIVER=log
MAIL_MAILER=log
LOG_CHANNEL=single
LOG_DEPRECATIONS_CHANNEL=single
CORS_ALLOWED_ORIGINS=http://localhost:8080
EOF
done
umask 022

models="Post Comment Forum Calendar Event Permission Role"
import_cmds=""
for m in $models; do
  import_cmds="$import_cmds s=\$(date +%s); php artisan scout:import 'App\\Models\\$m' >/dev/null; echo \"REHEARSE: scout:import $m \$((\$(date +%s)-s))s\";"
done

say "Starting the new release on :8012 and the legacy app on :8013"
docker rm -f rfab-prodcopy-new rfab-prodcopy-legacy >/dev/null 2>&1 || true
docker run -d --name rfab-prodcopy-new --network rollespilsfabrikken_backend_default -p 8012:8012 \
  -v "$(native "$(dirname "$release")")":/releases:ro -v "$work_native/new.env":/env:ro \
  -v "$(native "$storage")":/srv/release/storage/app:ro \
  rfab-php84-base sh -c "
    set -e
    cd /srv && tar xzf /releases/$release_name.tar.gz --strip-components=1 -C /srv/release && cd /srv/release
    cp /env .env
    mkdir -p storage/framework/cache/data storage/framework/sessions storage/framework/views storage/logs
    echo 'REHEARSE: migrations pending before migrate:'; php artisan migrate:status | grep -i pending || echo '  (none)'
    s=\$(date +%s); php artisan migrate --force; echo \"REHEARSE: migrate \$((\$(date +%s)-s))s\"
    php artisan storage:link >/dev/null
    $import_cmds
    php artisan config:cache >/dev/null && php artisan route:cache >/dev/null && php artisan view:cache >/dev/null
    echo 'REHEARSE: READY'
    exec php artisan serve --host=0.0.0.0 --port=8012
  " >/dev/null
# The legacy app must not migrate; it only reads (the new migration is additive, which it tolerates).
until logs_have rfab-prodcopy-new "REHEARSE: migrate"; do
  running rfab-prodcopy-new || { docker logs rfab-prodcopy-new 2>&1 | tail -30; exit 1; }
  sleep 2
done
docker run -d --name rfab-prodcopy-legacy --network rollespilsfabrikken_backend_default -p 8013:8013 \
  -v "$work_native/legacy.env":/var/www/html/.env:ro -v "$(native "$storage")":/var/www/html/storage/app:ro \
  rfab-legacy-backend sh -c "
    set -e
    $import_cmds
    echo 'REHEARSE: READY'
    exec php artisan serve --host=0.0.0.0 --port=8013
  " >/dev/null
for c in rfab-prodcopy-new rfab-prodcopy-legacy; do
  until logs_have "$c" "REHEARSE: READY"; do
    running "$c" || { echo "$c stopped:"; docker logs "$c" 2>&1 | tail -30; exit 1; }
    sleep 2
  done
  echo "-- $c"; docker logs "$c" 2>&1 | grep -E "REHEARSE|^\s+[0-9_]+.*(Pending|DONE|Ran)|INFO|rror" | sed 's/^/   /'
done
sleep 2

say "Crawl: legacy vs new on the same data"
[ -d "$backend/tools/api-snapshot/node_modules/mysql2" ] || (cd "$backend/tools/api-snapshot" && npm install --silent)
node "$(native "$backend")/tools/prod-copy/crawl.mjs" --legacy http://localhost:8013 --new http://localhost:8012 \
  --db "mysql://$db_user:$db_pass@127.0.0.1:$db_port/rfab_prodcopy" --storage "$(native "$storage")" --work "$work_native" $show \
  || echo "(crawl reported differences or failed, see above)"

say "Errors logged by the apps during the rehearsal"
for c in rfab-prodcopy-new:/srv/release rfab-prodcopy-legacy:/var/www/html; do
  name="${c%%:*}"; dir="${c#*:}"
  n="$(docker exec "$name" sh -c "cat $dir/storage/logs/*.log 2>/dev/null" | grep -c '\.ERROR' || true)"
  echo "  $name: $n error entries"
done

say "Markdown parity on every post and comment body"
echo "SELECT JSON_ARRAYAGG(body) FROM (SELECT body FROM posts UNION ALL SELECT body FROM comments) t;" | sql "-N --raw rfab_prodcopy" > "$work/bodies.json"
if [ -f "$frontend/tools/markdown-parity/run.sh" ]; then
  bash "$frontend/tools/markdown-parity/run.sh" "$work/markdown-parity" --bodies "$work_native/bodies.json" --only body --show 0 \
    || echo "(bodies that render differently are listed in $work/markdown-parity/diffs.json)"
else
  echo "frontend repo not found at $frontend; run its tools/markdown-parity/run.sh with --bodies $work/bodies.json"
fi

say "Done"
if [ "$keep" = 1 ]; then
  echo "Kept running: new release http://localhost:8012, legacy http://localhost:8013 (database rfab_prodcopy)."
  echo "Click-through: see tools/prod-copy/README.md. Clean up afterwards with: bash tools/prod-copy/rehearse.sh --cleanup-only"
else
  echo "Containers, env files (APP_KEY) and the database copy removed."
fi
echo "Reports in $work (they contain ids and URLs of real data: delete the folder when you are done)."
