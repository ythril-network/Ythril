/**
 * The schema package's `./companions` entry (the language-tag reader, the companion-key rule and
 * the subtag list) imports no Node built-in and no `zod`, through its whole import graph (Q-989).
 *
 * ## The defect this prevents
 *
 * The client (editor work of plan D-92) must read companion keys by the same rule the server does, in the browser. The package's main
 * entry is not browser-safe (`space-meta.ts` imports `node:util`) and pulls zod. An entry that is browser-safe today and imports one
 * `node:` module tomorrow (a helper moved, a re-export widened) breaks the client build, or tempts a copy of the rule into the client.
 *
 * ## What is held
 *
 * - `schema/package.json` exports `./companions` with its types and its import.
 * - The import graph of the built entry (`schema/dist/companions.js`, types already erased), followed through every relative static
 *   import, re-export and literal dynamic import, holds no `node:` specifier, no bare Node built-in and no `zod`; in fact no bare
 *   specifier at all.
 * - The walker is proven on the main entry's `space-meta.js`, where it must find `node:util` and `zod`, so a walker that reads nothing
 *   cannot pass.
 *
 * Run: node --test testing/standalone/the-companions-entry-imports-no-node-module.test.js
 * (requires a prior `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { importGraph, isNodeBuiltin } from './_import-graph.mjs';

const ROOT = process.cwd();
const DIST = join(ROOT, 'schema/dist');

describe('the companions entry imports no node module', () => {
  it('the package exports ./companions', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'schema/package.json'), 'utf8'));
    assert.deepEqual(pkg.exports['./companions'], { types: './dist/companions.d.ts', import: './dist/companions.js' });
  });

  it('the walker finds node:util and zod in the main entry\'s space-meta.js, so it reads what it walks', () => {
    const { bare } = importGraph(join(DIST, 'space-meta.js'));
    const specs = bare.map(b => b.spec);
    assert.ok(specs.includes('node:util'), `found ${specs.join(', ')}`);
    assert.ok(specs.includes('zod'), `found ${specs.join(', ')}`);
  });

  it('its import graph holds no node: module, no Node built-in, no zod and no other package', () => {
    const entry = join(DIST, 'companions.js');
    assert.ok(existsSync(entry), 'schema/dist/companions.js is not built: the entry does not exist');
    const { files, bare } = importGraph(entry);
    const names = files.map(f => f.slice(DIST.length + 1).replace(/\\/g, '/')).sort();
    for (const want of ['companion-keys.js', 'language-tag.js', 'language-subtags.js']) assert.ok(names.includes(want), `the graph lacks ${want}: ${names.join(', ')}`);
    assert.deepEqual(bare.filter(b => isNodeBuiltin(b.spec)), [], 'a Node built-in reached the companions entry');
    assert.deepEqual(bare.filter(b => b.spec === 'zod' || b.spec.startsWith('zod/')), [], 'zod reached the companions entry');
    assert.deepEqual(bare, [], 'the companions entry imports a package');
  });
});
