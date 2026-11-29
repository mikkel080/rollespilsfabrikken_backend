// Shared machinery for the API golden master: requests, id registry, normalisation.
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

// Values that legitimately differ between runs. Only their presence/type is kept.
const VOLATILE_KEYS = new Set([
  'created_at', 'updated_at', 'last_used_at', 'banned_at', 'email_verified_at',
  'access_token', 'token',
]);

const REF = Symbol('ref');
/** Reference to a captured id/value, resolved when the request is sent: $('post:md'). */
export const $ = (name) => ({ [REF]: name });

export class Snapshot {
  constructor({ base, db, files }) {
    this.base = base.replace(/\/$/, '');
    this.db = db;
    this.files = files;
    this.ids = {}; // name -> value (uuid or other)
    this.labels = new Map(); // uuid -> name
    this.unknown = 0;
    this.tokens = {}; // actor -> bearer token
    this.records = [];
    this.seen = new Set();
  }

  /** Register a uuid (or any value) under a stable name. */
  remember(name, value) {
    if (value === undefined || value === null) return;
    this.ids[name] = value;
    if (typeof value === 'string' && !this.labels.has(value.toLowerCase())) {
      this.labels.set(value.toLowerCase(), name);
    }
  }

  get(name) {
    if (!(name in this.ids)) throw new Error(`unknown reference "${name}"`);
    return this.ids[name];
  }

  label(uuid) {
    const key = uuid.toLowerCase();
    if (!this.labels.has(key)) this.labels.set(key, `?${++this.unknown}`);
    return `{${this.labels.get(key)}}`;
  }

  resolve(value) {
    if (value && typeof value === 'object' && REF in value) return this.get(value[REF]);
    if (Array.isArray(value)) return value.map((v) => this.resolve(v));
    if (value && typeof value === 'object' && !(value instanceof Buffer)) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.resolve(v)]));
    }
    return value;
  }

  /** Human-readable form of a request value: refs shown as {name}. */
  describe(value) {
    if (value && typeof value === 'object' && REF in value) return `{${value[REF]}}`;
    if (Array.isArray(value)) return value.map((v) => this.describe(v));
    if (value && typeof value === 'object') {
      if ('file' in value) return `<file ${value.file}>`;
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, this.describe(v)]));
    }
    return value;
  }

  normalise(value, key) {
    if (value === null || value === undefined) return value;
    if (VOLATILE_KEYS.has(key) && (typeof value === 'string' || typeof value === 'number')) {
      return `<${typeof value}>`;
    }
    if (Array.isArray(value)) return value.map((v) => this.normalise(v));
    if (typeof value === 'object') {
      const out = {};
      for (const k of Object.keys(value).sort()) out[k] = this.normalise(value[k], k);
      return out;
    }
    if (typeof value === 'string') {
      return value.split(this.base).join('<base>').replace(UUID_RE, (m) => this.label(m));
    }
    return value;
  }

  /** Structure only (keys + types): for endpoints whose values are random by design. */
  shapeOf(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return value.length ? [this.shapeOf(value[0])] : [];
    if (typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map((k) => [k, this.shapeOf(value[k])]));
    }
    return typeof value;
  }

  buildForm(fields) {
    const form = new FormData();
    for (const [name, raw] of fields) {
      const value = this.resolve(raw);
      if (value && typeof value === 'object' && 'file' in value) {
        const [type, content] = this.files[value.file];
        form.append(name, new Blob([content], { type }), value.file);
      } else {
        form.append(name, String(value));
      }
    }
    return form;
  }

  /**
   * Send one request and record the normalised result.
   * @param {string} id      unique step id (stable across runs; used to align old vs new)
   * @param {string} actor   key into this.tokens, or 'guest'
   * @param {string} method
   * @param {string} path    may contain {name} placeholders resolved from this.ids
   * @param {object} opts    { json, form: [[name, value]], query, shape, note }
   */
  async req(id, actor, method, path, opts = {}) {
    if (this.seen.has(id)) throw new Error(`duplicate step id ${id}`);
    this.seen.add(id);

    // Raw values are kept until finish(), so ids registered by later steps still get their names.
    const record = {
      id, actor, method, path, ...(opts.note ? { note: opts.note } : {}),
      ...(opts.query ? { query: this.describe(opts.query) } : {}),
      ...(opts.json !== undefined ? { request: this.describe(opts.json) } : {}),
      ...(opts.form ? { request: this.describe(Object.fromEntries(opts.form.map(([k, v], i) => [`${i}:${k}`, v]))) } : {}),
    };

    let url;
    try {
      url = new URL(this.base + path.replace(/\{([^}]+)\}/g, (_, n) => encodeURIComponent(this.get(n))));
      for (const [k, v] of Object.entries(this.resolve(opts.query ?? {}))) url.searchParams.append(k, v);
    } catch (e) {
      record.error = `not sent: ${e.message}`;
      this.records.push(record);
      console.log(`  SKIP ${id}: ${e.message}`);
      return { status: 0, json: null };
    }

    const headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };
    if (actor !== 'guest') {
      if (!this.tokens[actor]) {
        record.error = `not sent: no token for actor ${actor}`;
        this.records.push(record);
        console.log(`  SKIP ${id}: no token for ${actor}`);
        return { status: 0, json: null };
      }
      headers.Authorization = `Bearer ${this.tokens[actor]}`;
    }

    let res;
    let buf;
    for (let attempt = 0; ; attempt++) {
      let body;
      try {
        if (opts.json !== undefined) {
          headers['Content-Type'] = 'application/json';
          body = JSON.stringify(this.resolve(opts.json));
        } else if (opts.form) {
          body = this.buildForm(opts.form);
        }
      } catch (e) {
        // A reference in the body was never captured (an earlier step failed): record, don't crash.
        record.error = `not sent: ${e.message}`;
        this.records.push(record);
        console.log(`  SKIP ${id}: ${e.message}`);
        return { status: 0, json: null };
      }
      res = await fetch(url, { method, headers, body, redirect: 'manual' });
      buf = Buffer.from(await res.arrayBuffer());
      // The API is throttled at 60 requests/minute per user. Wait and retry; never record a 429.
      if (res.status === 429 && attempt < 5) {
        const wait = Number(res.headers.get('retry-after') ?? 60);
        console.log(`  429 on ${id}, waiting ${wait}s`);
        await sleep((wait + 1) * 1000);
        continue;
      }
      break;
    }

    const contentType = res.headers.get('content-type') ?? '';
    record.status = res.status;
    let json = null;
    if (contentType.includes('application/json')) {
      try { json = JSON.parse(buf.toString('utf8')); } catch { /* fall through to raw */ }
    }
    if (json !== null) {
      record.body = opts.shape ? this.shapeOf(json) : json;
    } else {
      record.contentType = contentType.replace(/;\s*/g, '; ');
      const cd = res.headers.get('content-disposition');
      if (cd) record.contentDisposition = cd;
      record.bytes = buf.length;
      record.sha256 = createHash('sha256').update(buf).digest('hex');
    }
    this.records.push(record);
    console.log(`  ${String(res.status).padEnd(3)} ${id}`);
    return { status: res.status, json, buf };
  }

  /** Normalise all recorded requests/responses (call once, after the last step). */
  finish() {
    return this.records.map((r) => {
      const out = { ...r };
      for (const key of ['query', 'request', 'body']) {
        if (key in out) out[key] = this.normalise(out[key]);
      }
      return out;
    });
  }

  async query(sql, params = []) {
    const [rows] = await this.db.query(sql, params);
    return rows;
  }
}
