/**
 * A triplet key is read back by `statementOfTripletKey`, the function beside `tripletKey` that makes it (bundle-277, Q-1099, finding Q8 = L7).
 *
 * ## The rule
 *
 * (The module is `triplet-keys.ts`; `quads-to-ops.ts` re-exports the names its callers know.)
 *
 * `tripletKey(subject, predicate, object)` is a JSON text of the subject's key, the predicate and the object's key (`_:<id>` for a blank node, the
 * address otherwise). Whoever needs the statement back (the import's triplet sets read its label) asks `statementOfTripletKey`, which answers
 * `{ subject, predicate, object }` with an address, or null for the end of a blank node, and never parses the key or its `_:` form itself.
 *
 * ## Seen red
 *
 * Expected before the fix: `server/dist/rdf/quads-to-ops.js does not export statementOfTripletKey`.
 *
 * Run: npm run build:server, then
 *      node --test testing/standalone/a-triplet-key-is-read-back-by-the-function-beside-its-maker.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';

const mod = await import('../../server/dist/rdf/triplet-keys.js').catch(() => ({}));
const iri = (value) => ({ kind: 'iri', value });
const blank = (id) => ({ kind: 'blank', id });

describe('a triplet key is read back by the function beside its maker', () => {
  it('statementOfTripletKey gives back what tripletKey was made from, a blank end as null', () => {
    assert.equal(typeof mod.statementOfTripletKey, 'function', 'server/dist/rdf/triplet-keys.js does not export statementOfTripletKey');
    const key = mod.tripletKey(iri('urn:a'), iri('urn:p'), iri('urn:b'));
    assert.deepEqual(mod.statementOfTripletKey(key), { subject: 'urn:a', predicate: 'urn:p', object: 'urn:b' });
    const withBlank = mod.tripletKey(blank('x1'), iri('urn:p'), blank('x2'));
    assert.deepEqual(mod.statementOfTripletKey(withBlank), { subject: null, predicate: 'urn:p', object: null }, 'a blank node was read as an address');
  });

  it('no module reads a triplet key by hand: the `_:` prefix of a key is tested in triplet-keys.ts only', () => {
    const sources = readTrackedSources(['server/src/rdf'], { floor: 20 });
    const hand = sources.filter(s => !s.file.includes('/star/') && s.file !== 'server/src/rdf/triplet-keys.ts' && /startsWith\(\s*['"`]_:['"`]\s*\)/.test(s.text)).map(s => s.file);
    assert.deepEqual(hand, [], `modules that read a key's \`_:\` form themselves: ${hand.join(', ')}`);
  });
});
