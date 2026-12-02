/**
 * The test drive of a conversion run waits for the sweeper that holds the run's lease, and counts only the passes it makes itself (Full run
 * 46947495474: `a-unit-stamp-is-judged-as-the-record-means-db` read the run `running` after its twenty passes).
 *
 * ## What it prevents
 *
 * A start wakes the background job of the space, which takes the lease and sweeps. A drive pass made while that job holds the lease answers `null`
 * at once (`takeLease` matches no document), so twenty passes cost twenty round trips of the store and ended before a slow first page (a cold
 * process, a loaded runner) had finished: the drive returned the run `running` and the test failed on a run that was about to complete. A pass
 * that answers `null` is the other sweeper's turn, not one of the drive's: the drive waits for it, bounded by a deadline that names the run when
 * it never ends, and only the passes it made itself count against its bound.
 *
 * ## The case
 *
 * A start whose background pass is held for 600 ms while it converts the only record (the test's `onRewrite`): the drive must return the run
 * `complete` with the record stamped, and not before the pass is let go.
 *
 * Run: node --test testing/standalone/a-drive-of-a-run-waits-for-the-sweeper-that-holds-its-lease-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';
import { elapse } from '../_shared/sleep.mjs';

const skip = await mongoSkipReason();
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const productIn = (unit) => ({ validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit) } } } } });
const STAMP = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };
const HELD_MS = 600;

describe('the drive of a run waits for the sweeper that holds its lease (real MongoDB)', { skip }, () => {
  let door, fpKg;
  before(async () => {
    door = await openConvertDoor({ name: 'b392drive', spaces: ['held'], metaOf: () => productIn('kg') });
    fpKg = door.fp('held');
    await waitForValue(() => door.mongo.col(door.spaceCollection('held', 'schemaSnapshots')).findOne({ _id: fpKg }), 10_000, 50, undefined, { what: 'the kg snapshot' });
  });
  after(async () => { (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  it('a run held in its first page by the background pass is driven to its end, not read while it runs', async () => {
    await door.seed('held', 'entities', [{ _id: 'one', name: 'One', type: 'Product', properties: { weight: 300 }, schemaFingerprint: fpKg }]);
    door.setMeta('held', productIn('g'));
    const run = await door.runModule();
    const started = await run.startSchemaConvertRun({ spaceId: 'held', types: [{ kind: 'entity', type: 'Product' }], steps: [STAMP], source: { kind: 'write' } },
      { onRewrite: () => elapse(HELD_MS, 'simulated latency: the background pass converts its first page slowly, as a cold or loaded process does') });
    assert.equal(started.ok, true, JSON.stringify(started));
    const doc = await door.driveToEnd('held');
    assert.equal(doc?.state, 'complete', `the drive returned while the background pass still held the run: ${JSON.stringify(doc)}`);
    assert.deepEqual((await door.coll('held', 'entities').findOne({ _id: 'one' })).properties, { weight: 300, 'weight@unit': 'kg' });
  });
});
