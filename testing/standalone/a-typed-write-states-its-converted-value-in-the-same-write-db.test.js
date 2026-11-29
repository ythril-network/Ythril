/**
 * Every write that changes a typed record's properties or type states the record's converted quantities (`_converted`, Q-992) in
 * the SAME write, from the meta its schema check judged with; an arrival computes its own; and a local sweep restamps a space when
 * the marks or the UCUM table change, without a new version.
 *
 * ## What it prevents
 *
 * The value is what filters, sorts and min/max rules compare (`weight >= 0.5 kg` finding 600 g). A writer that forgot it, or wrote it
 * in a second write, leaves a record that filters wrongly with no error anywhere; an arrival that kept a peer's value holds a number
 * in the peer's usual unit; a sweep that bumped the version would offer every row to every peer, and one that overwrote a concurrent
 * write would put back the value of the record before that write.
 *
 * Seen red on 2ae64541e: no writer stores `_converted` and `brain/converted-sweep.js` does not exist.
 *
 * Run (harness Mongo): node --test testing/standalone/a-typed-write-states-its-converted-value-in-the-same-write-db.test.js
 * (after `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import { withCollectionAsView } from './_write-faults.mjs';

const skip = await mongoSkipReason();

const WRITES = 'cvwrites';
const SWEEP = 'cvsweep';
const FIELD = '_converted';
const quantity = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const MARKED = {
  typeSchemas: {
    entity: { Box: { propertySchemas: { weight: quantity('kg') } }, Thing: {} },
    edge: { lifts: { propertySchemas: { load: quantity('kg') } }, carries: { propertySchemas: { load: quantity('g') } } },
    chrono: { Reading: { propertySchemas: { temp: quantity('K') } } },
  },
};
/** The sweep space starts with the same types and no mark: marking a property is what the sweep must answer. */
const UNMARKED = {
  typeSchemas: {
    entity: { Box: { propertySchemas: { weight: { type: 'number' } } } },
    chrono: { Reading: { propertySchemas: { temp: { type: 'number' } } } },
  },
};

let door, entities, edges, sweep, merkle, getConfig;
const stored = (space, part, filter) => door.coll(space, part).findOne(filter);
const spaceEntry = (id) => getConfig().spaces.find(s => s.id === id);

