/**
 * A write PLANNED under one schema and COMMITTED after another states its converted value (`_converted`, Q-992) from the schema in force when it
 * commits, not from the one it read.
 *
 * ## What it prevents
 *
 * A bulk plan is decided from one read of the space's meta and committed later: between the two, a quantity mark is added, the sweep restamps every
 * row stored so far and sets the space's marker, and the plan then lands, still holding the OLD meta's value (or none). The sweep is over, nothing
 * heals the row, and every filter, sort and min/max rule reads a wrong number for that record on this member. The commit now asks, under the position
 * it already holds, whether the space's converted key still is the key of the meta each plan was computed from (`convertedInForce`), and restates
 * the value of a plan whose meta moved, through the same `convertedOp` every writer uses.
 *
 * The interleaving is made exact, with no sleep: the plan is made, the meta is replaced, the sweep is awaited to its end, and only then is the plan committed.
 *
 * A relabel (an edge's re-key) is the same write: it states its value from the meta it read, and the re-key asks under its position whether that
 * is still the meta in force.
 *
 * Seen red on 1c28c99d5: the committed rows of all four kinds carried no value (the plan was made unmarked), and a plan made under the usual
 * unit kg kept `{ weight: 0.3 }` after the usual unit became g.
 *
 * Run (harness Mongo): node --test testing/standalone/a-write-planned-under-an-older-schema-states-the-value-in-force-when-it-commits-db.test.js
 * (after `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';

const skip = await mongoSkipReason();

const SPACE = 'cvcommit';
const FIELD = '_converted';
const quantity = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const plain = { type: 'number' };
/** The same types in every meta; only the mark and its unit differ. */
const metaOf = (mark) => ({
  typeSchemas: {
    entity: { Box: { propertySchemas: { weight: mark } }, Thing: {} },
    fact: { Measure: { propertySchemas: { weight: mark } } },
    chrono: { event: { propertySchemas: { weight: mark } } },
    // `endpoints` makes a write of the label read its ends (`resolveEdgeEndsForWrite`: a label that declares no rule costs no read), the one read a relabel
    // makes between its read of the meta and the transaction it moves the edge in, which the relabel case below runs the change of the meta at.
    edge: { lifts: { endpoints: { from: ['Thing'], to: ['Thing'] }, propertySchemas: { weight: mark } } },
  },
});
const GRAMS = { weight: 300, 'weight@unit': 'g' };

let door, getConfig, sweep, ReadSet, commitPlans, planners, entities, edgesApi;
const spaceEntry = () => getConfig().spaces.find(s => s.id === SPACE);

/** Plan `input` now, against a fresh read, as `planAndCommitOne` does; commit it only when the caller says. */
async function plan(kind, input) {
  const view = new ReadSet(SPACE);
  await view.load(planners[kind].want(input));
  return (await planners[kind].plan(SPACE, input, view)).plan;
}

/** Replace the space's meta and let the sweep for it finish: the state a plan made before the change is committed into. */
async function changeMetaAndSweep(meta) {
  spaceEntry().meta = meta;
  const result = await sweep.restampConvertedIfStale(SPACE);
  assert.equal(result.finished, true, `the sweep did not finish: ${JSON.stringify(result)}`);
  assert.equal(spaceEntry().convertedKey, sweep.convertedKeyOf(spaceEntry().meta), 'the sweep left no marker for the new meta');
}

