/**
 * The overview of a space (`actualSchema` of the space meta) costs what the number of records costs, not what their names weigh.
 *
 * ## The rule
 *
 * A schema can declare names of up to 200 characters. A type, a label or an end of an edge that is longer does not leave the database for this
 * answer: its records count together in one row, `(name over 200 characters)`, as those without a type do in `(untyped)`.
 *
 * ## Bytes, not seconds
 *
 * Two spaces hold the same records and differ only in the length of the long names. The driver's own record of each answer says how much the
 * database sent for a read; the two have to be alike. What a clock would say depends on the machine.
 *
 * The rows are written straight into the database, past every door, so that the answer is asked about values no door has checked: a type or an id
 * that is no text.
 *
 * Run: node --test testing/standalone/the-space-overview-does-not-grow-with-its-names-db.test.js
 * (requires a prior `npm run build:server`, and the test Mongo)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BSON } from 'mongodb';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const LONG = '(name over 200 characters)';
const UNTYPED = '(untyped)';
/** A name of exactly 200 characters, each of them two units long in JavaScript. */
const AT_THE_LIMIT = '\u{1D4B3}'.repeat(200);
/** A file lies at its path, which may be longer than a name: an edge to it points at something, and what links from it counts. */
const DEEP_FILE = `${'deep-folder/'.repeat(80)}note.md`;
/** A path as long as that with no file at it. */
const NO_FILE = `${'deep-folder/'.repeat(80)}gone.md`;
const SHORTER = { id: 'namesshort', length: 300 };
const LONGER = { id: 'nameslong', length: 30_000 };
const ODD = 'namesodd', ODD_ID = 'namesoddid';
/** Three large spaces: each has as many types and relationships as are kept of one space. Two of them fit beside each other, a third does not. */
const BIG = ['keptone', 'kepttwo', 'keptthree'];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-overview-names-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');

