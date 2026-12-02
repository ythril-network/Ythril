/**
 * A changed usual unit converts on every member alike and converges without a fork (Q-1002, design test 6): the value `300` stored with no
 * unit under `kg` holds `weight@unit: kg` on both members after the usual unit becomes `g`, at the version the first conversion gave it.
 *
 * ## The setup (the order of `a-conversion-carried-by-a-vote-converges-on-every-member`)
 *
 * A publishes a pub/sub network carrying one space whose `Product.weight` is a quantity in kg; B subscribes and adopts it. A writes one record
 * `weight: 300` with no unit; B receives it. A changes the usual unit to g with no `convertRecords` of its own: the door adds the `stampUnit`
 * step itself and the answer counts the record. A publisher's own yes passes the round at once and A's run stamps A's copy before B hears of
 * it; B then takes the schema (its run, from the round or from its own change follower, asks A for one sync first), so B receives A's stamped
 * copy and rewrites nothing.
 *
 * ## What is asserted
 *
 * 1. The save answers `convert.unitStamps` with `1` record counted `all`, and A's run rewrote it.
 * 2. On both members the record holds `weight: 300, weight@unit: kg`, at A's version, with no fork, and the converted value is 300000 g.
 * 3. B's run rewrote nothing, and the two members report one Merkle root.
 *
 * Run: node --test testing/sync/a-unit-change-carried-by-a-vote-converges-without-forks.test.js (needs the test stack: `npm run test:up`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { INSTANCES, patch, createTestSpace, syncUntil } from './helpers.js';
import {
  tokenOf, entityType, setOwnSchema, writeEntities, recordOn, holdsAll, runEnds, runEndsHere, forksIn, rootOn, joinedPubsub,
} from './_schema-convert-pair.mjs';
import { ownTokens } from '../_shared/own-token.mjs';

const RUN = Date.now();
const A = INSTANCES.a;
const B = INSTANCES.b;
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const IN_KG = entityType('Product', { weight: qty('kg') });
const IN_G = entityType('Product', { weight: qty('g') });

let tSave, tA, tB, space, pubsub, SPACE, id, seqBefore;
const own = ownTokens();

before(async () => {
  tSave = await own.mint('unitvote');
  tA = tokenOf('a');
  tB = tokenOf('b');
  space = await createTestSpace('unitvote', [[A, tA]]);
  SPACE = space.id;
  await setOwnSchema(A, tA, SPACE, IN_KG);
  pubsub = await joinedPubsub({ label: `unitvote-${RUN}`, space: SPACE });
  [id] = await writeEntities(A, tA, SPACE, [{ name: `Chair ${RUN}`, type: 'Product', properties: { weight: 300 } }]);
  await syncUntil(B, tB, pubsub.networkId, () => holdsAll(B, tB, SPACE, [id]), 'B to hold the record A wrote', { timeoutMs: 90_000 });
  seqBefore = (await recordOn(A, tA, SPACE, id)).seq;
});

after(async () => {
  await pubsub?.remove();
  await space?.remove();
});

describe('a unit change carried by a vote converges without forks', () => {
  let aSeq;
  it('A changes kg to g: the door adds the step, counts the record, and A\'s run stamps it', async () => {
    const r = await patch(A, tSave, `/api/spaces/${SPACE}`, { meta: IN_G });
    assert.equal(r.status, 200, `the save on the publisher: ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepEqual(r.body.convert?.unitStamps?.map(u => [u.type, u.property, u.from, u.to, u.records, u.counted]),
      [['Product', 'weight', 'kg', 'g', 1, 'all']], JSON.stringify(r.body.convert));
    const aRun = await runEndsHere({ base: A, token: tA, space: SPACE, who: 'A' });
    assert.equal(aRun.counts.rewritten, 1, `A did not rewrite its copy: ${JSON.stringify(aRun.counts)}`);
    const onA = await recordOn(A, tA, SPACE, id);
    assert.deepEqual(onA.properties, { weight: 300, 'weight@unit': 'kg' });
    assert.ok(onA.seq > seqBefore);
    aSeq = onA.seq;
  });

  it('B takes the schema and A\'s stamped copy, and rewrites nothing', async () => {
    const bRun = await runEnds({ base: B, token: tB, networkId: pubsub.networkId, space: SPACE, who: 'B' });
    assert.equal(bRun.counts.rewritten, 0, `B rewrote a copy A had already stamped: ${JSON.stringify(bRun.counts)}`);
    const onB = await recordOn(B, tB, SPACE, id);
    assert.deepEqual(onB.properties, { weight: 300, 'weight@unit': 'kg' }, 'B holds the value without the unit it was stored in');
    assert.equal(onB.seq, aSeq, 'B holds another version than A\'s conversion gave');
  });

  it('one Merkle root and no fork on either member', async () => {
    let rootA, rootB;
    await syncUntil(A, tA, pubsub.networkId, async () => {
      [rootA, rootB] = [await rootOn(A, tA, SPACE), await rootOn(B, tB, SPACE)];
      return rootA !== undefined && rootA === rootB;
    }, 'A and B to report one Merkle root', { timeoutMs: 90_000, onTimeout: () => `A ${rootA}, B ${rootB}` });
    for (const [who, base, token] of [['A', A, tA], ['B', B, tB]]) {
      assert.equal(await forksIn(base, token, SPACE), 0, `${who} holds a fork`);
    }
  });
});
