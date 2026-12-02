/**
 * A record whose usual unit changed is judged, split, restated and stamped as it MEANS, not as its bare number reads (Q-1002, design-rev Q3,
 * Q4 (D5), Q5 and Q6; amendments A4 and A5).
 *
 * ## What it prevents
 *
 * A unit-less value means the usual unit of the schema its record was written under. Four readers still read the bare number:
 *
 * - **Bounds** (Q5): in strict mode with `maximum: 1000` in g, a stored kg-era `300` is 300000 g. The stamp the writer owes (`weight@unit: kg`)
 *   made that row look INTRODUCED by the write, so an edit of the description was refused, and the run listed the record unconverted for a
 *   stamp the user never wrote. The writers and the run classify against the record as it means (`owedUnitSet`'s `meant`): the bounds row is
 *   pre-existing, an unrelated edit passes, and the run writes the stamp.
 * - **A split condition** (D5): `weight > 1000` on `2` with `@unit kg` under usual g is 2000 g, the heavy case; read raw it was the light one.
 *   The run stores the source type's units (`splitUnits`) and the judge reads quantities in them.
 * - **The commit restatement** (Q3): a converge planned under kg and committed after the usual unit became g restated the record's `300` as
 *   300 g. A plan's unit-less values mean the usual unit of the meta it was planned under, so the restatement reads them in it.
 * - **On-touch stamping without a snapshot** (Q6): an unstamped record edited after the change and before the run reaches it got no unit, so
 *   its `300` silently became 300 g. The writer falls back to the run's `stampUnit` step when the row landed at or below the run's floor.
 *
 * Seen red on bfdc08949, first red line: the description edit is refused `SchemaViolationError` (the bounds row read as introduced).
 *
 * Run: node --test testing/standalone/a-unit-stamp-is-judged-as-the-record-means-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const productIn = (unit, extra = {}, mode = 'strict') => ({
  validationMode: mode, typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit, extra) } } } },
});
const SPLIT_META = {
  validationMode: 'strict',
  typeSchemas: { entity: { Box: { propertySchemas: { weight: qty('g') } }, Heavy: { propertySchemas: { weight: qty('g') } }, Light: { propertySchemas: { weight: qty('g') } } } },
};
const STAMP = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };

describe('a unit stamp is judged as the record means (real MongoDB)', { skip }, () => {
  let door, entities, fpKg;
  before(async () => {
    door = await openConvertDoor({
      name: 'b392means', spaces: ['bounds', 'split', 'commit', 'floor'],
      metaOf: (s) => (s === 'split' ? SPLIT_META : productIn('kg', {}, s === 'bounds' ? 'strict' : 'warn')),
    });
    fpKg = door.fp('bounds');
    // The kg variation's snapshot (the era of every kg-stamped row) is written detached by the meta write: wait for each space's row.
    for (const s of ['bounds', 'commit']) {
      const fp = door.fp(s);
      await waitForValue(() => door.mongo.col(door.spaceCollection(s, 'schemaSnapshots')).findOne({ _id: fp }), 10_000, 50, undefined, { what: `the kg snapshot of ${s}` });
    }
    entities = await import('../../server/dist/brain/entities.js');
  });
  after(async () => { (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher(); await door?.close(); });

  const row = (space, id) => door.coll(space, 'entities').findOne({ _id: id });

  describe('bounds (Q5): strict, maximum 1000 g, a stored kg-era 300', () => {
    before(async () => {
      await door.seed('bounds', 'entities', [
        { _id: 'desc', name: 'Desc', type: 'Product', properties: { weight: 300 }, schemaFingerprint: fpKg },
        { _id: 'run', name: 'Run', type: 'Product', properties: { weight: 300 }, schemaFingerprint: fpKg },
      ]);
      door.setMeta('bounds', productIn('g', { maximum: 1000 }));
    });

    it('a description edit is accepted, with the bounds row pre-existing and the unit written', async () => {
      let check;
      await entities.updateEntityById('bounds', 'desc', { description: 'edited after the unit changed' }, undefined, undefined, undefined, undefined, (c) => { check = c; });
      assert.deepEqual(check.introduced.map(v => v.code), [], 'the stamp the writer owes read as a violation the edit introduced');
      assert.deepEqual(check.preExisting.map(v => v.code), ['maximum'], 'the bound the record already broke (300 kg) is pre-existing');
      assert.deepEqual((await row('bounds', 'desc')).properties, { weight: 300, 'weight@unit': 'kg' });
    });

    it('the run writes weight@unit: kg instead of listing the record unconverted', async () => {
      const run = await door.runModule();
      const started = await run.startSchemaConvertRun({ spaceId: 'bounds', types: [{ kind: 'entity', type: 'Product' }], steps: [STAMP], source: { kind: 'write' } });
      assert.equal(started.ok, true, JSON.stringify(started));
      const doc = await door.driveToEnd('bounds');
      assert.equal(doc?.state, 'complete', JSON.stringify(doc));
      assert.deepEqual((await row('bounds', 'run')).properties, { weight: 300, 'weight@unit': 'kg' },
        `the run did not write the stamp; items: ${JSON.stringify((await door.itemRows('bounds')).map(i => [i.recordId, i.reason, i.violations]))}`);
    });
  });

  describe('a split condition (D5)', () => {
    it('reads a quantity in the source type\'s unit: weight > 1000 on 2 kg under usual g is the heavy case', async () => {
      await door.seed('split', 'entities', [{ _id: 'two-kg', name: 'Two', type: 'Box', properties: { weight: 2, 'weight@unit': 'kg' } }]);
      const run = await door.runModule();
      const split = { op: 'splitType', kind: 'entity', from: 'Box', cases: [{ when: 'self.properties.weight > 1000', to: 'Heavy' }], otherwise: 'Light' };
      const started = await run.startSchemaConvertRun({ spaceId: 'split', types: [{ kind: 'entity', type: 'Box' }], steps: [split], source: { kind: 'write' } });
      assert.equal(started.ok, true, JSON.stringify(started));
      const doc = await door.driveToEnd('split');
      assert.equal(doc?.state, 'complete', JSON.stringify(doc));
      assert.equal((await row('split', 'two-kg')).type, 'Heavy', 'the condition read the bare 2, not 2000 g');
    });
  });

  describe('the commit restatement (Q3)', () => {
    it('a converge planned under kg and committed under g restates 300 as 300 kg, not 300 g', async () => {
      const { ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js');
      const { commitPlans } = await import('../../server/dist/brain/write-plan/commit.js');
      const pe = await import('../../server/dist/brain/write-plan/plan-entity.js');
      const { entity } = await entities.upsertEntity('commit', 'Sack', 'Product', [], { weight: 300 });
      const input = { name: 'Sack', type: 'Product', id: entity._id, tags: ['weighed'] };
      const view = new ReadSet('commit');
      await view.load(pe.entityWant(input));
      const { plan } = await pe.planEntity('commit', input, view);
      assert.equal(plan.op, 'converge');
      door.setMeta('commit', productIn('g', {}, 'warn'));
      const [outcome] = await commitPlans('commit', [plan]);
      assert.ok(outcome.ok, JSON.stringify(outcome));
      assert.deepEqual((await row('commit', entity._id))._converted, { weight: 300000 }, 'the restatement read the plan\'s kg-era 300 in g');
    });
  });

  describe('on-touch stamping falls back to the run (Q6)', () => {
    it('an unstamped record edited before the run reaches it takes the step\'s unit at or below the floor, none above', async () => {
      const [low] = await door.seed('floor', 'entities', [{ _id: 'low', name: 'Low', type: 'Product', properties: { weight: 300 } }]);
      await door.seed('floor', 'entities', [{ _id: 'high', name: 'High', type: 'Product', properties: { weight: 300 }, pos: low.pos + 50, posAtSeq: low.pos + 50 }]);
      door.setMeta('floor', productIn('g', {}, 'warn'));
      // The run the change started, as it stands before its first pass: its step and its floor (the cap when the stamp joined it), nothing converted yet.
      await door.mongo.col(door.spaceCollection('floor', 'schemaConvertRun')).insertOne({
        _id: 'run', state: 'running', toFp: door.fp('floor'), types: [{ kind: 'entity', type: 'Product', done: false }], steps: [STAMP],
        splitDeclared: {}, stampFloors: { entity: low.pos }, stepsRefused: [], sources: [], owed: false, startedAt: new Date().toISOString(),
        cursor: null, counts: { stamped: 0, rewritten: 0, unconverted: 0, moved: 0, edgesRestamped: 0 }, failures: 0, sweepLeaseAt: 0, generation: 1,
      });
      await entities.updateEntityById('floor', 'low', { description: 'edited before the run reached it' });
      await entities.updateEntityById('floor', 'high', { description: 'edited, landed after the change' });
      assert.deepEqual((await row('floor', 'low')).properties, { weight: 300, 'weight@unit': 'kg' }, 'a row at the floor took no unit: its 300 now reads 300 g');
      assert.deepEqual((await row('floor', 'high')).properties, { weight: 300 }, 'a row above the floor was written in the new unit and takes none');
    });

    it('the floor is read among the chosen versions: a fork row the run never stamps is judged as stored before the change', async () => {
      const era = await import('../../server/dist/spaces/unitless-unit.js');
      const stamp = await import('../../server/dist/spaces/schema-stamp.js');
      const above = (await row('floor', 'high')).pos + 50;
      await door.seed('floor', 'entities', [{ _id: 'high-fork', name: 'High fork', type: 'Product', properties: { weight: 300 }, forkOf: 'high', pos: above, posAtSeq: above }]);
      // As a writer's read hands them: no `pos`, so the resolver reads where each landed.
      const rows = [
        { _id: 'chosen-high', type: 'Product', properties: { weight: 300 } },
        { _id: 'high-fork', type: 'Product', properties: { weight: 300 }, forkOf: 'high' },
      ];
      await door.seed('floor', 'entities', [{ _id: 'chosen-high', name: 'Chosen high', type: 'Product', properties: { weight: 300 }, pos: above, posAtSeq: above }]);
      const eraOf = await era.eraResolverFor('floor', stamp.readMetaForWrite('floor'), 'entity', rows, era.UNFINISHED_RUN);
      assert.deepEqual(rows.map(r => eraOf(r)), [{}, { weight: 'kg' }], 'the fork row\'s landing was read: the floor judged a row the run never stamps');
    });
  });
});
