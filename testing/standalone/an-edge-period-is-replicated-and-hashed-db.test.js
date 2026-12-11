/**
 * An edge's period (`validFrom`, `validUntil`) replicates, is part of the edge's Merkle leaf, and arrives only in the canonical form
 * (Q-877, bundle-325 A1).
 *
 * ## The rules
 *
 * - **Hashed.** The two fields are authored and describe the relationship, so they are in the leaf: a member holding the edge with a period and
 *   one holding it without must not agree they hold the same data.
 * - **Replicated.** A member that receives the edge holds the same period, so the two members' leaves and space roots agree. A hashed field that
 *   the receiver's `Incoming*` schema strips would keep them apart for ever (`a-replicated-field-reaches-its-incoming-schema`).
 * - **Canonical on arrival, never normalised there.** Every writer stores the fixed-width UTC form, so only a broken or forged peer sends another; the
 *   arrival is declined with its reason, and nothing is stored. Normalising it would store a body the sender's hash does not describe.
 *
 * Two members are two spaces of one instance (the space hash leaves the space id out: `RETAGGED_FIELDS`). The writer is the edge writer every door
 * calls (`upsertEdge`, `updateEdgeById`); the arrival is the sync push door, run in-process (`_push-door.mjs`).
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-edge-period-is-replicated-and-hashed-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, ADMIN_TOKEN } from './_push-door.mjs';

const skip = await mongoSkipReason();
const WRITER = 'periodwriter';
const RECEIVER = 'periodreceiver';

let door, upsertEdge, updateEdgeById, docLeaf, computeMerkleRoot, forgetMerkleLeaves, admitArrivals;
const edgesOf = (space) => door.coll(space, 'edges');
/** The stored edge as a peer serves it: the row less what never leaves this instance (`LOCAL_ONLY_FIELDS`). */
let wireOf;

describe('an edge period replicates, is hashed, and arrives only canonical (Q-877)', { skip }, () => {
  before(async () => {
    door = await openPushDoor({
      suite: 'b325-edge-period-sync',
      spaces: [WRITER, RECEIVER].map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true, strictLinkage: false } })),
    });
    ({ upsertEdge, updateEdgeById } = await import('../../server/dist/brain/edges.js'));
    ({ docLeaf, computeMerkleRoot, forgetMerkleLeaves } = await import('../../server/dist/brain/merkle.js'));
    ({ admitArrivals } = await import('../../server/dist/sync/arrival-shape.js'));
    const { LOCAL_ONLY_FIELDS } = await import('../../server/dist/sync/local-only-fields.js');
    wireOf = (row) => Object.fromEntries(Object.entries(row).filter(([k]) => !LOCAL_ONLY_FIELDS.has(k)));
  });
  beforeEach(async () => { await door.wipe(WRITER); await door.wipe(RECEIVER); });
  after(() => door?.close());

  const root = async (space) => { forgetMerkleLeaves(space); return (await computeMerkleRoot(space)).root; };
  const write = (period) => upsertEdge(WRITER, randomUUID(), randomUUID(), 'works_at', undefined, undefined, undefined, undefined, undefined,
    undefined, undefined, { ...period });

  it('the period is stored canonical and is part of the edge\'s leaf', async () => {
    const edge = await write({ validFrom: '2020', validUntil: '2023' });
    const row = await edgesOf(WRITER).findOne({ _id: edge._id });
    assert.equal(row.validFrom, '2020-01-01T00:00:00.000Z');
    assert.equal(row.validUntil, '2024-01-01T00:00:00.000Z');
    const leaf = docLeaf('edges', row);
    const { validFrom, ...noStart } = row;
    const { validUntil, ...noEnd } = row;
    assert.ok(validFrom && validUntil);
    assert.notEqual(docLeaf('edges', noStart), leaf, 'removing validFrom left the leaf unchanged');
    assert.notEqual(docLeaf('edges', noEnd), leaf, 'removing validUntil left the leaf unchanged');
    assert.notEqual(docLeaf('edges', { ...row, validUntil: '2023-01-01T00:00:00.000Z' }), leaf, 'another validUntil left the leaf unchanged');
  });

  it('a member that receives the edge holds the same period, and the two members agree leaf for leaf and root for root', async () => {
    const edge = await write({ validFrom: '2021-03-15T09:30:00+01:00' });
    await updateEdgeById(WRITER, edge._id, { validUntil: '2023-06' });
    const sent = await edgesOf(WRITER).findOne({ _id: edge._id });
    assert.equal(sent.validFrom, '2021-03-15T08:30:00.000Z');
    assert.equal(sent.validUntil, '2023-07-01T00:00:00.000Z');
    const answer = await door.push('/batch-upsert', { edges: [wireOf(sent)] }, { spaceId: RECEIVER, token: ADMIN_TOKEN });
    assert.equal(answer.code, 200, JSON.stringify(answer.body));
    assert.equal(answer.body.edges.rejected, 0, JSON.stringify(answer.body.edges));
    const held = await edgesOf(RECEIVER).findOne({ _id: edge._id });
    assert.ok(held, 'the receiver holds no copy of the edge');
    assert.equal(held.validFrom, sent.validFrom, 'the receiver dropped or changed validFrom');
    assert.equal(held.validUntil, sent.validUntil, 'the receiver dropped or changed validUntil');
    assert.equal(docLeaf('edges', held), docLeaf('edges', sent), 'the two members hash one edge with one period differently');
    assert.equal(await root(RECEIVER), await root(WRITER), 'the two members holding one window disagree about the space');
  });

  it('a non-canonical or inverted period arriving is declined with its reason, and nothing is stored', async () => {
    const edge = await write({});
    const row = wireOf(await edgesOf(WRITER).findOne({ _id: edge._id }));
    for (const [why, period, fields] of [
      ['a year, not an instant', { validFrom: '2021' }, ['validFrom']],
      ['an offset, not UTC', { validUntil: '2021-03-15T09:30:00.000+01:00' }, ['validUntil']],
      ['no milliseconds', { validFrom: '2021-03-15T09:30:00Z' }, ['validFrom']],
      ['inverted', { validFrom: '2024-01-01T00:00:00.000Z', validUntil: '2023-01-01T00:00:00.000Z' }, ['validFrom', 'validUntil']],
    ]) {
      const doc = { ...row, ...period };
      const { admitted, refused } = admitArrivals('edges', [doc]);
      assert.equal(admitted.length, 0, `${why}: admitted`);
      assert.equal(refused.length, 1, `${why}: not refused`);
      for (const f of fields) assert.match(refused[0].reason, new RegExp(f), `${why}: the decline reason does not name ${f}: ${refused[0].reason}`);
      const answer = await door.push('/batch-upsert', { edges: [doc] }, { spaceId: RECEIVER, token: ADMIN_TOKEN });
      assert.equal(answer.code, 200, JSON.stringify(answer.body));
      assert.equal(answer.body.edges.rejected, 1, `${why}: the push did not count it rejected: ${JSON.stringify(answer.body.edges)}`);
      assert.equal(await edgesOf(RECEIVER).countDocuments({ _id: edge._id }), 0, `${why}: the declined edge was stored`);
    }
  });
});
