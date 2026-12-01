# Staging on test.rollespilsfabrikken.dk

A full test of the new version on the real server, with a copy of the production data, before the cutover
(`docs/CUTOVER.md`). The live forum is not touched: staging has its own folder, database and PHP 8.4 setting, and it
sends **no mail** (mail goes to its log file).

Staging holds a copy of all members' data: keep it only as long as you test, then delete it (step 12).

## Before you start

- On your computer: a staging release built for this address and smoke-tested (run these in **Git Bash**; in PowerShell,
  `bash` starts WSL instead, so use `& "C:\Program Files\Git\bin\bash.exe" tools/release/...`):

  ```bash
  bash tools/release/build-release.sh --api-base-url https://test.rollespilsfabrikken.dk
  bash tools/release/smoke-release.sh ../releases/<release>.tar.gz --apache --api-base-url https://test.rollespilsfabrikken.dk
  ```
- In every new SSH session, set these first (adjust `STG` if step 1 shows another folder):

  ```bash
  STG=/var/www/rollespilsfabrikken.dk/test
  SITE=/var/www/rollespilsfabrikken.dk/forum.rollespilsfabrikken.dk
  PHP84=/usr/bin/php84
  REL=<release folder name, e.g. rfab-release-20261201-141935>
  ```

## 1. Check the subdomain (SSH)

```bash
ls -la /var/www/rollespilsfabrikken.dk | grep -i test   # the subdomain's folder
ls -la "$STG"                                           # expected: Simply.com's index.html and the panel's .htaccess
F="rfab-check-$RANDOM$RANDOM.php"
echo '<?php echo "DOCUMENT_ROOT=", $_SERVER["DOCUMENT_ROOT"], "\nWEB_PHP=", PHP_VERSION, "\n";' > "$STG/$F"
curl -s "https://test.rollespilsfabrikken.dk/$F"; rm -f "$STG/$F"
```
Expected: `DOCUMENT_ROOT` is the folder in `$STG`, and `WEB_PHP=8.4.…`. Stop and ask if not.

## 2. HTTPS certificate (control panel)

