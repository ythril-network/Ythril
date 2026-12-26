/** Every installed copy of a package in the lock file, at any depth: what a test asks that holds a package at or above a fixed version. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { REPO_ROOT } from './_sources.mjs';

/** @returns {{ path: string, name: string, version: string, dev: boolean }[]}  `dev`: only our own tools use it, so no image holds it */
export function lockCopies() {
  const lock = JSON.parse(readFileSync(join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  return Object.entries(lock.packages)
    .filter(([path]) => path.includes('node_modules/'))
    .map(([path, entry]) => ({ path, name: entry.name ?? path.split('node_modules/').at(-1), version: entry.version, dev: entry.dev === true }));
}

/** Is `version` lower than `floor`? A pre-release of the floor itself counts as lower. */
export function isBelow(version, floor) {
  const [a, b] = [version, floor].map((v) => v.split('-')[0].split('.').map(Number));
  const at = a.findIndex((n, i) => n !== b[i]);
  return at === -1 ? version.includes('-') : a[at] < b[at];
}
