/**
 * An update that names a record's type or label but not its properties states the converted value (`_converted`, Q-992) of the properties the
 * row holds WHERE THE WRITE LANDS, not of the copy it read first.
 *
 * ## What it prevents
 *
 * A local update reads the record, validates and computes its value, and then writes at the version it re-reads (`writeAtReadVersion`): when
 * another writer moves the row in between, the write misses and lands on the NEW version in a second attempt. The schema stamp has a guard for
 * that (`stampOpIfUnmoved`); the converted value had none, so `update_entity { type: 'Box' }` raced by an update of the properties stored the
 * value of the OLD properties under the new properties: a record every filter, sort and min/max rule then compared wrongly, with no error and
 * no marker to heal it. An attempt that lands on a moved row restates the value from that row (`foldConvertedIfMoved`).
 *
 * The same holds on all four kinds (`foldConvertedAtLanding`, one call in each update path), and for a META that changed between the update's
 * read of it and its write: the sweep ends first (it waits for every position held, so it cannot end inside the write's hold) and the update
 * states the value of the meta in force when it lands.
 *
 * The race is made exact: the driver's `findOneAndUpdate` of the update's first write runs the other writer's whole update first; the meta
 * change runs before the write's own read of its row, where its hold begins.
 *
 * Seen red on 322e081b4: the re-typed entity and fact stored `{ weight: 0.3 }` over properties of 5 kg. Seen red on 1c28c99d5 with the
 * guard taken off the chrono and edge paths (and the meta check off): the chrono entry and the edge stored `{ weight: 0.3 }` over 5 kg, and
 * the update after the sweep kept the usual unit kg.
 *
 * Run (harness Mongo): node --test testing/standalone/an-update-states-its-converted-value-from-the-version-it-lands-on-db.test.js
 * (after `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor } from './_push-door.mjs';

const skip = await mongoSkipReason();

const SPACE = 'cvlanding';
const FIELD = '_converted';
const quantity = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const META = {
  typeSchemas: {
    entity: { Box: { propertySchemas: { weight: quantity('kg') } }, Thing: {} },
    fact: { Measure: { propertySchemas: { weight: quantity('kg') } }, Plain: {} },
    chrono: { event: { propertySchemas: { weight: quantity('kg') } }, plan: {} },
    edge: { lifts: { propertySchemas: { weight: quantity('kg') } } },
  },
};

let door, entities, facts, chrono, edges;

/**
 * Run `other` to its end BEFORE the next `findOneAndUpdate` on `collectionName` is sent: the update under test has read the row and chosen its
 * value by then. Disarms itself, so `other`'s own writes pass. Returns what puts the driver back.
 */
function landFirst(collectionName, other) {
  const proto = Object.getPrototypeOf(door.coll(SPACE, 'entities'));
  const original = proto.findOneAndUpdate;
  let armed = true;
  proto.findOneAndUpdate = function (...args) {
    if (armed && this.collectionName === collectionName) {
      armed = false;
      return other().then(() => original.apply(this, args));
    }
    return original.apply(this, args);
  };
  return () => { proto.findOneAndUpdate = original; };
}

/**
 * Run `other` to its end before the update's own read of the row it is about to write (`writeAtReadVersion`'s `findOne` of `seq` and `forkOf`),
 * which is the first thing it does before taking its position: the meta was read by then, and the write holds nothing yet.
 */
function landBeforeHold(collectionName, other) {
  const proto = Object.getPrototypeOf(door.coll(SPACE, 'entities'));
  const original = proto.findOne;
  let armed = true;
  proto.findOne = function (...args) {
    const projection = args[1]?.projection;
    if (armed && this.collectionName === collectionName && projection?.forkOf === 1 && projection?.seq === 1) {
      armed = false;
      return other().then(() => original.apply(this, args));
    }
    return original.apply(this, args);
  };
  return () => { proto.findOne = original; };
}

