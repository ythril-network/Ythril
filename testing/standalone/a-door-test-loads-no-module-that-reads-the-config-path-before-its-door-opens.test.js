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
 * contain `config/loader.ts`. A helper that sets the config path at its top level protects only what runs after it: a static import written before
 * the helper's import is exposed, and a top-level `await import` is protected by any such helper (every static import runs first). Imports over
 * several lines count. The closure walker and the order rule are pure, and their own cases plant a chain that reaches the loader and each order.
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
/**
 * A static import of a built server module, at column 0, on one line or over several (`import {\n a,\n b\n} from '../../server/dist/x.js'`), or with no
 * binding at all (`import '../../server/dist/x.js'`). `import type` is erased when compiled and is left out. Static imports are evaluated in text
 * order, before any statement of the file.
 */
const STATIC_DIST = /^import\b(?!\s+type\b)(?:[^;'"]*?\sfrom)?\s*['"]\.\.\/\.\.\/server\/dist\/([^'"]+)\.js['"]/gm;
/** A top-level `await import('../../server/dist/x.js')`, at column 0, bound or not, on one line or over several: it runs after every static import. */
const DYNAMIC_DIST = /^(?:(?:const|let|var)\s+(?:\w+|\{[^{}]*\}|\[[^\[\]]*\])\s*=\s*)?await\s+import\s*\(\s*['"]\.\.\/\.\.\/server\/dist\/([^'"]+)\.js['"]/gm;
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

/**
 * The built modules a test file imports at its top level before the config path is set, in the order the engine runs them: `{ path, how }` of each
 * static import that comes before the first import of a helper that sets the path (or when there is none), and of each top-level `await import` when
 * no static import of such a helper exists (every static import runs before any statement). A helper import only protects what follows it. Pure: the
 * only input besides the text is `read`.
 */
export function distImportsBeforePath(text, dir, read) {
  const setters = [...text.matchAll(HELPER_IMPORT)].filter(m => helperSetsPath(m[0], dir, read)).map(m => m.index);
  const firstSetter = setters.length > 0 ? Math.min(...setters) : Infinity;
  const exposed = [];
  for (const m of text.matchAll(STATIC_DIST)) if (m.index < firstSetter) exposed.push({ path: m[1], how: 'a static import before the helper that sets the path' });
  if (firstSetter === Infinity) for (const m of text.matchAll(DYNAMIC_DIST)) exposed.push({ path: m[1], how: 'a top-level await import, with no helper that sets the path' });
  return exposed;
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

  it('the patterns read a planted top-level import of a built module, on one line or over several, and not one inside a function or a type import', () => {
    const planted = [
      "const m = await import('../../server/dist/rdf/x.js');",
      "import { y } from '../../server/dist/rdf/y.js';",
      "import {\n  a,\n  b,\n} from '../../server/dist/rdf/multi.js';",
      "import '../../server/dist/rdf/bare.js';",
      "import type { T } from '../../server/dist/rdf/types.js';",
      "const {\n  p,\n  q,\n} = await import('../../server/dist/rdf/dyn-multi.js');",
      "  const inner = await import('../../server/dist/rdf/z.js');",
      "const DOORS = {\n  restore: async () => {\n    const { g } = await import('../../server/dist/rdf/nested.js');\n  },\n};",
    ].join('\n');
    assert.deepEqual([...planted.matchAll(STATIC_DIST)].map(m => m[1]), ['rdf/y', 'rdf/multi', 'rdf/bare']);
    assert.deepEqual([...planted.matchAll(DYNAMIC_DIST)].map(m => m[1]), ['rdf/x', 'rdf/dyn-multi']);
  });

  it('a helper that sets the config path protects only what runs after it (its own cases)', () => {
    const files = new Map([
      ['testing/standalone/_sets.mjs', "process.env['CONFIG_PATH'] = '/x';\n"],
      ['testing/standalone/_plain.mjs', 'export const x = 1;\n'],
    ]);
    const read = (p) => files.get(p) ?? null;
    const dir = 'testing/standalone';
    const exposed = (text) => distImportsBeforePath(text, dir, read).map(e => e.path);
    const reach = "import {\n  a,\n} from '../../server/dist/rdf/x.js';\n";
    assert.deepEqual(exposed(reach), ['rdf/x'], 'a multi-line static import with no helper is exposed');
    assert.deepEqual(exposed(`import { d } from './_plain.mjs';\n${reach}`), ['rdf/x'], 'a helper that does not set the path protects nothing');
    assert.deepEqual(exposed(`${reach}import { d } from './_sets.mjs';\n`), ['rdf/x'], 'a setter imported after the module does not protect it');
    assert.deepEqual(exposed(`import { d } from './_sets.mjs';\n${reach}`), [], 'a setter imported before the module protects it');
    const dynamic = "const m = await import('../../server/dist/rdf/y.js');\n";
    assert.deepEqual(exposed(dynamic), ['rdf/y'], 'a top-level await import with no setter is exposed');
    assert.deepEqual(exposed(`${dynamic}import { d } from './_sets.mjs';\n`), [], 'a top-level await import runs after every static import, so a later-written setter protects it');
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
    let importsBuilt = 0;
    for (const file of files) {
      const text = readFileSync(join(REPO_ROOT, file), 'utf8');
      if (!OPENS_A_DOOR.test(text)) continue;
      doorTests++;
      if ([...text.matchAll(STATIC_DIST)].length + [...text.matchAll(DYNAMIC_DIST)].length > 0) importsBuilt++;
      for (const e of distImportsBeforePath(text, 'testing/standalone', readSource)) {
        const chain = chainTo(`server/src/${e.path}.ts`, LOADER, readSource);
        if (chain !== null) wrong.push(`${file}: imports server/dist/${e.path}.js at its top level (${e.how}), which reaches the config loader through ${chain.join(' -> ')}`);
      }
    }
    assert.ok(doorTests >= 20, `the scan found ${doorTests} door tests: the opener pattern reads none`);
    assert.ok(importsBuilt >= 5, `only ${importsBuilt} of ${doorTests} door tests import a built module at their top level: the import patterns read nearly none`);
    assert.deepEqual(wrong, [], wrong.join('\n'));
  });
});
