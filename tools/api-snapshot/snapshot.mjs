#!/usr/bin/env node
/**
 * API golden master (CLAUDE.md Phase 0.4).
 *
 * Runs a fixed scenario against a FRESHLY RESET backend (see README.md) and writes every
 * response, normalised, to --out. Run it against the old stack and the new stack, then
 * compare with compare.mjs. Step ids are stable; never rename or reorder existing steps
 * (append new ones), or old and new snapshots stop lining up.
 *
 * The DB connection is used only to read activation/reset tokens (normally sent by email)
 * and to age one password-reset row to test expiry.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import mysql from 'mysql2/promise';
import { Snapshot, $ } from './lib.mjs';

const { values: opt } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://localhost:8000' },
    db: { type: 'string', default: 'mysql://rfab:rfab-local@127.0.0.1:3306/rfab' },
    out: { type: 'string', default: 'out/snapshot.json' },
  },
});

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const FILES = {
  'noter.txt': ['text/plain', 'Hej fra golden master\n'],
  'data.csv': ['text/csv', 'a,b\n1,2\n'],
  'erstatning.txt': ['text/plain', 'Erstatningsfil\n'],
  'avatar.png': ['image/png', PNG_1X1],
};
const file = (name) => ({ file: name });

// Every Markdown feature vue-markdown 2.2.4 renders, for the visual baseline (Phase 0.5).
const MARKDOWN = [
  '# Overskrift 1',
  '## Overskrift 2',
  'Tekst med **fed**, *kursiv*, ~~gennemstreget~~, ==markeret==, ++indsat++, H~2~O og x^2^.',
  '"Citat" og \'enkelt\' -- tankestreg... (c) (tm)',
  'Linje et',
  'linje to uden tom linje imellem',
  '',
  'Autolink: https://rollespilsfabrikken.dk og [link](https://example.com)',
  '',
  '> Et citat',
  '',
  '1. Et',
  '2. To',
  '',
  '- Punkt',
  '- [ ] Opgave',
  '- [x] Færdig opgave',
  '',
  '| Kolonne A | Kolonne B |',
  '|---|---|',
  '| 1 | 2 |',
  '',
  'Fodnote[^1] og en forkortelse: HTML.',
  '',
  '[^1]: Fodnotens tekst.',
  '*[HTML]: Hyper Text Markup Language',
  '',
  'Term',
  ': Definition',
  '',
  'Inline matematik $x^2 + y^2$ og blok:',
  '',
  '$$',
  'a + b = c',
  '$$',
  '',
  '<b>rå html skal vises som tekst</b>',
  '',
  '`kode` og:',
  '',
  '```',
  'kodeblok',
  '```',
].join('\n');

const PASSWORD = 'Hemmelig-123';
const ADMIN_EMAIL = 'admin@rollespilsfabrikken.dk';
const ADMIN_PASSWORD = 'Admin-Snapshot-1';
const USERS = {
  member: { username: 'Medlem Mette', email: 'mette@example.test' },
  mod: { username: 'Moderator Mads', email: 'mads@example.test' },
  outsider: { username: 'Udenfor Ulla', email: 'ulla@example.test' },
  banned: { username: 'Bandlyst Bo', email: 'bo@example.test' },
  pending: { username: 'Ventende Vera', email: 'vera@example.test' },
  temp: { username: 'Midlertidig Tim', email: 'tim@example.test' },
  self: { username: 'Selvsletter Sif', email: 'sif@example.test' },
};
// A syntactically valid v4 uuid that never exists.
const MISSING = '00000000-0000-4000-8000-000000000000';

const db = await mysql.createConnection(opt.db);
const s = new Snapshot({ base: opt.base, db, files: FILES });
s.remember('missing', MISSING);

// The production seeders pick random (Faker) colours; make them deterministic before the first request.
for (const [table, column] of [['roles', 'color'], ['forums', 'colour'], ['calendars', 'colour']]) {
  await s.query(`UPDATE ${table} SET ${column} = CONCAT('#', LPAD(LOWER(HEX((id * 2654435) % 16777215)), 6, '0'))`);
}
// Rows created in the same second tie on created_at and come back in random order; space them out.
const tick = () => new Promise((r) => { setTimeout(r, 1100); });

const login = async (id, actor, email, password, extra = {}) => {
  const r = await s.req(id, 'guest', 'POST', '/api/auth/login', {
    json: { email, password, remember_me: 0, ...extra },
  });
  if (r.status === 200) s.tokens[actor] = r.json.access_token;
  return r;
};
const tokenFor = async (table, column, email) => {
  const rows = await s.query(`SELECT ${column} AS t FROM ${table} WHERE email = ? ORDER BY id DESC LIMIT 1`, [email]);
  return rows[0]?.t;
};
const colour = (i) => `#${(0x203040 + i * 0x0b0a09).toString(16).slice(-6)}`;
const ev = (date, time) => `${date}T${time}:00.000Z`;

// ---------------------------------------------------------------- A. auth
console.log('A. auth');
for (const [key, u] of Object.entries(USERS)) {
  await s.req(`auth.signup.${key}`, 'guest', 'POST', '/api/auth/signup', {
    json: { username: u.username, email: u.email, email_confirmation: u.email, password: PASSWORD, password_confirmation: PASSWORD },
  });
}
await s.req('auth.signup.duplicate-email', 'guest', 'POST', '/api/auth/signup', {
  json: { username: 'X', email: USERS.member.email, email_confirmation: USERS.member.email, password: PASSWORD, password_confirmation: PASSWORD },
});
await s.req('auth.signup.invalid-email', 'guest', 'POST', '/api/auth/signup', {
  json: { username: 'X', email: 'ikke-en-email', email_confirmation: 'ikke-en-email', password: PASSWORD, password_confirmation: PASSWORD },
});
await s.req('auth.signup.password-mismatch', 'guest', 'POST', '/api/auth/signup', {
  json: { username: 'X', email: 'x@example.test', email_confirmation: 'x@example.test', password: PASSWORD, password_confirmation: 'andet' },
});
await s.req('auth.signup.short-password', 'guest', 'POST', '/api/auth/signup', {
  json: { username: 'X', email: 'y@example.test', email_confirmation: 'y@example.test', password: 'kort', password_confirmation: 'kort' },
});
await s.req('auth.activate.invalid', 'guest', 'GET', '/api/auth/activate/findes-ikke');
for (const key of ['member', 'mod', 'outsider', 'banned', 'temp', 'self']) {
  s.remember(`act:${key}`, await tokenFor('users', 'activation_token', USERS[key].email));
  await s.req(`auth.activate.${key}`, 'guest', 'GET', `/api/auth/activate/{act:${key}}`);
}
await s.req('auth.activate.reuse', 'guest', 'GET', '/api/auth/activate/{act:member}', { note: 'token already used' });
await s.req('auth.resend-email.pending', 'guest', 'POST', '/api/auth/resend-email', { json: { email: USERS.pending.email } });
await s.req('auth.resend-email.unknown', 'guest', 'POST', '/api/auth/resend-email', { json: { email: 'ukendt@example.test' } });
await login('auth.login.pending', 'pending', USERS.pending.email, PASSWORD);
await login('auth.login.unknown-email', 'nobody', 'ukendt@example.test', PASSWORD);
await login('auth.login.wrong-password', 'nobody', USERS.member.email, 'forkert');
await s.req('auth.login.missing-remember-me', 'guest', 'POST', '/api/auth/login', { json: { email: USERS.member.email, password: PASSWORD } });

// The seeded admin password is not used here; take over the account via the reset flow.
await s.req('auth.password.forgot.admin', 'guest', 'POST', '/api/auth/password/forgot', { json: { email: ADMIN_EMAIL } });
s.remember('reset:admin', await tokenFor('password_resets', 'token', ADMIN_EMAIL));
await s.req('auth.password.find.admin', 'guest', 'GET', '/api/auth/password/find/{reset:admin}');
await s.req('auth.password.reset.admin', 'guest', 'POST', '/api/auth/password/reset', {
  json: { email: ADMIN_EMAIL, token: $('reset:admin'), password: ADMIN_PASSWORD, password_confirmation: ADMIN_PASSWORD },
});

await login('auth.login.admin', 'admin', ADMIN_EMAIL, ADMIN_PASSWORD);
await login('auth.login.member', 'member', USERS.member.email, PASSWORD, { device_name: 'Snapshot' });
for (const key of ['mod', 'outsider', 'banned', 'temp', 'self']) {
  await login(`auth.login.${key}`, key, USERS[key].email, PASSWORD);
}
await s.req('user.me.guest', 'guest', 'GET', '/api/user');
for (const actor of ['admin', 'member', 'mod', 'outsider', 'banned', 'temp', 'self']) {
  const r = await s.req(`user.me.${actor}`, actor, 'GET', '/api/user');
  s.remember(`user:${actor}`, r.json?.user?.id);
}
await s.req('auth.security-question', 'guest', 'GET', '/api/auth/security-question', { shape: true, note: 'random question; shape only' });

// ---------------------------------------------------------------- B. admin reads, deterministic colours
console.log('B. admin reads');
{
  const r = await s.req('admin.forum.index.initial', 'admin', 'GET', '/api/forum', { query: { items: 15, page: 1 } });
  for (const f of r.json?.data?.forums ?? []) s.remember(`forum:${f.name}`, f.id);
  let i = 0;
  for (const f of r.json?.data?.forums ?? []) {
    await s.req(`admin.forum.set-colour.${f.name}`, 'admin', 'PATCH', `/api/forum/{forum:${f.name}}`, {
      json: { title: f.name, colour: colour(i++) },
    });
  }
}
{
  const r = await s.req('admin.calendar.index.initial', 'admin', 'GET', '/api/calendar', { query: { items: 15, page: 1 } });
  for (const c of r.json?.data?.calendars ?? []) s.remember(`calendar:${c.name}`, c.id);
  let i = 10;
  for (const c of r.json?.data?.calendars ?? []) {
    await s.req(`admin.calendar.set-colour.${c.name}`, 'admin', 'PATCH', `/api/calendar/{calendar:${c.name}}`, {
      json: { title: c.name, colour: colour(i++) },
    });
  }
}
{
  const r = await s.req('admin.role.index.initial', 'admin', 'GET', '/api/auth/role', { query: { items: 25, page: 1 } });
  for (const role of r.json?.data?.roles ?? []) s.remember(`role:${role.title}`, role.id);
  let i = 20;
  for (const role of r.json?.data?.roles ?? []) {
    await s.req(`admin.role.set-colour.${role.title}`, 'admin', 'PUT', `/api/auth/role/{role:${role.title}}`, {
      json: { title: role.title, color: colour(i++) },
    });
  }
}
{
  const r = await s.req('admin.permission.index', 'admin', 'GET', '/api/auth/permission', { query: { items: 500, page: 1 } });
  for (const p of r.json?.data?.permissions ?? []) s.remember(`perm:${p.parent.type}:${p.parent.name}:${p.level}`, p.id);
}
await s.req('admin.permission.index.page2', 'admin', 'GET', '/api/auth/permission', { query: { items: 10, page: 2 } });
await s.req('admin.permission.search', 'admin', 'GET', '/api/auth/permission', { query: { search: 'moderere', items: 50 } });
await s.req('admin.role.search', 'admin', 'GET', '/api/auth/role', { query: { search: 'Medlem' } });
await s.req('admin.permission.show', 'admin', 'GET', '/api/auth/permission/{perm:forum:Andet:4}');
await s.req('admin.permission.forum', 'admin', 'GET', '/api/auth/forum/{forum:Andet}/permission');
await s.req('admin.permission.calendar', 'admin', 'GET', '/api/auth/calendar/{calendar:Lokalebooking}/permission');
await s.req('member.role.index.denied', 'member', 'GET', '/api/auth/role');
await s.req('member.permission.index.denied', 'member', 'GET', '/api/auth/permission');
await s.req('member.permission.forum.denied', 'member', 'GET', '/api/auth/forum/{forum:Andet}/permission');
await s.req('member.user.index.denied', 'member', 'GET', '/api/user/index');
await s.req('member.forum.store.denied', 'member', 'POST', '/api/forum', { json: { title: 'Nej', colour: '#000000' } });
await s.req('outsider.role.show.denied', 'outsider', 'GET', '/api/auth/role/{role:Medlem}');

// ---------------------------------------------------------------- C. roles & permissions
console.log('C. roles & permissions');
{
  const r = await s.req('admin.role.store', 'admin', 'POST', '/api/auth/role', { json: { title: 'Moderator Andet', color: '#123456', show: true } });
  s.remember('role:Moderator Andet', r.json?.role?.id);
}
await s.req('admin.role.store.invalid', 'admin', 'POST', '/api/auth/role', { json: { title: '', color: '#123456' } });
await s.req('admin.role.show', 'admin', 'GET', '/api/auth/role/{role:Moderator Andet}');
await s.req('admin.role.update', 'admin', 'PUT', '/api/auth/role/{role:Moderator Andet}', { json: { title: 'Moderator Andet', color: '#654321', show: false } });
await s.req('admin.roleperm.forum-add', 'admin', 'POST', '/api/auth/forum/{forum:Andet}/level/5/role/{role:Moderator Andet}');
await s.req('admin.roleperm.calendar-add', 'admin', 'POST', '/api/auth/calendar/{calendar:Lokalebooking}/level/5/role/{role:Moderator Andet}');
await s.req('admin.roleperm.calendar-add.medlem', 'admin', 'POST', '/api/auth/calendar/{calendar:Lokalebooking}/level/4/role/{role:Medlem}');
await s.req('admin.roleperm.level-out-of-pattern', 'admin', 'POST', '/api/auth/forum/{forum:Andet}/level/7/role/{role:Moderator Andet}');
await s.req('admin.roleperm.multi-add', 'admin', 'POST', '/api/auth/role/{role:Moderator Andet}/permissions', {
  json: { permissions: [$('perm:forum:Rude Skov:2'), $('perm:forum:Rude Skov:3'), MISSING] },
});
await s.req('admin.roleperm.multi-add.invalid-uuid', 'admin', 'POST', '/api/auth/role/{role:Moderator Andet}/permissions', {
  json: { permissions: ['ikke-en-uuid'] },
});
await s.req('admin.roleperm.multi-delete', 'admin', 'DELETE', '/api/auth/role/{role:Moderator Andet}/permissions', {
  json: { permissions: [$('perm:forum:Rude Skov:3')] },
});
await s.req('admin.roleperm.role-add', 'admin', 'POST', '/api/auth/role/{role:Moderator Andet}/permission/{perm:forum:Amager Fælled:2}');
await s.req('admin.roleperm.role-delete', 'admin', 'DELETE', '/api/auth/role/{role:Moderator Andet}/permission/{perm:forum:Amager Fælled:2}');
await s.req('admin.roleperm.permission-add', 'admin', 'POST', '/api/auth/permission/{perm:forum:Den Magiske Skole:2}/role/{role:Moderator Andet}');
await s.req('admin.roleperm.permission-delete', 'admin', 'DELETE', '/api/auth/permission/{perm:forum:Den Magiske Skole:2}/role/{role:Moderator Andet}');
await s.req('admin.roleperm.forum-add.rude-skov-6', 'admin', 'POST', '/api/auth/forum/{forum:Rude Skov}/level/6/role/{role:Moderator Andet}');
await s.req('admin.roleperm.forum-delete.rude-skov-6', 'admin', 'DELETE', '/api/auth/forum/{forum:Rude Skov}/level/6/role/{role:Moderator Andet}');
await s.req('admin.roleperm.calendar-add.van-3', 'admin', 'POST', '/api/auth/calendar/{calendar:Vanbooking}/level/3/role/{role:Moderator Andet}');
await s.req('admin.roleperm.calendar-delete.van-3', 'admin', 'DELETE', '/api/auth/calendar/{calendar:Vanbooking}/level/3/role/{role:Moderator Andet}');
await s.req('admin.roleperm.forum-index', 'admin', 'GET', '/api/auth/role/{role:Moderator Andet}/forum/{forum:Andet}/permission');
await s.req('admin.roleperm.calendar-index', 'admin', 'GET', '/api/auth/role/{role:Moderator Andet}/calendar/{calendar:Lokalebooking}/permission');
await s.req('member.roleperm.add.denied', 'member', 'POST', '/api/auth/forum/{forum:Rude Skov}/level/2/role/{role:Medlem}');
await s.req('admin.user.index.initial', 'admin', 'GET', '/api/user/index');
// The user<->role endpoints 500 on the legacy code (App\Http\Requests\Api vs API case bug), so the
// role setup the rest of the scenario needs is done directly in the DB first. The API calls below
// are idempotent against this state, so old and new backends end up identical either way.
await s.query(
  `INSERT INTO user_roles (user_id, role_id, created_at, updated_at)
   SELECT u.id, r.id, NOW(), NOW() FROM users u, roles r WHERE u.email = ? AND r.title = ?`,
  [USERS.mod.email, 'Moderator Andet'],
);
await s.query(
  'DELETE ur FROM user_roles ur JOIN users u ON u.id = ur.user_id JOIN roles r ON r.id = ur.role_id WHERE u.email = ? AND r.title = ?',
  [USERS.outsider.email, 'Medlem'],
);
await s.req('admin.userrole.add', 'admin', 'POST', '/api/auth/user/{user:mod}/role/{role:Moderator Andet}');
await s.req('admin.userrole.add.again', 'admin', 'POST', '/api/auth/user/{user:mod}/role/{role:Moderator Andet}');
await s.req('admin.userrole.remove', 'admin', 'DELETE', '/api/auth/user/{user:outsider}/role/{role:Medlem}');
await s.req('admin.userrole.index', 'admin', 'GET', '/api/auth/user/{user:mod}/role');
await s.req('member.userrole.add.denied', 'member', 'POST', '/api/auth/user/{user:member}/role/{role:Administrator}');

// ---------------------------------------------------------------- D. ban / op
console.log('D. ban / op');
await s.req('admin.user.ban', 'admin', 'POST', '/api/user/{user:banned}/ban');
await login('auth.login.banned-after-ban', 'banned2', USERS.banned.email, PASSWORD);
await s.req('banned.me.after-ban', 'banned', 'GET', '/api/user', { note: 'tokens were deleted on ban' });
await s.req('admin.user.op', 'admin', 'POST', '/api/user/{user:temp}/op');
await s.req('admin.user.deop', 'admin', 'POST', '/api/user/{user:temp}/op');
await s.req('member.user.ban.denied', 'member', 'POST', '/api/user/{user:temp}/ban');
await s.req('member.user.op.denied', 'member', 'POST', '/api/user/{user:member}/op');

// ---------------------------------------------------------------- E. forum CRUD
console.log('E. forum CRUD');
{
  const r = await s.req('admin.forum.store', 'admin', 'POST', '/api/forum', { json: { title: 'Snapshotforum', description: 'Til test', colour: '#0a0b0c' } });
  s.remember('forum:Snapshotforum', r.json?.forum?.id);
}
await s.req('admin.forum.store.invalid', 'admin', 'POST', '/api/forum', { json: {} });
await s.req('admin.forum.store.empty-description', 'admin', 'POST', '/api/forum', { json: { title: 'Tom beskrivelse', description: '', colour: '#0a0b0c' } });
await s.req('admin.forum.show', 'admin', 'GET', '/api/forum/{forum:Snapshotforum}');
await s.req('admin.forum.update', 'admin', 'PATCH', '/api/forum/{forum:Snapshotforum}', { json: { title: 'Snapshotforum 2', description: 'Opdateret', colour: '#0c0b0a' } });
await s.req('admin.forum.priority', 'admin', 'PUT', '/api/forum/{forum:Snapshotforum}/priority', { json: { priority: 9 } });
await s.req('admin.forum.priorities', 'admin', 'PUT', '/api/forums/priorities', {
  json: ['Rude Skov', 'Amager Fælled', 'Den Magiske Skole', 'Nøglebærere', 'Andet'].map((n, i) => ({ id: $(`forum:${n}`), priority: i + 1 })),
});
await s.req('admin.forum.priorities.unknown', 'admin', 'PUT', '/api/forums/priorities', { json: [{ id: MISSING, priority: 1 }] });
await s.req('member.forum.priority.denied', 'member', 'PUT', '/api/forum/{forum:Andet}/priority', { json: { priority: 1 } });
await s.req('admin.forum.destroy', 'admin', 'DELETE', '/api/forum/{forum:Snapshotforum}');
await s.req('admin.forum.show.deleted', 'admin', 'GET', '/api/forum/{forum:Snapshotforum}');
await s.req('admin.forum.index.after-crud', 'admin', 'GET', '/api/forum', { query: { items: 15, page: 1 } });

// ---------------------------------------------------------------- F. calendar CRUD
console.log('F. calendar CRUD');
await s.req('admin.calendar.update.lokale-resources', 'admin', 'PATCH', '/api/calendar/{calendar:Lokalebooking}', {
  json: { title: 'Lokalebooking', colour: colour(11), resources: { rooms: true, equipment: false } },
});
{
  const r = await s.req('admin.calendar.store', 'admin', 'POST', '/api/calendar', {
    json: { title: 'Snapshotkalender', description: 'Test', colour: '#111111', resources: { rooms: true, equipment: true } },
  });
  s.remember('calendar:Snapshotkalender', r.json?.calendar?.id);
}
await s.req('admin.calendar.store.invalid', 'admin', 'POST', '/api/calendar', { json: { title: 'X' } });
await s.req('admin.calendar.show', 'admin', 'GET', '/api/calendar/{calendar:Snapshotkalender}');
await s.req('admin.calendar.update', 'admin', 'PATCH', '/api/calendar/{calendar:Snapshotkalender}', {
  json: { title: 'Snapshotkalender 2', colour: '#222222', resources: { equipment: true } },
});
await s.req('admin.calendar.destroy', 'admin', 'DELETE', '/api/calendar/{calendar:Snapshotkalender}');
await s.req('member.calendar.store.denied', 'member', 'POST', '/api/calendar', { json: { title: 'Nej', colour: '#000000' } });

// ---------------------------------------------------------------- G. resources
console.log('G. resources');
for (const [key, body] of [
  ['room', { name: 'Store sal', description: 'Lokale 1', type: 'room' }],
  ['van', { name: 'Varevogn', type: 'equipment' }],
  ['temp', { name: 'Slettes', type: 'room' }],
]) {
  const r = await s.req(`admin.resource.store.${key}`, 'admin', 'POST', '/api/resource', { json: body });
  s.remember(`resource:${key}`, r.json?.resource?.id);
}
await s.req('admin.resource.store.invalid', 'admin', 'POST', '/api/resource', { json: { name: 'X', type: 'båd' } });
await s.req('admin.resource.index', 'admin', 'GET', '/api/resource');
await s.req('admin.resource.show', 'admin', 'GET', '/api/resource/{resource:room}');
await s.req('admin.resource.update', 'admin', 'PATCH', '/api/resource/{resource:room}', { json: { name: 'Store sal', description: 'Lokale 1 (opdateret)', type: 'room' } });
await s.req('admin.resource.destroy', 'admin', 'DELETE', '/api/resource/{resource:temp}');
await s.req('member.resource.index', 'member', 'GET', '/api/resource');
await s.req('member.resource.store.denied', 'member', 'POST', '/api/resource', { json: { name: 'Nej', type: 'room' } });

// ---------------------------------------------------------------- H. security questions
console.log('H. security questions');
await s.req('admin.sq.index', 'admin', 'GET', '/api/securityQuestion');
{
  const r = await s.req('admin.sq.store', 'admin', 'POST', '/api/securityQuestion', { json: { question: 'Hvad er svaret?', answer: '42' } });
  s.remember('sq:new', r.json?.security_question?.id);
}
await s.req('admin.sq.update', 'admin', 'PUT', '/api/securityQuestion/{sq:new}', { json: { question: 'Hvad er svaret nu?', answer: '43' } });
await s.req('admin.sq.destroy', 'admin', 'DELETE', '/api/securityQuestion/{sq:new}');
await s.req('member.sq.index.denied', 'member', 'GET', '/api/securityQuestion');

// ---------------------------------------------------------------- I. posts
console.log('I. posts');
await s.req('member.forum.index', 'member', 'GET', '/api/forum', { query: { items: 15, page: 1 } });
await s.req('mod.forum.index', 'mod', 'GET', '/api/forum', { query: { items: 15, page: 1 } });
await s.req('outsider.forum.index', 'outsider', 'GET', '/api/forum', { query: { items: 15, page: 1 } });
await s.req('member.forum.show', 'member', 'GET', '/api/forum/{forum:Andet}');
await s.req('outsider.forum.show.denied', 'outsider', 'GET', '/api/forum/{forum:Andet}');
const capturePost = (name, r) => {
  s.remember(`post:${name}`, r.json?.post?.id);
  for (const f of r.json?.post?.files ?? []) s.remember(`file:${name}:${f.name}`, f.id);
};
await tick(); capturePost('md', await s.req('member.post.store.markdown', 'member', 'POST', '/api/forum/{forum:Andet}/post', {
  form: [['title', 'Markdown-prøve'], ['body', MARKDOWN], ['files[]', file('noter.txt')], ['files[]', file('data.csv')]],
}));
await tick(); capturePost('plain', await s.req('member.post.store.plain', 'member', 'POST', '/api/forum/{forum:Andet}/post', {
  form: [['title', 'Almindeligt opslag'], ['body', 'Bare tekst.']],
}));
await tick(); capturePost('mod', await s.req('mod.post.store', 'mod', 'POST', '/api/forum/{forum:Andet}/post', {
  form: [['title', 'Moderatorens opslag'], ['body', 'Hej fra moderatoren.']],
}));
await tick(); capturePost('temp-user', await s.req('temp.post.store', 'temp', 'POST', '/api/forum/{forum:Andet}/post', {
  form: [['title', 'Tims opslag'], ['body', 'Slettes af clear.']],
}));
await s.req('member.post.store.invalid', 'member', 'POST', '/api/forum/{forum:Andet}/post', { form: [['title', ''], ['body', 'x']] });
await s.req('outsider.post.store.denied', 'outsider', 'POST', '/api/forum/{forum:Andet}/post', { form: [['title', 'Nej'], ['body', 'x']] });
await s.req('member.post.store.no-access', 'member', 'POST', '/api/forum/{forum:Rude Skov}/post', { form: [['title', 'Nej'], ['body', 'x']] });
await s.req('member.post.index', 'member', 'GET', '/api/forum/{forum:Andet}/post', { query: { items: 10, page: 1, sort: 'created_at' } });
await s.req('member.post.index.page2', 'member', 'GET', '/api/forum/{forum:Andet}/post', { query: { items: 1, page: 2, sort: 'created_at' } });
await s.req('member.post.index.relevance', 'member', 'GET', '/api/forum/{forum:Andet}/post', { query: { items: 3, page: 1, sort: 'relevance' } });
await s.req('member.post.index.title-asc', 'member', 'GET', '/api/forum/{forum:Andet}/post', { query: { sort: 'title', direction: 'asc' } });
await s.req('member.post.index.by-user', 'member', 'GET', '/api/forum/{forum:Andet}/post', { query: { user: $('user:mod') } });
await s.req('member.post.index.search', 'member', 'GET', '/api/forum/{forum:Andet}/post', { query: { search: 'Markdown' } });
await s.req('member.post.newest', 'member', 'GET', '/api/post', { query: { items: 10, page: 1, sort: 'created_at' } });
await s.req('member.post.newest.relevance', 'member', 'GET', '/api/post', { query: { items: 3, page: 1, sort: 'relevance' } });
await s.req('admin.post.newest', 'admin', 'GET', '/api/post', { query: { items: 10, page: 1 } });
await s.req('outsider.post.newest', 'outsider', 'GET', '/api/post', { query: { items: 10, page: 1 } });
await s.req('outsider.post.index.denied', 'outsider', 'GET', '/api/forum/{forum:Andet}/post');
await s.req('member.post.show', 'member', 'GET', '/api/forum/{forum:Andet}/post/{post:md}');
await s.req('outsider.post.show.denied', 'outsider', 'GET', '/api/forum/{forum:Andet}/post/{post:md}');
await s.req('member.post.show.invalid-uuid', 'member', 'GET', '/api/forum/{forum:Andet}/post/ikke-en-uuid');
await s.req('member.post.show.missing', 'member', 'GET', '/api/forum/{forum:Andet}/post/{missing}');
await s.req('member.post.update.own', 'member', 'PATCH', '/api/forum/{forum:Andet}/post/{post:md}', { json: { title: 'Markdown-prøve (redigeret)', body: `${MARKDOWN}\n\nRedigeret.` } });
await s.req('member.post.update.other.denied', 'member', 'PATCH', '/api/forum/{forum:Andet}/post/{post:mod}', { json: { title: 'Nej', body: 'Nej' } });
await s.req('mod.post.update.other', 'mod', 'PATCH', '/api/forum/{forum:Andet}/post/{post:plain}', { json: { title: 'Almindeligt opslag', body: 'Bare tekst (moderator-rettet).' } });
await s.req('member.post.files', 'member', 'POST', '/api/forum/{forum:Andet}/post/{post:md}/file', {
  form: [['files[]', file('erstatning.txt')], ['file_deletions[]', $('file:md:data.csv')]],
});
await s.req('member.post.file.download', 'member', 'GET', '/api/forum/{forum:Andet}/post/{post:md}/file/{file:md:noter.txt}');
await s.req('outsider.post.file.download.denied', 'outsider', 'GET', '/api/forum/{forum:Andet}/post/{post:md}/file/{file:md:noter.txt}');
await s.req('member.post.file.download.deleted', 'member', 'GET', '/api/forum/{forum:Andet}/post/{post:md}/file/{file:md:data.csv}');
await s.req('member.post.show.after-files', 'member', 'GET', '/api/forum/{forum:Andet}/post/{post:md}');
await s.req('member.post.pin.denied', 'member', 'POST', '/api/forum/{forum:Andet}/post/{post:md}/pin');
await s.req('mod.post.pin', 'mod', 'POST', '/api/forum/{forum:Andet}/post/{post:md}/pin');
await s.req('member.post.lock.own', 'member', 'POST', '/api/forum/{forum:Andet}/post/{post:plain}/lock');
await s.req('member.comment.store.locked', 'member', 'POST', '/api/forum/{forum:Andet}/post/{post:plain}/comment', { form: [['body', 'Låst?']] });
await s.req('member.post.unlock.own', 'member', 'POST', '/api/forum/{forum:Andet}/post/{post:plain}/lock');
await tick(); capturePost('to-delete', await s.req('member.post.store.to-delete', 'member', 'POST', '/api/forum/{forum:Andet}/post', {
  form: [['title', 'Slettes'], ['body', 'Slettes.']],
}));
await s.req('member.post.destroy.own', 'member', 'DELETE', '/api/forum/{forum:Andet}/post/{post:to-delete}');
await s.req('member.post.destroy.other.denied', 'member', 'DELETE', '/api/forum/{forum:Andet}/post/{post:mod}');

// ---------------------------------------------------------------- J. comments
console.log('J. comments');
const captureComment = (name, r) => {
  s.remember(`comment:${name}`, r.json?.comment?.id);
  for (const f of r.json?.comment?.files ?? []) s.remember(`file:comment-${name}:${f.name}`, f.id);
};
const C = '/api/forum/{forum:Andet}/post/{post:md}/comment';
await tick(); captureComment('c1', await s.req('member.comment.store', 'member', 'POST', C, { form: [['body', 'Første kommentar'], ['files[]', file('noter.txt')]] }));
await tick(); captureComment('c2', await s.req('mod.comment.reply', 'mod', 'POST', C, { form: [['body', 'Et svar'], ['parent_id', $('comment:c1')]] }));
await tick(); captureComment('c3', await s.req('member.comment.reply-deep', 'member', 'POST', C, { form: [['body', 'Svar på svar'], ['parent_id', $('comment:c2')]] }));
await tick(); captureComment('c4', await s.req('mod.comment.store', 'mod', 'POST', C, { form: [['body', 'Moderatorens kommentar']] }));
await tick(); captureComment('other', await s.req('member.comment.store.other-post', 'member', 'POST', '/api/forum/{forum:Andet}/post/{post:plain}/comment', { form: [['body', 'På et andet opslag']] }));
await s.req('member.comment.store.wrong-parent', 'member', 'POST', C, { form: [['body', 'Forkert forælder'], ['parent_id', $('comment:other')]] });
await s.req('member.comment.store.empty', 'member', 'POST', C, { form: [['body', '']] });
await s.req('outsider.comment.store.denied', 'outsider', 'POST', C, { form: [['body', 'Nej']] });
await s.req('member.comment.index', 'member', 'GET', C, { query: { page: 1, items: 100 } });
await s.req('member.comment.show', 'member', 'GET', `${C}/{comment:c1}`, { note: 'B1: 500 for non-superusers on the old code' });
await s.req('admin.comment.show', 'admin', 'GET', `${C}/{comment:c1}`);
await s.req('member.comment.update.own', 'member', 'PATCH', `${C}/{comment:c1}`, { json: { body: 'Første kommentar (redigeret)' } });
await s.req('member.comment.update.other.denied', 'member', 'PATCH', `${C}/{comment:c4}`, { json: { body: 'Nej' } });
await s.req('mod.comment.update.other', 'mod', 'PATCH', `${C}/{comment:c1}`, { json: { body: 'Første kommentar (moderator-rettet)' } });
await s.req('member.comment.pin.own', 'member', 'POST', `${C}/{comment:c1}/pin`);
await s.req('mod.comment.pin.child', 'mod', 'POST', `${C}/{comment:c2}/pin`);
await s.req('member.comment.files', 'member', 'POST', `${C}/{comment:c1}/file`, { form: [['files[]', file('erstatning.txt')]] });
await s.req('member.comment.file.download', 'member', 'GET', `${C}/{comment:c1}/file/{file:comment-c1:noter.txt}`);
await s.req('outsider.comment.destroy', 'outsider', 'DELETE', `${C}/{comment:c4}`, { note: 'S1: no authorization on the old code' });
await s.req('member.comment.destroy.own', 'member', 'DELETE', `${C}/{comment:c3}`);
await s.req('member.comment.index.after', 'member', 'GET', C, { query: { page: 1, items: 100 } });

// ---------------------------------------------------------------- K. calendar events
console.log('K. events');
const L = '/api/calendar/{calendar:Lokalebooking}/event';
await s.req('member.calendar.index', 'member', 'GET', '/api/calendar', { query: { items: 15, page: 1 } });
await s.req('outsider.calendar.index', 'outsider', 'GET', '/api/calendar', { query: { items: 15, page: 1 } });
await s.req('admin.calendar.index', 'admin', 'GET', '/api/calendar', { query: { items: 15, page: 1 } });
await s.req('member.calendar.show', 'member', 'GET', '/api/calendar/{calendar:Lokalebooking}');
await s.req('outsider.calendar.show.denied', 'outsider', 'GET', '/api/calendar/{calendar:Lokalebooking}');
const storeEvent = async (name, actor, body) => {
  const r = await s.req(`${actor}.event.store.${name}`, actor, 'POST', L, { json: body });
  s.remember(`event:${name}`, r.json?.event?.id);
  return r;
};
await storeEvent('once', 'member', { title: 'Engangsbegivenhed', description: 'Beskrivelse', start: ev('2030-01-07', '10:00'), end: ev('2030-01-07', '12:00'), recurring: false });
await storeEvent('weekly', 'member', {
  title: 'Ugentlig', start: ev('2030-01-08', '17:00'), end: ev('2030-01-08', '19:00'), recurring: true,
  recurrence: { type: 'weekly', end: ev('2030-02-26', '00:00') }, resources: [$('resource:room'), $('resource:van')],
});
await storeEvent('daily', 'member', { title: 'Daglig', start: ev('2030-01-07', '06:00'), end: ev('2030-01-07', '07:00'), recurring: true, recurrence: { type: 'daily' } });
await storeEvent('biweekly', 'member', { title: 'Hver anden uge', start: ev('2030-01-09', '18:00'), end: ev('2030-01-09', '20:00'), recurring: true, recurrence: { type: 'biweekly' } });
await storeEvent('triweekly', 'member', { title: 'Hver tredje uge', start: ev('2030-01-10', '18:00'), end: ev('2030-01-10', '20:00'), recurring: true, recurrence: { type: 'triweekly' } });
await storeEvent('monthly', 'member', { title: 'Månedlig', start: ev('2030-01-11', '18:00'), end: ev('2030-01-11', '20:00'), recurring: true, recurrence: { type: 'monthly' } });
await storeEvent('yearly', 'member', { title: 'Årlig', start: ev('2030-01-12', '12:00'), end: ev('2030-01-12', '14:00'), recurring: true, recurrence: { type: 'yearly' } });
await storeEvent('too-long', 'member', { title: 'For lang', start: ev('2030-01-13', '12:00'), end: ev('2030-01-21', '12:00'), recurring: true, recurrence: { type: 'weekly' } });
await storeEvent('long-repeat-end', 'member', { title: 'Lang slutdato', start: ev('2030-01-14', '12:00'), end: ev('2030-01-14', '13:00'), recurring: true, recurrence: { type: 'weekly', end: ev('2035-01-01', '00:00') } });
await s.req('member.event.store.start-after-end', 'member', 'POST', L, { json: { title: 'Baglæns', start: ev('2030-01-07', '12:00'), end: ev('2030-01-07', '10:00'), recurring: false } });
await s.req('member.event.store.bad-format', 'member', 'POST', L, { json: { title: 'Format', start: '2030-01-07 10:00', end: '2030-01-07 12:00', recurring: false } });
await s.req('member.event.store.bad-type', 'member', 'POST', L, { json: { title: 'Type', start: ev('2030-01-07', '10:00'), end: ev('2030-01-07', '12:00'), recurring: true, recurrence: { type: 'hourly' } } });
await storeEvent('mod', 'mod', { title: 'Moderatorens', start: ev('2030-01-07', '11:00'), end: ev('2030-01-07', '13:00'), recurring: false });
await s.req('outsider.event.store.denied', 'outsider', 'POST', L, { json: { title: 'Nej', start: ev('2030-01-07', '10:00'), end: ev('2030-01-07', '12:00'), recurring: false } });
const JAN = { start: ev('2030-01-01', '00:00'), end: ev('2030-02-01', '00:00') };
await s.req('member.event.index', 'member', 'GET', L, { query: JAN });
await s.req('member.events.all', 'member', 'GET', '/api/events', { query: JAN });
await s.req('admin.events.all', 'admin', 'GET', '/api/events', { query: JAN });
await s.req('outsider.events.all', 'outsider', 'GET', '/api/events', { query: JAN });
await s.req('member.events.all.default-range', 'member', 'GET', '/api/events', { note: 'now..now+7d; expected empty' });
await s.req('member.event.show.weekly', 'member', 'GET', `${L}/{event:weekly}`, { query: { date: ev('2030-01-15', '17:00') } });
await s.req('member.event.show.no-instance', 'member', 'GET', `${L}/{event:weekly}`, { query: { date: ev('2030-01-16', '17:00') } });
await s.req('member.event.show.once', 'member', 'GET', `${L}/{event:once}`, { query: { date: ev('2030-01-07', '10:00') } });
await s.req('member.event.show.missing-date', 'member', 'GET', `${L}/{event:once}`);
await s.req('outsider.event.show.denied', 'outsider', 'GET', `${L}/{event:once}`, { query: { date: ev('2030-01-07', '10:00') } });
await s.req('member.event.check.overlap', 'member', 'POST', `${L}/check`, { json: { title: 'Tjek', start: ev('2030-01-07', '11:00'), end: ev('2030-01-07', '11:30'), recurring: false } });
await s.req('member.event.check.ignore', 'member', 'POST', `${L}/check`, {
  query: { ignore: [s.ids['event:once'], s.ids['event:mod']].join(',') },
  json: { title: 'Tjek', start: ev('2030-01-07', '11:00'), end: ev('2030-01-07', '11:30'), recurring: false },
});
await s.req('member.event.check.free', 'member', 'POST', `${L}/check`, { json: { title: 'Fri', start: ev('2030-01-20', '22:00'), end: ev('2030-01-20', '23:00'), recurring: false } });
await s.req('member.event.check.resource-booked', 'member', 'POST', `${L}/check`, {
  json: { title: 'Booking', start: ev('2030-01-15', '18:00'), end: ev('2030-01-15', '18:30'), recurring: false, resources: [$('resource:room')] },
});
await s.req('mod.event.check.resource-booked', 'mod', 'POST', `${L}/check`, {
  json: { title: 'Booking', start: ev('2030-01-15', '18:00'), end: ev('2030-01-15', '18:30'), recurring: false, resources: [$('resource:room')] },
});
const upd = (title, start, end, recurrence, extra = {}) => ({ title, start, end, recurring: recurrence.type !== undefined, recurrence, ...extra });
await s.req('member.event.update.once', 'member', 'PATCH', `${L}/{event:once}`, {
  json: upd('Engangsbegivenhed (ændret)', ev('2030-01-07', '11:00'), ev('2030-01-07', '13:00'), { series: false, apply_to_all: false, only_this: false }, { description: 'Ny beskrivelse' }),
});
await s.req('member.event.update.series', 'member', 'PATCH', `${L}/{event:weekly}`, {
  json: upd('Ugentlig (serie)', ev('2030-01-08', '17:30'), ev('2030-01-08', '19:30'), { type: 'weekly', end: ev('2030-02-26', '00:00'), series: true, apply_to_all: false, only_this: false }, { description: 'Hele serien', resources: [$('resource:room')] }),
});
{
  const r = await s.req('member.event.update.only-this', 'member', 'PATCH', `${L}/{event:weekly}`, {
    json: upd('Kun denne', ev('2030-01-22', '18:00'), ev('2030-01-22', '20:00'), { type: 'weekly', series: false, apply_to_all: false, only_this: true }, { description: 'Kun denne gang' }),
  });
  s.remember('event:weekly-only-this', r.json?.event?.id);
}
await s.req('member.event.update.apply-to-all', 'member', 'PATCH', `${L}/{event:daily}`, {
  json: upd('Daglig (ændret)', ev('2030-01-07', '06:30'), ev('2030-01-07', '07:30'), { type: 'daily', series: false, apply_to_all: true, only_this: false }, { description: 'Alle' }),
});
{
  const r = await s.req('member.event.update.split', 'member', 'PATCH', `${L}/{event:biweekly}`, {
    json: upd('Hver anden uge (fra nu)', ev('2030-02-06', '19:00'), ev('2030-02-06', '21:00'), { type: 'biweekly', series: false, apply_to_all: false, only_this: false }, { description: 'Split' }),
  });
  s.remember('event:biweekly-split', r.json?.event?.id);
}
await s.req('member.event.update.other.denied', 'member', 'PATCH', `${L}/{event:mod}`, {
  json: upd('Nej', ev('2030-01-07', '11:00'), ev('2030-01-07', '13:00'), { series: false, apply_to_all: false, only_this: false }, { description: 'Nej' }),
});
await s.req('mod.event.update.other', 'mod', 'PATCH', `${L}/{event:once}`, {
  json: upd('Engangsbegivenhed (moderator)', ev('2030-01-07', '11:00'), ev('2030-01-07', '13:00'), { series: false, apply_to_all: false, only_this: false }, { description: 'Moderator' }),
});
await s.req('member.event.update.recurring-missing-series', 'member', 'PATCH', `${L}/{event:triweekly}`, {
  json: { title: 'Mangler series', description: 'x', start: ev('2030-01-10', '18:00'), end: ev('2030-01-10', '20:00'), recurring: true, recurrence: { type: 'triweekly' } },
});
await s.req('member.event.index.after-updates', 'member', 'GET', L, { query: JAN });
await s.req('member.events.all.february', 'member', 'GET', '/api/events', { query: { start: ev('2030-02-01', '00:00'), end: ev('2030-03-01', '00:00') } });
await s.req('member.event.destroy.once', 'member', 'DELETE', `${L}/{event:once}`, { json: {} });
await s.req('member.event.destroy.only-this', 'member', 'DELETE', `${L}/{event:daily}`, { json: { series: false, apply_to_all: false, only_this: true, date: ev('2030-01-09', '06:30') } });
await s.req('member.event.destroy.from-date', 'member', 'DELETE', `${L}/{event:yearly}`, { json: { series: false, apply_to_all: false, only_this: false, date: ev('2031-01-12', '12:00') } });
await s.req('member.event.destroy.apply-to-all', 'member', 'DELETE', `${L}/{event:monthly}`, { json: { series: false, apply_to_all: true, only_this: false, date: ev('2030-02-08', '18:00') } });
await s.req('member.event.destroy.series', 'member', 'DELETE', `${L}/{event:biweekly}`, { json: { series: true, apply_to_all: false, only_this: false, date: ev('2030-01-23', '18:00') } });
await s.req('member.event.destroy.series-no-date', 'member', 'DELETE', `${L}/{event:too-long}`, { json: { series: true, apply_to_all: false, only_this: false }, note: 'frontend always sends date' });
await s.req('member.event.destroy.no-instance', 'member', 'DELETE', `${L}/{event:triweekly}`, { json: { series: false, apply_to_all: false, only_this: true, date: ev('2030-01-11', '18:00') } });
await s.req('member.event.destroy.other.denied', 'member', 'DELETE', `${L}/{event:mod}`, { json: {} });
await s.req('member.event.index.after-deletes', 'member', 'GET', L, { query: JAN });
await s.req('member.events.all.after-deletes', 'member', 'GET', '/api/events', { query: { start: ev('2030-01-01', '00:00'), end: ev('2031-02-01', '00:00') } });

// ---------------------------------------------------------------- L. self-service
console.log('L. self-service');
await s.req('member.username.mismatch', 'member', 'PATCH', '/api/user/username', { json: { username: 'Mette', username_confirmation: 'Mette X' } });
await s.req('member.username.change', 'member', 'PATCH', '/api/user/username', { json: { username: 'Mette', username_confirmation: 'Mette' } });
await s.req('member.username.revert', 'member', 'PATCH', '/api/user/username', { json: { username: USERS.member.username, username_confirmation: USERS.member.username } });
await s.req('member.avatar.upload', 'member', 'POST', '/api/user/avatar', { form: [['avatar', file('avatar.png')]] });
await s.req('member.avatar.not-image', 'member', 'POST', '/api/user/avatar', { form: [['avatar', file('noter.txt')]] });
await login('auth.login.member-second-device', 'member2', USERS.member.email, PASSWORD, { device_name: 'Anden enhed' });
{
  const r = await s.req('member.tokens', 'member', 'GET', '/api/user/token');
  const second = (r.json?.tokens ?? []).find((t) => t.name === 'Anden enhed - API token');
  s.remember('tok:member2', second?.id);
}
await s.req('mod.token.revoke.other.denied', 'mod', 'DELETE', '/api/user/token/{tok:member2}/revoke');
await s.req('member.token.revoke', 'member', 'DELETE', '/api/user/token/{tok:member2}/revoke');
await s.req('member2.me.after-revoke', 'member2', 'GET', '/api/user');
await s.req('self.logout', 'self', 'GET', '/api/auth/logout');
await s.req('self.me.after-logout', 'self', 'GET', '/api/user');
await login('auth.login.self-again', 'self', USERS.self.email, PASSWORD);
await s.req('self.destroy-self', 'self', 'DELETE', '/api/user');
await s.req('self.me.after-destroy', 'self', 'GET', '/api/user');
await login('auth.login.self-after-destroy', 'self2', USERS.self.email, PASSWORD);

// ---------------------------------------------------------------- M. password reset
console.log('M. password reset');
await s.req('guest.password.forgot.unknown', 'guest', 'POST', '/api/auth/password/forgot', { json: { email: 'ukendt@example.test' } });
await s.req('guest.password.forgot.invalid', 'guest', 'POST', '/api/auth/password/forgot', { json: { email: 'ikke-en-email' } });
await s.req('guest.password.forgot.member', 'guest', 'POST', '/api/auth/password/forgot', { json: { email: USERS.member.email } });
s.remember('reset:member', await tokenFor('password_resets', 'token', USERS.member.email));
await s.req('guest.password.find.invalid', 'guest', 'GET', '/api/auth/password/find/findes-ikke');
await s.req('guest.password.find.member', 'guest', 'GET', '/api/auth/password/find/{reset:member}');
await s.query('UPDATE password_resets SET updated_at = DATE_SUB(updated_at, INTERVAL 13 HOUR) WHERE email = ?', [USERS.member.email]);
await s.req('guest.password.find.expired', 'guest', 'GET', '/api/auth/password/find/{reset:member}', { note: 'row aged 13h (limit 12h)' });
await s.req('guest.password.find.after-expiry', 'guest', 'GET', '/api/auth/password/find/{reset:member}', { note: 'expired row was deleted' });
await s.req('guest.password.forgot.member-again', 'guest', 'POST', '/api/auth/password/forgot', { json: { email: USERS.member.email } });
s.remember('reset:member2', await tokenFor('password_resets', 'token', USERS.member.email));
await s.req('guest.password.reset.mismatch', 'guest', 'POST', '/api/auth/password/reset', { json: { email: USERS.member.email, token: $('reset:member2'), password: 'Nyt-kodeord-1', password_confirmation: 'andet' } });
await s.req('guest.password.reset.wrong-token', 'guest', 'POST', '/api/auth/password/reset', { json: { email: USERS.member.email, token: 'forkert', password: 'Nyt-kodeord-1', password_confirmation: 'Nyt-kodeord-1' } });
await s.req('guest.password.reset.member', 'guest', 'POST', '/api/auth/password/reset', { json: { email: USERS.member.email, token: $('reset:member2'), password: 'Nyt-kodeord-1', password_confirmation: 'Nyt-kodeord-1' } });
await login('auth.login.member-old-password', 'nobody', USERS.member.email, PASSWORD);
await login('auth.login.member-new-password', 'member', USERS.member.email, 'Nyt-kodeord-1');

// ---------------------------------------------------------------- N. admin user management
console.log('N. user management');
await s.req('admin.user.reset', 'admin', 'POST', '/api/user/{user:temp}/reset', { json: { email: 'tim2@example.test', email_confirmation: 'tim2@example.test' } });
await s.req('admin.user.reset.email-taken', 'admin', 'POST', '/api/user/{user:temp}/reset', { json: { email: USERS.member.email, email_confirmation: USERS.member.email } });
await s.req('member.user.clear.denied', 'member', 'DELETE', '/api/user/{user:temp}/clear');
await s.req('admin.user.clear', 'admin', 'DELETE', '/api/user/{user:temp}/clear');
await s.req('member.user.destroy.other.denied', 'member', 'DELETE', '/api/user/{user:mod}');
await s.req('admin.user.destroy', 'admin', 'DELETE', '/api/user/{user:temp}');

// ---------------------------------------------------------------- O. generic errors
console.log('O. errors');
await s.req('guest.forum.index.unauthenticated', 'guest', 'GET', '/api/forum');
await s.req('member.forum.show.invalid-uuid', 'member', 'GET', '/api/forum/ikke-en-uuid');
await s.req('member.forum.show.missing', 'member', 'GET', '/api/forum/{missing}');
await s.req('member.event.show.missing', 'member', 'GET', `${L}/{missing}`, { query: { date: ev('2030-01-07', '10:00') } });
await s.req('member.unknown-route', 'member', 'GET', '/api/findes-ikke');
await s.req('member.method-not-allowed', 'member', 'PUT', '/api/post');

// ---------------------------------------------------------------- P. final state
console.log('P. final state');
await s.req('final.admin.forum.index', 'admin', 'GET', '/api/forum', { query: { items: 15, page: 1 } });
await s.req('final.admin.calendar.index', 'admin', 'GET', '/api/calendar', { query: { items: 15, page: 1 } });
await s.req('final.admin.role.index', 'admin', 'GET', '/api/auth/role', { query: { items: 25, page: 1 } });
await s.req('final.admin.user.index', 'admin', 'GET', '/api/user/index');
await s.req('final.member.post.newest', 'member', 'GET', '/api/post', { query: { items: 10, page: 1, sort: 'created_at' } });
await s.req('final.member.post.comments-md', 'member', 'GET', C, { query: { page: 1, items: 100 } });
await s.req('final.member.events', 'member', 'GET', '/api/events', { query: { start: ev('2030-01-01', '00:00'), end: ev('2030-03-01', '00:00') } });
await s.req('final.admin.resource.index', 'admin', 'GET', '/api/resource');

await db.end();
mkdirSync(dirname(opt.out), { recursive: true });
writeFileSync(opt.out, `${JSON.stringify({ base: '<base>', steps: s.finish() }, null, 2)}\n`);
const failed = s.records.filter((r) => r.error);
console.log(`\nWrote ${s.records.length} steps to ${opt.out}${failed.length ? ` (${failed.length} not sent: ${failed.map((r) => r.id).join(', ')})` : ''}`);
