/**
 * A fire-and-forget `void import(...)` stands only where nobody has a reason to wait on its work.
 *
 * ## The defect (bundle-276, carry M1)
 *
 * `removeSpaceFromNetwork` started the schema rebuild a leave owes with `void import('../spaces/effective-meta.js').then(...)`: the
 * caller was given no handle, so the one spec that needs the rebuilt schema polled for it with a deadline. A `void import(` is a promise
 * nobody can await, and the next place that needs its result has to poll, sleep or race it.
 *
 * ## The rule, over the whole set
 *
 * Every `void import(` in the server's and the schema package's code appears only in a file of the allowlist beside this file, as many
 * times as its row says. The rows are the sites judged to be best effort that no caller waits on (the duplicate scans, the snapshot
 * keep); a site that a caller or a spec waits on keeps its promise and exports a function that hands it back (`rebuiltAfterLeaving`).
 * A new `void import(` is refused here until it is judged, in a row with its reason and a review date.
 *
 * Run: node --test testing/standalone/a-void-import-is-allowed-only-where-no-caller-waits-on-it.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const ALLOW = JSON.parse(readFileSync(new URL('./a-void-import-is-allowed-only-where-no-caller-waits-on-it.allow.json', import.meta.url), 'utf8')).entries;

/** How many `void import(` a source holds, comments out (a docblock that quotes one is not one). */
export function voidImportsIn(src) {
  return (stripComments(src).match(/\bvoid\s+import\s*\(/g) ?? []).length;
}

/** The sites of `files` ({ file, text }) the allowlist does not cover: `file: n found, m allowed`. */
export function uncoveredVoidImports(files, allow) {
  const allowed = new Map(allow.map(e => [e.file, e.count]));
  const out = [];
  for (const { file, text } of files) {
    const n = voidImportsIn(text);
    if (n > (allowed.get(file) ?? 0)) out.push(`${file}: ${n} found, ${allowed.get(file) ?? 0} allowed`);
  }
  return out;
}

describe('a void import() stands only where no caller waits on its work', () => {
  const files = readTrackedSources(SERVER_CODE_ROOTS);

  it('finds the sources it is about (floor)', () => {
    assert.ok(files.length >= 300, `only ${files.length} sources found under ${SERVER_CODE_ROOTS.join(', ')}: re-anchor the scan`);
  });

  it('every void import( is in a file, and a number, the allowlist names', () => {
    assert.deepEqual(uncoveredVoidImports(files, ALLOW), [],
      'keep the promise instead and export a function that hands it back (rebuiltAfterLeaving); a site no caller can need to wait on is a row of the allowlist, with its reason');
  });

  it('every allowlist row has a reason, a review date not passed, and still names its sites', () => {
    const today = new Date().toISOString().slice(0, 10);
    const held = new Map(files.map(f => [f.file, voidImportsIn(f.text)]));
    for (const e of ALLOW) {
      assert.ok(typeof e.reason === 'string' && e.reason.length > 20, `${e.file}: no reason`);
      assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(e.reviewBy ?? '') && e.reviewBy >= today, `${e.file} is past its review date (${e.reviewBy})`);
      assert.equal(held.get(e.file), e.count, `${e.file} holds ${held.get(e.file)} void import( and its row says ${e.count}: lower or remove the row`);
    }
  });

  it('the gate is red for a planted void import in a file the allowlist does not name, and for one more in a file it does', () => {
    const planted = "export function leave() { void import('./x.js').then(m => m.run()); }\n";
    assert.deepEqual(uncoveredVoidImports([{ file: 'server/src/a/planted.ts', text: planted }], ALLOW), ['server/src/a/planted.ts: 1 found, 0 allowed']);
    const [row] = ALLOW;
    assert.deepEqual(uncoveredVoidImports([{ file: row.file, text: planted.repeat(row.count + 1) }], ALLOW), [`${row.file}: ${row.count + 1} found, ${row.count} allowed`]);
    assert.deepEqual(uncoveredVoidImports([{ file: 'server/src/a/quoted.ts', text: `// void import('./x.js') is not allowed\nconst a = 1;\n` }], ALLOW), []);
  });
});
