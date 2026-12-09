/**
 * A coalesced flight that many starts join is one job of background work, not one per start (bundle-446 fix round, finding F15).
 *
 * ## What it prevents
 *
 * The coalescing runner tracks each flight it starts (`trackInBackground`, under its kind and the run's key). The two callers that start a flight
 * of a space (the conversion run's background pass, the suppression sweep after a meta write) held the SAME promise again, once per call, so one
 * run joined by N starts counted N+1 jobs: the gauge `ythril_background_work_in_flight` and the shutdown's warning said so. A promise is
 * registered once, tracked or held, never both.
 *
 * ## The cases
 *
 * - a conversion run whose pass is parked, started three times (the second and third join it): one job of kind `schema-convert` for the space;
 * - three sweeps after meta writes in one turn: one job of kind `suppression-sweep` for the space.
 *
 * Run: node --test testing/standalone/a-flight-joined-by-many-starts-is-one-job-of-background-work-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor, CONVERT_META } from './_schema-convert.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';

const skip = await mongoSkipReason();
const S = 'joined';
const STARTS = 3;

describe('a flight joined by many starts is one job of background work (real MongoDB)', { skip }, () => {
  let door, run, work;
  before(async () => {
    door = await openConvertDoor({ name: 'b446joined', spaces: [S] });
    run = await door.runModule();
    work = await import('../../server/dist/util/background-work.js');
  });
  after(async () => { run?.stopSchemaConvertWatcher(); await door?.close(); });

  const jobsOf = (kind) => work.backgroundWorkInFlight({ kind, key: S });

  it('a conversion run started three times while its pass is parked: one job', async () => {
    await door.seed(S, 'entities', Array.from({ length: 3 }, (_, i) => ({ _id: `p-${i}`, name: `P${i}`, type: 'person', properties: { age: i } })));
    let release;
    const parked = new Promise(r => { release = r; });
    let reached;
    const atFirstPage = new Promise(r => { reached = r; });
    const afterPage = async () => { reached(); await parked; };
    const start = () => run.startSchemaConvertRun({ spaceId: S, types: [{ kind: 'entity', type: 'person' }], steps: [], source: { kind: 'write' } }, { afterPage });
    assert.equal((await start()).ok, true);
    await atFirstPage;
    for (let i = 1; i < STARTS; i++) assert.equal((await start()).ok, true);
    try {
      assert.equal(jobsOf('schema-convert').length, 1, `one run joined by ${STARTS} starts: ${JSON.stringify(jobsOf('schema-convert'))}`);
    } finally {
      release();
    }
    await door.runSettled(S, 'the run to settle');
  });

  it('three sweeps after meta writes in one turn: one job', async () => {
    const { sweepAfterMetaWrite } = await import('../../server/dist/brain/suppression-sweep.js');
    await backgroundSettled({ space: S, kind: 'suppression-sweep' }, { what: 'the sweeps the meta writes of the setup started' });
    for (let i = 0; i < STARTS; i++) sweepAfterMetaWrite(S, { suppressEmbeddings: true, ...structuredClone(CONVERT_META) });
    assert.equal(jobsOf('suppression-sweep').length, 1, `one sweep joined by ${STARTS} writes: ${JSON.stringify(jobsOf('suppression-sweep'))}`);
    await backgroundSettled({ space: S, kind: 'suppression-sweep' }, { what: 'the sweep to end' });
  });
});
