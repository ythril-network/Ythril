/**
 * Every write that takes a record says where the row it replaced stood, as the position it read, on every path that reads it atomically with its write
 * (Q-961, S13h fix 14; review 13 F4 and F1; `server/src/util/version-stamp.ts`, `server/src/sync/record-position-stream.ts`, `server/src/rdf/triple-index/in-flight.ts`).
 *
 * ## What it prevents
 *
 * Round 13 made each write say where the row it replaced stood (`previous`), so the in-flight ledger can tell a row whose predecessor it never heard of. The specs of round 13
 * handed `previous` to `withLandingStamp` by hand; nothing asserted that the real writers say it, and the update path did not (review 13 F3). A writer that forgets costs speed
 * (the ledger blocks every verdict until the follower passes the write), and a writer that says a position it read before another process replaced it costs a wrong answer
 * (review 13 F1).
 *
 * ## The cases
 *
 * The real doors run in this process over the `general` space, and the records stream's hook is wrapped so what each write says is read as the ledger reads it:
 *
 *  1. **An insert** (`saveFact`): no row stood: `previous` is `null`.
 *  2. **An update** (`updateFact`, the loop `writeAtReadVersion`, the door of every update of a fact, an entity, an edge, a chrono entry and a file's metadata): `previous`
 *     is the position the fact's row stood at.
 *  3. **A commit** (`writeStage`, the one write of a planned record): a converge of the record says the same.
 *  4. **A delete** (`deleteFact`: the record's removal and its tombstone in one transaction): the tombstone says the position the record's row stood at.
 *  5. **A delete of a record the other process deleted meanwhile** (review 13 F1): the versions are read, then the other process deletes the record and writes its tombstone
 *     at a position of its own, then `removeWithTombstones` (session-less) writes ours: what it says is the position of the tombstone it replaced, or nothing, never the
 *     position the record's row stood at when the versions were read.
 *  6. **A link reconcile's additions** (session-less): the row may replace one the other process wrote between the versions' read and the write (an upsert with no
 *     compare-and-swap), so a position read outside the write is no word the ledger may take: it says nothing.
 *
 * Run: node --test testing/standalone/a-write-says-where-the-row-it-replaced-stood-on-every-path-that-can-say-it-db.test.js  (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ythril-previous-'));
process.env['CONFIG_PATH'] = path.join(tmpDir, 'config.json');
process.env['DATA_ROOT'] = path.join(tmpDir, 'data');

const SPACE = 'general';
const E1 = 'aaaaaaaa-0000-4000-8000-0000000c00e1';
const E2 = 'aaaaaaaa-0000-4000-8000-0000000c00e2';
const AUTHOR = { instanceId: 'previous-test', instanceLabel: 'test' };
const T0 = '2026-01-01T00:00:00.000Z';

let mongo, mods, stream;
const coll = (n) => mongo.col(`${SPACE}_${n}`);

/**
 * Run `run()` with the records stream's hook wrapped, and answer what each write said: `{ ids, previous }` per position block (the hook of the ledger, when one is registered, still
 * hears everything). The wrapper is process-wide and restored whatever happens.
 */
async function sayings(run) {
  const seen = [];
  const original = stream.stamped;
  stream.stamped = {
    opened(space, before) {
      const write = original?.opened(space, before);
      return {
        add(first, count, atSeq, ids, previous) { seen.push({ ids, previous }); write?.add(first, count, atSeq, ids, previous); },
        landed() { write?.landed(); },
        release() { return write?.release(); },
      };
    },
  };
  try { await run(); } finally { stream.stamped = original; }
  return seen;
}

/** What the writes said of the record `id`: one `previous` per row that named it. */
const saidOf = (seen, id) => seen.flatMap(s => (s.ids ?? []).flatMap((x, i) => (x === id ? [{ said: s.previous === undefined ? undefined : s.previous[i] }] : []))).map(r => r.said);

