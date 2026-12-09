/**
 * A test that opens a door imports no server module, at its top level, whose imports reach the config loader (bundle-277, V6 of the final fix round).
 *
 * ## What it prevents
 *
 * `server/src/config/loader.ts` reads `process.env.CONFIG_PATH` once, when the module loads. A door (`openPushDoor` and every opener built on it)
 * sets that variable to its own config file in its setup. A test that imported, at its top level, a server module that loads the config loader
 * (through any chain of imports) fixed the path to `/config/config.json` before the door set it, and the door's setup failed with ENOENT
 * for every case of the file: the type-pattern suite of bundle-277 ran none of its seven cases. Import such a module in a hook or a case, after
 * the door is open; read a constant from the built file's text when the fixture needs it before the door opens.
 *
 * ## What it checks
 *
 * Over every tracked `*.test.js` of this folder that calls an `open...Door(s)(` opener: each top-level `await import('../../server/dist/<p>.js')` and
 * each static `import ... from '../../server/dist/<p>.js'` is resolved to `server/src/<p>.ts`, and the closure of its relative imports must not
 * contain `config/loader.ts`. The closure walker is pure, and its own case plants a chain that reaches the loader.
 *
 * Run: node --test testing/standalone/a-door-test-loads-no-module-that-reads-the-config-path-before-its-door-opens.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, posix } from 'node:path';
import { REPO_ROOT, trackedSources } from './_sources.mjs';

const LOADER = 'server/src/config/loader.ts';
const OPENS_A_DOOR = /\bopen\w*Doors?\s*\(/;
/** A top-level import of a built server module: `await import('../../server/dist/x.js')` or `import ... from '../../server/dist/x.js'`, at column 0. */
const TOP_LEVEL_DIST = /^(?:(?:const|let|var)\s[^\n]*=\s*await\s+import|await\s+import|import\b[^\n]*\sfrom)\s*\(?\s*['"]\.\.\/\.\.\/server\/dist\/([^'"]+)\.js['"]/gm;
/** An `import type` or `export type` statement: erased when the server is compiled, so it loads nothing. */
const TYPE_ONLY = /^[ \t]*(?:import|export)\s+type\b[^;]*;/gm;
const RELATIVE =/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)['"](\.{1,2}\/[^'"]+)\.js['"]/g;

/**
 * The first chain of source files from `entry` that reaches `target`, or null. `read(path)` answers a file's text or null; paths are repo-relative.
 * Pure: the only input is `read`.
 */
export function chainTo(entry, target, read) {
  const seen = new Set([entry]);
  const queue = [[entry]];
  while (queue.length > 0) {
    const chain = queue.shift();
    const file = chain.at(-1);
    if (file === target) return chain;
    const text = read(file);
    if (text === null) continue;
    for (const m of text.replace(TYPE_ONLY, '').matchAll(RELATIVE)) {
      const next = `${posix.normalize(posix.join(posix.dirname(file), m[1]))}.ts`;
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push([...chain, next]);
    }
  }
  return null;
}

const readSource = (path) => (existsSync(join(REPO_ROOT, path)) ? readFileSync(join(REPO_ROOT, path), 'utf8') : null);

/** A helper that sets the config path itself at its top level: a test importing it has the path set before its own imports run (module order). */
const SETS_PATH_AT_IMPORT = /^process\.env\[['"]CONFIG_PATH['"]\]\s*=/m;
const HELPER_IMPORT = /\bfrom\s*['"](\.\/_[^'"]+\.mjs)['"]/g;

/** Whether the file `text` (in `dir`) imports, through helpers of this folder, one that sets the config path at its top level. `read(path)` answers a text or null. */
export function helperSetsPath(text, dir, read) {
  const seen = new Set();
  const queue = [[text, dir]];
  while (queue.length > 0) {
    const [body, from] = queue.shift();
    for (const m of body.matchAll(HELPER_IMPORT)) {
      const path = posix.normalize(posix.join(from, m[1]));
      if (seen.has(path)) continue;
      seen.add(path);
      const helper = read(path);
      if (helper === null) continue;
      if (SETS_PATH_AT_IMPORT.test(helper)) return true;
      queue.push([helper, posix.dirname(path)]);
    }
  }
  return false;
}

describe('a test that opens a door loads no module that reads the config path before the door sets it', () => {
  it('the walker finds a chain to the config loader, and none where there is none (its own case)', () => {
    const files = new Map([
      ['server/src/a.ts', "import { b } from './sub/b.js';\n"],
      ['server/src/sub/b.ts', "import { loader } from '../config/loader.js';\n"],
      ['server/src/config/loader.ts', ''],
      ['server/src/clean.ts', "import { x } from './leaf.js';\nimport type { L } from './config/loader.js';\n"],
      ['server/src/leaf.ts', 'export const x = 1;\n'],
    ]);
    const read = (p) => files.get(p) ?? null;
    assert.deepEqual(chainTo('server/src/a.ts', LOADER, read), ['server/src/a.ts', 'server/src/sub/b.ts', LOADER]);
    assert.equal(chainTo('server/src/clean.ts', LOADER, read), null);
  });

  it('the pattern reads a planted top-level import of a built module, and not one inside a function', () => {
    const planted = "const m = await import('../../server/dist/rdf/x.js');\nimport { y } from '../../server/dist/rdf/y.js';\n  const inner = await import('../../server/dist/rdf/z.js');\n";
    assert.deepEqual([...planted.matchAll(TOP_LEVEL_DIST)].map(m => m[1]), ['rdf/x', 'rdf/y']);
  });

  it('a helper that sets the config path at its top level is told from one that sets it in a function (its own case)', () => {
    const files = new Map([
      ['testing/standalone/_sets.mjs', "process.env['CONFIG_PATH'] = '/x';\n"],
      ['testing/standalone/_late.mjs', "export function open() {\n  process.env['CONFIG_PATH'] = '/x';\n}\n"],
      ['testing/standalone/_via.mjs', "import { a } from './_sets.mjs';\n"],
    ]);
    const read = (p) => files.get(p) ?? null;
    assert.equal(helperSetsPath("import { a } from './_via.mjs';", 'testing/standalone', read), true);
    assert.equal(helperSetsPath("import { a } from './_late.mjs';", 'testing/standalone', read), false);
  });

  it('no door test imports, at its top level, a server module that reaches the config loader', () => {
    const wrong = [];
    const files = trackedSources('testing/standalone', { ext: ['.test.js'], floor: 100 });
    let doorTests = 0;
    let setsItself = 0;
    for (const file of files) {
      const text = readFileSync(join(REPO_ROOT, file), 'utf8');
      if (!OPENS_A_DOOR.test(text)) continue;
      doorTests++;
      if (helperSetsPath(text, 'testing/standalone', readSource)) { setsItself++; continue; }
      for (const m of text.matchAll(TOP_LEVEL_DIST)) {
        const chain = chainTo(`server/src/${m[1]}.ts`, LOADER, readSource);
        if (chain !== null) wrong.push(`${file}: imports server/dist/${m[1]}.js at its top level, which reaches the config loader through ${chain.join(' -> ')}`);
      }
    }
    assert.ok(doorTests >= 20, `the scan found ${doorTests} door tests: the opener pattern reads none`);
    assert.ok(doorTests - setsItself >= 10, `only ${doorTests - setsItself} of ${doorTests} door tests were scanned: the helper rule skips nearly all`);
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });
});
