/**
 * Two passed rounds store the same schema layer on every member, whichever of them a member applied first (`Q-765`, `Q-775`; bundle-276 fix
 * round 6, K2).
 *
 * ## The rule
 *
 * A round's merged map is judged for contradictions across labels (`knows.inverseOf: 'known'` beside a label `known`), and a contradiction goes at
 * its FLAG, the declaration that names the other. Which side a member keeps was decided by what the member HELD (`held`, the member's current
 * meta): round R1 adds `knows{inverseOf: 'known'}`, round R2 adds the label `known`, and
 *
 * - R1 then R2 kept `knows.inverseOf` and dropped the label `known` (the held side stays),
 * - R2 then R1 kept `known` and stored `knows{}` (nothing held for `knows`).
 *
 * Two members that applied the same two passed rounds in the other order stored different layers, and nothing told either. Rounds are gossiped, so
 * the order they arrive in is no part of what the network decided: a contradiction is judged against what EVERY member shares for the round, the
 * round's own base (`metaBase`: what its changed fields held when it was proposed), never against the member's current meta.
 *
 * ## The rows
 *
 * - THE ORDER: both rounds applied in both orders give one stored layer, and the same names left out.
 * - THE PULL: the same contradiction in one meta a peer sent (`readPeerMeta`) is settled the same way as the two rounds settle it.
 * - A legacy wholesale round (no provenance) is settled by nothing held either.
 * - The control: two rounds that do not contradict store both, in both orders.
 *
 * Seen red: at 5f5b44a6a R1,R2 stores `knows{inverseOf:'known'}` without `known`, and R2,R1 stores `known` and `knows{}`.
 *
 * Run: node --test testing/standalone/the-order-passed-rounds-arrive-in-decides-nothing-a-member-stores.test.js   (after `npm run build --workspace=server`)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

let parseMetaRound, readPeerMeta, reservedEdgeNames;

const START = { version: 3, updatedAt: '2026-07-01T00:00:00.000Z' };
const round = (edge) => ({ pendingMeta: { typeSchemas: { edge } }, metaChangedFields: ['typeSchemas'], baseMetaVersion: 3, metaBase: {} });
const R1 = round({ knows: { inverseOf: 'known' } });
const R2 = round({ known: {} });

/** Apply `rounds` one after the other as a member does (each parsed against what the last one stored): the stored edge map and what each left out. */
function applyInOrder(...rounds) {
  let current = START;
  const left = [];
  for (const r of rounds) {
    const out = parseMetaRound(current, r);
    assert.equal(out.ok, true, JSON.stringify(out));
    left.push(out.contradictory);
    current = { ...out.meta, version: (current.version ?? 0) + 1, updatedAt: START.updatedAt };
  }
  return { edge: current.typeSchemas?.edge ?? {}, left };
}

describe('the order passed rounds arrive in decides nothing a member stores', () => {
  before(async () => {
    ({ parseMetaRound } = await import('../../server/dist/sync/meta-round-merge.js'));
    ({ readPeerMeta } = await import('../../server/dist/spaces/body-schemas.js'));
    ({ reservedEdgeNames } = await import('../../server/dist/spaces/reserved-edge-names.js'));
  });

  it('R1 (knows inverseOf known) then R2 (label known), and R2 then R1, store one layer and name the same left-out part', () => {
    const forward = applyInOrder(R1, R2);
    const backward = applyInOrder(R2, R1);
    assert.deepEqual(forward.edge, backward.edge, `two members stored different layers for the same rounds: ${JSON.stringify(forward.edge)} against ${JSON.stringify(backward.edge)}`);
    assert.deepEqual(forward.left.flat(), backward.left.flat(), `the parts left out differ: ${JSON.stringify(forward.left)} against ${JSON.stringify(backward.left)}`);
    assert.ok(forward.edge.known !== undefined, 'the label the second round added is stored');
    assert.equal(forward.edge.knows?.inverseOf, undefined, 'the declaration that names the label is left out');
  });

  it('one legacy wholesale round that contradicts is stored alike by a member that held the declaration and one that held nothing', () => {
    const whole = { pendingMeta: { typeSchemas: { edge: { knows: { inverseOf: 'known' }, known: {} } } } };
    const holder = parseMetaRound({ ...START, typeSchemas: { edge: { knows: { inverseOf: 'known' } } } }, whole);
    const empty = parseMetaRound(START, whole);
    assert.equal(holder.ok && empty.ok, true, JSON.stringify([holder, empty]));
    assert.deepEqual(holder.meta.typeSchemas.edge, empty.meta.typeSchemas.edge, `two members stored the same round differently: ${JSON.stringify(holder.meta.typeSchemas.edge)} against ${JSON.stringify(empty.meta.typeSchemas.edge)}`);
    assert.deepEqual(holder.contradictory, empty.contradictory);
  });

  it('the pull of the same meta settles the contradiction the same way as the two rounds do', () => {
    const rounds = applyInOrder(R1, R2).edge;
    const pulled = readPeerMeta({ typeSchemas: { edge: { knows: { inverseOf: 'known' }, known: {} } } }, { reserved: reservedEdgeNames() });
    assert.equal(pulled.ok, true, JSON.stringify(pulled));
    assert.deepEqual(pulled.meta.typeSchemas.edge, rounds, `the pull stored ${JSON.stringify(pulled.meta.typeSchemas.edge)}, the rounds ${JSON.stringify(rounds)}`);
    assert.deepEqual(pulled.contradictory, ['edge:knows.inverseOf']);
  });

  it('control: two rounds that do not contradict store both, in both orders', () => {
    const a = round({ knows: { inverseOf: 'knownBy' } });
    const b = round({ likes: {} });
    assert.deepEqual(applyInOrder(a, b).edge, applyInOrder(b, a).edge);
    assert.deepEqual(applyInOrder(a, b).edge, { knows: { inverseOf: 'knownBy' }, likes: {} });
  });
});
