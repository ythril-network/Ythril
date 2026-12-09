/**
 * A restart of an unfinished conversion run keeps the unlisted tally a landed record adds between the restart's read and its write
 * (bundle-446 lens round, finding R2; the counts half is F13, `a-restart-keeps-the-tally-a-landed-record-adds-db`).
 *
 * ## What it prevents
 *
 * A pass counts an unconverted record that it did not list (the run is at its ceiling of listed items) in the top-level field
 * `unconvertedNotListed`, in the same `$inc` as the counts. The restart kept the stored `counts` over its replace and wrote the `unconvertedNotListed`
 * it had read, so an unlisted record counted in that window was overwritten: the status said fewer records were left out of the list than were.
 *
 * ## The case
 *
 * An unfinished run with `unconvertedNotListed` 2. The write of the restart is held at the store's door for one `$inc` of one more unconverted
 * record left out of the list (`counts.unconverted` and `unconvertedNotListed`, as the pass writes them), and then goes on. The restarted run
 * says 3, for a restart alone and for a start that joins the run.
 *
 * Run: node --test testing/standalone/a-restart-keeps-the-unlisted-tally-a-landed-record-adds-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { conversionSettled } from './_conversion-settled.mjs';

const skip = await mongoSkipReason();
const S = 'b446keepunlisted';
const AT = '2026-01-01T00:00:00.000Z';
const WRITES = ['replaceOne', 'updateOne', 'findOneAndReplace', 'findOneAndUpdate'];
const MOVED = { validationMode: 'strict', typeSchemas: { entity: { person: { propertySchemas: { age: { type: 'number' }, extra: { type: 'string' } } } } } };

describe('a restart keeps the unlisted tally a landed record adds (real MongoDB)', { skip }, () => {
  let door, run, proto, originals;
  before(async () => {
    door = await openConvertDoor({ name: 'b446keepunlisted', spaces: [S], metaOf: () => ({ validationMode: 'strict', typeSchemas: { entity: { person: { propertySchemas: { age: { type: 'number' } } } } } }) });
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

  /** An unfinished run (its lease held, so no pass takes it) whose restart's write first takes one more unlisted record into its tally. */
  async function unfinishedRunWithAnUnlistedLandingAtItsWrite() {
    await door.mongo.col(door.spaceCollection(S, 'schemaConvertRun')).insertOne({
      _id: 'run', toFp: door.fp(S), types: [{ kind: 'entity', type: 'person', done: false }], steps: [], splitDeclared: {}, stepsRefused: [],
      sources: [{ kind: 'write', at: AT }], owed: false, syncedFirst: { asked: 0, answered: 0 }, startedAt: AT, cursor: null,
      counts: { stamped: 0, rewritten: 0, unconverted: 12, moved: 0, edgesRestamped: 0 }, unconvertedNotListed: 2, state: 'running', failures: 0,
      sweepLeaseAt: Date.now() + 3_600_000, generation: 1,
    });
    let landings = 0;
    for (const m of WRITES) {
      proto[m] = async function landing(...args) {
        const [filter, change] = args;
        const replaces = Array.isArray(change) || (change && !Object.keys(change).some(k => k.startsWith('$')));
        if (this.collectionName === door.spaceCollection(S, 'schemaConvertRun') && filter?._id === 'run' && typeof filter.generation === 'number' && replaces && landings === 0) {
          landings += 1;
          // An unconverted record the pass did not list, counted as it landed: between the restart's read and its write.
          await originals.updateOne.call(this, { _id: 'run', generation: filter.generation }, { $inc: { 'counts.unconverted': 1, unconvertedNotListed: 1, pageDone: 1 } });
        }
        return originals[m].apply(this, args);
      };
    }
    door.setMeta(S, MOVED);
    return () => landings;
  }

  it('a restart alone: the unlisted record counted between its read and its write is in the tally', async () => {
    const landings = await unfinishedRunWithAnUnlistedLandingAtItsWrite();
    assert.equal(await run.restartSchemaConvertRun(S), true);
    assert.equal(landings(), 1, 'the landing was made at the restart\'s write');
    const doc = await door.runDoc(S);
    assert.equal(doc.counts.unconverted, 13, `the restart lost the record counted at its write: ${JSON.stringify(doc.counts)}`);
    assert.equal(doc.unconvertedNotListed, 3, `the restart overwrote the unlisted tally a landed record added: ${doc.unconvertedNotListed}`);
  });

  it('a start that joins the run: the unlisted record counted between its read and its write is in the tally', async () => {
    const landings = await unfinishedRunWithAnUnlistedLandingAtItsWrite();
    const started = await run.startSchemaConvertRun({ spaceId: S, types: [{ kind: 'entity', type: 'person' }], steps: [], source: { kind: 'write' } });
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.equal(landings(), 1, 'the landing was made at the start\'s write');
    const doc = await door.runDoc(S);
    assert.equal(doc.unconvertedNotListed, 3, `the start overwrote the unlisted tally a landed record added: ${doc.unconvertedNotListed}`);
  });
});
