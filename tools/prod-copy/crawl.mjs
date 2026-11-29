/*
 * Read-only API crawl of two backends running on the SAME database (a local copy of production):
 * the legacy app (reference) and the new release. Every response is compared; the report names
 * endpoints and JSON paths, not values (the data is members' personal data), unless --show-values.
 *
 *   node crawl.mjs --legacy http://localhost:8013 --new http://localhost:8012 \
 *     --db mysql://user:pass@127.0.0.1:3306/rfab_prodcopy --storage <copy of storage/app> --work <dir>
 *
 * Creates crawl tokens in the copy (one superuser + one user per distinct role set) and deletes them again.
 * Never calls endpoints that change data (logout, activation, password-reset lookups, any non-GET).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(path.join(here, '../api-snapshot/package.json'));
const mysql = req('mysql2/promise');

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i === -1 ? def : args[i + 1]; };
const flag = (name) => args.includes(name);
const LEGACY = opt('--legacy', 'http://localhost:8013');
const NEW = opt('--new', 'http://localhost:8012');
const DB = opt('--db');
const STORAGE = opt('--storage');
const WORK = opt('--work', '.');
const SHOW = flag('--show-values');
const MAX_ACTORS = Number(opt('--max-actors', '8'));
const MONTHS_AHEAD = Number(opt('--months-ahead', '24'));

// Decision 7 (CLAUDE.md §9): these were numeric strings on PHP 7.4 and are numbers now (approved).
const NUMBER_FIELDS = new Set(['level', 'locked', 'priority', 'size', 'per_page']);
// Changes on every request with a token; not data.
const IGNORED_FIELDS = new Set(['last_used_at']);

const db = await mysql.createConnection(DB);
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}.000Z`;

// ---------------------------------------------------------------- actors and tokens
const actors = [];
const tokenIds = [];
async function addActor(label, userId) {
  const plain = crypto.randomBytes(30).toString('hex');
  const [res] = await db.query(
    'INSERT INTO personal_access_tokens (tokenable_type, tokenable_id, name, token, abilities, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NOW(), NOW())',
    ['App\\Models\\User', userId, 'prodcopy-crawl', crypto.createHash('sha256').update(plain).digest('hex'), '["*"]'],
  );
  tokenIds.push(res.insertId);
  actors.push({ label, userId, token: `${res.insertId}|${plain}` });
}

async function cleanup() {
  if (tokenIds.length) await db.query('DELETE FROM personal_access_tokens WHERE id IN (?)', [tokenIds]);
  await db.end();
}
process.on('SIGINT', async () => { await cleanup(); process.exit(130); });

const [[admin]] = await db.query('SELECT id FROM users WHERE super_user = 1 AND active = 1 AND deleted_at IS NULL ORDER BY id LIMIT 1');
if (!admin) throw new Error('no active superuser in the copy');
await addActor('superuser', admin.id);
const [roleSets] = await db.query(`
  SELECT rs, MIN(id) AS id, COUNT(*) AS n FROM (
    SELECT u.id, COALESCE(GROUP_CONCAT(ur.role_id ORDER BY ur.role_id), '') AS rs
    FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id
    WHERE u.super_user = 0 AND u.active = 1 AND u.deleted_at IS NULL GROUP BY u.id) t
  GROUP BY rs ORDER BY n DESC LIMIT ?`, [MAX_ACTORS]);
for (const [i, r] of roleSets.entries()) await addActor(`roleset${i + 1}(${r.n} users)`, r.id);

// ---------------------------------------------------------------- requests
function normalise(value, base) {
  if (Array.isArray(value)) return value.map((v) => normalise(v, base));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (IGNORED_FIELDS.has(k)) continue;
      out[k] = NUMBER_FIELDS.has(k) && typeof v === 'string' && /^-?\d+$/.test(v) ? Number(v) : normalise(v, base);
    }
    return out;
  }
  if (typeof value === 'string') return value.split(base).join('{base}');
  return value;
}

async function get(base, url, token) {
  const res = await fetch(base + url, { headers: { Accept: 'application/json', Authorization: `Bearer ${token}` } });
  const type = res.headers.get('content-type') || '';
  const buf = Buffer.from(await res.arrayBuffer());
  if (type.includes('application/json')) {
    let json;
    try { json = JSON.parse(buf.toString('utf8')); } catch { json = { unparsable: buf.toString('utf8').slice(0, 200) }; }
    return { status: res.status, json: normalise(json, base) };
  }
  return {
    status: res.status,
    binary: { sha256: crypto.createHash('sha256').update(buf).digest('hex'), bytes: buf.length, type, disposition: res.headers.get('content-disposition') },
  };
}

function diffPaths(a, b, p = '', out = []) {
  if (out.length > 20) return out;
  if (typeof a !== typeof b || Array.isArray(a) !== Array.isArray(b) || a === null || b === null) {
    if (a !== b) out.push(p || '/');
    return out;
  }
  if (typeof a !== 'object') { if (a !== b) out.push(p || '/'); return out; }
  if (Array.isArray(a) && a.length !== b.length) out.push(`${p}/length(${a.length}->${b.length})`);
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!(k in a)) out.push(`${p}/${k}(only new)`);
    else if (!(k in b)) out.push(`${p}/${k}(only legacy)`);
    else diffPaths(a[k], b[k], `${p}/${k}`, out);
  }
  return out;
}

// GET /api/auth/security-question picks a random question (inRandomOrder): compare the shape only.
const RANDOM_PATTERNS = new Set(['/api/auth/security-question']);
const shape = (v) => (Array.isArray(v) ? v.map(shape)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, shape(x)])) : typeof v);

const pattern = (url) => url.split('?')[0].replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '{id}').replace(/\/\d+(?=\/|$)/g, '/{n}');
const results = [];
let count = 0;
async function both(actor, url) {
  const [l, n] = await Promise.all([get(LEGACY, url, actor.token), get(NEW, url, actor.token)]);
  count += 1;
  if (count % 200 === 0) process.stdout.write(`  ${count} requests...\n`);
  const pat = pattern(url);
  const view = (x) => (RANDOM_PATTERNS.has(pat) && x.json ? shape(x.json) : (x.json ?? x.binary));
  const same = l.status === n.status && JSON.stringify(view(l)) === JSON.stringify(view(n));
  const r = { actor: actor.label, url, pattern: pat, legacyStatus: l.status, newStatus: n.status, same };
  if (!same) {
    r.paths = l.json && n.json ? diffPaths(l.json, n.json) : ['(binary or type differs)'];
    if (SHOW) { r.legacy = l.json ?? l.binary; r.new = n.json ?? n.binary; }
    // Approved fixes (CLAUDE.md §8/§9) that turn a legacy 500 into a working response:
    // B1: the comment page for non-superusers; B8: the user-role endpoints.
    if (l.status === 500 && n.status === 200 && /\/comment\/[^/]+$/.test(url.split('?')[0]) && actor.label !== 'superuser') r.approved = 'B1';
    if (l.status === 500 && n.status === 200 && pat === '/api/auth/user/{id}/role') r.approved = 'B8';
  }
  results.push(r);
  return l; // the legacy app is the reference for discovering further URLs
}

const data = (r) => r.json?.data ?? r.json;
async function pages(actor, url, key) {
  const items = [];
  for (let page = 1; page < 500; page += 1) {
    const r = await both(actor, `${url}${url.includes('?') ? '&' : '?'}items=100&page=${page}`);
    const d = data(r);
    if (r.status !== 200 || !d?.[key]) break;
    items.push(...d[key]);
    if (!d.links?.next_page) break;
  }
  return items;
}
const flatten = (comments) => comments.flatMap((c) => [c, ...flatten(c.child_comments ?? [])]);

// ---------------------------------------------------------------- crawl
const started = Date.now();
// Every month from the first event (or now) to the last event start (or now) plus MONTHS_AHEAD,
// so recurring series are followed into the future too.
const [[range]] = await db.query('SELECT MIN(repeat_start) AS lo, MAX(repeat_start) AS hi FROM event_metas');
const now = new Date();
const lo = new Date(Math.min(now.getTime(), range?.lo ? Number(range.lo) * 1000 : now.getTime()));
const hi = new Date(Math.max(now.getTime(), range?.hi ? Number(range.hi) * 1000 : now.getTime()));
const months = [];
for (let d = new Date(Date.UTC(lo.getUTCFullYear(), lo.getUTCMonth(), 1));
  d < new Date(Date.UTC(hi.getUTCFullYear(), hi.getUTCMonth() + MONTHS_AHEAD + 1, 1));
  d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) months.push(d);

const fileChecks = [];
for (const actor of actors) {
  const full = actor.label === 'superuser';
  console.log(`actor ${actor.label}: ${full ? 'full crawl' : 'what this role set can see'}`);
  for (const u of ['/api/user', '/api/securityQuestion', '/api/auth/security-question', '/api/resource']) await both(actor, u);
  if (full) for (const u of ['/api/user/index', '/api/user/token', '/api/auth/role', '/api/auth/permission']) await both(actor, u);
  await both(actor, '/api/post?items=10&page=1');
  await both(actor, '/api/post?items=3&page=1&sort=relevance');

  const forums = await pages(actor, '/api/forum', 'forums');
  const titles = [];
  for (const f of forums) {
    await both(actor, `/api/forum/${f.id}`);
    if (full) await both(actor, `/api/auth/forum/${f.id}/permission`);
    const posts = full ? await pages(actor, `/api/forum/${f.id}/post`, 'posts') : data(await both(actor, `/api/forum/${f.id}/post?items=10&page=1`))?.posts ?? [];
    for (const p of posts.slice(0, full ? Infinity : 5)) {
      titles.push(p.title ?? '');
      const post = await both(actor, `/api/forum/${f.id}/post/${p.id}`);
      for (const file of (post.json?.post?.files ?? [])) fileChecks.push(`/api/forum/${f.id}/post/${p.id}/file/${file.id}`);
      const comments = flatten(await pages(actor, `/api/forum/${f.id}/post/${p.id}/comment`, 'comments'));
      for (const c of comments.slice(0, full ? Infinity : 3)) {
        const cr = await both(actor, `/api/forum/${f.id}/post/${p.id}/comment/${c.id}`);
        for (const file of (cr.json?.comment?.files ?? c.files ?? [])) fileChecks.push(`/api/forum/${f.id}/post/${p.id}/comment/${c.id}/file/${file.id}`);
      }
    }
  }
  if (full) {
    // Search (TNT indexes rebuilt on both sides): the most common longer words in titles.
    const freq = {};
    for (const w of titles.join(' ').toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w.length >= 5) freq[w] = (freq[w] ?? 0) + 1;
    const terms = Object.entries(freq).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w);
    for (const t of terms) {
      await both(actor, `/api/post?items=10&page=1&search=${encodeURIComponent(t)}`);
      for (const f of forums) await both(actor, `/api/forum/${f.id}/post?items=10&page=1&search=${encodeURIComponent(t)}`);
    }
  }

  const calendars = await pages(actor, '/api/calendar', 'calendars');
  for (const c of calendars) {
    await both(actor, `/api/calendar/${c.id}`);
    if (full) await both(actor, `/api/auth/calendar/${c.id}/permission`);
  }
  const occurrences = new Map();
  const actorMonths = full ? months : months.filter((m) => Math.abs((m - now) / 2.6e9) <= 3);
  for (const m of actorMonths) {
    const next = new Date(Date.UTC(m.getUTCFullYear(), m.getUTCMonth() + 1, 1));
    const q = `start=${iso(m)}&end=${iso(next)}`;
    // /api/events answers { data: [events] }; the per-calendar list may use { data: { events } }.
    const listOf = (r) => { const d = data(r); return Array.isArray(d) ? d : (d?.events ?? []); };
    const remember = (calendarId, e) => {
      const list = occurrences.get(e.id) ?? [];
      list.push({ calendar: calendarId, start: e.start });
      occurrences.set(e.id, list);
    };
    for (const e of listOf(await both(actor, `/api/events?${q}`))) {
      const cal = e.parent?.id ?? e.calendar_id;
      if (cal) remember(cal, e);
    }
    for (const c of calendars) {
      for (const e of listOf(await both(actor, `/api/calendar/${c.id}/event?${q}`))) remember(c.id, e);
    }
  }
  for (const [id, list] of occurrences) {
    const picks = full ? [list[0], list[list.length - 1]] : [list[0]];
    for (const o of new Set(picks)) await both(actor, `/api/calendar/${o.calendar}/event/${id}?date=${encodeURIComponent(o.start)}`);
  }

  if (full) {
    const roles = data(await both(actor, '/api/auth/role'))?.roles ?? [];
    for (const r of roles) {
      await both(actor, `/api/auth/role/${r.id}`);
      for (const f of forums) await both(actor, `/api/auth/role/${r.id}/forum/${f.id}/permission`);
      for (const c of calendars) await both(actor, `/api/auth/role/${r.id}/calendar/${c.id}/permission`);
    }
    const users = (await both(actor, '/api/user/index')).json?.users ?? [];
    for (const u of users) await both(actor, `/api/auth/user/${u.id}/role`);
    // Avatars are files served by the web server, not the API: check that each one exists in the storage copy.
    const missing = [];
    for (const u of users) {
      const m = /\/storage\/(.+)$/.exec(u.avatar_url ?? '');
      if (m && STORAGE && !fs.existsSync(path.join(STORAGE, 'public', decodeURIComponent(m[1])))) missing.push(u.id);
    }
    results.avatars = { users: users.length, missing: missing.length };
    // Every attachment, downloaded and decrypted by both apps (APP_KEY + storage layout check).
    console.log(`  downloading ${fileChecks.length} attachments from both apps...`);
    for (const f of [...new Set(fileChecks)]) await both(actor, f);
  }
}

// ---------------------------------------------------------------- report
const fileResults = results.filter((r) => /\/file\/[^/]+$/.test(r.url));
const differing = results.filter((r) => !r.same);
const unexpected = differing.filter((r) => !r.approved);
const byPattern = {};
for (const r of results) {
  const k = `${r.pattern}`;
  byPattern[k] = byPattern[k] ?? { requests: 0, differing: 0, approved: 0, statuses: new Set() };
  byPattern[k].requests += 1;
  byPattern[k].statuses.add(`${r.legacyStatus}/${r.newStatus}`);
  if (!r.same) byPattern[k][r.approved ? 'approved' : 'differing'] += 1;
}
const report = {
  durationSeconds: Math.round((Date.now() - started) / 1000),
  actors: actors.map((a) => a.label),
  requests: results.length,
  identical: results.length - differing.length,
  approvedDifferences: differing.length - unexpected.length,
  unexpectedDifferences: unexpected.length,
  attachments: {
    checked: fileResults.length,
    okBoth: fileResults.filter((r) => r.legacyStatus === 200 && r.newStatus === 200 && r.same).length,
    failingBoth: fileResults.filter((r) => r.legacyStatus !== 200 && r.newStatus !== 200).length,
    failingOnlyNew: fileResults.filter((r) => r.legacyStatus === 200 && r.newStatus !== 200).length,
  },
  avatars: results.avatars,
  // Pre-existing failures: both apps answer 5xx (parity holds; listed so they are known).
  failingInBoth: Object.entries(results.filter((r) => r.legacyStatus >= 500 && r.newStatus >= 500)
    .reduce((acc, r) => {
      const k = `${r.pattern}${r.url.includes('?') ? `?${[...new URLSearchParams(r.url.split('?')[1]).keys()].join('&')}` : ''}`;
      acc[k] = (acc[k] ?? 0) + 1;
      return acc;
    }, {})).map(([k, n]) => `${k} x${n}`),
  months: `${iso(months[0]).slice(0, 7)}..${iso(months[months.length - 1]).slice(0, 7)}`,
};
fs.mkdirSync(WORK, { recursive: true });
fs.writeFileSync(path.join(WORK, 'crawl-report.json'), JSON.stringify({ report, byPattern: Object.fromEntries(Object.entries(byPattern).map(([k, v]) => [k, { ...v, statuses: [...v.statuses] }])), differing }, null, 2));

console.log('\n== Summary');
console.log(JSON.stringify(report, null, 2));
console.log('\n== Per endpoint (requests, unexpected differences, approved, legacy/new statuses)');
for (const [k, v] of Object.entries(byPattern).sort()) {
  console.log(`  ${k.padEnd(70)} ${String(v.requests).padStart(5)} ${String(v.differing).padStart(5)} ${String(v.approved).padStart(4)}  ${[...v.statuses].join(' ')}`);
}
if (unexpected.length) {
  console.log('\n== First unexpected differences (actor, endpoint, statuses, JSON paths)');
  for (const r of unexpected.slice(0, 25)) console.log(`  ${r.actor} ${r.pattern} ${r.legacyStatus}/${r.newStatus} ${(r.paths ?? []).slice(0, 6).join(' ')}`);
}
console.log(`\nFull report (contains URLs with ids; values only with --show-values): ${path.join(WORK, 'crawl-report.json')}`);
await cleanup();
