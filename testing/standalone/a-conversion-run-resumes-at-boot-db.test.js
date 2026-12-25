/**
 * A conversion run a restart cut short is continued by the boot resume to `complete` (Q-746, bundle-284 design r5 section 5.2 "Resume" and
 * "Lease", findings N8, S13).
 *
 * ## The rule
 *
 * A `running` run document whose lease is stale (its process died) is taken by `resumeSchemaConvertRuns`, the call every configured start makes,
 * and continued until every record of its types is converted and the run reads `complete`. A run whose lease is fresh is another process's and
 * is left alone. Nothing but the document says what to do: no schema write is needed to wake it.
 *
 * The run is work of its own, although a housekeeping walk starts it: where the walk passes a space over whose position clock has not been read,
 * the run waits for the clock (bundle-507). Refused as the walk is, it spent its few passes within seconds and ended `failed`.
 *
 * ## Why a database test
 *
 * The source half (`a-conversion-run-resumes-at-boot`) proves the call is wired; only a real store proves the call finds a run it did not
 * create, takes it by the lease and finishes it (S13: a wiring test cannot fail when the resume does nothing).
 *
 * Seen red on 14af4644: the run module is not built.
 *
 * Run: node --test testing/standalone/a-conversion-run-resumes-at-boot-db.test.js (test stack up, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { conversionSettled } from './_conversion-settled.mjs';
import { holdTheSeedRead } from './_b81c-seed-fault.mjs';
import { eventually } from './_write-faults.mjs';

const skip = await mongoSkipReason();
const DEAD = 'resume-dead';
const HELD = 'resume-held';
const SLOW = 'resume-slow';

/** A run document as a process that died mid-run left it: running, its lease older than any live sweeper's. */
const runLeftBy = (toFp, leaseAt) => ({
  _id: 'run', toFp, types: [{ kind: 'entity', type: 'person', done: false }], steps: [], stepsRefused: [], splitDeclared: {},
  sources: [{ kind: 'act', at: '2026-11-18T10:00:00.000Z' }], owed: false, syncedFirst: { asked: 0, answered: 0 },
  startedAt: '2026-11-18T10:00:00.000Z', cursor: null, counts: { stamped: 0, rewritten: 0, unconverted: 0, moved: 0, edgesRestamped: 0 },
  state: 'running', failures: 0, sweepLeaseAt: leaseAt,
});

describe('a conversion run resumes at boot (real MongoDB)', { skip }, () => {
  let door, run;
  before(async () => {
    door = await openConvertDoor({ name: 'b284resume', spaces: [DEAD, HELD, SLOW] });
    run = await door.runModule();
  });
  after(async () => { run?.stopSchemaConvertWatcher(); await door?.close(); });

  it('a running document with a stale lease is continued by the boot resume to complete', async () => {
    const people = await door.seed(DEAD, 'entities', [1, 2, 3].map(n => ({ _id: `p-${n}`, name: `P${n}`, type: 'person', properties: { age: n } })));
    const toFp = door.fp(DEAD);
    await door.mongo.col(door.spaceCollection(DEAD, 'schemaConvertRun')).insertOne(runLeftBy(toFp, Date.now() - 10 * 60_000));

    await run.resumeSchemaConvertRuns();
    // The resume hands the run to the conversion work of the space before it returns: once that has settled, the run has ended.
    await conversionSettled(DEAD, { what: 'the resumed run', timeout: 20_000 });
    const done = await door.runDoc(DEAD);
    assert.equal(done?.state, 'complete', `the resumed run reads ${done?.state} once the conversion work of ${DEAD} settled: the resume left it untracked`);

    for (const p of people) {
      const row = await door.coll(DEAD, 'entities').findOne({ _id: p._id });
      assert.equal(row.schemaFingerprint, toFp, `${p._id} was not stamped by the resumed run`);
    }
    assert.equal(done.counts.stamped, people.length);
  });

  it('a run whose lease is fresh is another process\'s: the boot resume leaves it alone', async () => {
    await door.seed(HELD, 'entities', [{ _id: 'h-1', name: 'H', type: 'person', properties: { age: 1 } }]);
    await door.mongo.col(door.spaceCollection(HELD, 'schemaConvertRun')).insertOne(runLeftBy(door.fp(HELD), Date.now() + 60 * 60_000));
    await run.resumeSchemaConvertRuns();
    // Nothing of the boot's may sweep it, now or later: the lease is the other process's, so no pass of this one can take it.
    assert.equal(await run.driveSchemaConvertRun(HELD), null, 'a pass took a run whose lease another process holds');
    const row = await door.coll(HELD, 'entities').findOne({ _id: 'h-1' });
    assert.equal(row.schemaFingerprint, undefined, 'a run another process holds was swept here');
    assert.equal((await door.runDoc(HELD)).state, 'running');
  });

  it('a run that a walk starts waits for the position clock that the walk itself no longer waits for', async () => {
    const { eachSpace } = await import('../../server/dist/util/housekeeping-walk.js');
    const { withinWriteBoundOf } = await import('../../server/dist/db/write-bound.js');
    const { readPositionClock } = await import('../../server/dist/util/position-clock.js');
    const { recordPositions } = await import('../../server/dist/sync/record-position-stream.js');
    await door.seed(SLOW, 'entities', [{ _id: 's-1', name: 'S', type: 'person', properties: { alias: 'es' } }]);
    const runs = door.mongo.col(door.spaceCollection(SLOW, 'schemaConvertRun'));
    await runs.insertOne({ ...runLeftBy(door.fp(SLOW), Date.now() - 10 * 60_000),
      steps: [{ op: 'renameProperty', kind: 'entity', type: 'person', from: 'alias', to: 'nick' }] });
    const held = holdTheSeedRead(door.mongo, SLOW);
    try {
      const ask = () => withinWriteBoundOf(400, () => readPositionClock(recordPositions, SLOW));
      for (const waited of [true, false]) {
        let refusal;
        await eachSpace('Test step', [SLOW], () => ask().catch(err => { refusal = err; throw err; }));
        assert.equal(refusal?.cause?.waited, waited, 'fixture: the walk was to wait for the clock once and not again');
      }
      await run.resumeSchemaConvertRuns();
      // A pass that is refused at once has written its failure long before this ends. One that waits writes nothing.
      const refused = await eventually(async () => (await door.runDoc(SLOW)).failures > 0, 3_000);
      assert.ok(!refused, 'a pass of the run was refused as the walk is');
    } finally { held.end(); }
    await conversionSettled(SLOW, { what: 'the run that waited', timeout: 20_000 });
    const done = await door.runDoc(SLOW);
    assert.deepEqual([done.state, done.counts.rewritten], ['complete', 1], `fixture: a pass that rewrites nothing needs no clock: ${JSON.stringify(done)}`);
    assert.deepEqual((await door.coll(SLOW, 'entities').findOne({ _id: 's-1' })).properties, { nick: 'es' });
  });
});
