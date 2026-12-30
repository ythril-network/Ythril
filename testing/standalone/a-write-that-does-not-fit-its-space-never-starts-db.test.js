/**
 * What a space holds, and the one question every write that makes it bigger asks first (Q-982).
 *
 * ## The rules
 *
 *  1. A space's figure (`measureSpaceFigure`) is all it holds: its records in every collection that carries its name, its files, its staged uploads,
 *     and what accepted writes will still derive: a vector for each waiting job, text and vectors for each waiting text file. A re-index's jobs
 *     replace vectors that are counted, so they are not. A space whose name starts alike is another space.
 *  2. The figure falls with a delete, at once.
 *  3. `withRoom` asks before the operation and holds the room while it runs. An operation that does not fit never starts, and the refusal names the
 *     space, what it would take, the limit, and the part that is still to be computed.
 *  4. An operation of several writes is asked once: a call inside it for the same space passes, one for another space asks for itself, and one that
 *     goes on after the operation has ended asks again.
 *  5. The instance's own limits are asked by the same question.
 *  6. An upload that nobody has continued for an hour makes room for a save, and the log names it. One that goes on does not.
 *  7. A limit that comes back starts from a new measurement: what was written while there was none was held by nobody.
 *
 * What is measured when, and what holds in every order of events, is `RoomLedger`'s (`promised-room-never-passes-a-limit-in-any-order`); what
 * happens without a limit or without a store is `a-space-without-a-limit-is-never-measured`'s.
 *
 * Run: node --test testing/standalone/a-write-that-does-not-fit-its-space-never-starts-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir, removeInstanceDir, bootInstance } from './_vote-round-instance.mjs';
import { importOrFail } from '../_shared/import-or-fail.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const dir = tempInstanceDir('ythril-space-room-');
const skip = await mongoSkipReason();
const KiB = 1024, MiB = 1024 * KiB, GiB = 1024 * MiB;
const HOUR = 60 * 60_000;
const DIMENSIONS = 64;
/** A space for each case of the question, so that no case is judged by the figure another one left. */
const CASES = 7;

