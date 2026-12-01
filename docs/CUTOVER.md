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
PHP74=/opt/remi/php74/root/usr/bin/php   # PHP 7.4.33, what the old forum's cron uses (pinned 2026-12-01)
PHP84=/usr/bin/php84              # PHP 8.4.28 with all needed extensions (checked 2026-11-29)
# Always use these explicit binaries. Plain `php` (/usr/local/bin/php) follows the account default, which is 8.4
# since 2026-12-01, so it must not run the old forum's artisan; /usr/bin/php is the host's default and may change.
REL=rfab-release-<stamp>          # the release folder name
```

> **Web root and PHP.** The site's web root is its folder (the Laravel root), not `public/`. The release brings its own
> root `.htaccess`: files in `public/` are served from there, everything else goes to Laravel, nothing else is reachable.
> **PHP versions:** since 2026-12-01 the account default is 8.4 (`~/.phpversion`), and the old forum is pinned to 7.4 by
> `AddType application/x-httpd-php74 .php` in its root `.htaccess` (leave it there until the cutover). The release's
> `.htaccess` has `AddType application/x-httpd-php84 .php`. So **the folder swap is the PHP switch** both ways: the new
> folder runs 8.4, and a rollback brings back the old folder with its 7.4 line. No control-panel step.
> **Don't change the forum's PHP version in the control panel**: on staging it kept the rest of the folder's `.htaccess`
> but removed the `AddType` line and wrote none back. After the cutover that falls back to the default 8.4; before it,
> the old forum would end up on 8.4, where Laravel 7 does not run.

## A. Before the day

1. **S8 is done on the live site**: `APP_DEBUG=false`, `APP_ENV=production` in `$SITE/.env`.
2. **PHP 8.4 on the command line** is `/usr/bin/php84` with all needed extensions (checked 2026-11-29).
   The old forum still answers on 7.4: its root `.htaccess` starts with `AddType application/x-httpd-php74 .php`.
3. **Rehearsal passed** (`tools/prod-copy/README.md`): 0 unexpected differences, 0 attachments failing only in the
   new version, Markdown differences on real posts reviewed.
4. **Staging passed** (`docs/STAGING.md`), including the queue, a mail in the log and a manual click-through of CLAUDE.md §7.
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
   # Through files: Simply.com's CageFS has no /dev/fd, so diff <(...) <(...) fails there.
   (cd $SITE && ls -A) > ~/ls-old.txt; (cd $PARENT/$REL && ls -A) > ~/ls-new.txt
   diff ~/ls-old.txt ~/ls-new.txt
   (cd $SITE/public && find . -path ./storage -prune -o -print | sort) > ~/pub-old.txt; (cd $PARENT/$REL/public && find . | sort) > ~/pub-new.txt
   diff ~/pub-old.txt ~/pub-new.txt
   rm ~/ls-old.txt ~/ls-new.txt ~/pub-old.txt ~/pub-new.txt
   ```
   Expected only in the old folder, **do not copy**: `storage`, `server.php` (Laravel 7's router, replaced by the new
   root `.htaccess`), the root `index.html` (Simply.com's placeholder page), `.git`, `.idea`, `tests`, `phpunit.xml`,
   `.styleci.yml`, `.editorconfig`, `perms.sh`, `package.json`, `webpack.mix.js`, the old frontend build
   (`public/js`, `public/css`), `public/storage` (recreated by `storage:link`). The root `.htaccess` exists in both:
   **keep the release's**. Copy anything else you recognise as needed (e.g. a site-verification file).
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

# 4. Move the data into the new release and close it too (PHP 8.4), so it is closed the moment it goes live.
mv $SITE/storage $PARENT/$REL/storage
rm -f $PARENT/$REL/storage/framework/down                        # the old version's maintenance flag
mv $PARENT/$REL/storage/logs/queue.log $PARENT/$REL/storage/logs/queue-laravel7.log   # cron starts a fresh one
                                                                 # (the old one is ~370 MB, one line a minute since 2020)
mkdir -p $PARENT/$REL/storage/legacy-index
mv $PARENT/$REL/storage/*.index $PARENT/$REL/storage/legacy-index/  # old search indexes, kept for a rollback
cd $PARENT/$REL && $PHP84 artisan down --secret="<long random string>"

# 5. Swap the folders. This also switches PHP: the old folder takes its 7.4 line with it; the new one runs 8.4.
cd $PARENT && mv forum.rollespilsfabrikken.dk forum.rollespilsfabrikken.dk.old && mv $REL forum.rollespilsfabrikken.dk

# 6. Check: the site answers 503 with Laravel 13's maintenance page (it only works on PHP 8, so this proves 8.4 is on).
#    Do not touch the PHP setting in the control panel.
curl -s -o /dev/null -w "%{http_code}\n" https://forum.rollespilsfabrikken.dk/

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

# 9. Cron: the forum's job to the PHP 8.4 binary. Always through a file (on this server a "crontab -l | ... | crontab -"
#    pipeline dropped the existing lines). Only the forum's line may change:
crontab -l > ~/crontab.before-cutover
sed 's#forum.rollespilsfabrikken.dk \&\& /opt/remi/php74/root/usr/bin/php artisan#forum.rollespilsfabrikken.dk \&\& /usr/bin/php84 artisan#' ~/crontab.before-cutover > ~/crontab.new
diff ~/crontab.before-cutover ~/crontab.new   # exactly one line differs: /opt/remi/php74/root/usr/bin/php -> /usr/bin/php84
crontab ~/crontab.new && crontab -l

# 10. Open.
$PHP84 artisan up
```

## C. After opening

- From your computer: `bash tools/release/check-site.sh https://forum.rollespilsfabrikken.dk` (all checks pass).
- Write and delete a test post: its search-index job is queued and processed within a minute or two
  (`tail -n 20 storage/logs/queue.log`; cron runs `queue:work`). Mail: use "Glemt password" for your own account and
  check the mail arrives. Check `storage/logs/laravel.log` during the first hour.
- Ask a few members to log in (their existing logins stay valid; no one has to log in again).
- Leave the forum's PHP setting in the control panel alone, whatever it shows (see the note at the top).
- After a few weeks without problems: delete `forum.rollespilsfabrikken.dk.old`, `storage/legacy-index/`,
  `storage/logs/queue-laravel7.log` and the backups on the server (keep your downloaded copies). Merge the upgrade branches into `master` in both repos so
  GitHub matches what runs.

## D. Rollback

If something is wrong and cannot be fixed quickly:

```bash
cd $SITE && $PHP84 artisan down
$PHP84 artisan queue:work --stop-when-empty --force   # jobs written by the new version cannot run on the old one
OLD=$PARENT/forum.rollespilsfabrikken.dk.old
# Prepare the old folder completely before it goes live again. From the next line until the swap, visitors get an
# error page (the live folder has no storage/), so run these lines straight after each other.
mv $SITE/storage $OLD/storage
rm -f $OLD/storage/framework/maintenance.php $OLD/storage/framework/down $OLD/storage/*.index
mv $OLD/storage/legacy-index/*.index $OLD/storage/
(cd $OLD && $PHP74 artisan down)    # the old version's maintenance page
cd $PARENT && mv forum.rollespilsfabrikken.dk $REL.failed && mv forum.rollespilsfabrikken.dk.old forum.rollespilsfabrikken.dk
# The old folder's .htaccess still has its 7.4 line (AddType application/x-httpd-php74 .php), so it runs on 7.4 again.
crontab ~/crontab.before-cutover && crontab -l   # cron back to the 7.4 binary (the list saved in B.9)
cd $SITE && $PHP74 artisan cache:clear && $PHP74 artisan view:clear && $PHP74 artisan up
```
The added database column stays (the old version ignores it); posts and comments written in the meantime are kept.
Restore `~/cutover-backup/db.sql.gz` only if data was damaged (that loses everything written since step 3).

**In-place variant** (if the folder cannot be renamed): in step 5, instead of swapping, move the old application
files into a sibling folder and copy the release's files into `$SITE` (`cp -a $PARENT/$REL/. $SITE/`), keeping
`$SITE/storage` and `$SITE/.env` (the new `.env` from A.5 replaces the old one). Rollback is then the reverse with the
old files.

## E. Staging

Rehearse sections B.7, C and the release swap on test.rollespilsfabrikken.dk first: see `docs/STAGING.md`.
