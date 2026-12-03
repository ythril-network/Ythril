/**
 * A usual unit is not changed a second time for a kind while a unit-stamp run of that kind is running (Q-1002, bundle-392 final review, N4; lens sweep B
 * S-B8).
 *
 * ## What it prevents
 *
 * A second change joining the run kept the earlier step and the run's first floor (`restartedSchemaConvertRun`: an earlier unit is the oldest era,
 * the run's floors win). kg to g starts the run (floor F1); before it ends g to lb is saved; a row with no era of its own that landed between F1 and the
 * second save was written in g, sits above F1, reads null, and is read as lb. The caller doors refuse the second change while the run runs
 * (409 `schema_convert_running`, in words that say why, the same on every door); the funnel, which has no caller, never refuses. With the refusal, a
 * run holds at most one unit change per kind, so one floor per kind is the floor of every stamp it holds and S-B8 (a floor per stamp) needs no change.
 *
 * ## What is held (kg inline in a space with a running run holding `stampUnit kg` of entities, and in a space with none)
 *
 * Through each inline door (PATCH, `schema_update`, `PUT /schema`, the single-type PUT): the change to g is refused 409 `schema_convert_running` and
 * nothing is stored while the run runs; the same change in the space with no run is accepted.
 *
 * Seen red on b8de31675, first red line: the change is accepted (200) under the running run.
 *
 * ## What the accepted rows wait for
 *
 * The run an accepted change starts is written AFTER its door answered (the follower marks the stamps owed, then starts in the space's turn), and an
 * earlier change's finished run document stays. A row that waited for "no run running" passed on that old document, changed the space again and was
 * refused 409 (Full run 47147554282, bundle-274). Each accepted row waits for the run of its own change (`runOfChangeEnded`: a generation above the one read
 * before the change, ended, no owed mark, every queued start taken); the last row holds the wait itself against a run whose write is parked.
 *
 * Run: node --test testing/standalone/a-second-unit-change-waits-for-the-first-unit-stamp-run-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance, INLINE_DOORS } from './_schema-doors.mjs';
import { parkWrites, settleWithin } from './_write-faults.mjs';

const dir = tempInstanceDir('ythril-second-unit-change-');
const skip = await mongoSkipReason();
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const metaWith = (unit) => ({ typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit) } } } } });
const STAMP_KG = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };

describe('a second unit change waits for the first unit-stamp run (real MongoDB)', { skip }, () => {
  let inst;
  before(async () => {
    await openTestMongo('second_unit_change');
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [] },
        { id: 'busy', label: 'Busy', folders: [], meta: metaWith('kg') },
        { id: 'free', label: 'Free', folders: [], meta: metaWith('kg') },
      ],
    });
    const { col } = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    // The run of the first change, leased by a pass that is still on it (a lease in the future), so no watcher takes it: it is running when the doors ask.
    await col(spaceCollection('busy', 'schemaConvertRun')).insertOne({
      _id: 'run', state: 'running', toFp: 'f'.repeat(64), types: [{ kind: 'entity', type: 'Product', done: false }], steps: [STAMP_KG],
      splitDeclared: {}, stampFloors: { entity: 10 }, stepsRefused: [], sources: [], owed: false, startedAt: new Date().toISOString(),
      cursor: null, counts: { stamped: 0, rewritten: 0, unconverted: 0, moved: 0, edgesRestamped: 0 }, failures: 0, sweepLeaseAt: Date.now() + 3_600_000, generation: 1,
    });
  });
  beforeEach(() => inst.reset());
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  for (const doorName of INLINE_DOORS) {
    it(`${doorName}: the change to g is refused 409 while the run runs, and stores nothing`, async () => {
      const r = await inst.doors[doorName]('busy', metaWith('g'));
      assert.equal(r.refused, true, `the second unit change was accepted under a running unit-stamp run: ${r.text.slice(0, 300)}`);
      assert.equal(r.status, 409, r.text.slice(0, 300));
      assert.match(r.text, /schema_convert_running|still being applied|running/i);
      assert.deepEqual(inst.heldTypes('busy'), metaWith('kg').typeSchemas, 'a refused change stored something');
    });

    it(`${doorName}: the same change in a space with no run is accepted`, async () => {
      // An accepted change starts its run in the background AFTER the door answered (no records: it ends at once). The next row of this file changes the same
      // space, so this row waits for the run of the change it made (and says which), never for "no run running": before that run is written there is none to see.
      const before = await inst.runGeneration('free');
      const r = await inst.doors[doorName]('free', metaWith('g'));
      assert.equal(r.refused, false, r.text.slice(0, 300));
      await inst.runOfChangeEnded('free', before);
    });
  }

  it('the wait for the run of a change holds while that run is not yet written', async () => {
    // The race of Full run 47147554282: the run of an accepted change is written after the door answered, so a wait that asks "is a run running" passes on
    // the document of an earlier change (or on none), and the next change finds the run running and is refused. The run's own write is parked here.
    const { col } = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    const park = parkWrites(Object.getPrototypeOf(col('probe')));
    let parked;
    try {
      parked = park.arm(spaceCollection('free', 'schemaConvertRun'), { when: (_method, args) => args.some(a => a?._id === 'run') });
      const before = await inst.runGeneration('free');
      // Not awaited yet: a REST door takes the space's turn (`restartSchemaConvertInTurn`), which the parked start holds.
      const door = inst.doors['space-patch']('free', metaWith('g'));
      await parked.reached;
      const wait = await settleWithin(inst.runOfChangeEnded('free', before), 400);
      assert.equal(wait.settled, false, 'the wait ended before the run of the change was written');
      parked.release();
      const r = await door;
      assert.equal(r.refused, false, r.text.slice(0, 300));
      await wait.rest;
      const run = await col(spaceCollection('free', 'schemaConvertRun')).findOne({ _id: 'run' });
      assert.ok(run && run.generation > before && run.state !== 'running', `the wait ended before the run of the change had ended: ${JSON.stringify(run)}`);
    } finally {
      parked?.release();
      park.restore();
    }
  });
});