describe('a write says where the row it replaced stood, on every path that reads it with its write', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('previousstood');
    fs.writeFileSync(process.env['CONFIG_PATH'], JSON.stringify({
      instanceId: 'previous-test', instanceLabel: 'test', tokens: [], networks: [],
      spaces: [{ id: SPACE, label: 'General', builtIn: true, folders: [], meta: { strictLinkage: false, suppressEmbeddings: true } }],
    }, null, 2), { mode: 0o600 });
    (await import('../../server/dist/config/loader.js')).loadConfig();
    stream = (await import('../../server/dist/sync/record-position-stream.js')).recordPositions;
    mods = {
      fact: await import('../../server/dist/brain/fact.js'),
      commit: await import('../../server/dist/brain/write-plan/commit.js'),
      tombstones: await import('../../server/dist/brain/tombstones.js'),
      clock: await import('../../server/dist/util/position-clock.js'),
    };
  });
  after(async () => {
    await closeTestMongo();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best effort */ }
  });
  beforeEach(async () => {
    for (const c of ['facts', 'chrono', 'entities', 'edges', 'links', 'tombstones', 'embed_jobs']) await coll(c).deleteMany({});
    await coll('entities').insertMany([
      { _id: E1, spaceId: SPACE, name: 'One', type: 'thing', tags: [], properties: {}, author: AUTHOR, seq: 1, createdAt: T0, updatedAt: T0 },
      { _id: E2, spaceId: SPACE, name: 'Two', type: 'thing', tags: [], properties: {}, author: AUTHOR, seq: 1, createdAt: T0, updatedAt: T0 },
    ]);
  });

  /** A fact written by the real writer: it stands at a position of the records stream. */
  async function stored(text = 'a fact') {
    const f = await mods.fact.saveFact(SPACE, text, [], []);
    const row = await coll('facts').findOne({ _id: f._id });
    assert.equal(typeof row.pos, 'number', 'fixture: the stored fact has no position');
    return row;
  }

  it('(1) an insert says no row stood: previous is null', async () => {
    let id;
    const seen = await sayings(async () => { id = (await mods.fact.saveFact(SPACE, 'a new fact', [], []))._id; });
    assert.deepEqual(saidOf(seen, id), [null], `the insert of ${id} said ${JSON.stringify(saidOf(seen, id))}`);
  });

  it('(2) an update (writeAtReadVersion) says the position the record\'s row stood at', async () => {
    const row = await stored();
    const seen = await sayings(async () => { await mods.fact.updateFact(SPACE, row._id, { fact: 'a changed fact' }); });
    assert.deepEqual(saidOf(seen, row._id), [row.pos], `the update of ${row._id} (its row stood at ${row.pos}) said ${JSON.stringify(saidOf(seen, row._id))}`);
  });

  it('(3) a commit (writeStage, a converge) says the position the record\'s row stood at', async () => {
    const row = await stored();
    const plan = { kind: 'fact', spaceId: SPACE, id: row._id, op: 'converge', set: { fact: 'a converged fact', updatedAt: T0 }, expectSeq: row.seq, result: {}, enqueue: false, minted: false, dupeRules: false };
    const seen = await sayings(async () => {
      const stage = await mods.commit.writeStage(SPACE, 'fact', [plan]);
      assert.equal(stage.matched, 1, 'the converge landed');
    });
    assert.deepEqual(saidOf(seen, row._id), [row.pos], `the converge of ${row._id} (its row stood at ${row.pos}) said ${JSON.stringify(saidOf(seen, row._id))}`);
  });

  it('(4) a delete says, with the tombstone it writes, the position the record\'s row stood at', async () => {
    const row = await stored();
    const seen = await sayings(async () => { assert.equal(await mods.fact.deleteFact(SPACE, row._id), true); });
    assert.deepEqual(saidOf(seen, row._id), [row.pos], `the delete of ${row._id} (its row stood at ${row.pos}) said ${JSON.stringify(saidOf(seen, row._id))}`);
  });

  it('(5) a delete whose versions were read before the other process deleted the record says where the other process\' tombstone stands, or nothing: never the position its row stood at when it was read (review 13 F1)', async () => {
    const row = await stored();
    const tomb = { _id: row._id, type: 'fact', originalSeq: row.seq };
    // This process reads the versions (the position its row stands at is `row.pos`) ...
    const versions = await mods.tombstones.stampTombstones(SPACE, [tomb]);
    // ... the other process deletes the record and writes its tombstone at a position of its own, acknowledged, and nobody applied it ...
    const p0 = await mods.clock.nextUnheldPosition(stream, SPACE);
    await coll('facts').deleteOne({ _id: row._id });
    await coll('tombstones').replaceOne({ _id: row._id }, {
      _id: row._id, type: 'fact', spaceId: SPACE, deletedAt: T0, instanceId: 'another-process', issuedHere: false, seq: row.seq + 1, pos: p0, posAtSeq: row.seq + 1, originalSeq: row.seq,
    }, { upsert: true });
    // ... and this process's session-less removal then writes its own tombstone over it.
    const seen = await sayings(async () => { await mods.tombstones.removeWithTombstones(SPACE, 'facts', [tomb], { versions }); });
    const said = saidOf(seen, row._id);
    assert.equal(said.length, 1, `the removal named the record once: ${JSON.stringify(said)}`);
    assert.ok(said[0] === undefined || said[0] === p0, `the removal said the row stood at ${said[0]}; it read ${row.pos}, and the other process' tombstone stands at ${p0}`);
  });

  it('(6) the additions of a session-less link reconcile say nothing of where a row stood: they upsert with no compare-and-swap, so what they read may be replaced before they write', async () => {
    const f = await mods.fact.saveFact(SPACE, 'a linking fact', [], []);
    // The fact names two entities for the first time: the reconcile's additions are rows of the `links` collection, written session-less (an upsert by id).
    const seen = await sayings(async () => {
      await mods.commit.reconcileLinkRows(SPACE, [{ from: f._id, fromKind: 'fact', desired: { entity: [E1, E2] }, author: { ...AUTHOR }, minted: false }]);
    });
    const rows = await coll('links').find({ from: f._id }).toArray();
    assert.equal(rows.length, 2, 'fixture: the fact holds two link rows');
    const said = rows.flatMap(r => saidOf(seen, r._id));
    assert.equal(said.length, 2, `the reconcile wrote both link rows: ${JSON.stringify(said)}`);
    assert.deepEqual(said, [undefined, undefined], 'a session-less addition said a position it read outside its write');
  });
});
