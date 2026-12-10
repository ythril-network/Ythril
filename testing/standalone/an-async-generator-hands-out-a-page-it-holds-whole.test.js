/**
 * No async generator in the server hands out an array it already holds one item at a time: it yields the array, and its reader loops
 * over it.
 *
 * Every step of a `for await` over an async generator is a round trip through the promise machinery, so a generator that re-yields a
 * page row by row costs one of those per row. The graph cloud's `readRows` did that with 5000-row store pages: a 20k read made about
 * 52,000 of them, and they were about a third of the read (Q-1105's A/B probe, 2026-12-10: the read stage 1056 ms as shipped, 664 ms
 * with a page handed out whole, same server, same load). A CPU profile did not show it under the read's own frames.
 *
 * The shape this refuses: `for (const x of xs) yield x;` (braces or not) inside an `async function*` or an async generator method. A
 * generator that yields something it computes per item, or reads one item per await (a stream, a cursor), is not this shape. The
 * sources are the server's and the schema package's tracked and untracked `.ts` files, comments blanked first.
 *
 * Run: node --test testing/standalone/an-async-generator-hands-out-a-page-it-holds-whole.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { blankComments } from './_strip-comments.mjs';

/** A generator's head: `function*` (async or not) or a generator method `*name(` / `async *name(`. Group 1 is `async` when it is one. */
const generatorHead = () => /(async\s+)?(?:function\s*\*|\*\s*[A-Za-z_$][\w$]*\s*\()/g;
/** The re-yield: a for-of over a held array whose body only yields the loop variable. */
const reYield = () => /for\s*\(\s*(?:const|let)\s+([A-Za-z_$][\w$]*)\s+of\s+[^)]+\)\s*(?:\{\s*yield\s+\1\s*;?\s*\}|yield\s+\1\b\s*;?)/g;

/** Each re-yield inside an async generator in `src`, with its line (the nearest generator head before it decides). */
export function itemByItemYields(src) {
  const code = blankComments(src);
  const heads = [...code.matchAll(generatorHead())].map((m) => ({ at: m.index, async: Boolean(m[1]) }));
  const out = [];
  for (const m of code.matchAll(reYield())) {
    const owner = heads.filter((h) => h.at < m.index).at(-1);
    if (!owner?.async) continue;
    out.push({ line: code.slice(0, m.index).split('\n').length, text: src.slice(m.index, m.index + m[0].length).trim() });
  }
  return out;
}

describe('an async generator hands out a page it holds whole', () => {
  it('finds a re-yield in an async generator, and none in a sync generator or one that yields per item (planted)', () => {
    const planted = 'async function* readRows() {\n  const page = await next();\n    for (const row of page.rows) yield row;\n}';
    assert.deepEqual(itemByItemYields(planted), [{ line: 3, text: 'for (const row of page.rows) yield row;' }]);
    assert.equal(itemByItemYields('class A {\n  async *pages() {\n    for (const r of rows) { yield r; }\n  }\n}').length, 1);
    assert.deepEqual(itemByItemYields('function* sync() {\n  for (const row of page.rows) yield row;\n}'), []);
    assert.deepEqual(itemByItemYields('async function* pages() {\n  yield page.rows;\n}'), []);
    assert.deepEqual(itemByItemYields('async function* q() {\n  for (const t of terms) yield quadOf(t);\n}'), []);
    assert.deepEqual(itemByItemYields('async function* q() {\n  // for (const row of page.rows) yield row;\n  yield page.rows;\n}'), []);
  });

  it('finds no async generator in the server that re-yields a held array item by item', () => {
    const found = [];
    for (const { file, text } of readTrackedSources(SERVER_CODE_ROOTS, { specs: false, untracked: true })) {
      for (const y of itemByItemYields(text)) found.push(`${file}:${y.line} ${y.text}`);
    }
    assert.deepEqual(found, [], `these async generators hand out an array they hold one item at a time; yield the array and loop over it in the reader:\n${found.join('\n')}`);
  });
});