describe('a space\'s figure, and the room a write asks for', { skip, timeout: 120_000 }, () => {
  let mongo, loader;
  before(async () => {
    mongo = await openTestMongo('space_room');
    const ids = ['work', 'work-archive', 'other', ...Array.from({ length: CASES }, (_, i) => `room-${i + 1}`)];
    loader = await bootInstance(dir, {
      instanceId: 'room-test', spaces: ids.map((id) => ({ id, label: id, folders: [], meta: {} })),
      extra: { embedding: { baseUrl: 'http://127.0.0.1:9', model: 'none', dimensions: DIMENSIONS } },
    });
    await importOrFail('server/dist/spaces/room-sources.js', 'what measures a space for its limit');
  });
  after(async () => { await closeTestMongo(); removeInstanceDir(dir); });
  beforeEach(async () => {
    await mongo.getDb().dropDatabase();
    fs.rmSync(path.join(dir, 'data'), { recursive: true, force: true });
    limits({});
  });

  /** Set the spaces' limits and the instance's, in bytes; what is not named has none. */
  function limits({ spaces = {}, storage } = {}) {
    loader.mutateConfig((cfg) => {
      for (const s of cfg.spaces) { if (spaces[s.id]) s.maxGiB = spaces[s.id] / GiB; else delete s.maxGiB; }
      if (storage) cfg.storage = storage; else delete cfg.storage;
    });
  }
  const figure = async (id = 'work') => (await importOrFail('server/dist/spaces/space-figure.js', 'the figure of a space')).measureSpaceFigure(id);
  const put = (name, docs) => mongo.getDb().collection(name).insertMany(docs);
  const rows = (n, bytes = 1000, more = {}) => Array.from({ length: n }, (_, i) => ({ _id: `f${i}`, fact: 'x'.repeat(bytes), ...more }));
  const file = (rel, bytes) => { const at = path.join(dir, 'data', rel); fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, Buffer.alloc(bytes)); return at; };
  const near = (actual, expected, share, what) => assert.ok(Math.abs(actual - expected) <= expected * share, `${what}: ${actual} bytes, expected ${expected}`);

  describe('the figure', () => {
    /** What the records of `names` add up to, by the store's own size of each. */
    const recordBytes = async (...names) => (await Promise.all(names.map((name) => mongo.getDb().collection(name)
      .aggregate([{ $group: { _id: null, n: { $sum: { $bsonSize: '$$ROOT' } } } }]).toArray()))).reduce((sum, [row]) => sum + (row?.n ?? 0), 0);

    it('is every record, file and staged part of the space, and nothing of one whose name starts alike', async () => {
      await put('work_facts', rows(100));
      await put('work_embed_jobs', rows(3, 10, { status: 'failed', priority: 0 }));
      // A collection that stands beside the listed ones for a while, as an index does while it is built.
      await put('work_quads_being_built', rows(50));
      await put('work-archive_facts', rows(400));
      file('files/work/a/one.txt', 5000); file('files/work/two.bin', 700);
      file('files/work-archive/three.txt', 90_000);
      file('.chunks/work/abc/0-3000.bin', 3000); file('.chunks/work-archive/abc/0-40000.bin', 40_000);
      const seen = await figure();
      assert.equal(seen.uploads, 3000);
      assert.equal(seen.files, 5000 + 700 + 3000);
      assert.equal(seen.pending, 0, 'a failed job derives nothing');
      near(seen.records, await recordBytes('work_facts', 'work_embed_jobs', 'work_quads_being_built'), 0.01, 'records');
      assert.equal(seen.brain, seen.records);
      assert.deepEqual(seen.incomplete, []);
    });

    it('falls at once by what is deleted', async () => {
      await put('work_facts', rows(200));
      const before = (await figure()).records;
      await mongo.getDb().collection('work_facts').deleteMany({ _id: { $in: rows(100).map((f) => f._id) } });
      near((await figure()).records, before / 2, 0.02, 'half of it is left');
    });

    it('counts a waiting vector as what the store grows by when it comes, and none for a re-index', async () => {
      const n = 60;
      const jobs = mongo.getDb().collection('work_embed_jobs');
      await put('work_facts', rows(n, 300));
      await jobs.insertMany(rows(n, 1, { status: 'pending', priority: 0 }));
      const { pending } = await figure();
      await jobs.deleteMany({});
      const bare = (await figure()).records;
      const embedding = Array.from({ length: DIMENSIONS }, (_, i) => 1 / (i + 3));
      await mongo.getDb().collection('work_facts').updateMany({}, { $set: { embedding } });
      near(pending, (await figure()).records - bare, 0.05, 'the vectors to come');
      await jobs.insertMany(rows(n, 1, { status: 'pending', priority: 2, rebuild: true }));
      assert.equal((await figure()).pending, 0, 'a re-index replaces vectors that are counted');
    });

    it('counts a waiting text file with the text and the vectors of its parts, and none for a picture or a finished one', async () => {
      const job = (id, resolvedFormat, status) => ({ _id: id, filePath: id, mediaType: resolvedFormat ? 'text' : 'image', resolvedFormat, status });
      const size = 40_000, parts = size / 2000;
      await put('work_files', ['long.md', 'done.md', 'photo.png'].map((id) => ({ _id: id, sizeBytes: size })));
      await put('work_media_jobs', [job('done.md', 'md', 'complete'), job('photo.png', undefined, 'pending')]);
      assert.equal((await figure()).pending, 0);
      await put('work_media_jobs', [job('long.md', 'md', 'processing')]);
      const { pending } = await figure();
      // Its text again and a vector for each part (at least 11 bytes a dimension), and not a multiple of that.
      const least = size + parts * DIMENSIONS * 11;
      assert.ok(pending >= least && pending <= 2 * least, `${pending} bytes for a text of ${size}, at least ${least}`);
    });
  });

  describe('the question', () => {
    let id = '', n = 0;
    beforeEach(() => { id = `room-${++n}`; });
    const withRoom = async (...args) => (await importOrFail('server/dist/quota/space-room.js', 'the question a write asks for room')).withRoom(...args);
    const ran = async (growth, space = id) => { let did = false; await withRoom(space, growth, async () => { did = true; }); return did; };
    const refused = async (growth, space = id) => {
      let did = false, error;
      await withRoom(space, growth, async () => { did = true; }).catch((err) => { error = err; });
      assert.ok(error, `${JSON.stringify(growth)} was not refused`);
      assert.equal(error.name, 'QuotaError', error.stack);
      assert.equal(did, false, 'the refused operation ran');
      return error;
    };

    it('does not start what does not fit, and says what it would take, the limit and the part still to be computed', async () => {
      await put(`${id}_facts`, rows(500));
      await put(`${id}_embed_jobs`, rows(400, 1, { status: 'pending', priority: 0 }));
      limits({ spaces: { [id]: MiB } });
      const error = await refused({ brain: 400 * KiB });
      assert.deepEqual([error.area, error.spaceId, error.limitGiB], ['space', id, 1 / 1024]);
      const { brain, pending } = await figure(id);
      near(error.usedGiB * GiB, brain + 400 * KiB, 0.01, 'what it would take');
      near(error.pendingGiB * GiB, pending, 0.01, 'the vectors to come');
      for (const word of [`'${id}'`, '1 MiB', 'still to be computed', 'Delete something']) assert.ok(error.message.includes(word), `"${word}" is not in: ${error.message}`);
      assert.equal(await ran({ brain: 1000 }), true, 'what fits still passes');
      assert.equal(await ran({ brain: 2 * MiB }, 'other'), true, 'a space without a limit is asked nothing');
    });

    it('passes again at once after a delete', async () => {
      await put(`${id}_facts`, rows(900));
      limits({ spaces: { [id]: MiB } });
      await refused({ brain: 300 * KiB });
      await mongo.getDb().collection(`${id}_facts`).deleteMany({});
      assert.equal(await ran({ brain: 300 * KiB }), true);
    });

    it('holds the room while the operation runs, and gives it back when it fails', async () => {
      limits({ spaces: { [id]: MiB } });
      let fail;
      const running = new Promise((_, reject) => { fail = () => reject(new Error('the write failed')); });
      const first = assert.rejects(withRoom(id, { brain: 700 * KiB }, () => running), /the write failed/);
      await refused({ brain: 700 * KiB });
      fail();
      await first;
      assert.equal(await ran({ brain: 700 * KiB }), true);
    });

    it('asks once for an operation of several writes, for another space again, and again once the operation is over', async () => {
      limits({ spaces: { [id]: MiB, other: MiB } });
      const parts = [];
      let late;
      await withRoom(id, { brain: 900 * KiB }, async () => {
        for (let i = 0; i < 3; i++) await withRoom(id, { brain: 300 * KiB }, async () => { parts.push(i); });
        await refused({ brain: 2 * MiB }, 'other');
        await put(`${id}_facts`, rows(850));
        // Work the operation started and did not wait for.
        late = new Promise((go) => { setImmediate(() => go(refused({ brain: 300 * KiB }))); });
      });
      assert.deepEqual(parts, [0, 1, 2]);
      assert.equal((await late).spaceId, id);
    });

    it('asks for the instance too, whose limit names its own part', async () => {
      await put('other_facts', rows(900));
      limits({ storage: { brain: { hardLimitGiB: MiB / GiB } } });
      const error = await refused({ brain: MiB });
      assert.deepEqual([error.area, error.spaceId], ['brain', undefined]);
      assert.equal(await ran({ files: MiB }), true, 'a file is not refused by the limit for records');
      limits({ storage: { total: { hardLimitGiB: MiB / GiB } } });
      assert.equal((await refused({ files: MiB })).area, 'total');
    });

    it('removes the uploads nobody has continued for an hour when a save needs their room, and no others', async () => {
      const upload = (space, name, bytes, ageMs) => {
        const at = file(`.chunks/${space}/${name}/0-${bytes}.bin`, bytes), then = new Date(Date.now() - ageMs);
        fs.utimesSync(at, then, then); fs.utimesSync(path.dirname(at), then, then);
        return at;
      };
      const idle = upload(id, 'idle', 600_000, 2 * HOUR), going = upload(id, 'going', 300_000, HOUR / 2), elsewhere = upload('other', 'idle', 1000, 2 * HOUR);
      limits({ spaces: { [id]: MiB } });
      assert.equal(await ran({ brain: 100 * KiB }), true);
      assert.ok(fs.existsSync(idle), 'removed though the save fitted beside it');
      const { result, lines } = await logLinesDuring(() => ran({ brain: 400 * KiB }));
      assert.equal(result, true);
      assert.deepEqual([idle, going, elsewhere].map((at) => fs.existsSync(at)), [false, true, true]);
      assert.ok(lines.some((l) => l.includes('idle') && l.includes(id)), `the log does not name the upload: ${lines.join('\n')}`);
      await refused({ brain: 900 * KiB });
      assert.ok(fs.existsSync(going), 'an upload that goes on was removed');
    });

    it('measures anew when a limit comes back', async () => {
      limits({ spaces: { [id]: MiB } });
      await ran({ brain: 100 * KiB });
      limits({});
      await withRoom(id, { brain: 900 * KiB }, () => put(`${id}_facts`, rows(900)));
      limits({ spaces: { [id]: MiB } });
      await refused({ brain: 300 * KiB });
    });
  });
});