describe('the overview of a space does not grow with its names', { skip }, () => {
  let mongo, answer, shape;
  const overview = async (space) => (await answer.spaceMetaAnswer({ spaceId: space, memberIds: [space], resolveRefs: false })).actualSchema;

  async function seed({ id: space, length }) {
    const long = (mark) => `${mark}${'n'.repeat(length - mark.length)}`;
    await mongo.col(`${space}_entities`).insertMany([
      { _id: 'e1', type: 'service' }, { _id: 'e2', type: 'service' }, { _id: 'e3', type: ' service ' }, { _id: 'e4', type: AT_THE_LIMIT }, { _id: 'e5' },
      { _id: 'x1', type: long('one') }, { _id: 'x2', type: long('one') }, { _id: 'x3', type: long('two') }, { _id: 'x4', type: `${AT_THE_LIMIT}n` },
      ...Array.from({ length: 20 }, (_, i) => ({ _id: `y${i}`, type: long(`many ${i} `) })),
      { _id: long('an id'), type: 'service' },
    ].map(row => ({ spaceId: space, name: 'n', ...row })));
    await mongo.col(`${space}_files`).insertOne({ _id: DEEP_FILE, spaceId: space, path: DEEP_FILE });
    // The fact is there, and its id is too long to be read: an edge to it points at nothing for this answer.
    await mongo.col(`${space}_facts`).insertOne({ _id: long('a fact'), spaceId: space, fact: 'f' });
    await mongo.col(`${space}_edges`).insertMany([
      { from: 'e1', to: 'e2', label: 'uses' }, { from: 'e1', to: 'x1', label: 'uses' }, { from: 'e2', to: 'x3', label: 'uses' },
      { from: 'e1', to: 'e2', label: long('one label') }, { from: 'e2', to: 'e1', label: long('another label') },
      { from: long('an end'), to: 'e1', label: 'uses' }, { from: 'e1', to: long('an end'), label: 'uses' }, { from: 'e1', to: 'gone', label: 'uses' },
      { from: 'e1', to: long('an id'), label: 'uses' },
      { from: 'e1', to: DEEP_FILE, toKind: 'file', label: 'uses' }, { from: DEEP_FILE, fromKind: 'file', to: 'e1', label: 'uses' },
      { from: 'e1', to: NO_FILE, toKind: 'file', label: 'uses' }, { from: 'e1', to: long('a fact'), toKind: 'fact', label: 'uses' },
      { from: 'e1', to: 'e2', toKind: long('a kind'), label: 'uses' }, { from: 'e1', fromKind: long('a kind'), to: 'e2', label: 'uses' },
    ].map((row, i) => ({ _id: `g${i}`, spaceId: space, ...row })));
    await mongo.col(`${space}_links`).insertMany([
      { from: 'f1', to: 'e1' }, { from: 'f1', to: 'x1' }, { from: 'f1', to: 'x2' }, { from: 'f2', to: 'x3' }, { from: 'f2', to: long('an end') },
      { from: DEEP_FILE, to: 'e1', fromKind: 'file' }, { from: long('a fact'), to: 'e1' },
    ].map((row, i) => ({ _id: `l${i}`, spaceId: space, fromKind: 'fact', toKind: 'entity', ...row })));
  }

  before(async () => {
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'overview-names', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [SHORTER.id, LONGER.id, ODD, ODD_ID, ...BIG].map((id, i) => (
        { id, label: id, folders: [], completeLinkage: true, ...(i === 0 ? { builtIn: true } : {}), meta: {} })),
    }, null, 2), { mode: 0o600 });
    (await import('../../server/dist/config/loader.js')).loadConfig();
    mongo = await openTestMongo('overviewnames', { query: '&monitorCommands=true' });
    answer = await import('../../server/dist/spaces/space-meta-answer.js');
    shape = await import('../../server/dist/brain/space-shape.js');
    await seed(SHORTER);
    await seed(LONGER);
  });
  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });

  it('the database sends as much for names of 30,000 characters as for names of 300', async () => {
    const client = mongo.getMongo();
    /** The bytes answered to one read of the overview, per collection: a command names its collection, and its answer comes with the same number. */
    const sent = async (space) => {
      const asked = new Map(), bytes = { entities: 0, edges: 0, links: 0 };
      const onStarted = (e) => { asked.set(e.requestId, e.commandName === 'getMore' ? e.command.collection : e.command[e.commandName]); };
      const onSucceeded = (e) => {
        const part = String(asked.get(e.requestId)).slice(`${space}_`.length);
        if (asked.get(e.requestId) === `${space}_${part}` && Object.hasOwn(bytes, part)) bytes[part] += BSON.calculateObjectSize(e.reply);
      };
      client.on('commandStarted', onStarted);
      client.on('commandSucceeded', onSucceeded);
      try { await overview(space); } finally { client.off('commandStarted', onStarted); client.off('commandSucceeded', onSucceeded); }
      for (const [part, n] of Object.entries(bytes)) assert.ok(n > 0, `fixture: no answer about the ${part} was seen, so this says nothing about them`);
      return bytes;
    };
    const short = await sent(SHORTER.id), long = await sent(LONGER.id);
    for (const part of Object.keys(short)) {
      assert.ok(long[part] <= short[part] + 200,
        `for the ${part} the database sent ${short[part]} bytes with names of ${SHORTER.length} characters and ${long[part]} with names of ${LONGER.length}`);
    }
  });

  it('every record with a long name counts, together in one row', async () => {
    const m = await overview(LONGER.id);
    assert.deepEqual(m.entityTypes.map(t => [t.type, t.count, t.declared]),
      [[LONG, 24, false], ['service', 4, false], [UNTYPED, 1, false], [AT_THE_LIMIT, 1, false]]);
    // One fact names two records with long types and counts once; the other names a third.
    assert.deepEqual(m.entityTypes[0].linkedFrom, { facts: 2, chrono: 0, files: 0 });
    // The path of the file is longer than a name and counts; the id of a fact that is as long does not.
    assert.deepEqual(m.entityTypes[1].linkedFrom, { facts: 1, chrono: 0, files: 1 });
  });

  it('a relationship with a long label, or between types with long names, has the same words', async () => {
    const m = await overview(LONGER.id);
    assert.deepEqual(m.relationships.map(r => JSON.stringify([r.from, r.label, r.to, r.count])).sort(), [
      ['service', LONG, 'service', 2], ['service', 'uses', LONG, 2], ['service', 'uses', 'service', 1],
    ].map(row => JSON.stringify(row)).sort());
    // The path of a file is read whole at either end, so of the three edges with one only the edge to the path without a file points at nothing.
    assert.deepEqual(m.danglingByKind, { entity: 4, fact: 1, file: 1, [LONG]: 2 }, 'an end that is too long for an id points at no record');
  });

  it('the answer is the same whatever the length', async () => {
    const [short, long] = [await overview(SHORTER.id), await overview(LONGER.id)];
    assert.deepEqual({ ...long, spaceId: '' }, { ...short, spaceId: '' });
  });

  it('a type that is no text counts as none and does not end the answer', async () => {
    await mongo.col(`${ODD}_entities`).insertMany(
      [7, ['a'], null, { a: 1 }, true].map((type, i) => ({ _id: `o${i}`, spaceId: ODD, name: `o${i}`, type })));
    assert.deepEqual((await overview(ODD)).entityTypes.map(t => [t.type, t.count]), [[UNTYPED, 5]]);
  });

  it('a record whose id is no text counts in its type, an edge to or from it points at nothing and a link to or from it is not counted; a kind that is no text says none', async () => {
    await mongo.col(`${ODD_ID}_entities`).insertMany([7, 'text'].map(_id => ({ _id, spaceId: ODD_ID, name: 'n', type: 'service' })));
    await mongo.col(`${ODD_ID}_edges`).insertMany([{ from: 'text', to: 7 }, { from: 7, to: 'text' }, { from: 'text', to: 'text', toKind: 7 }].map((row, i) => (
      { _id: `g${i}`, spaceId: ODD_ID, label: 'uses', ...row })));
    await mongo.col(`${ODD_ID}_links`).insertMany([['f0', 7], ['f1', 'text'], [7, 'text']].map(([from, to], i) => (
      { _id: `l${i}`, spaceId: ODD_ID, from, fromKind: 'fact', to, toKind: 'entity' })));
    const m = await overview(ODD_ID);
    assert.deepEqual([m.entityTypes.map(t => [t.type, t.count, t.linkedFrom.facts]), m.relationships, m.danglingByKind],
      [[['service', 2, 1]], [{ from: 'service', to: 'service', label: 'uses', count: 1 }], { entity: 2 }]);
  });

  it('the counts kept between reads are bounded together: room for two spaces full of types and relationships and for nothing beside them, and one that was dropped is counted again', async () => {
    const { ER_ENTITY_SCAN_LIMIT: types, ER_ROWS_MAX: labels } = await import('../../server/dist/brain/er-model.js');
    /** `n` rows made of their number, by the database itself. */
    const fill = (name, n, row) => mongo.getDb().aggregate([
      { $documents: [{ i: { $range: [0, n] } }] }, { $unwind: '$i' }, { $project: row }, { $out: name },
    ]).toArray();
    const numbered = (mark) => ({ $concat: [mark, { $toString: '$i' }] });
    for (const space of BIG) {
      const spaceId = { $literal: space };
      await fill(`${space}_entities`, types, { _id: numbered('e'), spaceId, type: numbered('t') });
      await fill(`${space}_edges`, labels, { _id: numbered('g'), spaceId, from: { $literal: 'e0' }, to: { $literal: 'e1' }, label: numbered('l') });
    }
    const filled = async (space) => assert.deepEqual((await overview(space)).totals, { entities: types, edges: labels }, 'fixture: a space is not filled');
    for (const space of BIG) await filled(space);
    const kept = () => BIG.map(space => shape._shapeCached(space));
    assert.deepEqual(kept(), [false, true, true],
      'kept are not the two read last: a third of this size fits as well, or the two do not fit beside each other');
    await overview(SHORTER.id);
    assert.deepEqual(kept(), [false, false, true], 'a small space fits beside two full ones');
    await filled(BIG[0]);
  });
});
