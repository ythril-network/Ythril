/**
 * A conversion run counts an entity it re-typed even when the restamp of its edges then fails and cuts the page (bundle-446 fix round, finding F14).
 *
 * ## What it prevents
 *
 * A rewrite that changes an entity's type is written, and the edges at it are then stamped again (`restampEdgesAt`). The record was counted as it
 * landed only after that restamp, so a restamp that threw left a written record, at the target fingerprint, that no count held: the page was cut,
 * and the resume skipped the record as converted. `rewritten` read one short for it.
 *
 * ## The case
 *
 * Two entities of the type the run renames; the first has an edge. The store refuses the one command that stamps that edge again, which cuts the
 * page after the first entity was written. The cut run counts it, and the resumed run counts both.
 *
 * Run: node --test testing/standalone/a-re-typed-entity-is-counted-when-the-restamp-of-its-edges-fails-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor, CONVERT_META } from './_schema-convert.mjs';
import { failWrites } from './_write-faults.mjs';

const skip = await mongoSkipReason();
const S = 'retypecut';
const RETYPE = { op: 'renameType', kind: 'entity', from: 'person', to: 'human' };
const BEFORE = structuredClone(CONVERT_META);
BEFORE.typeSchemas.entity.org = {};
const AFTER = structuredClone(BEFORE);
AFTER.typeSchemas.entity.human = structuredClone(AFTER.typeSchemas.entity.person);

describe('a re-typed entity is counted when the restamp of its edges fails (real MongoDB)', { skip }, () => {
  let door, faults, edgeIdFor;
  before(async () => {
    door = await openConvertDoor({ name: 'b446retypecut', spaces: [S], metaOf: () => BEFORE });
    ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
    faults = failWrites(Object.getPrototypeOf(door.mongo.getDb().collection('x')), ['bulkWrite']);
  });
  after(async () => { faults?.restore(); (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  it('the entity written before its edges failed to restamp is in the counts at the cut and after the resume', async () => {
    const oldFp = door.fp(S);
    await door.seed(S, 'entities', [
      { _id: 'a', name: 'A', type: 'person', properties: { age: 1 }, schemaFingerprint: oldFp },
      { _id: 'b', name: 'B', type: 'org', properties: {}, schemaFingerprint: oldFp },
      { _id: 'c', name: 'C', type: 'person', properties: { age: 2 }, schemaFingerprint: oldFp },
    ]);
    await door.seed(S, 'edges', [{ _id: edgeIdFor('a', 'b', 'knows'), from: 'a', to: 'b', label: 'knows', properties: { since: 2020 }, schemaFingerprint: oldFp }]);
    door.setMeta(S, AFTER);
    const run = await door.runModule();
    faults.fail('bulkWrite', door.spaceCollection(S, 'edges'), new Error('the store refused the restamp'));
    const started = await run.startSchemaConvertRun({ spaceId: S, types: [{ kind: 'entity', type: 'person' }], steps: [RETYPE], source: { kind: 'write' } });
    assert.equal(started.ok, true, JSON.stringify(started));
    const atCut = await door.runSettled(S, 'the cut pass to end');
    assert.equal(faults.fired('bulkWrite', door.spaceCollection(S, 'edges')), 1, 'the restamp of the edges was never refused: the case does not reach what it asks');
    assert.equal(atCut.state, 'running', `the cut pass leaves the run to resume: ${JSON.stringify(atCut)}`);
    assert.equal((await door.coll(S, 'entities').findOne({ _id: 'a' })).type, 'human', 'precondition: the entity was re-typed before the cut');
    assert.equal(atCut.counts.rewritten, 1, `the cut page lost the entity it re-typed: ${JSON.stringify(atCut.counts)}`);

    const done = await door.driveToEnd(S);
    assert.equal(done.state, 'complete', JSON.stringify(done));
    assert.equal(done.counts.rewritten, 2, `the resumed run's tally lost the entity: ${JSON.stringify(done.counts)}`);
  });
});
