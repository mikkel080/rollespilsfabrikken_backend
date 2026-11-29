# Upgrade tooling (Phase 0)

Tools that prove the Laravel/PHP upgrade changes nothing for users. See the project plan in `../../CLAUDE.md`.

## `prod-facts/`: production fact-finder (read-only)
Upload `prod-facts/prod-facts.php` to the Laravel root on the server, run `php prod-facts.php > prod-facts.txt`,
delete the script again, and send back `prod-facts.txt` plus the output of `crontab -l`.
It reports PHP/DB versions, config (no secrets), storage layout, whether `APP_KEY` decrypts an attachment,
and how many posts/comments contain `$…$` math (decision 3). It only runs SELECTs.

## `api-snapshot/`: API golden master
Runs a fixed ~310-request scenario covering every route in `routes/api.php` and every permission level,
and stores each response normalised (uuids become stable names like `{post:md}`, timestamps and tokens become
placeholders). Two runs against the same backend are identical, so any difference between the legacy and the
upgraded backend is a real behaviour change.

Baseline from the legacy stack (PHP 7.4 / Laravel 7): `api-snapshot/baseline/legacy-php74-laravel7.json`,
route table: `api-snapshot/baseline/legacy-routes.json`.

```bash
# from the backend repo root, with the stack running (docker compose up -d)
bash tools/api-snapshot/reset.sh                       # fresh DB + clears TNT indexes (destroys local data!)
cd tools/api-snapshot && npm install
node snapshot.mjs --out out/new.json                   # --base http://localhost:8000 --db mysql://rfab:rfab-local@127.0.0.1:3306/rfab
node compare.mjs baseline/legacy-php74-laravel7.json out/new.json
```

The DB connection is used only to read activation/password-reset tokens (normally emailed), to set
deterministic colours on seeded rows, to work around the legacy user-role bug (see snapshot.mjs), and to age
one reset token. Step ids are the alignment key: append new steps, never rename existing ones.

## Running the legacy stack
`docker compose up -d --build` with a local `.env` (DB_HOST=db, DB_USERNAME≠root, SCOUT_DRIVER=tntsearch,
MAIL_DRIVER=log, QUEUE_CONNECTION=sync, APP_DEBUG=false). The legacy `Dockerfile` points apt at
archive.debian.org because Debian 11 left the main mirrors. To run the legacy code after Phase 1 has changed this
branch, use a worktree: `git worktree add ../backend-legacy master` and copy `.env` + this Dockerfile change.
