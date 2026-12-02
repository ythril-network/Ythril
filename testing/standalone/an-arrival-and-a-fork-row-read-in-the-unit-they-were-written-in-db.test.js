/**
 * A row that arrives during a unit-stamp run, a fork row after the run, and an orphan fork a Review keeps are read in the unit they were written in
 * (Q-1002, bundle-392 final review N3 and N6, lens sweep B S-B9 and S-B10; design-rev Q6).
 *
 * ## What it prevents
 *
 * - **N3.** A row with no era of its own takes the unfinished run's step unit when it landed at or below the run's floor. An ARRIVING document has no
 *   position: a new id found none in the store and read the step's unit (kg), a replacement read the old copy's position. The recorder judged its bounds
 *   in kg and `_converted` was written as kg; the run then read the row (above the floor) as g and stamped it quietly, so the stored row and its saved
 *   reading disagreed. An arriving row lands NOW, above every floor (`eraResolverUnder`'s arrival form, read by both the arrival writer and the recorder).
 * - **N6.** The run skips fork rows, so a fork row (a version fetched only, no era of its own) read kg during the run and g the moment it ended: a keep
 *   later stored it unit-less. The era's fallback is the unit stamps and floors of the last finished run when none is running.
 * - **S-B9.** The orphan keep (`resolveOrphan`, `keep: 'fork'`) stated only the converted value and left the unit-less value to a run that never stamps a
 *   row it kept: it asks `owedUnitSet` as the parent keep (`fork-keep.ts`) does and writes the unit beside the value.
 *
 * ## What is held (strict space, weight kg then g with `maximum: 1000`; the kg variation's snapshot is held)
 *
 * - A run is running (step `stampUnit kg`, floor at the position of the one stored row): the recorder records nothing for an arriving 2 with no
 *   stamp (2 g), the writer stores `_converted` 2, for a new id and for the replacement of the row below the floor alike.
 * - The same run complete: a fork row below the floor reads kg; a chosen row above it reads the usual unit.
 * - An orphan fork carrying the kg stamp, kept: it is stored with `weight@unit: kg` and `_converted` 2000.
 *
 * Seen red on b8de31675, first red lines: the recorder records `maximum` for the arriving 2 g; the fork row reads `{}` after the run; the kept orphan has no unit.
 *
 * Run: node --test testing/standalone/an-arrival-and-a-fork-row-read-in-the-unit-they-were-written-in-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { initForkFixtures, seedFork } from './_fork-kinds.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SPACES = ['arr', 'fin', 'orph'];
const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const productIn = (unit, extra = {}) => ({ validationMode: 'strict', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit, extra) } } } } });
const STAMP_KG = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };

describe('an arrival, a fork row and an orphan keep read a value in the unit it was written in (real MongoDB)', { skip }, () => {
  let door, recording, arrivals, era, stamp, forks;
  const fpKg = {};
  /** A run as the change follower leaves it before its first pass: the stamp step and the floor (`low`), state as given. */
  const runDoc = (space, state, floor) => door.mongo.col(door.spaceCollection(space, 'schemaConvertRun')).insertOne({
    _id: 'run', state, toFp: door.fp(space), types: [{ kind: 'entity', type: 'Product', done: state === 'complete' }], steps: [STAMP_KG],
    splitDeclared: {}, stampFloors: { entity: floor }, stepsRefused: [], sources: [], owed: false, startedAt: new Date().toISOString(),
    cursor: null, counts: { stamped: 0, rewritten: 0, unconverted: 0, moved: 0, edgesRestamped: 0 }, failures: 0, sweepLeaseAt: 0, generation: 1,
  });

  before(async () => {
    door = await openConvertDoor({ name: 'b392arrfork', spaces: SPACES, metaOf: () => productIn('kg') });
    for (const s of SPACES) {
      fpKg[s] = door.fp(s);
      await waitForValue(() => door.mongo.col(door.spaceCollection(s, 'schemaSnapshots')).findOne({ _id: fpKg[s] }), 10_000, 50, undefined, { what: `the kg snapshot of ${s}` });
    }
    recording = await import('../../server/dist/sync/arrival-recording.js');
    arrivals = await import('../../server/dist/sync/arrivals.js');
    era = await import('../../server/dist/spaces/unitless-unit.js');
    stamp = await import('../../server/dist/spaces/schema-stamp.js');
    forks = await import('../../server/dist/brain/forks.js');
    await initForkFixtures();
  });
  after(async () => { await door?.close(); });

  describe('N3: an arrival during the run lands now, above the floor', () => {
    let floor;
    before(async () => {
      const [old] = await door.seed('arr', 'entities', [{ _id: 'old', name: 'Old', type: 'Product', properties: { weight: 1 } }]);
      floor = old.pos;
      door.setMeta('arr', productIn('g', { maximum: 1000 }));
      await runDoc('arr', 'running', floor);
    });
    const arriving = (id, seq) => ({ _id: id, spaceId: 'arr', name: id, type: 'Product', tags: [], properties: { weight: 2 }, seq, author: 'a-peer', createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z' });

    it('the recorder judges an arriving 2 with no stamp as 2 g: the maximum of 1000 g is not broken', async () => {
      const doc = arriving('new-one', 2);
      const watch = await recording.watchArrivals('arr', 'entities', [doc], 'import');
      const codes = watch === null ? [] : (recording.recordedOf(watch, [doc], 'import').get(doc) ?? []).map(v => v.code);
      assert.deepEqual(codes, [], 'the arrival was judged in the run\'s step unit (kg, 2000 g) and recorded as over the maximum');
    });

    it('the writer states the converted value of a new id in the usual unit (2), and of a replacement of a row below the floor too', async () => {
      for (const [id, seq] of [['new-one', 2], ['old', 5_000]]) {
        const out = await arrivals.writeArrivals('arr', 'entities', 'entity', [arriving(id, seq)], {});
        assert.deepEqual(out.refused, [], JSON.stringify(out.refused));
        const held = await door.coll('arr', 'entities').findOne({ _id: id });
        assert.deepEqual(held?._converted, { weight: 2 }, `${id}: the arrival's 2 was read in the step's unit (kg): saved as ${JSON.stringify(held?._converted)}`);
      }
    });
  });

  describe('N6: a fork row keeps the era the finished run held', () => {
    it('a row with no era of its own below the floor reads kg after the run, one above it the usual unit', async () => {
      door.setMeta('fin', productIn('g'));
      await runDoc('fin', 'complete', 1_000_000);
      const pair = stamp.readMetaForWrite('fin');
      const forkRow = { _id: 'a-fork', type: 'Product', properties: { weight: 2 }, forkOf: 'its-parent' };
      const above = { _id: 'above', type: 'Product', properties: { weight: 2 }, pos: 2_000_000 };
      const eraOf = await era.eraResolverFor('fin', pair, 'entity', [forkRow, above], era.UNFINISHED_RUN);
      assert.deepEqual(eraOf(forkRow), { weight: 'kg' }, 'the run ended and the fork row it never stamped reads g: a keep then stores it unit-less');
      assert.deepEqual(eraOf(above), {}, 'a row that landed above the floor was written in the new unit');
    });
  });

  describe('S-B9: the orphan keep writes the unit beside the value', () => {
    it('an orphan fork carrying the kg stamp is kept with weight@unit: kg and the converted 2000', async () => {
      const fork = await seedFork(door, 'orph', 'entity', 'its-gone-parent', 7, { name: 'Orphan', type: 'Product', properties: { weight: 2 }, schemaFingerprint: fpKg['orph'] });
      door.setMeta('orph', productIn('g'));
      await forks.resolveFork('orph', { kind: 'entity', forkId: fork._id, keep: 'fork', ifMatchSeq: fork.seq, ifMatchParentSeq: 0 });
      const held = await door.coll('orph', 'entities').findOne({ _id: fork._id });
      assert.deepEqual(held?.properties, { weight: 2, 'weight@unit': 'kg' }, 'the keep stored the kg-era value unit-less: it now reads 2 g');
      assert.deepEqual(held?._converted, { weight: 2000 });
    });
  });
});
