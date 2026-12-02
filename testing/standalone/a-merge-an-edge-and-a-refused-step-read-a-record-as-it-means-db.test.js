/**
 * The merge, the edge planner and a run whose rename is refused read a record whose usual unit changed as it MEANS (Q-1002, design-rev Q5,
 * amendment A4).
 *
 * ## What it prevents
 *
 * A unit-less value means the usual unit of the schema its record was written under (`spaces/unitless-unit.ts`). Three readers still read the
 * bare number after kg became g:
 *
 * - **The merge** compared `2000` (a survivor written in g) with an absorbed kg-era `2` as a conflict, and carried an absorbed-only `2` over
 *   unit-less onto a survivor stamped under g: 2 kg became 2 g. It reads both sides through their era (`meantRecord`), so the pair compares by era
 *   and the absorbed value brings its unit.
 * - **The edge planner** judged the stored edge, not the edge as it means: under strict `maximum: 1000` g, a kg-era `300` is 300000 g, a bound
 *   the edge already broke; the check saw 300 g, called the edge conforming, and the converge stamped it as conforming while writing
 *   `load@unit: kg` beside it. The refusal (and the bulk pre-checks that share it) classifies against `meant`, so the bound is pre-existing.
 * - **A run whose rename is refused** listed the record whole and wrote nothing, so the kg-era `300` kept reading 300 g until another run. It
 *   writes the stamp alone (a change of no meaning, guarded on its introduced rows) and lists the rename unconverted.
 *
 * Seen red on acfdcc7d6, first red line: the merge plan names `mass` as a conflict between 2000 and 2.
 *
 * Run: node --test testing/standalone/a-merge-an-edge-and-a-refused-step-read-a-record-as-it-means-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const MERGE = (unit) => ({ validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { mass: qty(unit) } } } } });
const EDGE = (unit, extra = {}) => ({ validationMode: 'strict', typeSchemas: { edge: { carries: { propertySchemas: { load: qty(unit, extra) } } } } });
const ALONE_BEFORE = { validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty('kg'), nick: { type: 'string' } } } } } };
const ALONE_AFTER = { validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty('g'), alias: { type: 'string', pattern: '^.{0,2}$' } } } } } };
const METAS = { merge: MERGE('kg'), edge: EDGE('kg'), alone: ALONE_BEFORE };

describe('a merge, an edge and a refused step read a record as it means (real MongoDB)', { skip }, () => {
  let door, entities, edges, merge;
  before(async () => {
    door = await openConvertDoor({ name: 'b392meant', spaces: Object.keys(METAS), metaOf: (s) => METAS[s] });
    // The kg variation's snapshot (the era of every kg-stamped row) is written detached by the meta write: wait for each space's row.
    for (const s of Object.keys(METAS)) {
      const fp = door.fp(s);
      await waitForValue(() => door.mongo.col(door.spaceCollection(s, 'schemaSnapshots')).findOne({ _id: fp }), 10_000, 50, undefined, { what: `the kg snapshot of ${s}` });
    }
    entities = await import('../../server/dist/brain/entities.js');
    edges = await import('../../server/dist/brain/edges.js');
    merge = await import('../../server/dist/brain/merge.js');
  });
  after(async () => { (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  const row = (space, part, id) => door.coll(space, part).findOne({ _id: id });

  describe('the merge (A4): a survivor written in g, an absorbed kg-era 2', () => {
    let ids;
    before(async () => {
      const absorbedSame = (await entities.upsertEntity('merge', 'Absorbed same', 'Product', [], { mass: 2 })).entity._id;
      const absorbedOnly = (await entities.upsertEntity('merge', 'Absorbed only', 'Product', [], { mass: 2 })).entity._id;
      door.setMeta('merge', MERGE('g'));
      const survivorSame = (await entities.upsertEntity('merge', 'Survivor same', 'Product', [], { mass: 2000 })).entity._id;
      const survivorBare = (await entities.upsertEntity('merge', 'Survivor bare', 'Product', [], {})).entity._id;
      ids = { absorbedSame, absorbedOnly, survivorSame, survivorBare };
    });

    it('compares the pair by era: 2000 g and a kg-era 2 are one value, no conflict', async () => {
      const result = await merge.computeMergePlan('merge', ids.survivorSame, ids.absorbedSame);
      assert.ok(!('error' in result), JSON.stringify(result));
      assert.deepEqual(result.plan.propertyConflicts.map(c => [c.key, c.survivorValue, c.absorbedValue]), [], 'the absorbed 2 was read in the usual unit now');
    });

    it('carries an absorbed-only kg-era 2 with its era: the survivor holds 2 kg (2000 g), not 2 g', async () => {
      const outcome = await merge.mergeEntities('merge', ids.survivorBare, ids.absorbedOnly, []);
      assert.equal(outcome.kind, 'merged', JSON.stringify(outcome));
      const survivor = await row('merge', 'entities', ids.survivorBare);
      assert.deepEqual(survivor._converted, { mass: 2000 }, `the absorbed value lost its era: ${JSON.stringify(survivor.properties)}`);
    });
  });

  describe('the edge planner (E1b departure 1): strict, maximum 1000 g, a stored kg-era load 300', () => {
    before(async () => {
      await door.seed('edge', 'entities', [{ _id: 'a', name: 'A' }, { _id: 'b', name: 'B' }]);
      await edges.upsertEdge('edge', 'a', 'b', 'carries', undefined, undefined, undefined, { load: 300 });
      door.setMeta('edge', EDGE('g', { maximum: 1000 }));
    });

    it('a description edit is judged against the edge as it means: the bound is pre-existing and the edge is not stamped as conforming', async () => {
      let check;
      await edges.upsertEdge('edge', 'a', 'b', 'carries', undefined, undefined, 'edited after the unit changed', undefined, undefined, undefined, undefined, { onValidation: (c) => { check = c; } });
      assert.deepEqual(check.introduced.map(v => v.code), [], 'the edit introduced nothing');
      assert.deepEqual(check.preExisting.map(v => v.code), ['maximum'], 'the bound the edge already broke (300 kg) was not seen: the stored 300 was read as 300 g');
      const stored = (await door.coll('edge', 'edges').find({ label: 'carries' }).toArray())[0];
      assert.deepEqual(stored.properties, { load: 300, 'load@unit': 'kg' });
      assert.notEqual(stored.schemaFingerprint, door.fp('edge'), 'an edge that breaks its bound was stamped as conforming');
    });
  });

  describe('a stamp plus a refused rename (Q5, E1b departure 2)', () => {
    it('writes the stamp alone and lists the rename unconverted', async () => {
      const fpBefore = door.fp('alone');
      await door.seed('alone', 'entities', [{ _id: 'long', name: 'Long', type: 'Product', properties: { weight: 300, nick: 'toolong' }, schemaFingerprint: fpBefore }]);
      door.setMeta('alone', ALONE_AFTER);
      const run = await door.runModule();
      const started = await run.startSchemaConvertRun({
        spaceId: 'alone', types: [{ kind: 'entity', type: 'Product' }], source: { kind: 'write' },
        steps: [
          { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' },
          { op: 'renameProperty', kind: 'entity', type: 'Product', from: 'nick', to: 'alias' },
        ],
      });
      assert.equal(started.ok, true, JSON.stringify(started));
      const doc = await door.driveToEnd('alone');
      assert.equal(doc?.state, 'complete', JSON.stringify(doc));
      const items = (await door.itemRows('alone')).map(i => [i.recordId, i.reason]);
      assert.deepEqual(items, [['long', 'not_conforming']], 'the rename (alias longer than 2) is listed unconverted');
      assert.deepEqual((await row('alone', 'entities', 'long')).properties, { weight: 300, 'weight@unit': 'kg', nick: 'toolong' },
        'the stamp was not written alone: the kg-era 300 still reads 300 g');
    });
  });
});
