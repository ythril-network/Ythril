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
 *   record onto the current stamp and the run never reads it again. Held here so the outcome is known, not assumed. In `warn` the edit's stamp is
 *   dropped (`additional_properties` fires on the old name), so the run still reaches the row and that case cannot fail (final review, N5): the
 *   `off` case below is the one that can.
 * - **N2 (final review).** The era was read under the names the schema has NOW: a row that still carries `weight` under a stamp older than a later
 *   run, a rename `weight` to `mass` (or `Product` to `Item`) found `mass` unitless-numeric in no row, no snapshot of a type that is gone, and a row
 *   above the stamp run's floor read null: the rename moved `2` and dropped the unit it still owed, so 2 kg became 2 g for good. The era is read under
 *   the names the row has (the schema's `renamedFrom` maps them to the declared ones), and a rename writes the unit beside the value it moves.
 * - **N5 (final review).** The same row in `validationMode: off`, edited before the run reaches it: the edit stamped it current with no unit owed
 *   (era by current names), so the run (`$ne toFp`) never wrote it either.
 *
 * ## What is held (no change follower is loaded: each run is started by the test, and driven pass by pass)
 *
 * - F2: `eraResolverFor` over a row whose own snapshot marks nothing, with the run's `stampUnit kg` as the fallback, answers kg; the run writes
 *   `weight@unit: kg` and the converted value 2000.
 * - F3: a run of no steps over a kg-era row writes `weight@unit: kg` (converted 2000), and a row in the usual unit already is left as it is.
 * - Suspicion 1: the run leaves no row reading a renamed quantity in the wrong unit.
 * - N2: a later run of a property rename (no unit stamp in it) writes `mass@unit: kg` beside the moved 2; a type rename writes `weight@unit: kg`;
 *   a row that landed above the stamp run's floor under the old stamp keeps its unit through a type rename.
 * - N5: an edit in `off` mode writes `weight@unit: kg` with it.
 *
 * Seen red on 5b01b4517 (F2, F3, suspicion 1) and b8de31675 (N2, N5); first red lines are in each case's message.
 *
 * Run: node --test testing/standalone/a-row-with-an-era-is-stamped-with-the-unit-it-was-stored-in-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';

const skip = await mongoSkipReason();
const SPACES = ['plain', 'nostep', 'renamed', 'later-prop', 'later-type', 'above', 'off'];
const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const typesOf = (weight, name = 'weight') => ({ validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { [name]: weight, sku: { type: 'string' } } } } } });
/** The schema a save that renamed `weight` to `mass` leaves: the new name declared, the old one in its `renamedFrom` (the planner records it, Q-1009). */
const massOf = (unit, mode = 'warn') => ({ validationMode: mode, typeSchemas: { entity: { Product: { propertySchemas: { mass: qty(unit, { renamedFrom: ['weight'] }), sku: { type: 'string' } } } } } });
/** The schema a save that renamed the type `Product` to `Item` leaves. */
const itemOf = (unit) => ({ validationMode: 'warn', typeSchemas: { entity: { Item: { renamedFrom: ['Product'], propertySchemas: { weight: qty(unit), sku: { type: 'string' } } } } } });
const PRODUCT = { kind: 'entity', type: 'Product' };
const STAMP_KG = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };

