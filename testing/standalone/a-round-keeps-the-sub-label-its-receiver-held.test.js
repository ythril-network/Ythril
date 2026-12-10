/**
 * A passed round whose label hierarchy contradicts a declaration its OWN BASE holds (`metaBase`) drops the round's part and keeps the held one,
 * and names what it dropped (Q-778 plan, A7; the rule of a-round-keeps-the-edge-label-its-receiver-held, Q-775 C3 fix round 3, Ha).
 *
 * ## The rule
 *
 * A round's merged map is judged whole (`labelDeclarationIssues`). A hierarchy contradiction (`sub-label-cycle`, `functional-hierarchy`) is
 * named at a label the receiver held unchanged as much as at the round's, so dropping every flagged field would take the held declaration out
 * for what the round introduced. `settledAgainstHeld` settles them against held: the field the incoming map introduced goes, the held one
 * stays, and the dropped field is named.
 *
 * ## The rows
 *
 * - CYCLE: the base holds `owns.subLabelOf: ['relatedTo']`; the round makes `relatedTo` a sub-label of `owns`: the round's `relatedTo.subLabelOf`
 *   goes, `owns` is unchanged.
 * - FUNCTIONAL HIERARCHY, the sub-label introduced: the base holds a functional `spouseOf`; the round adds `partner` under it: the round's
 *   `partner.subLabelOf` goes, `spouseOf` stays functional.
 * - FUNCTIONAL HIERARCHY, the cardinality introduced: the base holds `partner` under a plain `relatedTo`; the round makes `relatedTo` functional:
 *   the round's `relatedTo.functional` goes, `partner` keeps its parent.
 * - The control: a round carrying both sides of a ring, with nothing held, drops the ring's fields as a layer's read does.
 *
 * Seen red at 3794ee33b: the round's parse does not know `subLabelOf`, so the held hierarchy is not even kept.
 *
 * Run: node --test testing/standalone/a-round-keeps-the-sub-label-its-receiver-held.test.js   (after `npm run build --workspace=server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let parseMetaRound;

const AT = '2026-07-01T00:00:00.000Z';
const heldMeta = (edge) => ({ version: 3, updatedAt: AT, typeSchemas: { edge } });
/** A round with provenance whose base is what its proposer held: `base`, and the round's changed edge types `edges`. */
const round = (base, edges) => ({ pendingMeta: { typeSchemas: { edge: edges } }, metaChangedFields: ['typeSchemas'], baseMetaVersion: 3, metaBase: { typeSchemas: { edge: base } } });