describe('a write planned under an older schema', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 'converted-commit', spaces: [{ id: SPACE, label: 'Commit', folders: [], meta: metaOf(plain) }] });
    ({ getConfig } = await import('../../server/dist/config/loader.js'));
    sweep = await import('../../server/dist/brain/converted-sweep.js');
    ({ ReadSet } = await import('../../server/dist/brain/write-plan/read-set.js'));
    ({ commitPlans } = await import('../../server/dist/brain/write-plan/commit.js'));
    entities = await import('../../server/dist/brain/entities.js');
    edgesApi = await import('../../server/dist/brain/edges.js');
    const pe = await import('../../server/dist/brain/write-plan/plan-entity.js');
    const pf = await import('../../server/dist/brain/write-plan/plan-fact.js');
    const pc = await import('../../server/dist/brain/write-plan/plan-chrono.js');
    const pg = await import('../../server/dist/brain/write-plan/plan-edge.js');
    planners = {
      entity: { want: pe.entityWant, plan: pe.planEntity },
      fact: { want: pf.factWant, plan: pf.planFact },
      chrono: { want: pc.chronoWant, plan: pc.planChrono },
      edge: { want: (input) => pg.edgeWant(SPACE, input, undefined), plan: pg.planEdge },
    };
  });
  after(async () => { await door?.close(); });

  const INPUTS = {
    entity: (ends) => ({ name: 'Crate', type: 'Box', properties: GRAMS, tags: [] }),
    fact: () => ({ fact: 'a measured thing', type: 'Measure', properties: GRAMS }),
    chrono: () => ({ fields: { title: 'Weighed', type: 'event', startsAt: '2026-01-01T00:00:00.000Z', properties: GRAMS } }),
    edge: (ends) => ({ from: ends[0], to: ends[1], label: 'lifts', properties: GRAMS }),
  };
  const PART = { entity: 'entities', fact: 'facts', chrono: 'chrono', edge: 'edges' };

  describe('whose meta gained the mark before it committed', () => {
    it('every kind commits the value of the meta in force, not none', async () => {
      await changeMetaAndSweep(metaOf(plain));
      const a = (await entities.upsertEntity(SPACE, 'Crane', 'Thing')).entity._id;
      const b = (await entities.upsertEntity(SPACE, 'Load', 'Thing')).entity._id;
      const planned = {};
      for (const kind of Object.keys(INPUTS)) planned[kind] = await plan(kind, INPUTS[kind]([a, b]));
      for (const kind of Object.keys(planned)) assert.equal(FIELD in (planned[kind].doc ?? {}), false, `the ${kind} plan was made under the unmarked meta and must carry no value`);

      await changeMetaAndSweep(metaOf(quantity('kg')));

      const outcomes = await commitPlans(SPACE, Object.values(planned));
      assert.ok(outcomes.every(o => o.ok), `a plan did not land: ${JSON.stringify(outcomes)}`);
      for (const kind of Object.keys(planned)) {
        const row = await door.coll(SPACE, PART[kind]).findOne({ _id: planned[kind].id });
        assert.deepEqual(row?.[FIELD], { weight: 0.3 }, `the ${kind} committed after the sweep kept the meta it was planned under`);
      }
    });

    it('a converge planned before the mark states it too', async () => {
      await changeMetaAndSweep(metaOf(plain));
      const { entity } = await entities.upsertEntity(SPACE, 'Sack', 'Box', [], { weight: 5 });
      const converge = await plan('entity', { name: 'Sack', type: 'Box', id: entity._id, properties: GRAMS, tags: [] });
      assert.equal(converge.op, 'converge');
      await changeMetaAndSweep(metaOf(quantity('kg')));
      const [outcome] = await commitPlans(SPACE, [converge]);
      assert.ok(outcome.ok, `the converge did not land: ${JSON.stringify(outcome)}`);
      assert.deepEqual((await door.coll(SPACE, 'entities').findOne({ _id: entity._id }))[FIELD], { weight: 0.3 }, 'the converge kept the value of the meta it was planned under');
    });
  });

  describe('whose meta changed its usual unit before it committed', () => {
    it('commits the value in the new usual unit', async () => {
      await changeMetaAndSweep(metaOf(quantity('kg')));
      const planned = await plan('entity', { name: 'Drum', type: 'Box', properties: GRAMS, tags: [] });
      assert.deepEqual(planned.doc[FIELD], { weight: 0.3 }, 'the plan was made under kg');
      await changeMetaAndSweep(metaOf(quantity('g')));
      const [outcome] = await commitPlans(SPACE, [planned]);
      assert.ok(outcome.ok, `the plan did not land: ${JSON.stringify(outcome)}`);
      assert.deepEqual((await door.coll(SPACE, 'entities').findOne({ _id: planned.id }))[FIELD], { weight: 300 }, 'the plan kept the value in the old usual unit');
    });
  });

  describe('a relabel that read the meta before the usual unit changed', () => {
    /**
     * Run `other` to its end at the first read of the entities (the ends' check) after the relabel read the meta and chose its value, which is before the
     * re-key's transaction opens and holds anything: the usual unit changes and the sweep ends first, as a sweep cannot end inside a hold. Disarms itself.
     */
    function landAfterMetaRead(other) {
      const collProto = Object.getPrototypeOf(door.coll(SPACE, 'entities'));
      const cursorProto = Object.getPrototypeOf(door.coll(SPACE, 'entities').find({}));
      const entitiesName = door.coll(SPACE, 'entities').collectionName;
      const originalFindOne = collProto.findOne;
      const originalToArray = cursorProto.toArray;
      let armed = true;
      const gate = (name, original) => function (...args) {
        if (armed && name(this) === entitiesName) {
          armed = false;
          return other().then(() => original.apply(this, args));
        }
        return original.apply(this, args);
      };
      collProto.findOne = gate(c => c.collectionName, originalFindOne);
      cursorProto.toArray = gate(c => c.namespace?.collection, originalToArray);
      return { fired: () => !armed, restore: () => { collProto.findOne = originalFindOne; cursorProto.toArray = originalToArray; } };
    }

    it('states the value of the meta in force when it lands, not the one it read', async () => {
      await changeMetaAndSweep(metaOf(quantity('kg')));
      const a = (await entities.upsertEntity(SPACE, 'Pulley', 'Thing')).entity._id;
      const b = (await entities.upsertEntity(SPACE, 'Anchor', 'Thing')).entity._id;
      const edge = await edgesApi.upsertEdge(SPACE, a, b, 'holds', undefined, undefined, undefined, GRAMS);
      const landing = landAfterMetaRead(() => changeMetaAndSweep(metaOf(quantity('g'))));
      let moved;
      try {
        moved = await edgesApi.updateEdgeById(SPACE, edge._id, { label: 'lifts' });
      } finally { landing.restore(); }
      assert.equal(landing.fired(), true, 'the usual unit was never changed between the relabel\'s read of the meta and its re-key');
      assert.ok(moved, 'the relabel did not land');
      assert.equal(moved.label, 'lifts');
      assert.equal(spaceEntry().convertedKey, sweep.convertedKeyOf(spaceEntry().meta), 'the usual unit did not change before the relabel landed');
      const row = await door.coll(SPACE, 'edges').findOne({ _id: moved._id });
      assert.deepEqual(row?.[FIELD], { weight: 300 }, 'the relabelled edge kept the value in the old usual unit (kg) under the marker of the new one');
    });

    it('states the value it read when the meta did not move (the control)', async () => {
      await changeMetaAndSweep(metaOf(quantity('kg')));
      const a = (await entities.upsertEntity(SPACE, 'Winch', 'Thing')).entity._id;
      const b = (await entities.upsertEntity(SPACE, 'Beam', 'Thing')).entity._id;
      const edge = await edgesApi.upsertEdge(SPACE, a, b, 'holds', undefined, undefined, undefined, GRAMS);
      const moved = await edgesApi.updateEdgeById(SPACE, edge._id, { label: 'lifts' });
      assert.deepEqual((await door.coll(SPACE, 'edges').findOne({ _id: moved._id }))?.[FIELD], { weight: 0.3 });
    });
  });

  describe('whose meta did not change', () => {
    it('commits the value it planned (the control)', async () => {
      await changeMetaAndSweep(metaOf(quantity('kg')));
      const planned = await plan('entity', { name: 'Tin', type: 'Box', properties: GRAMS, tags: [] });
      const [outcome] = await commitPlans(SPACE, [planned]);
      assert.ok(outcome.ok);
      assert.deepEqual((await door.coll(SPACE, 'entities').findOne({ _id: planned.id }))[FIELD], { weight: 0.3 });
    });
  });
});
