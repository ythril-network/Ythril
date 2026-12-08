/**
 * A passed round settles a contradiction across labels for the member's OWN definitions too, not only for the labels its base held (`Q-765`,
 * `Q-775`; bundle-276 final review, SU1).
 *
 * ## What it prevents
 *
 * A round with a base (`metaBase`) settles a contradiction across labels against what its base holds: the held side stays and what the round
 * introduced goes (`a-round-keeps-the-edge-label-its-receiver-held`). A label the member declared in its OWN definitions after that base was
 * taken (the vote takes days) is in no base, so a round that introduces the label that member's declaration names was settled the other way: the
 * declaration of the member's own label was dropped from its own meta, and the round's label stored.
 *
 * ## The rule
 *
 * The member's own definitions are the member's alone: nothing else stores them, so what they hold unchanged is no order a round could be
 * applied in (`the-order-passed-rounds-arrive-in-decides-nothing-a-member-stores` holds for a LAYER, which every member stores). A round the
 * member applies to its own definitions (the proposer's own edit, `planPassedMetaChange`) treats the labels they hold as held, beside its base.
 * A layer is still judged by the round's base alone.
 *
 * ## The rows
 *
 * - NAMES A LABEL: the member's own `knows.inverseOf: 'known'`, declared after the base, and a round that adds the label `known`: the round's
 *   label is left out and named, the member's declaration stays.
 * - CLAIMED TWICE: the member's own `knows.inverseOf: 'known'` and a round whose new label `acquaintance` claims the same name: the round's claim
 *   is left out and named.
 * - The control: the same round over a LAYER (no `own` flag) keeps the old outcome, the declaration goes, the same on every member.
 *
 * Run: node --test testing/standalone/a-round-keeps-the-label-its-member-declared-after-the-base.test.js   (after `npm run build --workspace=server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let parseMetaRound;

const OWN = { version: 3, updatedAt: '2026-07-01T00:00:00.000Z', typeSchemas: { edge: { knows: { inverseOf: 'known' } } } };
// The round's base holds nothing of `knows`: the member declared it after the proposal was taken.
const round = (edges) => ({ pendingMeta: { typeSchemas: { edge: edges } }, metaChangedFields: ['typeSchemas'], baseMetaVersion: 3, metaBase: {} });

describe('a passed round keeps the label its member declared after the base', () => {
  before(async () => { ({ parseMetaRound } = await import('../../server/dist/sync/meta-round-merge.js')); });

  it('a label added that the member\'s own inverseOf names: the round\'s label is left out and named, the declaration stays', () => {
    const out = parseMetaRound(OWN, round({ known: {} }), { ownDefinitions: true });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge.knows, { inverseOf: 'known' }, `the member's own declaration was changed: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.equal(out.meta.typeSchemas.edge.known, undefined, 'the round\'s label was stored beside the declaration that names it');
    assert.deepEqual(out.contradictory, ['edge:known'], JSON.stringify(out.contradictory));
  });

  it('an inverse name the member\'s own label claims: the round\'s claim is left out and named, the declaration stays', () => {
    const out = parseMetaRound(OWN, round({ acquaintance: { inverseOf: 'known' } }), { ownDefinitions: true });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge.knows, { inverseOf: 'known' }, `the member's own declaration was changed: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.equal(out.meta.typeSchemas.edge.acquaintance?.inverseOf, undefined, 'the round\'s claim was stored beside the member\'s');
    assert.deepEqual(out.contradictory, ['edge:acquaintance.inverseOf'], JSON.stringify(out.contradictory));
  });

  it('control: over a layer (the definitions every member stores) the round\'s base alone decides, as before', () => {
    const out = parseMetaRound(OWN, round({ known: {} }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.ok(out.meta.typeSchemas.edge.known !== undefined, 'a layer was settled against what one member held');
    assert.equal(out.meta.typeSchemas.edge.knows?.inverseOf, undefined);
    assert.deepEqual(out.contradictory, ['edge:knows.inverseOf'], JSON.stringify(out.contradictory));
  });
});
