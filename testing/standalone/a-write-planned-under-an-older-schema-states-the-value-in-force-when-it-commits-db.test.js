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
    edge: { lifts: { propertySchemas: { weight: mark } } },
  },
});
const GRAMS = { weight: 300, 'weight@unit': 'g' };

let door, getConfig, sweep, ReadSet, commitPlans, planners, entities;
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
