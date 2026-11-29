# Production-copy rehearsal (Phase 3.1)

Runs the old app and the new release side by side on a **local copy** of production and compares everything a user can
read. Nothing on the server is changed; the copy stays on your machine.

## 1. Get the copy (read-only on the server)

Over SSH, in your home folder (not inside the web root), using the DB values from the server's `.env`:

```bash
mysqldump --single-transaction --no-tablespaces -h <DB_HOST> -u <DB_USERNAME> -p <DB_DATABASE> | gzip > ~/prodcopy.sql.gz
tar czf ~/prodcopy-storage.tar.gz -C /var/www/rollespilsfabrikken.dk/forum.rollespilsfabrikken.dk/storage app
cp /var/www/rollespilsfabrikken.dk/forum.rollespilsfabrikken.dk/.env ~/prodcopy.env
```

(A phpMyAdmin SQL export works too.) Download the three files with SFTP, then **delete them from the server**.
Unpack the storage archive locally (`tar xzf prodcopy-storage.tar.gz` gives an `app/` folder).

This is personal data of all members, and the `.env` holds the encryption key and passwords: keep it outside the git
repos, never send it anywhere, and delete it when you are done.

## 2. Run the rehearsal

```bash
# backend repo; local stack running (docker compose up -d); a release built with tools/release/build-release.sh
bash tools/prod-copy/rehearse.sh --dump ~/prodcopy.sql.gz --storage ~/app --prod-env ~/prodcopy.env \
  --release ../releases/rfab-release-<stamp>.tar.gz
```

What it does: loads the dump into a separate local database `rfab_prodcopy`; starts the legacy app (`:8013`) and the
new release (`:8012`) with the production `APP_KEY`, the storage copy mounted **read-only**, and mail going to the log
only; the new release shows its pending migrations (expect exactly
`2026_11_29_000000_add_expires_at_to_personal_access_tokens_table`), migrates and rebuilds the search indexes (timed, for
planning the cutover); then `crawl.mjs` requests every read-only endpoint on both apps as a superuser and as one user
per distinct role combination, compares the answers, downloads every attachment through both apps, checks every avatar
file, and finally runs the Markdown comparison on every post and comment body (frontend `tools/markdown-parity`).
Takes a few minutes for production's size.

Without `--keep`, the containers, the generated env files (with the key) and the database copy are removed at the end.
Reports are written to `../prodcopy-work/` (outside the repos; contains ids and URLs: delete it afterwards).

## 3. Read the result

- `unexpectedDifferences` must be 0. Approved differences are counted separately: B1 (comment page for non-superusers)
  and B8 (user-role endpoints), which were 500 errors in the legacy app. Number-typed fields (decision 7) and the random
  security question are normalised before comparing.
- `attachments.failingOnlyNew` must be 0 (a failure there means the key or the storage layout is wrong).
  `failingBoth` lists files already broken on the live site.
- `failingInBoth` lists requests that fail in both apps (pre-existing bugs, e.g. B4 and B14; no UI uses them).
- Markdown: every `body:N` listed is a real post or comment that would render differently; see
  `tools/markdown-parity/README.md` in the frontend repo for the known kinds of difference.
- Add `--show-values` to put the differing values in the report (personal data: only for debugging).

## 4. Optional: click through the new version with real data

Run with `--keep`, then start the frontend against the copy (stop any dev server on 8080 first):

```bash
cd ../rollespilsfabrikken-forum-calendar-frontend
VITE_API_BASE_URL=http://localhost:8012 npm run dev        # http://localhost:8080
```

Log in with your own account and password (the copy has the production password hashes). The old app on the same
data is at `:8013` (API only). Clean up afterwards: `bash tools/prod-copy/rehearse.sh --cleanup-only`.