describe('a row with an era is stamped with the unit it was stored in (real MongoDB)', { skip }, () => {
  let door, entities, era, stamp;
  const waitForSnapshot = (space) => door.snapshotKept(space);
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

  describe('N2: a rename in a later run drops no unit a row still owes', () => {
    let propId, typeId;
    before(async () => {
      // The row keeps the kg stamp (its kg-to-g run is not started here: a member behind wrote it, or a fork was resolved), and a later save renames.
      await set('later-prop', typesOf(qty('kg')));
      propId = (await entities.upsertEntity('later-prop', 'Prop', 'Product', [], { weight: 2 })).entity._id;
      await set('later-prop', typesOf(qty('g')));
      await set('later-prop', massOf('g'));
      await set('later-type', typesOf(qty('kg')));
      typeId = (await entities.upsertEntity('later-type', 'Type', 'Product', [], { weight: 2 })).entity._id;
      await set('later-type', itemOf('g'));
    });

    it('a property rename writes the unit the moved value is in: mass 2 is 2 kg, never 2 g', async () => {
      await startAndDrive('later-prop', [{ op: 'renameProperty', kind: 'entity', type: 'Product', from: 'weight', to: 'mass' }]);
      const held = await row('later-prop', propId);
      assert.deepEqual(held.properties, { mass: 2, 'mass@unit': 'kg' }, 'the rename moved the 2 and dropped the unit: it now reads 2 g');
      assert.deepEqual(held._converted, { mass: 2000 });
    });

    it('a type rename writes the unit of the row\'s own snapshot, though the type is gone from the schema', async () => {
      await startAndDrive('later-type', [{ op: 'renameType', kind: 'entity', from: 'Product', to: 'Item' }]);
      const held = await row('later-type', typeId);
      assert.equal(held.type, 'Item');
      assert.deepEqual(held.properties, { weight: 2, 'weight@unit': 'kg' }, 'the rename moved the row onto the new stamp with no unit: it now reads 2 g');
      assert.deepEqual(held._converted, { weight: 2000 });
    });

    it('a row that landed above the stamp run\'s floor under the old stamp keeps its unit through the type rename', async () => {
      await set('above', typesOf(qty('kg')));
      const fpKg = door.fp('above');
      await entities.upsertEntity('above', 'Early', 'Product', [], { weight: 1 });
      // A member behind wrote the kg stamp above the floor the run will read: positions are the space's clock (microseconds, seeded by the write above),
      // and this row sits an hour ahead of it, so it is above the floor the run reads and its snapshot says kg. It is stored BEFORE the run starts:
      // the start wakes the run's background pass at once, and a row seeded after it races that pass (a run that ended first never renames the row,
      // 'Product' !== 'Item'), where a row stored before the start is in the page of every pass.
      const LANDED_ABOVE = Date.now() * 1000 + 3_600_000_000;
      await door.seed('above', 'entities', [{ _id: 'late', name: 'Late', type: 'Product', properties: { weight: 2 }, schemaFingerprint: fpKg, pos: LANDED_ABOVE, posAtSeq: LANDED_ABOVE }]);
      await set('above', itemOf('g'));
      const run = await door.runModule();
      const started = await run.startSchemaConvertRun({
        spaceId: 'above', types: [PRODUCT], source: { kind: 'write' }, steps: [{ op: 'renameType', kind: 'entity', from: 'Product', to: 'Item' }, STAMP_KG],
      });
      assert.equal(started.ok, true, JSON.stringify(started));
      const floor = started.run.stampFloors?.entity;
      assert.equal(typeof floor, 'number', 'the run read no floor: the premise (a stamp run with a floor) is gone');
      assert.ok(LANDED_ABOVE > floor, `the row is not above the floor (${LANDED_ABOVE} vs ${floor}): the premise of the case is gone`);
      const doc = await door.driveToEnd('above');
      assert.equal(doc?.state, 'complete', JSON.stringify(doc));
      const held = await row('above', 'late');
      assert.equal(held.type, 'Item');
      assert.deepEqual(held.properties, { weight: 2, 'weight@unit': 'kg' }, 'the row above the floor read null (the type is gone, so no snapshot answered): it now reads 2 g');
    });
  });

  describe('N5: validationMode off, a record edited between a rename-with-unit-change and its run', () => {
    it('the edit writes the unit the value was stored in, so the run that never reaches the row leaves it reading kg', async () => {
      await set('off', { ...typesOf(qty('kg')), validationMode: 'off' });
      const id = (await entities.upsertEntity('off', 'Off', 'Product', [], { weight: 2 })).entity._id;
      await set('off', massOf('g', 'off'));
      await entities.updateEntityById('off', id, { description: 'edited after the save, before the run' });
      const edited = await row('off', id);
      assert.equal(edited.schemaFingerprint, door.fp('off'), 'the edit did not stamp the row current: the premise of the case (off mode conforms) is gone');
      assert.equal(edited.properties['weight@unit'], 'kg', `the edit left the value unit-less on the current stamp: it reads 2 g (${JSON.stringify(edited.properties)})`);
      await startAndDrive('off', [{ op: 'renameProperty', kind: 'entity', type: 'Product', from: 'weight', to: 'mass' }, STAMP_KG]);
      const held = await row('off', id);
      assert.equal(held.properties['weight@unit'] ?? held.properties['mass@unit'], 'kg', `the run left the value reading g: ${JSON.stringify(held.properties)}`);
    });
  });
});
