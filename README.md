# Rollespilsfabrikken backend

Laravel 13 JSON API (PHP 8.4) for Rollespilsfabrikken's forum and calendar. The Vue 3 frontend lives in its own
repository (https://github.com/avborup/rollespilsfabrikken-forum-calendar-frontend) and is served from this app's
`public/` folder.

## Local development
`docker compose up -d --build` with a local, untracked `.env` (see `.env.example`): API on http://localhost:8000,
Percona Server 8.4 on port 3306. Testing and parity tooling: `tools/README.md`.

## Deployment
Build one release archive (backend + built frontend, with `welcome.blade.php` generated from the built
`index.html`) and smoke-test it locally:

```bash
bash tools/release/build-release.sh
bash tools/release/smoke-release.sh ../releases/rfab-release-<stamp>.tar.gz
```

Then follow `docs/CUTOVER.md` on the server (Simply.com, SSH): unpack next to the site, move `storage/` and `.env`
over, swap, migrate, rebuild the search indexes, cache. The server needs PHP 8.4 on the web and on the command line
(cron runs `artisan schedule:run` every minute, which also works through the mail queue).

Never run `php artisan key:generate` on the server: uploaded attachments are encrypted with the production `APP_KEY`.
