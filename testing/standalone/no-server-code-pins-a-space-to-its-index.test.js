/**
 * No server code pins a space's reads to its index (`pinIndexReads`, Q-961).
 *
 * ## The defect it prevents
 *
 * `pinIndexReads` (`server/src/rdf/triple-index/read.ts`) makes every verdict of a space answer `index` without the barrier, so the
 * existing engine reads an index that may not hold every acknowledged write. It exists for the star-door specs alone, which write into
 * a space's index without its records (`testing/standalone/_star-path.mjs` `applyRecords`). A server caller would break the rule that
 * every acknowledged write is in every answer, and no answer-comparing spec would see it, because the pinned answer and the star
 * path's would agree.
 *
 * ## What it holds
 *
 * Under `server/src`, the name `pinIndexReads` appears in `rdf/triple-index/read.ts` only, where it is defined. A planted caller is
 * found (the positive control), so the scan cannot pass by reading nothing.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../server/src', import.meta.url));
const HOME = ['rdf', 'triple-index', 'read.ts'].join('/');
const NAME = ['pin', 'IndexReads'].join('');

/** Every `.ts` file under `dir`, as `{ path, text }` with `path` relative to `server/src` and `/`-separated. */
function sources(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) out.push(...sources(full));
    else if (e.name.endsWith('.ts')) out.push({ path: relative(ROOT, full).split(sep).join('/'), text: readFileSync(full, 'utf8') });
  }
  return out;
}

/** The files of `files` other than the home file that name the pin. */
const callers = (files) => files.filter(f => f.path !== HOME && new RegExp(`\\b${NAME}\\b`).test(f.text)).map(f => f.path);

test('the pin is defined in the triple index read module', () => {
  const home = sources(ROOT).find(f => f.path === HOME);
  assert.ok(home, `${HOME} exists`);
  assert.match(home.text, new RegExp(`export function ${NAME}\\(`), `${HOME} defines ${NAME}`);
});

test('no other server file names the pin', () => {
  const files = sources(ROOT);
  assert.ok(files.length > 100, `the scan read the server's sources (${files.length} files)`);
  assert.deepEqual(callers(files), [], `server code that pins a space's reads to its index: only the specs may (${NAME})`);
});

test('a planted caller is found', () => {
  const planted = [{ path: 'rdf/sparql/planted.ts', text: `import { ${NAME} } from '../triple-index/read.js';\n${NAME}('s');` }];
  assert.deepEqual(callers(planted), ['rdf/sparql/planted.ts']);
});
