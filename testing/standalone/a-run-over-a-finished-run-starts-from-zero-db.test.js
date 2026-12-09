/**
 * A conversion run started over a finished run counts and lists only its own records (bundle-446 lens round, finding R1).
 *
 * ## What it prevents
 *
 * The run document of a space is never deleted: a finished run (`complete`, or `failed` and given up) stays as the status, and a later start
 * writes a new run over it. The write kept the stored counts, so that a restart of an UNFINISHED run keeps the records a pass counted between
 * its read and its write (F13). Over a finished run that merge brought the old run's tally into the new one: the status and the audit entry
 * added both runs, and the new run began its listing at the old count, so once an earlier run had reached the ceiling of listed items
 * (`UNCONVERTED_ITEMS_PER_RUN_MAX`) the new run listed none of its own unconverted records.
 *
 * ## The case
 *
 * A finished run whose counts stand at the ceiling and whose `unconvertedNotListed` is 4, and a space whose edge relabel is refused for one edge
 * (`relationship_exists`) while two others are relabelled. The new run, started over it, counts rewritten 2 and unconverted 1, carries no
 * `unconvertedNotListed`, and lists its one item. Both a `complete` and a `failed` run before it.
 *
 * Run: node --test testing/standalone/a-run-over-a-finished-run-starts-from-zero-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';

const skip = await mongoSkipReason();
const SPACES = { complete: 'b446fin1', failed: 'b446fin2' };
const AT = '2026-01-01T00:00:00.000Z';
const RELABEL = { op: 'renameType', kind: 'edge', from: 'knows', to: 'likes' };

describe('a run started over a finished run counts and lists only its own records (real MongoDB)', { skip }, () => {
  let door, run, edgeIdFor, ceiling;
  before(async () => {
    door = await openConvertDoor({ name: 'b446finishedrun', spaces: Object.values(SPACES) });
    run = await door.runModule();
    ({ edgeIdFor } = await import('../../server/dist/brain/edge-id.js'));
    ({ UNCONVERTED_ITEMS_PER_RUN_MAX: ceiling } = await import('../../server/dist/brain/schema-convert-items.js'));
  });
  after(async () => { run?.stopSchemaConvertWatcher(); await door?.close(); });

  for (const [state, space] of Object.entries(SPACES)) {
    it(`over a ${state} run: the new run's counts, its items and its unlisted tally are its own`, async () => {
      await door.seed(space, 'entities', ['a', 'b', 'c'].map(id => ({ _id: id, name: id.toUpperCase(), type: 'person', properties: {} })));
      const edge = (from, to, label) => ({ _id: edgeIdFor(from, to, label), from, to, label });
      const blocked = edge('a', 'b', 'knows');
      await door.seed(space, 'edges', [blocked, edge('a', 'b', 'likes'), edge('a', 'c', 'knows'), edge('b', 'c', 'knows')]);
      await door.mongo.col(door.spaceCollection(space, 'schemaConvertRun')).insertOne({
        _id: 'run', toFp: door.fp(space), types: [{ kind: 'edge', type: 'knows', done: true }], steps: [], splitDeclared: {}, stepsRefused: [],
        sources: [{ kind: 'act', at: AT }], owed: false, syncedFirst: { asked: 0, answered: 0 }, startedAt: AT, finishedAt: AT, cursor: null,
        counts: { stamped: 3, rewritten: 9, unconverted: ceiling, moved: 1, edgesRestamped: 2 }, unconvertedNotListed: 4,
        state, failures: state === 'failed' ? 3 : 0, sweepLeaseAt: 0, generation: 3,
      });

      const started = await run.startSchemaConvertRun({ spaceId: space, types: [{ kind: 'edge', type: 'knows' }], steps: [RELABEL], source: { kind: 'act' } });
      assert.equal(started.ok, true, JSON.stringify(started));
      assert.equal(started.state, 'started', 'a finished run is started over, not restarted');
      const done = await door.runSettled(space, 'the new run to end');
      assert.equal(done?.state, 'complete', JSON.stringify(done));
      assert.equal(done.generation, 4);

      assert.deepEqual(done.counts, { stamped: 0, rewritten: 2, unconverted: 1, moved: 0, edgesRestamped: 0 },
        `the new run began from the old run's tally: ${JSON.stringify(done.counts)}`);
      assert.equal(done.unconvertedNotListed, undefined, `the new run carries the old run's unlisted tally: ${done.unconvertedNotListed}`);
      const items = await door.itemRows(space);
      assert.deepEqual(items.map(i => [i.recordId, i.reason]), [[blocked._id, 'relationship_exists']],
        'the new run listed none of its own unconverted records: its listing began at the old run\'s count');
    });
  }
});
