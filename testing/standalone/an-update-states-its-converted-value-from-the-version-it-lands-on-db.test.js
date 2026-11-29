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
 * The race is made exact: the driver's `findOneAndUpdate` of the update's first write runs the other writer's whole update first.
 *
 * Seen red on 322e081b4: the re-typed entity and fact stored `{ weight: 0.3 }` over properties of 5 kg.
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
  },
};

let door, entities, facts;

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

describe('an update states its converted value from the version it lands on', { skip }, () => {
  before(async () => {
    door = await openPushDoor({ suite: 'converted-landing', spaces: [{ id: SPACE, label: 'Landing', folders: [], meta: META }] });
    entities = await import('../../server/dist/brain/entities.js');
    facts = await import('../../server/dist/brain/fact.js');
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

  it('an update that lands on the row it read states the value of that row (the control)', async () => {
    const { entity } = await entities.upsertEntity(SPACE, 'Calm', 'Thing', [], { weight: 300, 'weight@unit': 'g' });
    await entities.updateEntityById(SPACE, entity._id, { type: 'Box' });
    assert.deepEqual((await door.coll(SPACE, 'entities').findOne({ _id: entity._id }))[FIELD], { weight: 0.3 });
  });
});
