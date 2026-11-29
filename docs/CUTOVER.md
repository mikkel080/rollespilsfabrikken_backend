# Upgrade cutover runbook (PHP 7.4 / Laravel 7 / Vue 2 → PHP 8.4 / Laravel 13 / Vue 3)

For forum.rollespilsfabrikken.dk on Simply.com. Expected downtime: 30–45 minutes. Plan an evening with low traffic and
announce it to the members beforehand.

The release replaces the whole application folder; the server's `storage/` (uploads, avatars, search indexes, logs)
and `.env` are moved into it. The only database change is one additive column (`personal_access_tokens.expires_at`),
which the old version tolerates, so a rollback does not need a database restore.

Names used below (adjust if the server differs):

```bash
PARENT=/var/www/rollespilsfabrikken.dk
SITE=$PARENT/forum.rollespilsfabrikken.dk
PHP74=/usr/local/bin/php          # what cron uses today (prod-facts: PHP 7.4.33)
PHP84=<path of the PHP 8.4 CLI>   # find it in A.2
REL=rfab-release-<stamp>          # the release folder name
```

## A. Before the day

1. **S8 is done on the live site**: `APP_DEBUG=false`, `APP_ENV=production` in `$SITE/.env`.
2. **PHP 8.4 on the command line.** `ls -l /usr/local/bin/php*`, then `<candidate> -v` for each. Note the 8.4 path as
   `PHP84`. Check its extensions: `$PHP84 -m` must list `pdo_mysql`, `mbstring`, `openssl`, `fileinfo`, `gd`, `imagick`
   (or set `IMAGE_DRIVER=gd` in `.env`), `intl`, `bcmath`, `sodium`, `tokenizer`, `xml`, `ctype`, `zip`.
3. **Rehearsal passed** (`tools/prod-copy/README.md`): 0 unexpected differences, 0 attachments failing only in the
   new version, Markdown differences on real posts reviewed.
4. **Staging passed** (section E), including mail through the queue and a manual click-through of CLAUDE.md §7.
5. **Release built and smoke-tested** (`tools/release/README.md`), production build (no `--api-base-url`). Upload the
   `.tar.gz` to your home folder on the server (SFTP) and unpack it next to the site, while the site is still live:

   ```bash
   cd $PARENT
   tar xzf ~/$REL.tar.gz
   (cd $REL && sha256sum -c --quiet SHA256SUMS) && echo "release files OK"
   cp $SITE/.env $REL/.env
   ```
   Edit `$REL/.env`: `APP_ENV=production`, `APP_DEBUG=false`, keep `APP_KEY`, the DB and mail settings exactly as they
   are (the Laravel 7 names such as `MAIL_DRIVER` still work), add `LOG_DEPRECATIONS_CHANNEL=single`.
   Keep `CACHE_DRIVER=database`, `QUEUE_CONNECTION=database`, `SCOUT_QUEUE=true`, `SCOUT_DRIVER=tntsearch`.
6. **Look for server-only files** the release would not carry over:

   ```bash
   diff <(cd $SITE && ls -A) <(cd $PARENT/$REL && ls -A)
   diff <(cd $SITE/public && find . -path ./storage -prune -o -print | sort) <(cd $PARENT/$REL/public && find . | sort)
   ```
   Expected only in the old folder: `storage`, the old frontend build (`public/js`, `public/css`), the old
   `package.json`/`webpack.mix.js`/`resources/js` leftovers, `public/storage`. Copy anything else you recognise
   as needed (e.g. a root `.htaccess`, a site-verification file) into the release.
7. **Check you can rename the site folder** (`mv` inside `$PARENT`). If Simply.com does not allow it, use the
   in-place variant in section D.

## B. Cutover