describe('a round whose hierarchy contradicts a label its proposer held loses its own part', () => {
  before(async () => { ({ parseMetaRound } = await import('../../server/dist/sync/meta-round-merge.js')); });

  it('a ring the round closes: the round\'s sub-label goes and is named, the held one stays', () => {
    const base = { relatedTo: {}, owns: { subLabelOf: ['relatedTo'] } };
    const out = parseMetaRound(heldMeta(base), round(base, { relatedTo: { subLabelOf: ['owns'] } }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge.owns, { subLabelOf: ['relatedTo'] }, `the held sub-label was changed: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.deepEqual(out.meta.typeSchemas.edge.relatedTo, {}, 'the round\'s sub-label was stored beside the held one that makes the ring');
    assert.deepEqual(out.contradictory, ['edge:relatedTo.subLabelOf'], JSON.stringify(out.contradictory));
  });

  it('a sub-label the round adds under a held functional label: the round\'s sub-label goes, the held cardinality stays', () => {
    const base = { spouseOf: { functional: true } };
    const out = parseMetaRound(heldMeta(base), round(base, { partner: { subLabelOf: ['spouseOf'], description: 'kept' } }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge.spouseOf, { functional: true }, `the held declaration was changed: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.deepEqual(out.meta.typeSchemas.edge.partner, { description: 'kept' }, 'the round\'s sub-label was stored under a functional label');
    assert.deepEqual(out.contradictory, ['edge:partner.subLabelOf'], JSON.stringify(out.contradictory));
  });

  it('a cardinality the round adds to a held parent: the round\'s functional goes, the held sub-label stays', () => {
    const base = { relatedTo: {}, partner: { subLabelOf: ['relatedTo'] } };
    const out = parseMetaRound(heldMeta(base), round(base, { relatedTo: { functional: true, description: 'kept' } }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge.partner, { subLabelOf: ['relatedTo'] }, `the held sub-label was changed: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.deepEqual(out.meta.typeSchemas.edge.relatedTo, { description: 'kept' }, 'the round\'s functional was stored on a label with a held sub-label');
    assert.deepEqual(out.contradictory, ['edge:relatedTo.functional'], JSON.stringify(out.contradictory));
  });

  // Q-778 final review R2: a ring of three whose two held members are unchanged: the round's closing member goes, both held ones stay.
  it('a ring of three the round closes: only the round\'s member goes, both held members stay', () => {
    const base = { ringA: { subLabelOf: ['ringB'] }, ringB: { subLabelOf: ['ringC'] }, ringC: {} };
    const out = parseMetaRound(heldMeta(base), round(base, { ringC: { subLabelOf: ['ringA'] } }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge, base, `a held member was dropped: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.deepEqual(out.contradictory, ['edge:ringC.subLabelOf'], JSON.stringify(out.contradictory));
  });

  // R3: a pair declared both ways has its issue at each label, so the pair is no clue to which field the round introduced; the flag is.
  it('an equivalent pair declared both ways, one flag the round adds: the flag goes, both held equivalents stay', () => {
    const base = { knows: { equivalentLabel: ['pal'] }, pal: { equivalentLabel: ['knows'] } };
    const out = parseMetaRound(heldMeta(base), round(base, { knows: { equivalentLabel: ['pal'], symmetric: true } }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge, base, `a held equivalent was dropped: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.deepEqual(out.contradictory, ['edge:knows.symmetric'], JSON.stringify(out.contradictory));
  });

  // T1: the two reasons the fix round found without a row.
  it('a flag the round adds to a label whose equivalent is held: the round\'s flag goes, the held equivalent stays', () => {
    const base = { knows: {}, pal: { equivalentLabel: ['knows'] } };
    const out = parseMetaRound(heldMeta(base), round(base, { knows: { transitive: true } }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge, base, `the held equivalent was dropped: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.deepEqual(out.contradictory, ['edge:knows.transitive'], JSON.stringify(out.contradictory));
  });

  it('endpoints the round gives a held parent outside its held sub-label\'s: the round\'s endpoints go, the held sub-label stays', () => {
    const base = { locatedIn: {}, livesIn: { subLabelOf: ['locatedIn'] } };
    const out = parseMetaRound(heldMeta(base), round(base, { locatedIn: { endpoints: { from: ['Person'], to: ['Place'] } } }));
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge, base, `the held sub-label was dropped: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.deepEqual(out.contradictory, ['edge:locatedIn.endpoints'], JSON.stringify(out.contradictory));
  });

  // T2: the round's own entity closure accepts an end that is a subtype of the parent's.
  it('a sub-label whose end is a subtype of its parent\'s end is kept, nothing is named', () => {
    const edge = { locatedIn: { endpoints: { from: ['Animal'], to: ['Place'] } }, livesIn: { subLabelOf: ['locatedIn'], endpoints: { from: ['Dog'], to: ['Place'] } } };
    const entity = { Animal: {}, Dog: { subTypeOf: ['Animal'] }, Place: {} };
    const out = parseMetaRound(heldMeta({}), { pendingMeta: { typeSchemas: { entity, edge } }, metaChangedFields: ['typeSchemas'], baseMetaVersion: 3, metaBase: {} });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge.livesIn, edge.livesIn, `the sub-label was dropped: ${JSON.stringify(out.meta.typeSchemas.edge)}`);
    assert.deepEqual(out.contradictory, [], JSON.stringify(out.contradictory));
  });

  it('control: a round that carries both sides of a ring, with nothing held, drops both ring fields', () => {
    const out = parseMetaRound({ version: 3, updatedAt: AT }, { pendingMeta: { typeSchemas: { edge: { ringA: { subLabelOf: ['ringB'] }, ringB: { subLabelOf: ['ringA'] } } } },
      metaChangedFields: ['typeSchemas'], baseMetaVersion: 3, metaBase: {} });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.deepEqual(out.meta.typeSchemas.edge, { ringA: {}, ringB: {} });
    assert.deepEqual([...out.contradictory].sort(), ['edge:ringA.subLabelOf', 'edge:ringB.subLabelOf']);
  });
});
