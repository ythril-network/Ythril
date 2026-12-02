/**
 * A row whose unit-less value was stored in another unit than the usual one now never reaches the current stamp without the unit it was stored in
 * (Q-1002, bundle-392 review of E1, F2, F3 and suspicion 1; design-rev Q3, Q4, Q6).
 *
 * ## What it prevents
 *
 * - **F2.** `eraResolverFor` answered "already in the usual unit now" (`null`) for a row whose OWN snapshot did not mark the property at all. A plain
 *   `weight` written under no mark, then marked kg (a first mark, no run: the row reads 2 kg), then kg became g: the planner stamps kg onto weight,
 *   the row's snapshot marks nothing, so the run wrote no unit, and the quiet stamp moved the row onto the current fingerprint: 2 g. A snapshot that
 *   does not mark a quantity gives no era of its own: the run's step unit answers (`fallbackUnit`), in the answer to the property (`unitOf`) and in the
 *   decision whether a page needs the run at all (`needsFallback`).
 * - **F3.** A run with no `stampUnit` for a row's type (a save with `convertRecords: {}`, a rename on the type, a peer behind writing the old
 *   fingerprint after the stamp run ended) found the row's change empty and moved it onto the current fingerprint with `stampQuietly`, leaving its
 *   kg-era value to read as g. The row writes the unit its era names, guarded as a stamp-only change.
 * - **Suspicion 1.** A record edited after a save that renamed weight to mass and changed kg to g, before the run reached it: the edit moves the
 *   record onto the current stamp and the run never reads it again. Held here so the outcome is known, not assumed.
 *
 * ## What is held (no change follower is loaded: each run is started by the test, and driven pass by pass)
 *
 * - F2: `eraResolverFor` over a row whose own snapshot marks nothing, with the run's `stampUnit kg` as the fallback, answers kg; the run writes
 *   `weight@unit: kg` and the converted value 2000.
 * - F3: a run of no steps over a kg-era row writes `weight@unit: kg` (converted 2000), and a row in the usual unit already is left as it is.
 * - Suspicion 1: the run leaves no row reading a renamed quantity in the wrong unit.
 *
 * Seen red on 5b01b4517; first red lines are in each case's message.
 *
 * Run: node --test testing/standalone/a-row-with-an-era-is-stamped-with-the-unit-it-was-stored-in-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SPACES = ['plain', 'nostep', 'renamed'];
const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const typesOf = (weight, name = 'weight') => ({ validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { [name]: weight, sku: { type: 'string' } } } } } });
const PRODUCT = { kind: 'entity', type: 'Product' };
const STAMP_KG = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };

describe('a row with an era is stamped with the unit it was stored in (real MongoDB)', { skip }, () => {
  let door, entities, era, stamp;
  const waitForSnapshot = (space) => waitForValue(() => door.mongo.col(door.spaceCollection(space, 'schemaSnapshots')).findOne({ _id: door.fp(space) }), 10_000, 50, undefined,
    { what: `the snapshot row of ${space}'s current variation` });
  const set = async (space, meta) => { door.setMeta(space, meta); await waitForSnapshot(space); };
  const row = (space, id) => door.coll(space, 'entities').findOne({ _id: id });
  const startAndDrive = async (space, steps) => {
    const run = await door.runModule();
    const started = await run.startSchemaConvertRun({ spaceId: space, types: [PRODUCT], source: { kind: 'write' }, steps });
    assert.equal(started.ok, true, JSON.stringify(started));
    const doc = await door.driveToEnd(space);
    assert.equal(doc?.state, 'complete', JSON.stringify(doc));
    return doc;
  };

  before(async () => {
    door = await openConvertDoor({ name: 'b392era', spaces: SPACES, metaOf: () => ({}) });
    entities = await import('../../server/dist/brain/entities.js');
    era = await import('../../server/dist/spaces/unitless-unit.js');
    stamp = await import('../../server/dist/spaces/schema-stamp.js');
  });
  after(async () => { (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  describe('F2: a snapshot that does not mark the property', () => {
    let rowId;
    before(async () => {
      await set('plain', typesOf({ type: 'number' }));
      rowId = (await entities.upsertEntity('plain', 'Plain', 'Product', [], { weight: 2 })).entity._id;
      await set('plain', typesOf(qty('kg')));
      await set('plain', typesOf(qty('g')));
    });

    it('eraResolverFor answers the step unit for a row whose own snapshot marks nothing, never "already in the new unit"', async () => {
      const pair = stamp.readMetaForWrite('plain');
      const stored = await row('plain', rowId);
      assert.notEqual(stored.schemaFingerprint, pair.stamp.fp, 'the row already carries the current fingerprint: the premise of the case is gone');
      const eraOf = await era.eraResolverFor('plain', pair, 'entity', [stored], { steps: [STAMP_KG], stampFloors: { entity: Number.MAX_SAFE_INTEGER } });
      assert.deepEqual(eraOf(stored), { weight: 'kg' }, 'the row reads 2 g: its snapshot marks no weight, and the answer was "already in the new unit"');
      assert.equal(eraOf.unitOf(stored, 'weight'), 'kg');
    });

    it('the run writes kg beside the 2, and its converted value is 2000 g', async () => {
      await startAndDrive('plain', [STAMP_KG]);
      const held = await row('plain', rowId);
      assert.deepEqual(held.properties, { weight: 2, 'weight@unit': 'kg' }, 'the run moved the row onto the current fingerprint without the unit: it reads 2 g');
      assert.deepEqual(held._converted, { weight: 2000 });
    });
  });

  describe('F3: a run with no unit stamp for the type', () => {
    let eraId, nowId;
    before(async () => {
      await set('nostep', typesOf(qty('kg')));
      eraId = (await entities.upsertEntity('nostep', 'Era', 'Product', [], { weight: 2 })).entity._id;
      await set('nostep', typesOf(qty('g')));
      nowId = (await entities.upsertEntity('nostep', 'Now', 'Product', [], { weight: 2000 })).entity._id;
    });

    it('a run of no steps writes the unit a kg-era row was stored in, and leaves a row in the usual unit as it is', async () => {
      await startAndDrive('nostep', []);
      const held = await row('nostep', eraId);
      assert.deepEqual(held.properties, { weight: 2, 'weight@unit': 'kg' }, 'the row was moved onto the current fingerprint with no unit: it reads 2 g');
      assert.deepEqual(held._converted, { weight: 2000 });
      assert.equal((await row('nostep', eraId)).schemaFingerprint, door.fp('nostep'));
      assert.deepEqual((await row('nostep', nowId)).properties, { weight: 2000 });
    });
  });

  describe('suspicion 1: a record edited between a rename-with-unit-change and its run', () => {
    let editedId, untouchedId;
    before(async () => {
      await set('renamed', typesOf(qty('kg')));
      editedId = (await entities.upsertEntity('renamed', 'Edited', 'Product', [], { weight: 2 })).entity._id;
      untouchedId = (await entities.upsertEntity('renamed', 'Untouched', 'Product', [], { weight: 2 })).entity._id;
      await set('renamed', typesOf(qty('g'), 'mass'));
      await entities.updateEntityById('renamed', editedId, { description: 'edited after the save, before the run' });
    });

    it('the run leaves neither record reading its weight in the wrong unit', async () => {
      await startAndDrive('renamed', [{ op: 'renameProperty', kind: 'entity', type: 'Product', from: 'weight', to: 'mass' }, STAMP_KG]);
      for (const [label, id] of [['untouched', untouchedId], ['edited', editedId]]) {
        const held = await row('renamed', id);
        assert.deepEqual(held._converted, { mass: 2000 }, `the ${label} record reads its weight wrongly: ${JSON.stringify({ properties: held.properties, converted: held._converted })}`);
      }
    });
  });
});
