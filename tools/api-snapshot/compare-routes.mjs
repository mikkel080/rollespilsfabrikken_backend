#!/usr/bin/env node
/**
 * Compare `php artisan route:list --json` output of two backends (method, uri, action, middleware).
 * Usage: node compare-routes.mjs baseline/legacy-routes.json out/new-routes.json
 * Middleware is normalised so Laravel 7 aliases and Laravel 13 class names compare equal.
 */
import { readFileSync } from 'node:fs';

const BS = '\\';
const ALIASES = [
  [`Illuminate${BS}Routing${BS}Middleware${BS}SubstituteBindings`, 'bindings'],
  [`Illuminate${BS}Routing${BS}Middleware${BS}ThrottleRequests:60,1`, 'throttle:60,1'],
  [`Illuminate${BS}Auth${BS}Middleware${BS}Authenticate:sanctum`, 'auth:sanctum'],
  [`App${BS}Http${BS}Middleware${BS}Authenticate:sanctum`, 'auth:sanctum'],
];

// Laravel 7's route:list expands groups; Laravel 13 shows group names. Fold the legacy group
// contents (as defined in the old App\Http\Kernel) back into 'api' / 'web'.
const GROUPS = {
  api: ['throttle:60,1', 'bindings'],
  web: [
    `App${BS}Http${BS}Middleware${BS}EncryptCookies`,
    `Illuminate${BS}Cookie${BS}Middleware${BS}AddQueuedCookiesToResponse`,
    `Illuminate${BS}Session${BS}Middleware${BS}StartSession`,
    `Illuminate${BS}View${BS}Middleware${BS}ShareErrorsFromSession`,
    `App${BS}Http${BS}Middleware${BS}VerifyCsrfToken`,
    'bindings',
  ],
};

const middlewareOf = (r) => {
  // Newline-separated (a comma would split "throttle:60,1").
  let list = (Array.isArray(r.middleware) ? r.middleware : String(r.middleware ?? '').split(/\r?\n/))
    .map((m) => m.trim())
    .filter(Boolean)
    .map((m) => ALIASES.find(([from]) => from === m)?.[1] ?? m);
  for (const [group, members] of Object.entries(GROUPS)) {
    if (members.every((m) => list.includes(m))) {
      list = [group, ...list.filter((m) => !members.includes(m))];
    }
  }
  return list.sort();
};

const describe = (r) => {
  const action = String(r.action).replace(`App${BS}Http${BS}Controllers${BS}`, '');
  return `${r.method.padEnd(9)} ${r.uri.padEnd(62)} ${action}  [${middlewareOf(r).join(',')}]`;
};

const [oldFile, newFile] = process.argv.slice(2);
const oldRoutes = JSON.parse(readFileSync(oldFile, 'utf8')).map(describe);
const newRoutes = JSON.parse(readFileSync(newFile, 'utf8')).map(describe);
const oldSet = new Set(oldRoutes);
const newSet = new Set(newRoutes);
console.log(`old: ${oldRoutes.length} routes, new: ${newRoutes.length} routes`);
let diffs = 0;
for (const r of oldRoutes) if (!newSet.has(r)) { console.log(`- ${r}`); diffs++; }
for (const r of newRoutes) if (!oldSet.has(r)) { console.log(`+ ${r}`); diffs++; }
console.log(diffs ? `${diffs} differences` : 'identical');
process.exit(diffs ? 1 : 0);
