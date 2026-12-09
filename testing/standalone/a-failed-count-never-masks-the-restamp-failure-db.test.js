/**
 * A count that fails after the restamp of a re-typed entity's edges failed never hides the restamp's error (bundle-446 lens round, finding G2).
 *
 * ## What it prevents
 *
 * A re-typed entity is written, its edges are stamped again (`restampEdgesAt`), and the record is counted as it landed (`onLanded`) whether that
 * restamp succeeded or threw (F14). The count was called in a `finally`, so a count that threw while the restamp's error was in flight replaced it:
 * the page failed with the count's error, and the restamp's, the cause, was nowhere in the run's recorded failure.
 *
 * ## The case
 *
 * A page of one entity the run re-types, with an edge whose restamp the store refuses, and a count that throws too. The page fails with the
 * restamp's error, the count was still asked once, and the count's own failure is said in the log (never lost silently).
 *
 * Run: node --test testing/standalone/a-failed-count-never-masks-the-restamp-failure-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor, CONVERT_META } from './_schema-convert.mjs';
import { failWrites } from './_write-faults.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const skip = await mongoSkipReason();
const S = 'b446maskcount';
const RETYPE = { op: 'renameType', kind: 'entity', from: 'person', to: 'human' };
const BEFORE = structuredClone(CONVERT_META);
BEFORE.typeSchemas.entity.org = {};
const AFTER = structuredClone(BEFORE);
AFTER.typeSchemas.entity.human = structuredClone(AFTER.typeSchemas.entity.person);

describe('a count that fails after a failed restamp keeps the restamp\'s error (real MongoDB)', { skip }, () => {
  let door, convert, faults, edgeIdFor;
  before(async () => {
    door = await openConvertDoor({ name: 'b446maskcount', spaces: [S], metaOf: () => BEFORE });
    convert = await door.recordModule();
    ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
    faults = failWrites(Object.getPrototypeOf(door.mongo.getDb().collection('x')), ['bulkWrite']);
  });
  after(async () => { faults?.restore(); await door?.close(); });

  it('the page fails with the restamp\'s error, and the count that threw is said in the log', async () => {
    const oldFp = door.fp(S);
    const rows = await door.seed(S, 'entities', [
      { _id: 'a', name: 'A', type: 'person', properties: { age: 1 }, schemaFingerprint: oldFp },
      { _id: 'b', name: 'B', type: 'org', properties: {}, schemaFingerprint: oldFp },
    ]);
    await door.seed(S, 'edges', [{ _id: edgeIdFor('a', 'b', 'knows'), from: 'a', to: 'b', label: 'knows', properties: { since: 2020 }, schemaFingerprint: oldFp }]);
    door.setMeta(S, AFTER);
    faults.fail('bulkWrite', door.spaceCollection(S, 'edges'), new Error('the store refused the restamp'));
    let counted = 0;
    const onLanded = async () => { counted += 1; throw new Error('the count could not be written'); };
    const toFp = door.fp(S);
    let failure = null;
    const { lines } = await logLinesDuring(async () => {
      try { await convert.convertRecordsPage(S, { toFp, steps: [RETYPE], stepsRefused: [], splitDeclared: {} }, 'entity', [rows[0]], { onLanded }); }
      catch (err) { failure = err; }
    });
    assert.equal(faults.fired('bulkWrite', door.spaceCollection(S, 'edges')), 1, 'the restamp of the edges was never refused: the case does not reach what it asks');
    assert.equal(counted, 1, 'the record that landed was not counted');
    assert.ok(failure, 'the page did not fail');
    assert.match(String(failure.message), /the store refused the restamp/, `the count's error replaced the restamp's: ${failure.message}`);
    assert.ok(lines.some(l => /the count could not be written/.test(l)), `the count's own failure was not said anywhere: ${lines.join(' | ')}`);
  });

  it('a count that fails alone still fails the page with its own error (nothing is swallowed)', async () => {
    const rows = await door.seed(S, 'entities', [{ _id: 'c', name: 'C', type: 'person', properties: { age: 2 }, schemaFingerprint: '0'.repeat(64) }]);
    let failure = null;
    try { await convert.convertRecordsPage(S, { toFp: door.fp(S), steps: [RETYPE], stepsRefused: [], splitDeclared: {} }, 'entity', [rows[0]], { onLanded: async () => { throw new Error('the count could not be written'); } }); }
    catch (err) { failure = err; }
    assert.match(String(failure?.message), /the count could not be written/);
  });
});
