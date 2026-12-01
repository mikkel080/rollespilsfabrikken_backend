# Release bundle (Phase 3)

One archive that contains everything the server needs: the Laravel 13 backend with its production dependencies
(`composer install --no-dev`, optimised autoloader, built in the PHP 8.4 image) and the built Vue 3 frontend in
`public/`, with `resources/views/welcome.blade.php` generated from the built `index.html`. This replaces the old
manual steps (copy `dist/` by FTP, paste `index.html` into the Blade view).

```bash
# from the backend repo; both repos checked out on the branches to release, everything committed
bash tools/release/build-release.sh                       # production
bash tools/release/build-release.sh --api-base-url https://test.rollespilsfabrikken.dk   # staging build
bash tools/release/smoke-release.sh ../releases/rfab-release-<stamp>.tar.gz --apache   # check it locally, as on the server
bash tools/release/check-site.sh https://test.rollespilsfabrikken.dk                   # check a deployed site from outside
```

- Run the scripts in **Git Bash**. In PowerShell, `bash` starts WSL, where Docker is usually not reachable; use
  `& "C:\Program Files\Git\bin\bash.exe" tools/release/build-release.sh ...` instead (the scripts stop with this hint).
- Built from the committed `HEAD` of both repos (uncommitted changes are refused, or ignored with `--allow-dirty`).
- Output: `../releases/rfab-release-<stamp>.tar.gz` (one top folder `rfab-release-<stamp>/`) and
  `rfab-release-<stamp>.manifest.txt` (commits, versions, archive checksum). `SHA256SUMS` inside the folder lets the
  server verify the unpacked files: `sha256sum -c --quiet SHA256SUMS`.
- **Not included on purpose:** `.env`, `storage/` (uploads, avatars and search indexes stay on the server and are
  moved into the new release, see `docs/CUTOVER.md`), tests, tools, Docker files, `perms.sh`.
- `smoke-release.sh` unpacks the archive in a Linux PHP 8.4 container against the local test stack: checksums, no dev
  packages, no pending migrations, `config/route/view:cache`, then `/` (Blade) must be byte-identical to `index.html`,
  assets load, login and API calls work, nothing logged as an error. With `--apache` it serves the release the way
  Simply.com does (web root = the release folder, so the root `.htaccess` is used) and also checks that nothing outside
  `public/` is reachable (`.env`, logs, `vendor/`), avatars come through the `storage` link, and no URL contains `/public`.
  Pass `--api-base-url` for a staging build.
- `check-site.sh` checks a deployed site from outside, read-only, without logging in: the page and its assets, the API's
  401 answer, no `/public` redirect, no debug endpoint, none of the private files reachable.
- The root `.htaccess` replaces Laravel 7's root `.htaccess` + `server.php`: on Simply.com the web root is the folder
  itself, so it serves files from `public/` and sends everything else to `public/index.php`.
- Takes about 4 minutes (Composer and npm caches make later builds faster). Needs git, docker, tar, sha256sum.
