#!/usr/bin/env node
/**
 * Compare two snapshot files step by step.
 * Usage: node compare.mjs out/old.json out/new.json [--max 20] [--only <id-prefix>]
 * Exit code 0 = identical, 1 = differences.
 */
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: { max: { type: 'string', default: '20' }, only: { type: 'string' } },
});
if (positionals.length !== 2) {
  console.error('usage: node compare.mjs <old.json> <new.json> [--max N] [--only prefix]');
  process.exit(2);
}
const load = (f) => new Map(JSON.parse(readFileSync(f, 'utf8')).steps.map((s) => [s.id, s]));
const [oldSteps, newSteps] = positionals.map(load);
const max = Number(opt.max);

const show = (v) => (v === undefined ? '<absent>' : JSON.stringify(v));
function diff(a, b, path, out) {
  if (Object.is(a, b)) return;
  const bothObjects = a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b);
  if (!bothObjects) {
    out.push(`${path || '.'}: ${show(a)} -> ${show(b)}`);
    return;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) out.push(`${path}.length: ${a.length} -> ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, out);
    return;
  }
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (!(k in a)) out.push(`${path}.${k}: <absent> -> ${show(b[k])}`);
    else if (!(k in b)) out.push(`${path}.${k}: ${show(a[k])} -> <absent>`);
    else diff(a[k], b[k], `${path}.${k}`, out);
  }
}

const COMPARED = ['status', 'body', 'contentType', 'contentDisposition', 'bytes', 'sha256', 'error'];
let changed = 0;
const ids = [...new Set([...oldSteps.keys(), ...newSteps.keys()])].filter((id) => !opt.only || id.startsWith(opt.only));
for (const id of ids) {
  const a = oldSteps.get(id);
  const b = newSteps.get(id);
  if (!a || !b) {
    console.log(`\n## ${id}: only in ${a ? 'old' : 'new'}`);
    changed++;
    continue;
  }
  const lines = [];
  if (JSON.stringify(a.request) !== JSON.stringify(b.request) || a.path !== b.path) {
    lines.push('(request differs: scenario changed between runs)');
  }
  for (const key of COMPARED) diff(a[key], b[key], key, lines);
  if (lines.length) {
    changed++;
    console.log(`\n## ${id}  [${a.method} ${a.path}]  ${a.status} -> ${b.status}`);
    for (const l of lines.slice(0, max)) console.log(`   ${l}`);
    if (lines.length > max) console.log(`   ... ${lines.length - max} more`);
  }
}
console.log(`\n${changed} of ${ids.length} steps differ.`);
process.exit(changed ? 1 : 0);
