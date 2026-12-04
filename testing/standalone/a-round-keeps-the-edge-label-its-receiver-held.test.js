/**
 * A passed round that contradicts an edge-label declaration its receiver ALREADY HOLDS drops the round's part and keeps the held one, and names
 * what it dropped (`Q-765`, `Q-775`; C3 fix round 3, Ha).
 *
 * ## The rule
 *
 * A round's merged map is judged whole (`labelDeclarationIssues`), and a contradiction ACROSS labels is flagged on the label that names the other one.
 * The receiver holds `knows.inverseOf: 'known'`; a round that adds a label `known` makes `knows` the flagged one, and the field dropped was the
 * stored one, from a type the round never carried: the stored side lost to the round. The round's own newly introduced part is what goes, and the
 * held declaration stays; both are named either way.
 *
 * ## The rows
 *
 * - NAMES A LABEL: the round adds `known` beside the held `knows.inverseOf: 'known'`: the label `known` is left out, `knows` is unchanged.
 * - CLAIMED TWICE: the round adds `acquaintance` with `inverseOf: 'known'`, a name the held `knows` already claims: the round's `inverseOf` is left out.
 * - Both on a round with no provenance (applied wholesale), and on one with.
 * - The controls: a round carrying both labels (nothing held) keeps the old outcome, the field of the label naming the other goes; and a round
 *   that re-declares the held label itself with a contradiction drops that field, as it always did.
 *
 * Run: node --test testing/standalone/a-round-keeps-the-edge-label-its-receiver-held.test.js   (after `npm run build --workspace=server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let parseMetaRound;

const HELD = { version: 3, updatedAt: '2026-07-01T00:00:00.000Z', typeSchemas: { edge: { knows: { inverseOf: 'known' } } } };

const withProvenance = (typeSchemas) => ({ pendingMeta: { typeSchemas }, metaChangedFields: ['typeSchemas'], baseMetaVersion: 3, metaBase: {} });
const wholesale = (edges) => ({ pendingMeta: { ...HELD, typeSchemas: { edge: { ...HELD.typeSchemas.edge, ...edges } } } });
const SHAPES = [
  ['a round with provenance', (edges) => withProvenance({ edge: edges })],
  ['a legacy wholesale round', wholesale],
];

describe('a round that contradicts a label its receiver holds loses its own part', () => {
  before(async () => { ({ parseMetaRound } = await import('../../server/dist/sync/meta-round-merge.js')); });

  for (const [shape, round] of SHAPES) {
    describe(shape, () => {
      it('a label added that the held inverseOf names: the label is left out and named, the held declaration stays', () => {
        const out = parseMetaRound(HELD, round({ known: {} }));
        assert.equal(out.ok, true, JSON.stringify(out));
        assert.deepEqual(out.meta.typeSchemas.edge.knows, { inverseOf: 'known' }, `the held declaration was changed: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
        assert.equal(out.meta.typeSchemas.edge.known, undefined, 'the round\'s label was stored beside the declaration that names it');
        assert.deepEqual(out.contradictory, ['edge:known'], `the dropped part is not named: ${JSON.stringify(out.contradictory)}`);
      });

      it('an inverse name a held label already claims: the round\'s claim is left out and named, the held one stays', () => {
        const out = parseMetaRound(HELD, round({ acquaintance: { inverseOf: 'known' } }));
        assert.equal(out.ok, true, JSON.stringify(out));
        assert.deepEqual(out.meta.typeSchemas.edge.knows, { inverseOf: 'known' }, `the held declaration was changed: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
        assert.equal(out.meta.typeSchemas.edge.acquaintance?.inverseOf, undefined, 'the round\'s claim was stored beside the held one');
        assert.deepEqual(out.contradictory, ['edge:acquaintance.inverseOf'], JSON.stringify(out.contradictory));
      });
    });
  }

  it('control: a round that carries both labels, with nothing held for either, drops the declaration that names the other (as before)', () => {
    const out = parseMetaRound({ version: 3, updatedAt: HELD.updatedAt }, { pendingMeta: { typeSchemas: { edge: { knows: { inverseOf: 'known' }, known: {} } } },
      metaChangedFields: ['typeSchemas'], baseMetaVersion: 3, metaBase: {} });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.meta.typeSchemas.edge.knows.inverseOf, undefined);
    assert.ok(out.meta.typeSchemas.edge.known !== undefined);
    assert.deepEqual(out.contradictory, ['edge:knows.inverseOf']);
  });

  it('control: a round that re-declares the held label with a contradiction drops that field', () => {
    const out = parseMetaRound(HELD, withProvenance({ edge: { knows: { inverseOf: 'known', symmetric: true } } }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge.knows, { inverseOf: 'known' });
    assert.deepEqual(out.contradictory, ['edge:knows.symmetric']);
  });
});
