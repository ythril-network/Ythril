/**
 * A restart of an unfinished conversion run keeps the records a pass counted between the restart's read of the run and its write
 * (bundle-446 fix round, finding F13).
 *
 * ## What it prevents
 *
 * A restart (`restartSchemaConvertRun`, a start joining the unfinished run) reads the run, builds the restarted document from what it read, and
 * replaces the run over the generation it read. The pass sweeping the run counts every record as it lands (`onLanded`, one `$inc` of the counts
 * per record, D1) on that same generation, so an `$inc` that lands between the read and the replace was overwritten by the counts the restart
 * had read: the run's tally then said fewer records changed than did, the shortfall D1 was made to end, and more often since a count was one
 * write per record and no longer one per page.
 *
 * ## The case
 *
 * An unfinished run with five records rewritten. The write of the restart is held at the store's door for one `$inc` of one more rewritten
 * record (the record a pass counted in that window), and then goes on. The restarted run counts six, for a restart alone and for a start that
 * joins the run.
 *
 * Run: node --test testing/standalone/a-restart-keeps-the-tally-a-landed-record-adds-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { conversionSettled } from './_conversion-settled.mjs';

const skip = await mongoSkipReason();
const S = 'keeptally';
const AT = '2026-01-01T00:00:00.000Z';
const COUNTED_BEFORE = 5;
const WRITES = ['replaceOne', 'updateOne', 'findOneAndReplace', 'findOneAndUpdate'];
const MOVED = { validationMode: 'strict', typeSchemas: { entity: { person: { propertySchemas: { age: { type: 'number' }, extra: { type: 'string' } } } } } };

describe('a restart keeps the tally a landed record adds (real MongoDB)', { skip }, () => {
  let door, run, proto, originals;
  before(async () => {
    door = await openConvertDoor({ name: 'b446keeptally', spaces: [S], metaOf: () => ({ validationMode: 'strict', typeSchemas: { entity: { person: { propertySchemas: { age: { type: 'number' } } } } } }) });
    run = await door.runModule();
    proto = Object.getPrototypeOf(door.mongo.getDb().collection('x'));
    originals = Object.fromEntries(WRITES.map(m => [m, proto[m]]));
  });
  afterEach(async () => {
    for (const m of WRITES) proto[m] = originals[m];
    await conversionSettled(S, { what: 'the restarted run to settle' });
    await door.mongo.col(door.spaceCollection(S, 'schemaConvertRun')).deleteMany({});
  });
  after(async () => { run?.stopSchemaConvertWatcher(); await door?.close(); });

  /** Seed an unfinished run (its lease held, so no pass takes it) and make the next write that replaces it first take one more record into its counts. */
  async function unfinishedRunWithALandingAtItsWrite() {
    const runs = door.mongo.col(door.spaceCollection(S, 'schemaConvertRun'));
    await runs.insertOne({
      _id: 'run', toFp: door.fp(S), types: [{ kind: 'entity', type: 'person', done: false }], steps: [], splitDeclared: {}, stepsRefused: [],
      sources: [{ kind: 'write', at: AT }], owed: false, syncedFirst: { asked: 0, answered: 0 }, startedAt: AT, cursor: null,
      counts: { stamped: 0, rewritten: COUNTED_BEFORE, unconverted: 0, moved: 0, edgesRestamped: 0 }, state: 'running', failures: 0,
      sweepLeaseAt: Date.now() + 3_600_000, generation: 1,
    });
    let landings = 0;
    for (const m of WRITES) {
      proto[m] = async function landing(...args) {
        const [filter, change] = args;
        const replaces = Array.isArray(change) || (change && !Object.keys(change).some(k => k.startsWith('$')));
        if (this.collectionName === door.spaceCollection(S, 'schemaConvertRun') && filter?._id === 'run' && typeof filter.generation === 'number' && replaces && landings === 0) {
          landings += 1;
          // The record a pass counted as it landed, on the generation the restart read: between the restart's read and its write.
          await originals.updateOne.call(this, { _id: 'run', generation: filter.generation }, { $inc: { 'counts.rewritten': 1, pageDone: 1 } });
        }
        return originals[m].apply(this, args);
      };
    }
    door.setMeta(S, MOVED);
    return () => landings;
  }

  it('a restart alone: the record counted between its read and its write is in the tally', async () => {
    const landings = await unfinishedRunWithALandingAtItsWrite();
    assert.equal(await run.restartSchemaConvertRun(S), true);
    assert.equal(landings(), 1, 'the landing was made at the restart\'s write');
    const doc = await door.runDoc(S);
    assert.equal(doc.counts.rewritten, COUNTED_BEFORE + 1, `the restart overwrote the record counted at its write: ${JSON.stringify(doc.counts)}`);
  });

  it('a start that joins the run: the record counted between its read and its write is in the tally', async () => {
    const landings = await unfinishedRunWithALandingAtItsWrite();
    const started = await run.startSchemaConvertRun({ spaceId: S, types: [{ kind: 'entity', type: 'person' }], steps: [], source: { kind: 'write' } });
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(landings(), 1, 'the landing was made at the start\'s write');
    const doc = await door.runDoc(S);
    assert.equal(doc.counts.rewritten, COUNTED_BEFORE + 1, `the start overwrote the record counted at its write: ${JSON.stringify(doc.counts)}`);
  });
});
