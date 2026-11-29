/**
 * The sweep of a space's converted quantities (`brain/converted-sweep.ts`, Q-992) never unsets right values, never ends before a write
 * that was already in flight, and is one pass per space at a time; and its key names everything the values are computed from.
 *
 * ## What it prevents
 *
 *  - **A wiped space under a broken table.** The converter's failure to load its table was read as "no value": the sweep unset every
 *    right value and set the marker, whose key hashed a constant. With a table that cannot load the pass is unfinished, the stored
 *    values and the marker stay, and a write is refused. The key hashes the LOADED table's checksum, so another table is another key.
 *  - **A write older than the sweep, missed.** A write that held its position before the sweep began lands above the floor, but the
 *    second pass reads only below the settled cap, so it stopped on an empty read and the marker said the space was current over a row
 *    that kept the old meta's value. The pass waits until every position held before it began is released, then reads on.
 *  - **An older pass over a newer one.** Passes began from a meta save, a sync cycle, the boot and a restore, and sweep writes leave the
 *    `seq` they filter by unchanged, so an older pass could write the meta2 values over a newer pass's meta3 values and set a marker that
 *    said so. A call for a space that already has a pass for its key joins that pass; a pass whose key is no longer the space's writes
 *    nothing more and sets no marker.
 *  - **A key that misses an input.** A property DECLARED under a companion key (`weight@unit` beside the quantity `weight`) is read as a
 *    value, not a unit, so the same marks give another value; the declaration is part of the key.
 *
 * Seen red on 322e081b4: the broken-table pass finished, unset the values and set the marker; the pass ended while a position was held;
 * two calls ran two passes; two metas with the same marks had one key.
 *
 * Run (harness Mongo): node --test testing/standalone/the-converted-sweep-keeps-values-through-a-broken-table-and-a-write-in-flight-db.test.js
 * (after `npm run build` in schema/ and server/)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { elapse } from '../_shared/sleep.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openPushDoor, build } from './_push-door.mjs';
import * as schema from '../../schema/dist/index.js';
import { setDefaultUcumTableLoader, UcumTableRefused } from '../../schema/dist/ucum.js';

const skip = await mongoSkipReason();

const FIELD = '_converted';
const BROKEN = 'cvbroken';
const FLIGHT = 'cvflight';
const quantity = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const metaOf = (unit, extra = {}) => ({ typeSchemas: { entity: { Box: { propertySchemas: { weight: quantity(unit), ...extra } } } } });
const UNMARKED = { typeSchemas: { entity: { Box: { propertySchemas: { weight: { type: 'number' } } } } } };
const GRAMS = { weight: 300, 'weight@unit': 'g' };

let door, entities, sweep, getConfig, position, positionStream;
const stored = (space, id) => door.coll(space, 'entities').findOne({ _id: id });
const spaceEntry = (id) => getConfig().spaces.find(s => s.id === id);
const row = (space, id, seq, pos, extra) => ({ ...build.entity(space, id, seq, extra), pos, posAtSeq: seq });
const XML = readFileSync('schema/ucum/ucum-essence.xml', 'utf8');

describe('the converted sweep', { skip }, () => {
  before(async () => {
    door = await openPushDoor({
      suite: 'converted-sweep-guards',
      spaces: [
        { id: BROKEN, label: 'Broken', folders: [], meta: UNMARKED },
        { id: FLIGHT, label: 'Flight', folders: [], meta: UNMARKED },
      ],
    });
    entities = await import('../../server/dist/brain/entities.js');
    ({ getConfig } = await import('../../server/dist/config/loader.js'));
    sweep = await import('../../server/dist/brain/converted-sweep.js');
    position = await import('../../server/dist/util/position-clock.js');
    ({ recordPositions: positionStream } = await import('../../server/dist/sync/record-position-stream.js'));
  });
  after(async () => { await door?.close(); });
  afterEach(() => { setDefaultUcumTableLoader(schema.defaultUcumTable); });

  describe('with a table that cannot be read', () => {
    it('the pass is unfinished: the stored values and the unset marker stay', async () => {
      await door.coll(BROKEN, 'entities').insertMany([
        row(BROKEN, 'b1', 11, 111, { type: 'Box', properties: GRAMS, [FIELD]: { weight: 0.3 } }),
        row(BROKEN, 'b2', 12, 112, { type: 'Box', properties: { weight: 7 }, [FIELD]: { weight: 7 } }),
      ]);
      spaceEntry(BROKEN).meta = metaOf('kg');
      delete spaceEntry(BROKEN).convertedKey;
      setDefaultUcumTableLoader(() => { throw new UcumTableRefused('The UCUM table is gone.'); });
      const result = await sweep.restampConvertedIfStale(BROKEN);
      assert.equal(result.finished, false, 'a pass over a table that cannot load said it finished');
      assert.deepEqual((await stored(BROKEN, 'b1'))[FIELD], { weight: 0.3 }, 'the sweep unset a right value because the table did not load');
      assert.deepEqual((await stored(BROKEN, 'b2'))[FIELD], { weight: 7 });
      assert.equal(spaceEntry(BROKEN).convertedKey, undefined, 'the marker was set over a pass that could not read units');
    });

    it('a write that states a unit is refused, and stores nothing', async () => {
      setDefaultUcumTableLoader(() => { throw new UcumTableRefused('The UCUM table is gone.'); });
      await assert.rejects(entities.upsertEntity(BROKEN, 'Crate', 'Box', [], GRAMS), UcumTableRefused);
      assert.equal(await door.coll(BROKEN, 'entities').findOne({ name: 'Crate' }), null, 'a refused write stored a record');
    });

    it('the boot pass refuses loudly, once, before it visits a space', async () => {
      setDefaultUcumTableLoader(() => { throw new UcumTableRefused('The UCUM table is gone.'); });
      await assert.rejects(sweep.restampConvertedAtBoot(), UcumTableRefused);
    });
  });

  describe('the key', () => {
    it('names the loaded table\'s checksum: another table is another key', () => {
      const keyWith = (sha256) => {
        const table = schema.readUcumTable(XML, sha256);
        setDefaultUcumTableLoader(() => table);
        return sweep.convertedKeyOf(metaOf('kg'));
      };
      const a = keyWith('a'.repeat(64));
      assert.notEqual(a, keyWith('b'.repeat(64)), 'two tables with different checksums gave one key');
      assert.equal(a, keyWith('a'.repeat(64)), 'the same table gave two keys');
    });

    it('is not computed from a table that cannot load', () => {
      setDefaultUcumTableLoader(() => { throw new UcumTableRefused('The UCUM table is gone.'); });
      assert.throws(() => sweep.convertedKeyOf(metaOf('kg')), UcumTableRefused);
    });

    it('covers a property declared under a companion key: the same marks read another value', () => {
      const plain = metaOf('kg');
      const declared = metaOf('kg', { 'weight@unit': { type: 'string' } });
      assert.notEqual(sweep.convertedKeyOf(plain), sweep.convertedKeyOf(declared), 'the key missed a declared companion key that changes how a unit is read');
    });
  });

  describe('against a write in flight and another pass', () => {
    const sweepRows = async (id, values) => {
      await door.coll(FLIGHT, 'entities').insertOne(row(FLIGHT, id, 21, 121, { type: 'Box', properties: GRAMS, ...values }));
    };

    it('a write that held its position before the pass began is read once it lands', async () => {
      spaceEntry(FLIGHT).meta = UNMARKED;
      await sweep.restampConvertedIfStale(FLIGHT);
      spaceEntry(FLIGHT).meta = metaOf('kg');
      let swept;
      const events = [];
      await position.withPositionHeld(positionStream, FLIGHT, async (first) => {
        swept = sweep.restampConvertedIfStale(FLIGHT).then((r) => { events.push('swept'); return r; });
        await elapse(400, 'absence window: the pass must not end while the position is held; the row restamped after the release is its positive control');
        assert.deepEqual(events, [], 'the sweep ended while a write older than it was still in flight');
        await door.coll(FLIGHT, 'entities').insertOne(row(FLIGHT, 'late', 50, first, { type: 'Box', properties: GRAMS }));
      }, 'test.write-in-flight');
      const result = await swept;
      assert.equal(result.finished, true, `the pass did not finish: ${JSON.stringify(result)}`);
      assert.deepEqual((await stored(FLIGHT, 'late'))[FIELD], { weight: 0.3 }, 'the row that landed late kept the old meta\'s value');
      assert.equal(spaceEntry(FLIGHT).convertedKey, sweep.convertedKeyOf(spaceEntry(FLIGHT).meta));
    });

    it('two calls for one key are one pass', async () => {
      await sweepRows('twice', {});
      spaceEntry(FLIGHT).meta = metaOf('g');
      const first = sweep.restampConvertedIfStale(FLIGHT);
      const second = sweep.restampConvertedIfStale(FLIGHT);
      assert.strictEqual(first, second, 'a second call for a space with a pass in flight started a second pass');
      assert.equal((await first).finished, true);
      assert.deepEqual((await stored(FLIGHT, 'twice'))[FIELD], { weight: 300 });
    });

    it('a pass whose key is no longer the space\'s writes nothing more and sets no marker', async () => {
      await door.coll(FLIGHT, 'entities').updateOne({ _id: 'twice' }, { $unset: { [FIELD]: '' } });
      spaceEntry(FLIGHT).meta = metaOf('kg');
      const olderKey = sweep.convertedKeyOf(spaceEntry(FLIGHT).meta);
      let older;
      await position.withPositionHeld(positionStream, FLIGHT, async () => {
        older = sweep.restampConvertedIfStale(FLIGHT);
        await elapse(200, 'absence window: the older pass is parked at the held position before the newer meta lands; its refusal to write is checked after the release');
        spaceEntry(FLIGHT).meta = metaOf('mg');   // a newer meta lands while the older pass is parked
      }, 'test.parks-the-older-pass');
      const result = await older;
      assert.equal(result.finished, false, 'a pass over a meta that is gone said it finished');
      assert.notEqual(spaceEntry(FLIGHT).convertedKey, olderKey, 'the older pass left its marker over the newer meta');
      assert.equal(FIELD in (await stored(FLIGHT, 'twice')), false, 'the older pass wrote its values after the newer meta');
      const newer = await sweep.restampConvertedIfStale(FLIGHT);
      assert.equal(newer.finished, true);
      assert.deepEqual((await stored(FLIGHT, 'twice'))[FIELD], { weight: 300_000 }, 'the newer pass did not state the newer values');
      assert.equal(spaceEntry(FLIGHT).convertedKey, sweep.convertedKeyOf(spaceEntry(FLIGHT).meta));
    });
  });
});