describe('a typed write states its converted value', { skip }, () => {
  before(async () => {
    door = await openPushDoor({
      suite: 'converted-values',
      spaces: [
        { id: WRITES, label: 'Writes', folders: [], meta: MARKED },
        { id: SWEEP, label: 'Sweep', folders: [], meta: UNMARKED },
      ],
    });
    entities = await import('../../server/dist/brain/entities.js');
    edges = await import('../../server/dist/brain/edges.js');
    merkle = await import('../../server/dist/brain/merkle.js');
    ({ getConfig } = await import('../../server/dist/config/loader.js'));
    sweep = await import('../../server/dist/brain/converted-sweep.js').catch(() => ({}));
  });
  after(async () => { await door?.close(); });

  describe('in the same write as its schema stamp', () => {
    it('a create stores it, and a converge restates it', async () => {
      const { entity } = await entities.upsertEntity(WRITES, 'Crate', 'Box', [], { weight: 300, 'weight@unit': 'g' });
      assert.deepEqual((await stored(WRITES, 'entities', { _id: entity._id }))?.[FIELD], { weight: 0.3 }, 'a create stored no converted value');
      await entities.upsertEntity(WRITES, 'Crate', 'Box', [], { weight: 2, 'weight@unit': 'kg' }, undefined, entity._id);
      assert.deepEqual((await stored(WRITES, 'entities', { _id: entity._id }))?.[FIELD], { weight: 2 }, 'a converge kept the old value');
    });

    it('an update that changes the unit restamps it, and one that re-types the record away removes it', async () => {
      const { entity } = await entities.upsertEntity(WRITES, 'Sack', 'Box', [], { weight: 300, 'weight@unit': 'g' });
      await entities.updateEntityById(WRITES, entity._id, { properties: { 'weight@unit': 'kg' } });
      assert.deepEqual((await stored(WRITES, 'entities', { _id: entity._id }))?.[FIELD], { weight: 300 }, 'the update from g to kg left the value in g');
      await entities.updateEntityById(WRITES, entity._id, { type: 'Thing' });
      assert.equal(FIELD in (await stored(WRITES, 'entities', { _id: entity._id })), false, 'a record re-typed to an unmarked type kept the old type\'s value');
    });

    it('a relabelled edge gets its new type\'s value', async () => {
      const a = (await entities.upsertEntity(WRITES, 'Crane', 'Thing')).entity._id;
      const b = (await entities.upsertEntity(WRITES, 'Load', 'Thing')).entity._id;
      const edge = await edges.upsertEdge(WRITES, a, b, 'lifts', undefined, undefined, undefined, { load: 2, 'load@unit': 't' });
      assert.deepEqual((await stored(WRITES, 'edges', { _id: edge._id }))?.[FIELD], { load: 2000 });
      await edges.updateEdgeById(WRITES, edge._id, { label: 'carries' });
      const moved = await stored(WRITES, 'edges', { from: a, to: b, label: 'carries' });
      assert.ok(moved, 'the relabel left no edge under the new label');
      assert.deepEqual(moved[FIELD], { load: 2_000_000 }, 'the relabelled edge kept the old label\'s value (kg) or lost it');
    });
  });

  describe('an arrival writes its own value, never a peer\'s', () => {
    it('a pushed record carrying a peer\'s value is stored with this instance\'s', async () => {
      const doc = build.entity(WRITES, 'peer-box', 5, { type: 'Box', properties: { weight: 1500, 'weight@unit': 'g' }, [FIELD]: { weight: 999 } });
      const r = await door.push('/entities', doc, { spaceId: WRITES });
      assert.equal(r.code, 200, `the push was answered ${r.code}: ${JSON.stringify(r.body)}`);
      assert.deepEqual((await stored(WRITES, 'entities', { _id: 'peer-box' }))?.[FIELD], { weight: 1.5 });
    });

    it('a replace that changed the weight does not keep the stored copy\'s value', async () => {
      const doc = build.entity(WRITES, 'peer-box', 6, { type: 'Box', properties: { weight: 4 } });
      await door.push('/batch-upsert', { entities: [doc] }, { spaceId: WRITES });
      assert.deepEqual((await stored(WRITES, 'entities', { _id: 'peer-box' }))?.[FIELD], { weight: 4 });
      const unmarked = build.entity(WRITES, 'peer-box', 7, { type: 'Box', properties: { weight: 'heavy' } });
      await door.push('/entities', unmarked, { spaceId: WRITES });
      assert.equal(FIELD in (await stored(WRITES, 'entities', { _id: 'peer-box' })), false, 'the arrival kept the stored copy\'s value');
    });
  });

  describe('the sweep restamps a space when its marks change', () => {
    const fn = (name) => {
      assert.equal(typeof sweep[name], 'function', `brain/converted-sweep.js exports no ${name}`);
      return sweep[name];
    };
    const row = (id, seq, extra) => ({ ...build.entity(SWEEP, id, seq, extra), pos: seq + 100, posAtSeq: seq });

    it('marking a property restamps stored rows without a new seq, position or space hash', async () => {
      await door.coll(SWEEP, 'entities').insertMany([
        row('s1', 11, { type: 'Box', properties: { weight: 300, 'weight@unit': 'g' } }),
        row('s2', 12, { type: 'Box', properties: { weight: 7 } }),
      ]);
      await fn('restampConvertedIfStale')(SWEEP);
      assert.equal(FIELD in (await stored(SWEEP, 'entities', { _id: 's1' })), false, 'an unmarked type got a converted value');
      const before = { root: (await merkle.computeMerkleRoot(SWEEP)).root, rows: await door.coll(SWEEP, 'entities').find({}, { projection: { seq: 1, pos: 1, posAtSeq: 1 } }).sort({ _id: 1 }).toArray() };
      spaceEntry(SWEEP).meta = { ...UNMARKED, typeSchemas: { ...UNMARKED.typeSchemas, entity: MARKED.typeSchemas.entity } };
      const result = await fn('restampConvertedIfStale')(SWEEP);
      assert.equal(result.finished, true, `the pass did not finish: ${JSON.stringify(result)}`);
      assert.deepEqual((await stored(SWEEP, 'entities', { _id: 's1' }))[FIELD], { weight: 0.3 });
      assert.deepEqual((await stored(SWEEP, 'entities', { _id: 's2' }))[FIELD], { weight: 7 });
      const rows = await door.coll(SWEEP, 'entities').find({}, { projection: { seq: 1, pos: 1, posAtSeq: 1 } }).sort({ _id: 1 }).toArray();
      assert.deepEqual(rows, before.rows, 'the sweep changed a seq or a position');
      assert.equal((await merkle.computeMerkleRoot(SWEEP)).root, before.root, 'the sweep changed the space hash');
      assert.equal(typeof spaceEntry(SWEEP).convertedKey, 'string', 'the marker was not set after a finished pass');
    });

    it('a write that lands after the sweep read a row keeps its own value', async () => {
      const { entity } = await entities.upsertEntity(SWEEP, 'Raced', 'Box', [], { weight: 100, 'weight@unit': 'g' });
      const read = await door.coll(SWEEP, 'entities').find({ _id: entity._id }).toArray();
      // The row as the sweep read it, before its value: the sweep computes one and must write it only onto the version it read.
      const staleRead = read.map(r => { const { [FIELD]: _drop, ...rest } = r; return rest; });
      await entities.updateEntityById(SWEEP, entity._id, { properties: { weight: 5, 'weight@unit': 'kg' } });
      const changed = await fn('restampReadRows')(SWEEP, 'entity', staleRead, spaceEntry(SWEEP).meta);
      assert.equal(changed, 0, 'the sweep wrote over a row that moved since it read it');
      assert.deepEqual((await stored(SWEEP, 'entities', { _id: entity._id }))[FIELD], { weight: 5 }, 'the concurrent write lost its own value');
    });

    it('a collection that fails leaves the marker unset, and the next pass finishes', async () => {
      const db = door.mongo.getDb();
      const name = `${SWEEP}_chrono`;
      await db.collection(`${name}_src`).insertOne(build.chrono(SWEEP, 'c1', 3, { type: 'Reading', properties: { temp: 20, 'temp@unit': 'Cel' } }));
      spaceEntry(SWEEP).meta = { typeSchemas: { entity: MARKED.typeSchemas.entity, chrono: MARKED.typeSchemas.chrono } };
      await withCollectionAsView(db, name, `${name}_src`, async () => {
        const result = await fn('restampConvertedIfStale')(SWEEP);
        assert.equal(result.finished, false, 'a pass with a collection that refused its writes said it finished');
        assert.notEqual(spaceEntry(SWEEP).convertedKey, fn('convertedKeyOf')(spaceEntry(SWEEP).meta), 'the marker was set over a failed collection');
      });
      await db.collection(name).insertOne(build.chrono(SWEEP, 'c1', 3, { type: 'Reading', properties: { temp: 20, 'temp@unit': 'Cel' } }));
      const result = await fn('restampConvertedIfStale')(SWEEP);
      assert.equal(result.finished, true);
      assert.equal(spaceEntry(SWEEP).convertedKey, fn('convertedKeyOf')(spaceEntry(SWEEP).meta));
      const temp = (await stored(SWEEP, 'chrono', { _id: 'c1' }))?.[FIELD]?.temp;
      assert.ok(Math.abs(temp - 293.15) < 1e-9, `the next pass left c1 at ${temp}`);
    });
  });
});