describe('an update states its converted value from the version it lands on', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 'converted-landing', spaces: [{ id: SPACE, label: 'Landing', folders: [], meta: META }] });
    entities = await import('../../server/dist/brain/entities.js');
    facts = await import('../../server/dist/brain/fact.js');
    chrono = await import('../../server/dist/brain/chrono.js');
    edges = await import('../../server/dist/brain/edges.js');
  });
  after(async () => { await door?.close(); });

  it('a re-typed entity whose properties another update moved first has the value of the properties it landed on', async () => {
    const { entity } = await entities.upsertEntity(SPACE, 'Raced', 'Thing', [], { weight: 300, 'weight@unit': 'g' });
    const restore = landFirst(door.coll(SPACE, 'entities').collectionName,
      () => entities.updateEntityById(SPACE, entity._id, { properties: { weight: 5, 'weight@unit': 'kg' } }));
    try {
      const done = await entities.updateEntityById(SPACE, entity._id, { type: 'Box' });
      assert.equal(done?.type, 'Box');
    } finally { restore(); }
    const row = await door.coll(SPACE, 'entities').findOne({ _id: entity._id });
    assert.deepEqual(row.properties, { weight: 5, 'weight@unit': 'kg' }, 'the other update did not land first');
    assert.deepEqual(row[FIELD], { weight: 5 }, 'the value is of the properties the update read (300 g), not of the ones it landed on (5 kg)');
  });

  it('a re-typed fact does the same', async () => {
    const fact = await facts.saveFact(SPACE, 'a measured thing', [], [], undefined, { weight: 300, 'weight@unit': 'g' }, 'Plain');
    const restore = landFirst(door.coll(SPACE, 'facts').collectionName,
      () => facts.updateFact(SPACE, fact._id, { properties: { weight: 5, 'weight@unit': 'kg' } }));
    try {
      const done = await facts.updateFact(SPACE, fact._id, { type: 'Measure' });
      assert.equal(done?.type, 'Measure');
    } finally { restore(); }
    const row = await door.coll(SPACE, 'facts').findOne({ _id: fact._id });
    assert.deepEqual(row.properties, { weight: 5, 'weight@unit': 'kg' }, 'the other update did not land first');
    assert.deepEqual(row[FIELD], { weight: 5 }, 'the value is of the properties the update read (300 g), not of the ones it landed on (5 kg)');
  });

  it('a re-typed chrono entry does the same', async () => {
    const entry = await chrono.createChrono(SPACE, { title: 'Weighed', type: 'plan', startsAt: '2026-01-01T00:00:00.000Z', properties: { weight: 300, 'weight@unit': 'g' } });
    const restore = landFirst(door.coll(SPACE, 'chrono').collectionName,
      () => chrono.updateChrono(SPACE, entry._id, { properties: { weight: 5, 'weight@unit': 'kg' } }));
    try {
      const done = await chrono.updateChrono(SPACE, entry._id, { type: 'event' });
      assert.equal(done?.type, 'event');
    } finally { restore(); }
    const row = await door.coll(SPACE, 'chrono').findOne({ _id: entry._id });
    assert.deepEqual(row.properties, { weight: 5, 'weight@unit': 'kg' }, 'the other update did not land first');
    assert.deepEqual(row[FIELD], { weight: 5 }, 'the value is of the properties the update read (300 g), not of the ones it landed on (5 kg)');
  });

  it('an edge updated in place does the same', async () => {
    const a = (await entities.upsertEntity(SPACE, 'Crane', 'Thing')).entity._id;
    const b = (await entities.upsertEntity(SPACE, 'Load', 'Thing')).entity._id;
    const edge = await edges.upsertEdge(SPACE, a, b, 'lifts', undefined, undefined, undefined, { weight: 300, 'weight@unit': 'g' });
    const restore = landFirst(door.coll(SPACE, 'edges').collectionName,
      () => edges.updateEdgeById(SPACE, edge._id, { properties: { weight: 5, 'weight@unit': 'kg' } }));
    try {
      const done = await edges.updateEdgeById(SPACE, edge._id, { type: 'hoist' });
      assert.equal(done?.type, 'hoist');
    } finally { restore(); }
    const row = await door.coll(SPACE, 'edges').findOne({ _id: edge._id });
    assert.deepEqual(row.properties, { weight: 5, 'weight@unit': 'kg' }, 'the other update did not land first');
    assert.deepEqual(row[FIELD], { weight: 5 }, 'the value is of the properties the update read (300 g), not of the ones it landed on (5 kg)');
  });

  it('an update that read the meta before a mark changed states the value of the meta in force when it lands', async () => {
    const { entity } = await entities.upsertEntity(SPACE, 'Metaraced', 'Thing', [], { weight: 300, 'weight@unit': 'g' });
    const { getConfig } = await import('../../server/dist/config/loader.js');
    const sweep = await import('../../server/dist/brain/converted-sweep.js');
    const entry = getConfig().spaces.find(s => s.id === SPACE);
    const before = entry.meta;
    // The usual unit of Box.weight becomes g after the update read the meta and before it takes its position, and the sweep (which leaves the row's seq
    // as it is) ends first: a sweep cannot end inside the hold, which it waits for, so the change lands where the hold of the write begins.
    const restore = landBeforeHold(door.coll(SPACE, 'entities').collectionName, async () => {
      entry.meta = { ...before, typeSchemas: { ...before.typeSchemas, entity: { Box: { propertySchemas: { weight: quantity('g') } }, Thing: {} } } };
      assert.equal((await sweep.restampConvertedIfStale(SPACE)).finished, true);
    });
    try {
      await entities.updateEntityById(SPACE, entity._id, { type: 'Box' });
    } finally { restore(); entry.meta = before; }
    assert.deepEqual((await door.coll(SPACE, 'entities').findOne({ _id: entity._id }))[FIELD], { weight: 300 },
      'the update kept the value of the meta it read (usual unit kg), under the sweep that ended before it landed');
  });

  it('an update that lands on the row it read states the value of that row (the control)', async () => {
    const { entity } = await entities.upsertEntity(SPACE, 'Calm', 'Thing', [], { weight: 300, 'weight@unit': 'g' });
    await entities.updateEntityById(SPACE, entity._id, { type: 'Box' });
    assert.deepEqual((await door.coll(SPACE, 'entities').findOne({ _id: entity._id }))[FIELD], { weight: 0.3 });
  });
});
