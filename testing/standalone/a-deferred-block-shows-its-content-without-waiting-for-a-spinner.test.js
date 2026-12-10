/**
 * Every `@loading` block of a deferred view in the client names `after`, so content whose code is already there shows at once.
 *
 * `@loading (minimum 200ms)` alone shows the placeholder for at least 200 ms however fast the deferred code arrives: the browser had
 * the chunk cached, and every open of the Graph tab still waited 200 ms before the tab existed (bundle-442 bench: the cached 20k open
 * started its read at 319 ms and missed its 500 ms budget). With `after 100ms` the placeholder appears only when the code takes longer
 * than that, and `minimum` then keeps it from flashing.
 *
 * The sources are the client's tracked and untracked `.ts` and `.html` files, so a block added in the same change is read too.
 *
 * Run: node --test testing/standalone/a-deferred-block-shows-its-content-without-waiting-for-a-spinner.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources } from './_sources.mjs';

/** Each `@loading (...)` block's parameters that name no `after`, with its line. */
export function loadingWithoutAfter(src) {
  const out = [];
  for (const m of src.matchAll(/@loading\s*\(([^)]*)\)/g)) {
    if (/\bafter\b/.test(m[1])) continue;
    out.push({ line: src.slice(0, m.index).split('\n').length, params: m[1].trim() });
  }
  return out;
}

function clientSources() {
  return readTrackedSources('client/src', { ext: ['.ts', '.html'], specs: false, untracked: true });
}

describe('a deferred block shows its content without waiting for a spinner', () => {
  it('reads a block with no after as one, and a block with after as none (planted)', () => {
    assert.deepEqual(loadingWithoutAfter('x\n} @loading (minimum 200ms) { <span></span> }'), [{ line: 2, params: 'minimum 200ms' }]);
    assert.deepEqual(loadingWithoutAfter('} @loading (after 100ms; minimum 200ms) { <span></span> }'), []);
    assert.deepEqual(loadingWithoutAfter('} @loading { <span></span> }'), []);
  });

  it('finds no @loading block in the client that holds its content for a minimum with no after', () => {
    const found = [];
    for (const { file, text } of clientSources()) for (const b of loadingWithoutAfter(text)) found.push(`${file}:${b.line} @loading (${b.params})`);
    assert.deepEqual(found, [], `these deferred blocks show their placeholder for the minimum even when the code is cached; write @loading (after 100ms; ${'<'}their params>):\n${found.join('\n')}`);
  });
});