```bash
# 1. Close the old site (PHP 7.4). Visitors get the maintenance page.
cd $SITE && $PHP74 artisan down

# 2. Empty the queue. The scheduler does not run while the site is down, so run the worker by hand.
#    --force: without it the worker skips jobs in maintenance mode and never stops.
#    Queued jobs are not portable between Laravel 7 and 13: this must finish before the switch.
$PHP74 artisan queue:work --stop-when-empty --tries=3 --force
mysql -h <DB_HOST> -u <DB_USERNAME> -p <DB_DATABASE> -e "SELECT COUNT(*) AS jobs FROM jobs; SELECT COUNT(*) AS failed FROM failed_jobs;"
#    jobs must be 0.

# 3. Backups (outside the web root; download them afterwards and keep them for a few weeks).
mkdir -p ~/cutover-backup
mysqldump --single-transaction --no-tablespaces -h <DB_HOST> -u <DB_USERNAME> -p <DB_DATABASE> | gzip > ~/cutover-backup/db.sql.gz
tar czf ~/cutover-backup/storage.tar.gz -C $SITE storage
cp $SITE/.env ~/cutover-backup/env

# 4. Move the data into the new release and close it too (PHP 8.4), so it stays closed after the switch.
mv $SITE/storage $PARENT/$REL/storage
rm -f $PARENT/$REL/storage/framework/down                        # the old version's maintenance flag
mkdir -p $PARENT/$REL/storage/legacy-index
mv $PARENT/$REL/storage/*.index $PARENT/$REL/storage/legacy-index/  # old search indexes, kept for a rollback
cd $PARENT/$REL && $PHP84 artisan down --secret="<long random string>"

# 5. Swap the folders.
cd $PARENT && mv forum.rollespilsfabrikken.dk forum.rollespilsfabrikken.dk.old && mv $REL forum.rollespilsfabrikken.dk

# 6. Straight away, in the Simply.com control panel: switch forum.rollespilsfabrikken.dk to PHP 8.4.
#    Between 5 and 6 visitors get an error page instead of the maintenance page (the new version, including its
#    maintenance page, needs PHP 8), so do these two right after each other.

# 7. Upgrade steps (PHP 8.4).
cd $SITE
$PHP84 artisan migrate:status      # exactly one Pending: 2026_11_29_000000_add_expires_at_to_personal_access_tokens_table
$PHP84 artisan migrate --force
$PHP84 artisan storage:link
$PHP84 artisan cache:clear         # the database cache holds Laravel 7 values
$PHP84 artisan view:clear
for m in Post Comment Forum Calendar Event Permission Role; do
  SCOUT_QUEUE=false $PHP84 artisan scout:import "App\\Models\\$m"   # rebuild the search indexes now, not via the queue
done
# Only now, after the swap: the cached config contains absolute paths.
$PHP84 artisan config:cache && $PHP84 artisan route:cache && $PHP84 artisan view:cache

# 8. Test while the site is still closed: open https://forum.rollespilsfabrikken.dk/<secret> once (sets a bypass
#    cookie), then: log in, open a forum and a post, download an attachment, open the calendar month and an event,
#    open the admin pages, check the footer shows the new version. Check the log:
tail -n 50 storage/logs/laravel.log

# 9. Cron: change the job to the PHP 8.4 binary (Simply.com control panel or crontab -e):
#    * * * * * cd /var/www/rollespilsfabrikken.dk/forum.rollespilsfabrikken.dk && <PHP84> artisan schedule:run >> storage/logs/queue.log 2>&1

# 10. Open.
$PHP84 artisan up
```

## C. After opening

- Write a comment on a test post: the notification is queued and the `jobs` table is empty again within a minute or
  two (cron runs `queue:work`). Check `storage/logs/laravel.log` and `storage/logs/queue.log` during the first hour.
- Ask a few members to log in (their existing logins stay valid; no one has to log in again).
- After a few weeks without problems: delete `forum.rollespilsfabrikken.dk.old`, `storage/legacy-index/` and the
  backups on the server (keep your downloaded copies). Merge the upgrade branches into `master` in both repos so
  GitHub matches what runs.

## D. Rollback

If something is wrong and cannot be fixed quickly:

```bash
cd $SITE && $PHP84 artisan down
$PHP84 artisan queue:work --stop-when-empty --force   # jobs written by the new version cannot run on the old one
cd $PARENT
mv forum.rollespilsfabrikken.dk $REL.failed && mv forum.rollespilsfabrikken.dk.old forum.rollespilsfabrikken.dk
mv $REL.failed/storage forum.rollespilsfabrikken.dk/storage
cd $SITE
rm -f storage/framework/maintenance.php storage/*.index
mv storage/legacy-index/*.index storage/
$PHP74 artisan down                # the old version's maintenance flag (replaces the new one's)
# Straight away: control panel back to PHP 7.4 (until then visitors may see an error page).
# Cron: back to /usr/local/bin/php.
$PHP74 artisan cache:clear && $PHP74 artisan view:clear && $PHP74 artisan up
```
The added database column stays (the old version ignores it); posts and comments written in the meantime are kept.
Restore `~/cutover-backup/db.sql.gz` only if data was damaged (that loses everything written since step 3).

**In-place variant** (if the folder cannot be renamed): in step 5, instead of swapping, move the old application
files into a sibling folder and copy the release's files into `$SITE` (`cp -a $PARENT/$REL/. $SITE/`), keeping
`$SITE/storage` and `$SITE/.env` (the new `.env` from A.5 replaces the old one). Rollback is then the reverse with the
old files.

## E. Staging (rehearse the above on Simply.com first)

1. In the control panel: create a subdomain, e.g. `forum-test.rollespilsfabrikken.dk`, on **PHP 8.4**, with its
   document root at `<folder>/public`, and a new, empty database with its own user.
2. Build a staging release: `bash tools/release/build-release.sh --api-base-url https://forum-test.rollespilsfabrikken.dk`.
   Upload and unpack it into the subdomain folder (`tar xzf ... --strip-components=1 -C <folder>`), check `SHA256SUMS`.
3. Data: load a fresh production dump into the staging database; copy production's `storage/app` into
   `<folder>/storage/app` and create `storage/framework/{cache/data,sessions,views}` and `storage/logs`.
4. `.env`: a copy of production's, with `APP_URL` and `CORS_ALLOWED_ORIGINS` set to the staging URL, the staging DB
   settings, the **same `APP_KEY`**, and **`MAIL_DRIVER=log` and `MAIL_MAILER=log`** so no member gets mail from staging.
5. Run B.7 (migrate, storage:link, cache, indexes, caches) with the 8.4 CLI. Upload `tools/prod-facts/prod-facts.php`,
   run it with the 8.4 CLI (it checks the extensions and that `APP_KEY` decrypts an attachment), delete it again.
6. Add a cron job for the staging folder with the 8.4 CLI, write a comment, and check the notification mail appears in
   `storage/logs/laravel.log` (that proves the queue and mail templates on the server).
7. Click through CLAUDE.md §7 as a member, a moderator and an admin (log in with your own account; the passwords are
   copies of production's).
8. Afterwards delete the staging site, its database, folder and cron job: it is a full copy of the members' data.
