/**
 * The record type names a stamp pass reads survive the index its plan hinted being dropped before the read (bundle-29, Q-104 review,
 * finding 4).
 *
 * ## The rule
 *
 * `recordTypeNamesIn` hints the type index its pass plan LISTS (`{ type, pos, _id }`, else the single-field `type_1`). The plan is read
 * once per pass, and on an upgraded collection the background index pass builds the compound and then DROPS `type_1` while the stamp pass
 * runs: the hinted aggregate failed "hint provided does not correspond to an existing index", once per collection on upgrade, and failed
 * the pass with it. A hint the store no longer holds is not a reason to fail a read that is correct without it:
 *
 *  1. a plan listing an index the collection no longer has: the names are read unhinted, under the same deadline, and every name is returned;
 *  2. a failure that is not the missing hint (a deadline) is still thrown, never answered as an empty list.
 *
 * ## Seen red
 *
 * On 651b6f635 case 1 throws `hint provided does not correspond to an existing index`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-type-name-read-whose-hinted-index-was-dropped-falls-back-unhinted-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const SPACE = 'hintdrop';

let mongo, carried;

describe('a type-name read whose hinted index was dropped falls back unhinted', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('hintdrop');
    carried = await import('../../server/dist/spaces/schema-snapshot-carried.js');
    await mongo.col(`${SPACE}_entities`).insertMany(['Alpha', 'Beta', 'Alpha', 'Gamma'].map((type, i) => ({ _id: `e${i}`, spaceId: SPACE, type, name: `n${i}` })));
  });

  after(async () => { await closeTestMongo(); });

  // The plan the pass made when `type_1` was listed: the index is gone by the time the read runs.
  const stale = { hint: carried?.STAMP_INDEX ?? 'x', mayHoldArrays: false, indexNames: ['type_1'] };

  it('names every type though the plan lists an index the collection no longer holds', async () => {
    const names = await carried.recordTypeNamesIn(SPACE, 'entities', () => 10_000, { plan: stale });
    assert.deepEqual([...names].sort(), ['Alpha', 'Beta', 'Gamma']);
  });

  it('a read that fails for another reason (a refused deadline) still throws, unhinted too', async () => {
    await assert.rejects(carried.recordTypeNamesIn(SPACE, 'entities', () => -1, { plan: stale }), /maxTimeMS/i);
  });
});
