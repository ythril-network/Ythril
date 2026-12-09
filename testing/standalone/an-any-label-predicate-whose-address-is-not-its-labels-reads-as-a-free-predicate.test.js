/**
 * A predicate slot that holds several edge labels (`anyLabelOf`) is read as those labels' edges only while each alternative's address is the address
 * its label resolves to; otherwise the pattern is read as one with its predicate free (bundle-277 final review, K5; `anyLabelFinds`' null fallback,
 * F1).
 *
 * ## The defect this prevents
 *
 * The narrowed read of a label set trusts the labels it is given. A slot whose alternative names an address that is not the label's own would be
 * narrowed to edges of a label that never states that address, and the statements of the address it does name would be missed. The fallback reads
 * the pattern with a free predicate (every row of a bound end), so nothing is lost; a case that fails when the fallback goes pins it.
 *
 * ## What this spec holds
 *
 * - Control: alternatives at their labels' own addresses read one find of the edges of those labels, `$in` for two and the label itself for one,
 *   with the bound end as `from`.
 * - An alternative at another address reads as the pattern with its predicate free, for a bound subject and for a bound object.
 * - No alternative reads no find, as a pattern with no label to read.
 *
 * Run: node --test testing/standalone/an-any-label-predicate-whose-address-is-not-its-labels-reads-as-a-free-predicate.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { quadCandidates, anyLabelOf } = await import('../../server/dist/rdf/quad-candidates.js');
const { resolveTermIri } = await import('../../server/dist/rdf/term-iri.js');

const BASE = 'https://ythril.example.org/ld/space-1/';
const VOCAB = `${BASE}vocab/`;
const meta = { rdf: { enabled: true, base: BASE, vocab: VOCAB, baseEpoch: 0 }, typeSchemas: { edge: { knows: {}, likes: {} } } };
const member = { meta };
const named = (value) => ({ termType: 'NamedNode', value });
const record = named(`${BASE}entity/a1`);
const own = (label) => [resolveTermIri(meta, 'edge', label), label];

describe('an any-label predicate whose address is not its label\'s reads as a free predicate', () => {
  it('control: alternatives at their labels\' own addresses are one find of those labels\' edges from the bound end', () => {
    const two = quadCandidates([record, anyLabelOf([own('knows'), own('likes')]), undefined, undefined], member);
    assert.deepEqual(two, [{ kind: 'edge', filter: { label: { $in: ['knows', 'likes'] }, from: 'a1' }, walk: false }]);
    const one = quadCandidates([record, anyLabelOf([own('knows')]), undefined, undefined], member);
    assert.deepEqual(one, [{ kind: 'edge', filter: { label: 'knows', from: 'a1' }, walk: false }]);
    const toEnd = quadCandidates([undefined, anyLabelOf([own('knows')]), record, undefined], member);
    assert.deepEqual(toEnd, [{ kind: 'edge', filter: { label: 'knows', to: 'a1' }, walk: false }]);
  });

  it('an alternative at an address that is not its label\'s is read as the pattern with its predicate free, from a bound subject and to a bound object', () => {
    const wrong = anyLabelOf([own('knows'), ['https://elsewhere.example.org/vocab/likes', 'likes']]);
    assert.deepEqual(quadCandidates([record, wrong, undefined, undefined], member), quadCandidates([record, undefined, undefined, undefined], member));
    assert.deepEqual(quadCandidates([undefined, wrong, record, undefined], member), quadCandidates([undefined, undefined, record, undefined], member));
    const narrowed = quadCandidates([record, anyLabelOf([own('knows')]), undefined, undefined], member);
    assert.notDeepEqual(quadCandidates([record, wrong, undefined, undefined], member), narrowed, 'the fallback must read more than the narrowed find');
  });

  it('no alternative is a pattern with no label to read: no find', () => {
    assert.deepEqual(quadCandidates([record, anyLabelOf([]), undefined, undefined], member), []);
  });
});