In the Simply.com control panel, enable SSL (Let's Encrypt) for test.rollespilsfabrikken.dk. When it is active, this shows
`HTTP/... 200` without a certificate error:

```bash
curl -sI https://test.rollespilsfabrikken.dk/ | head -1
```

## 3. Staging database (control panel)

Create a new, empty database with its own user. Note the host, database name, user and password.

## 4. Upload the release (your computer)

With SFTP (e.g. FileZilla) or from PowerShell, copy the `.tar.gz` from `releases/` to your home folder on the server:

```powershell
scp "<path to releases>\<release>.tar.gz" <ssh-user>@<ssh-host>:~/
```

## 5. Unpack and put it in the subdomain's folder (SSH)

```bash
cd /var/www/rollespilsfabrikken.dk
tar xzf ~/$REL.tar.gz
(cd $REL && sha256sum -c --quiet SHA256SUMS) && echo "release files OK"
rm -rf "${STG:?}" && mv "$REL" "$STG"       # the folder only held Simply.com's placeholder page (step 1)
grep "^AddType" "$STG/.htaccess"           # the release's own PHP 8.4 line (the panel's line went with the old folder)
```

## 6. Copy production's files and database (SSH; production is only read)

```bash
# Uploads, avatars (about 450 MB), plus the empty folders Laravel writes to.
mkdir -p "$STG/storage"
cp -a "$SITE/storage/app" "$STG/storage/app"
mkdir -p "$STG/storage/framework/cache/data" "$STG/storage/framework/sessions" "$STG/storage/framework/views" "$STG/storage/logs"
du -sh "$STG/storage/app"

# Database. envval reads a value from a .env file; it strips the Windows line ending (\r) and quotes that the
# production .env has, which otherwise end up in the host name ("Unknown MySQL server host 'mysql75.unoeuro.com '").
envval() { grep "^$2=" "$1" | tail -1 | cut -d= -f2- | tr -d '\r' | sed -E -e 's/^[[:space:]]+|[[:space:]]+$//g' -e 's/^"(.*)"$/\1/' -e "s/^'(.*)'\$/\1/"; }
PROD_HOST=$(envval "$SITE/.env" DB_HOST); PROD_DB=$(envval "$SITE/.env" DB_DATABASE); PROD_USER=$(envval "$SITE/.env" DB_USERNAME)
echo "prod: [$PROD_HOST] [$PROD_DB] [$PROD_USER]"        # no spaces inside the brackets
MYSQL_PWD="$(envval "$SITE/.env" DB_PASSWORD)" mysqldump --single-transaction --no-tablespaces -h "$PROD_HOST" -u "$PROD_USER" "$PROD_DB" > ~/stg-copy.sql
sed -i -e '/GTID_PURGED/d' -e '/SQL_LOG_BIN/d' ~/stg-copy.sql
ls -la ~/stg-copy.sql; grep -c "INSERT INTO" ~/stg-copy.sql   # several MB, about 20 (one per table with data); STOP if 0 bytes

# Load it into the staging database (from step 3). Refuses the production database.
STG_HOST=<staging host>; STG_DB=<staging database>; STG_USER=<staging user>
if [ "$STG_DB" = "$PROD_DB" ]; then echo "STOP: that is the production database"; else mysql -h "$STG_HOST" -u "$STG_USER" -p "$STG_DB" < ~/stg-copy.sql && echo "imported"; fi
mysql -h "$STG_HOST" -u "$STG_USER" -p "$STG_DB" -e "SELECT (SELECT COUNT(*) FROM users) users, (SELECT COUNT(*) FROM posts) posts, (SELECT COUNT(*) FROM events) events, (SELECT COUNT(*) FROM files) files;"
rm ~/stg-copy.sql
```
On Simply.com, staging and production use the same database user on the same server; only `DB_DATABASE` separates
them, so the checks above and in step 7 matter.

## 7. The staging `.env` (SSH)

```bash
cd "$STG"
cp "$SITE/.env" .env                                      # same APP_KEY: attachments must decrypt
set_env() { sed -i "/^$1=/d" .env && printf '%s=%s\n' "$1" "$2" >> .env; }
set_env APP_ENV production
set_env APP_DEBUG false
set_env APP_URL https://test.rollespilsfabrikken.dk
set_env CORS_ALLOWED_ORIGINS https://test.rollespilsfabrikken.dk
set_env MAIL_DRIVER log                                    # no mail to members from staging
set_env MAIL_MAILER log
set_env LOG_DEPRECATIONS_CHANNEL single
set_env DB_HOST "$STG_HOST"; set_env DB_DATABASE "$STG_DB"; set_env DB_USERNAME "$STG_USER"
# DB_PASSWORD: if the staging database uses the same user as production (usual on Simply.com), the copied password
# is already right. Otherwise: nano .env and change DB_PASSWORD (in double quotes if it has #, spaces or $).
```

**Safety check, must print three OKs before you continue** (it compares the values, ignoring line endings and quotes):

```bash
[ -n "$(envval .env DB_DATABASE)" ] && [ "$(envval .env DB_DATABASE)" != "$(envval "$SITE/.env" DB_DATABASE)" ] \
  && echo "OK: own database ($(envval .env DB_DATABASE))" || echo "STOP: .env points at the PRODUCTION database (or none)"
[ "$(envval .env MAIL_DRIVER)" = log ] && [ "$(envval .env MAIL_MAILER)" = log ] && echo "OK: mail goes to the log" || echo "STOP: mail is not set to log"
[ "$(grep -c '^DB_DATABASE=' .env)" = 1 ] && echo "OK: one DB_DATABASE line" || echo "STOP: DB_DATABASE appears more than once"
```

## 8. Upgrade steps (SSH, PHP 8.4; this is the rehearsal of the cutover's step B.7)

```bash
cd "$STG"
$PHP84 artisan migrate:status | grep -i pending   # expect only 2026_11_29_000000_add_expires_at_to_personal_access_tokens_table
$PHP84 artisan migrate --force
$PHP84 artisan storage:link
$PHP84 artisan cache:clear
$PHP84 artisan view:clear
for m in Post Comment Forum Calendar Event Permission Role; do
  SCOUT_QUEUE=false $PHP84 artisan scout:import "App\\Models\\$m"
done
$PHP84 artisan config:cache && $PHP84 artisan route:cache && $PHP84 artisan view:cache
printf 'User-agent: *\nDisallow: /\n' > public/robots.txt   # keep search engines away from the test site
```
If you change `.env` later, run `$PHP84 artisan config:cache` again.

## 9. Cron for staging (SSH)

Always change the crontab **through a file**: on this server `( crontab -l; echo … ) | crontab -` installed an empty list
plus the new line and dropped the forum's line (2026-12-01). Back up, write the new list to a file, check it, install it:

```bash
crontab -l > ~/crontab.before-staging
cp ~/crontab.before-staging ~/crontab.new
echo '* * * * * cd /var/www/rollespilsfabrikken.dk/test && /usr/bin/php84 artisan schedule:run >> storage/logs/queue.log 2>&1' >> ~/crontab.new
cat ~/crontab.new                 # the forum's line (unchanged) AND the test line
crontab ~/crontab.new && crontab -l
```
If anything goes wrong: `crontab ~/crontab.before-staging` restores the previous list.

## 10. Test

- From your computer: `bash tools/release/check-site.sh https://test.rollespilsfabrikken.dk` (all checks must pass).
- In the browser, https://test.rollespilsfabrikken.dk: log in with your own account (same password as on the live forum),
  then go through CLAUDE.md §7 as an admin, and if possible with a member and a moderator account:
  forum lists, a post with attachments (download one), write/edit/delete a post and a comment, pin, share links,
  the calendar (month view, create/edit/delete an event, also a recurring one), profile, the admin pages, the mobile view.
- Queue: after writing a post, its search-index job runs within a minute: `tail -n 20 "$STG/storage/logs/queue.log"`.
  Then `$PHP84 artisan queue:monitor database:default` shows `[0] OK` and `$PHP84 artisan queue:failed` shows
  `No failed jobs found.` (run both in `$STG`).
- Mail: on the login page use "Glemt password" for your own account; the mail appears in the log instead of being sent:
  `grep -n "Subject" "$STG/storage/logs/laravel.log" | tail -5`.
- Errors: `grep -c "\.ERROR" "$STG/storage/logs/laravel.log"` (look at any with `tail -n 100`).

Everything you do here only changes the staging copy.

## 11. Control-panel test (tells us whether the panel keeps other lines in `.htaccess`)

The release's root `.htaccess` holds the routing rules **and** the PHP 8.4 line. The control panel writes this file when
the PHP version changes; this test shows whether it keeps the rest. Do it after the tests above pass:

```bash
cp "$STG/.htaccess" ~/stg-htaccess-release      # backup of the release's file
# Control panel: set test.rollespilsfabrikken.dk to PHP 8.3, then back to 8.4. Then:
cat "$STG/.htaccess"                             # send me this output
cp ~/stg-htaccess-release "$STG/.htaccess" && rm ~/stg-htaccess-release   # restore the release's file
```
If the output is only the `AddType` line, the panel replaced the whole file: never use it for the forum's PHP version.

## 12. Remove staging when you are done

```bash
crontab -l > ~/crontab.before-removal
grep -v 'rollespilsfabrikken.dk/test ' ~/crontab.before-removal > ~/crontab.new
cat ~/crontab.new                 # must still contain the forum's line
crontab ~/crontab.new && crontab -l
rm -rf "${STG:?}"                 # the folder with the copy of all uploads
```
In the control panel, delete the staging database (and the subdomain, if you no longer need it).

## Updating staging with a newer release

This is also a rehearsal of the cutover swap. Upload and unpack the new release next to the folder, then:

```bash
cd /var/www/rollespilsfabrikken.dk
(cd $REL && sha256sum -c --quiet SHA256SUMS) && echo "release files OK"
mv "$STG/storage" "$REL/storage" && cp "$STG/.env" "$REL/.env"
mv "$STG" "$STG.old" && mv "$REL" "$STG"
cd "$STG" && $PHP84 artisan migrate --force && $PHP84 artisan storage:link && $PHP84 artisan view:clear
$PHP84 artisan config:cache && $PHP84 artisan route:cache && $PHP84 artisan view:cache
printf 'User-agent: *\nDisallow: /\n' > public/robots.txt
rm -rf "$STG.old"
```
