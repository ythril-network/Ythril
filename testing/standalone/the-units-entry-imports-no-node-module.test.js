/**
 * The schema package's `./units` entry (the UCUM parser, table reader and converter) imports no Node built-in and no `zod`, through
 * its whole import graph (Q-990).
 *
 * ## The defect this prevents
 *
 * The client (the record drawer's "compares as" hint and the editors of plan D-92) converts units by the same rule the server does,
 * in the browser. The package's main entry is not browser-safe (`space-meta.ts` imports `node:util`, and `ucum-default.ts` reads the
 * shipped table with `node:fs`). An entry that is browser-safe today and imports one `node:` module tomorrow breaks the client build,
 * or tempts a copy of the converter into the client.
 *
 * ## What is held
 *
 * - `schema/package.json` exports `./units` with its types and its import.
 * - The import graph of the built entry (`schema/dist/units.js`), followed through every relative static import, re-export and
 *   literal dynamic import, holds no `node:` specifier, no bare Node built-in, no `zod` and no other package, and holds `ucum.js`.
 * - The walker is proven on the main entry's `ucum-default.js`, where it must find a `node:` module, so a walker that reads nothing
 *   cannot pass.
 *
 * Run: node --test testing/standalone/the-units-entry-imports-no-node-module.test.js
 * (requires a prior `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { stripComments } from './_strip-comments.mjs';

const ROOT = process.cwd();
const DIST = join(ROOT, 'schema/dist');

/** Every module specifier the built file at `entry` reaches, followed through relative imports. A pattern built per call. */
function importGraph(entry) {
  const files = new Set();
  const bare = [];
  const queue = [resolve(entry)];
  while (queue.length) {
    const file = queue.shift();
    if (files.has(file)) continue;
    files.add(file);
    const src = stripComments(readFileSync(file, 'utf8'));
    const specifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g;
    for (const m of src.matchAll(specifier)) {
      const spec = m[2];
      if (spec.startsWith('.')) queue.push(resolve(dirname(file), spec));
      else bare.push({ spec, file: file.slice(ROOT.length + 1).replace(/\\/g, '/') });
    }
  }
  return { files: [...files], bare };
}

const isNodeBuiltin = spec => spec.startsWith('node:') || builtinModules.includes(spec.split('/')[0]);

describe('the units entry imports no node module', () => {
  it('the package exports ./units', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'schema/package.json'), 'utf8'));
    assert.deepEqual(pkg.exports['./units'], { types: './dist/units.d.ts', import: './dist/units.js' });
  });

  it('the walker finds a node: module in the main entry\'s ucum-default.js, so it reads what it walks', () => {
    const entry = join(DIST, 'ucum-default.js');
    assert.ok(existsSync(entry), 'schema/dist/ucum-default.js is not built');
    const specs = importGraph(entry).bare.map(b => b.spec);
    assert.ok(specs.some(isNodeBuiltin), `found ${specs.join(', ')}`);
  });

  it('its import graph holds ucum.js and no node: module, no Node built-in, no zod and no other package', () => {
    const entry = join(DIST, 'units.js');
    assert.ok(existsSync(entry), 'schema/dist/units.js is not built: the entry does not exist');
    const { files, bare } = importGraph(entry);
    const names = files.map(f => f.slice(DIST.length + 1).replace(/\\/g, '/')).sort();
    assert.ok(names.includes('ucum.js'), `the graph lacks ucum.js: ${names.join(', ')}`);
    assert.ok(!names.includes('ucum-default.js'), 'the units entry reaches the Node reader of the shipped table');
    assert.deepEqual(bare.filter(b => isNodeBuiltin(b.spec)), [], 'a Node built-in reached the units entry');
    assert.deepEqual(bare.filter(b => b.spec === 'zod' || b.spec.startsWith('zod/')), [], 'zod reached the units entry');
    assert.deepEqual(bare, [], 'the units entry imports a package');
  });
});
