/**
 * A conflict copy that a resolution places under a name is recorded as an upload of the same bytes is, in the same step.
 *
 * ## The rule
 *
 * `keep-both` with a `rename` and `save-to-space` put a file where none was. Such a file is a person's new file, so what an upload leaves
 * behind is there when the resolution answers `200`: a record with this instance as its author, the hash and size of the bytes that stand
 * at the name, the time of the choice, a queued analysis, and the event `file.created`. Held on both routes
 * (`POST /api/conflicts/:id/resolve` and `POST /api/conflicts/bulk-resolve`) and both MCP tools, by comparing with a real upload and by
 * values written here. `keep-both` without a name leaves the copy where it lies, and the file it then is has the same record. A conflict
 * that holds several copies does all this for each copy it keeps.
 *
 * ## The order, and what each failure leaves
 *
 * Under both paths' locks the file gets its new name, then its record, and only then does the copy lose its old name. So:
 *  - the record cannot be written and nothing names the new name: the new name is taken off again (on a disk that gives a file no second name,
 *    the copy is moved back), the conflict stays open, nothing moved;
 *  - the target space closes for an act, before the placing or during it: the same, answered `409` with the act's code on every door;
 *  - the store does not answer, or the old name cannot be removed: both names stay, the conflict stays open, and the same choice finishes it;
 *  - a stop between two of the steps is finished by the same choice, also when the record is written already;
 *  - an upload to the same path waits for the placing, or the placing is refused: the record always names the bytes that stand there.
 *
 * The last describe runs the acts that meet at one name from random starting points, with a random fault, and asks after each run: does a
 * record name every file by the hash of its bytes, does every kept version still have a name, and can every open conflict be closed.
 *
 * What stands in the way of a placement is `a-conflict-resolution-never-replaces-an-unrelated-file-db`'s; what a sync cycle does with a file
 * that has no record is `a-pull-takes-back-bytes-nothing-names-db`'s.
 *
 * Run: node --test testing/standalone/a-kept-conflict-copy-has-a-record-db.test.js
 * (requires the harness Mongo and a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors, RESOLUTION_DOORS } from './_file-act-doors.mjs';
import { seedActEntry, clearActEntries } from './_space-act-harness.mjs';
import { caseInsensitiveAt } from './_move-destination.mjs';
import { injectStoreFault, parkWrites, setWriteBoundForTest, settleWithin, STORE_WRITE_METHODS, withValidator } from './_write-faults.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const SUITE = 'keptcopy';
const S = SUITE;
/** This instance, as the door opened under `SUITE` names it. */
const SELF = `${SUITE}-receiver`;
/** The space a copy is saved to. */
const T = 'keptcopy-target';
const ORIGINAL = 'doc.txt';
/** The name the pull gives a copy, so the name a save without a `rename` keeps. */
const COPY = 'doc_2026-09-01T00-00-00-000Z_Peer.txt';
const COPY_TIME = new Date('2026-09-01T00:00:00.000Z');
const DAY = 24 * 3_600_000;

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

let acts, stored, mediaJobs, loader;
const abs = (space, p) => path.join(acts.rootOf(space), p);
const read = (space, p) => fs.readFileSync(abs(space, p), 'utf8');
const has = (space, p) => acts.onDiskIn(space, p);
const inode = (space, p) => fs.statSync(abs(space, p)).ino;
const rowOf = (space, id) => acts.door.coll(space, 'files').findOne({ _id: id });
const jobOf = (space, id) => acts.door.mongo.col(mediaJobs(space)).findOne({ _id: id });
const say = (res) => `${res.code} ${JSON.stringify(res.body)}`;

/** An open conflict of the original, whose copy holds `content` and carries the time it arrived. */
let seq = 0;
async function conflict({ content = `the member's version ${seq}`, conflict: copy = COPY } = {}) {
  const id = await acts.conflicts.seed({ id: `kept-${++seq}`, original: ORIGINAL, conflict: copy, conflictContent: content });
  fs.utimesSync(abs(S, copy), COPY_TIME, COPY_TIME);
  return { id, content };
}

/** A person's upload of `content` through the file router. */
const upload = (p, content) => acts.post('upload', { query: { path: p }, body: Buffer.from(content), headers: { 'content-type': 'application/octet-stream' } });

const DOORS = RESOLUTION_DOORS.map(({ door, resolve }) => ({ door, resolve: (...choice) => resolve(acts, ...choice) }));
const [SINGLE] = DOORS;

/** Each choice that puts the copy where no file was: where the kept file then stands. */
const WAYS = [
  { way: 'keep-both under a new name', action: 'keep-both', opts: { rename: 'kept/anew.txt' }, space: S, at: 'kept/anew.txt' },
  { way: 'save-to-space under the copy\'s name', action: 'save-to-space', opts: { targetSpaceId: T }, space: T, at: COPY },
  { way: 'save-to-space under a new name', action: 'save-to-space', opts: { targetSpaceId: T, rename: 'saved/anew.txt' }, space: T, at: 'saved/anew.txt' },
];

/** What differs between two files that were stored the same way: compared by type, every other field by value. */
const PER_FILE = new Set(['_id', 'path', 'filePath', 'spaceId', 'createdAt', 'updatedAt', 'claimableAfter', 'enqueuedAt', 'seq', 'pos', 'posAtSeq', 'positionAt']);
const shapeOf = (doc) => (doc === null ? null : Object.fromEntries(Object.entries(doc).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, PER_FILE.has(k) ? typeof v : v])));

/** The record at `at` names the bytes that stand there and is this instance's own; said as a list, so one run shows everything that is missing. */
async function wrongWith(space, at, content) {
  const wrong = [];
  if (!has(space, at)) return [`${at}: no file stands there`];
  if (read(space, at) !== content) wrong.push(`${at}: the file holds "${read(space, at)}"`);
  const row = await rowOf(space, at);
  if (!row) return [...wrong, `${at}: the file has no record`];
  if (row.sha256 !== sha(content)) wrong.push(`${at}: the record names the hash ${row.sha256}`);
  if (row.sizeBytes !== Buffer.byteLength(content)) wrong.push(`${at}: the record names ${row.sizeBytes} bytes`);
  if (row.author?.instanceId !== SELF) wrong.push(`${at}: the author is ${JSON.stringify(row.author)}`);
  if (!(row.seq > 0)) wrong.push(`${at}: the record has the version ${row.seq}`);
  if (row.deliveredBy !== undefined) wrong.push(`${at}: the record names a deliverer`);
  return wrong;
}

/** Everything a resolution could change in both spaces, for "nothing moved". */
async function snapshot() {
  const out = {};
  for (const space of [S, T]) {
    const files = fs.readdirSync(acts.rootOf(space), { recursive: true }).map(String).sort().filter(p => fs.statSync(abs(space, p)).isFile());
    out[space] = {
      files: Object.fromEntries(files.map(p => [p, read(space, p)])),
      rows: await acts.door.coll(space, 'files').find({}).sort({ _id: 1 }).toArray(),
      jobs: await acts.door.mongo.col(mediaJobs(space)).find({}).sort({ _id: 1 }).toArray(),
      conflicts: await acts.door.coll(space, 'conflicts').find({}).sort({ _id: 1 }).toArray(),
    };
  }
  return out;
}

async function reset() {
  stored.setMoveStepsForTest(null);
  for (const space of [S, T]) {
    for (const part of ['files', 'file_tombstones', 'conflicts', 'links']) await acts.door.coll(space, part).deleteMany({});
    await acts.door.mongo.col(mediaJobs(space)).deleteMany({});
    fs.rmSync(acts.rootOf(space), { recursive: true, force: true });
    fs.mkdirSync(acts.rootOf(space), { recursive: true });
  }
}

describe('a conflict copy that is kept under a name has the record of an upload', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: SUITE, space: S, otherSpaces: [T] });
    stored = await import('../../server/dist/files/stored-bytes.js');
    loader = await import('../../server/dist/config/loader.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    mediaJobs = (space) => spaceCollection(space, 'mediaJobs');
  });
  after(async () => { await acts?.close(); });
  beforeEach(reset);

  describe('what a resolution leaves is what an upload of the same bytes leaves', () => {
    for (const { way, action, opts, space, at } of WAYS) {
      for (const { door, resolve } of DOORS) {
        it(`${way}, ${door}: the record, the analysis and the time are the kept file's`, async () => {
          const { id, content } = await conflict();
          const file = inode(S, COPY);
          const answer = await resolve(id, action, opts);
          assert.ok(answer.done, `the resolution was refused: ${say(answer.res)}`);
          assert.deepEqual(await wrongWith(space, at, content), [], 'what stands at the new name');
          assert.equal(inode(space, at), file, 'the copy was written anew: a kept file is moved, never copied');
          assert.equal(has(S, COPY), false, 'the copy still has its old name');
          assert.equal(await acts.conflicts.record(id), null, 'the conflict is still open');
          assert.ok(fs.statSync(abs(space, at)).mtimeMs > COPY_TIME.getTime() + DAY, 'the file still carries the time the copy arrived, not the time of the choice');

          const up = await upload('uploaded.txt', content);
          assert.ok([201, 202].includes(up.code), `fixture: the upload was refused: ${say(up)}`);
          assert.deepEqual(shapeOf(await rowOf(space, at)), shapeOf(await rowOf(S, 'uploaded.txt')), 'the record differs from an upload\'s');
          const job = await jobOf(S, 'uploaded.txt');
          assert.ok(job, 'fixture: an upload of this kind queues no analysis');
          assert.deepEqual(shapeOf(await jobOf(space, at)), shapeOf(job), 'the queued analysis differs from an upload\'s');
        });
      }
    }

    it('each choice sends the event of a new file, for the path and the space it was placed in, as an upload does', async () => {
      const hooks = await acts.webhooks();
      try {
        const bodies = async () => (await acts.door.mongo.col('_webhook_retry_queue').find({ webhookId: hooks.id }).toArray())
          .map(r => JSON.parse(r.body)).filter(b => b.event === 'file.created');
        const at = (list, space, p) => list.find(b => b.spaceId === space && b.entry?.path === p);
        await upload('uploaded.txt', 'an upload');
        await waitFor(async () => at(await bodies(), S, 'uploaded.txt') !== undefined, 15_000, 50, undefined, { what: 'the event of an upload' });
        for (const w of WAYS) {
          const { id } = await conflict();
          const res = await acts.conflicts.resolve(id, w.action, w.opts);
          assert.equal(res.code, 200, say(res));
        }
        await hooks.control();   // the dispatcher's own hop has ended for everything before it
        const sent = await bodies();
        const upped = at(sent, S, 'uploaded.txt');
        const missing = WAYS.filter(w => at(sent, w.space, w.at) === undefined).map(w => w.way);
        assert.deepEqual(missing, [], 'these choices sent no event of a new file');
        for (const w of WAYS) {
          const mine = at(sent, w.space, w.at);
          assert.deepEqual(Object.keys(mine).sort(), Object.keys(upped).sort(), `${w.way}: the event has other fields than an upload's`);
          assert.deepEqual(Object.keys(mine.entry).sort(), Object.keys(upped.entry).sort(), `${w.way}: the event names other facts of the file`);
          assert.equal(mine.tokenLabel, upped.tokenLabel, `${w.way}: the event does not name who chose`);
        }
      } finally { await hooks.close(); }
    });

    it('a file that is encrypted on the disk is recorded by the hash and size of its content', async () => {
      process.env['YTHRIL_MASTER_KEY'] = 'ab'.repeat(32);
      stored.resetStoredKeyCacheForTests();
      try {
        const { id, content } = await conflict();
        assert.ok(!fs.readFileSync(abs(S, COPY)).includes(content), 'fixture: the copy lies in the clear');
        const res = await acts.conflicts.resolve(id, 'keep-both', { rename: 'sealed.txt' });
        assert.equal(res.code, 200, say(res));
        const row = await rowOf(S, 'sealed.txt');
        assert.deepEqual({ sha256: row?.sha256, sizeBytes: row?.sizeBytes }, { sha256: sha(content), sizeBytes: Buffer.byteLength(content) });
      } finally {
        delete process.env['YTHRIL_MASTER_KEY'];
        stored.resetStoredKeyCacheForTests();
      }
    });
  });

  describe('a copy that is kept where it lies', () => {
    for (const { door, resolve } of DOORS) {
      it(`${door}: the file at the copy's own name has the record and the analysis of an upload`, async () => {
        const { id, content } = await conflict();
        const file = inode(S, COPY);
        const answer = await resolve(id, 'keep-both', {});
        assert.ok(answer.done, `the resolution was refused: ${say(answer.res)}`);
        assert.deepEqual(await wrongWith(S, COPY, content), [], 'what stands at the copy\'s name');
        assert.equal(inode(S, COPY), file, 'the copy was written anew');
        assert.equal(await acts.conflicts.record(id), null, 'the conflict is still open');

        const up = await upload('uploaded.txt', content);
        assert.ok([201, 202].includes(up.code), `fixture: the upload was refused: ${say(up)}`);
        assert.deepEqual(shapeOf(await rowOf(S, COPY)), shapeOf(await rowOf(S, 'uploaded.txt')), 'the record differs from an upload\'s');
        assert.deepEqual(shapeOf(await jobOf(S, COPY)), shapeOf(await jobOf(S, 'uploaded.txt')), 'the queued analysis differs from an upload\'s');
      });
    }

    it('the record is refused: the conflict stays open, nothing changed, and the same choice works later', async () => {
      const { id, content } = await conflict();
      const before = await snapshot();
      const refused = await withValidator(acts.door.mongo.getDb(), `${S}_files`, { sha256: { $ne: sha(content) } }, () => SINGLE.resolve(id, 'keep-both', {}));
      assert.ok(refused.status >= 500, `answered ${say(refused.res)} although the record was refused`);
      assert.deepEqual(await snapshot(), before, 'a resolution that was not done changed something');
      assert.ok((await SINGLE.resolve(id, 'keep-both', {})).done, 'the same choice was refused');
      assert.deepEqual(await wrongWith(S, COPY, content), []);
    });

    it('a copy that is gone closes its conflict and leaves no record', async () => {
      const { id } = await conflict();
      fs.rmSync(abs(S, COPY));
      const answer = await SINGLE.resolve(id, 'keep-both', {});
      assert.ok(answer.done, say(answer.res));
      assert.equal(await rowOf(S, COPY), null, 'a record names a file that is not there');
      assert.equal(await acts.conflicts.record(id), null);
    });
  });

  describe('a conflict that holds several copies', () => {
    const OLDER = ['doc_2026-08-30T00-00-00-000Z_Peer.txt', 'doc_2026-08-29T00-00-00-000Z_Peer.txt'];

    /** {@link conflict} with the copies that came before its newest one. */
    async function withOlder() {
      const { id, content } = await conflict({ content: 'the newest version' });
      const older = OLDER.map((at, i) => ({ path: at, content: `older version ${i}` }));
      for (const o of older) await acts.files.writeFile(S, o.path, o.content);
      await acts.door.coll(S, 'conflicts').updateOne({ _id: id }, { $set: { olderCopies: older.map(o => (
        { path: o.path, detectedAt: COPY_TIME.toISOString(), size: Buffer.byteLength(o.content), sha256: sha(o.content) })) } });
      return { id, content, older };
    }

    for (const { way, action, opts, space, at } of [...WAYS, { way: 'keep-both without a name', action: 'keep-both', opts: {}, space: S, at: COPY }]) {
      it(`${way}: every copy that is kept has the record of an upload`, async () => {
        const { id, content, older } = await withOlder();
        const res = await acts.conflicts.resolve(id, action, opts);
        assert.equal(res.code, 200, say(res));
        assert.equal(res.body?.status, 'resolved', say(res));
        const wrong = [...await wrongWith(space, at, content)];
        for (const o of older) wrong.push(...await wrongWith(space, o.path, o.content));
        assert.deepEqual(wrong, []);
        assert.equal(await acts.conflicts.record(id), null, 'the conflict is still open');
      });
    }

    for (const { way, action, opts, space, at } of [WAYS[0], WAYS[1]]) {
      it(`${way}: a copy whose record is refused stays open by itself, and the same choice finishes it`, async () => {
        const { id, content, older: [first, second] } = await withOlder();
        const res = await withValidator(acts.door.mongo.getDb(), `${space}_files`, { sha256: { $ne: sha(first.content) } }, () => acts.conflicts.resolve(id, action, opts));
        assert.equal(res.body?.status, 'partial', say(res));
        assert.deepEqual(res.body.olderFailed.map(f => f.path), [first.path], say(res));
        assert.deepEqual([...await wrongWith(space, at, content), ...await wrongWith(space, second.path, second.content)], []);
        assert.equal(read(S, first.path), first.content, 'the copy left its place');
        assert.equal((await acts.conflicts.record(id))?.conflictPath, first.path, 'the copy that is not recorded is not the open one');

        const again = await acts.conflicts.resolve(id, action, action === 'save-to-space' ? { targetSpaceId: T } : {});
        assert.equal(again.code, 200, say(again));
        assert.deepEqual(await wrongWith(space, first.path, first.content), []);
        assert.equal(await acts.conflicts.record(id), null);
      });
    }
  });

  describe('the name', () => {
    it('is keyed like an upload\'s: a decomposed spelling is the one record its composed key names', async () => {
      const NFC = 'Café.txt'.normalize('NFC');
      const { id, content } = await conflict();
      const res = await acts.conflicts.resolve(id, 'keep-both', { rename: NFC.normalize('NFD') });
      assert.equal(res.code, 200, say(res));
      const row = await rowOf(S, NFC);
      assert.equal(row?.sha256, sha(content), 'no record under the composed name');
      assert.equal(await acts.door.coll(S, 'files').countDocuments({}), 1, 'the file has more than one record');
    });

    it('that differs from the original only in letter case is a file of its own, or refused where the disk has one name for both', async () => {
      await acts.seed(ORIGINAL);
      const before = await rowOf(S, ORIGINAL);
      const { id, content } = await conflict();
      const other = ORIGINAL.toUpperCase();
      const oneName = caseInsensitiveAt(acts.rootOf(S));
      const res = await acts.conflicts.resolve(id, 'keep-both', { rename: other });
      assert.equal(res.code, oneName ? 409 : 200, say(res));
      if (!oneName) assert.deepEqual(await wrongWith(S, other, content), []);
      assert.deepEqual(await rowOf(S, ORIGINAL), before, 'the record of the original changed');
      assert.equal(read(S, ORIGINAL), `local ${ORIGINAL}`, 'the original changed');
    });

    it('that two conflicts of one request ask for goes to the first: the second is refused, and its copy and conflict stay', async () => {
      const second = 'doc_2026-09-02T00-00-00-000Z_Peer.txt';
      const a = await conflict({ content: 'the first version' });
      const b = await conflict({ content: 'the second version', conflict: second });
      const res = await acts.conflicts.bulk([a.id, b.id], 'keep-both', { rename: 'one.txt' });
      assert.equal(res.body?.resolved, 1, say(res));
      assert.deepEqual(res.body.failed.map(f => [f.id, f.status, f.code]), [[b.id, 409, 'destination_exists']], say(res));
      assert.deepEqual(await wrongWith(S, 'one.txt', a.content), []);
      assert.equal(read(S, second), b.content, 'the refused copy left its place');
      assert.ok(await acts.conflicts.record(b.id), 'the refused conflict was closed');
    });
  });

  describe('a step that fails leaves a state the same choice finishes', () => {
    for (const { door, resolve } of DOORS) {
      it(`${door}: the record is refused — nothing moved, the conflict is open, and the same choice works once records are taken again`, async () => {
        for (const { way, action, opts, space, at } of WAYS) {
          await reset();
          const { id, content } = await conflict();
          const before = await snapshot();
          const refused = await withValidator(acts.door.mongo.getDb(), `${space}_files`, { sha256: { $ne: sha(content) } }, () => resolve(id, action, opts));
          assert.equal(refused.done, false, `${way}: answered as done although the record was refused: ${say(refused.res)}`);
          // The one tool answers what the database refused as every tool does: `400` in our words.
          assert.ok(refused.status >= (door === 'the tool' ? 400 : 500), `${way}: a fault of this server was answered ${say(refused.res)}`);
          assert.deepEqual(await snapshot(), before, `${way}: a resolution that was not done changed something`);

          const again = await resolve(id, action, opts);
          assert.ok(again.done, `${way}: the same choice was refused: ${say(again.res)}`);
          assert.deepEqual(await wrongWith(space, at, content), [], way);
          assert.equal(await acts.conflicts.record(id), null, `${way}: the conflict is still open`);
        }
      });
    }

    /** The two moments a space can close for an act: before the choice arrives, and when the copy is about to get its new name. */
    const CLOSES = [
      { when: 'before the choice', during: async (space, act) => { await seedActEntry(loader, { kind: 'wipe', localId: space, state: 'registered' }); return act(); } },
      { when: 'during the placing', during: (space, act) => {
        stored.setMoveStepsForTest({ beforeLink: () => seedActEntry(loader, { kind: 'wipe', localId: space, state: 'registered' }).then(() => {}) });
        return act();
      } },
    ];
    for (const { door, resolve } of DOORS) {
      it(`${door}: the target space closes for an act: refused with the act's code, nothing moved, and the same choice works later`, async () => {
        const wrong = [];
        for (const { when, during } of CLOSES) {
          for (const { way, action, opts, space, at } of WAYS) {
            const said = `${way}, closed ${when}`;
            await reset();
            const { id, content } = await conflict();
            const before = await snapshot();
            let refused;
            try {
              refused = await during(space, () => resolve(id, action, opts));
              assert.equal(loader.getConfig().pendingSpaceActs?.length, 1, `fixture: the space never closed (${said})`);
            } finally { clearActEntries(loader); stored.setMoveStepsForTest(null); }
            const code = refused.res.body?.failed?.[0]?.code ?? refused.res.body?.code;
            if (refused.done || refused.status !== 409 || code !== 'space_being_wiped') wrong.push(`${said}: answered ${say(refused.res)}`);
            assert.deepEqual(await snapshot(), before, `${said}: a resolution that was not done changed something`);

            const again = await resolve(id, action, opts);
            assert.ok(again.done, `${said}: the same choice was refused: ${say(again.res)}`);
            assert.deepEqual(await wrongWith(space, at, content), [], said);
          }
        }
        assert.deepEqual(wrong, []);
      });
    }

    it('where the disk gives a file no second name, a refused record moves the copy back: nothing changed, and the same choice works later', async () => {
      const { id, content } = await conflict();
      const before = await snapshot();
      stored.setMoveStepsForTest({ link: async () => { throw Object.assign(new Error('EPERM: operation not permitted, link'), { code: 'EPERM' }); } });
      const refused = await withValidator(acts.door.mongo.getDb(), `${S}_files`, { sha256: { $ne: sha(content) } }, () => acts.conflicts.resolve(id, 'keep-both', { rename: 'back.txt' }));
      assert.ok(refused.code >= 500, `answered ${say(refused)} although the record was refused`);
      assert.deepEqual(await snapshot(), before, 'a resolution that was not done changed something');

      const again = await acts.conflicts.resolve(id, 'keep-both', { rename: 'back.txt' });
      assert.equal(again.code, 200, say(again));
      assert.deepEqual(await wrongWith(S, 'back.txt', content), []);
    });

    it('the store does not answer: no name is taken off, the conflict is open, and the same choice finishes it', async () => {
      const { id, content } = await conflict();
      const proto = Object.getPrototypeOf(acts.door.mongo.col('x'));
      const restoreBound = await setWriteBoundForTest({ writeTimeoutMs: 1_000, holdDeadlineMs: 3_000 });
      const fault = await injectStoreFault(proto, STORE_WRITE_METHODS, `${S}_files`);
      let res;
      try { res = await acts.conflicts.resolve(id, 'keep-both', { rename: 'later.txt' }); } finally { fault.restore(); restoreBound(); }
      assert.ok(fault.fired() > 0, 'the resolution wrote no record');
      assert.equal(res.code, 503, `answered ${say(res)} while the store did not answer`);
      assert.equal(read(S, COPY), content, 'the copy lost its name although nothing says the file is recorded');
      assert.equal(read(S, 'later.txt'), content, 'the new name was taken off although the store could not say whether a record names it');
      assert.ok(await acts.conflicts.record(id), 'the conflict was closed');

      const again = await acts.conflicts.resolve(id, 'keep-both', { rename: 'later.txt' });
      assert.equal(again.code, 200, say(again));
      assert.deepEqual(await wrongWith(S, 'later.txt', content), []);
      assert.equal(has(S, COPY), false, 'the copy still has its old name');
      assert.equal(await acts.conflicts.record(id), null);
    });

    it('the old name cannot be removed: the file stays recorded under the new one, the conflict is open, and the same choice finishes it', async () => {
      const { id, content } = await conflict();
      let refusals = 0;
      stored.setMoveStepsForTest({ unlink: async (p) => {
        if (path.basename(p) !== COPY) return fsp.unlink(p);
        refusals++;
        throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${p}'`), { code: 'EBUSY' });
      } });
      const res = await acts.conflicts.resolve(id, 'keep-both', { rename: 'both.txt' });
      stored.setMoveStepsForTest(null);
      assert.ok(refusals > 0, 'fixture: no name was ever removed');
      assert.ok(res.code >= 500, `answered ${say(res)} while the copy could not leave its old name`);
      assert.deepEqual(await wrongWith(S, 'both.txt', content), [], 'the recorded file lost its name again');
      assert.equal(read(S, COPY), content);
      assert.ok(await acts.conflicts.record(id), 'the conflict was closed');

      const again = await acts.conflicts.resolve(id, 'keep-both', { rename: 'both.txt' });
      assert.equal(again.code, 200, `the same choice was refused against its own first half: ${say(again)}`);
      assert.deepEqual(await wrongWith(S, 'both.txt', content), []);
      assert.equal(has(S, COPY), false, 'the copy still has its old name');
      assert.equal(await acts.conflicts.record(id), null);
    });
  });

  describe('a stop between two steps is finished by the same choice', () => {
    for (const { way, action, opts, space, at } of WAYS) {
      /** The new name exists beside the old one, as a stop right after it leaves the two. */
      const linked = () => { fs.mkdirSync(path.dirname(abs(space, at)), { recursive: true }); fs.linkSync(abs(S, COPY), abs(space, at)); };

      it(`${way}: after the new name, before the record`, async () => {
        const { id, content } = await conflict();
        linked();
        const res = await acts.conflicts.resolve(id, action, opts);
        assert.equal(res.code, 200, say(res));
        assert.deepEqual(await wrongWith(space, at, content), []);
        assert.equal(has(S, COPY), false, 'the copy still has its old name');
        assert.equal(await acts.conflicts.record(id), null);
      });

      it(`${way}: after the record, before the old name went`, async () => {
        const { id, content } = await conflict();
        linked();
        await acts.door.coll(space, 'files').insertOne({ _id: at, spaceId: space, path: at, sizeBytes: Buffer.byteLength(content), sha256: sha(content),
          tags: [], author: { instanceId: SELF, instanceLabel: 'here' }, seq: 1, createdAt: COPY_TIME.toISOString(), updatedAt: COPY_TIME.toISOString() });
        const res = await acts.conflicts.resolve(id, action, opts);
        assert.equal(res.code, 200, `refused against its own first half: ${say(res)}`);
        assert.deepEqual(await wrongWith(space, at, content), []);
        assert.equal(has(S, COPY), false, 'the copy still has its old name');
        assert.equal(await acts.conflicts.record(id), null);
      });
    }

    it('after the old name went: the conflict closes, and the file and its record stay as they are', async () => {
      const up = await upload('done.txt', 'placed before the stop');
      assert.ok([201, 202].includes(up.code), say(up));
      const { id } = await conflict();
      fs.rmSync(abs(S, COPY));
      const row = await rowOf(S, 'done.txt');
      const res = await acts.conflicts.resolve(id, 'keep-both', { rename: 'done.txt' });
      assert.equal(res.code, 200, say(res));
      assert.equal(res.body?.resolved, 'nothing-to-place');
      assert.deepEqual(await rowOf(S, 'done.txt'), row, 'the record was written again');
      assert.equal(read(S, 'done.txt'), 'placed before the stop');
      assert.equal(await acts.conflicts.record(id), null);
    });
  });

  describe('an upload to the same path at the same moment', () => {
    let park, store;
    before(async () => { store = await import('../../server/dist/files/store-file.js'); });
    beforeEach(() => { park = parkWrites(Object.getPrototypeOf(acts.door.mongo.col('x'))); });
    afterEach(() => { park.restore(); store.setStoreFileStepsForTest(null); });

    /** The upload has the name, the copy and the conflict are as they were, and the choice said that the name is taken. */
    async function uploadKeptTheName(res, up, { id, content, uploaded }) {
      assert.deepEqual({ code: res.code, refused: res.body?.code }, { code: 409, refused: 'destination_exists' }, say(res));
      assert.ok([201, 202].includes(up.code), say(up));
      assert.deepEqual(await wrongWith(S, 'meet.txt', uploaded), []);
      assert.equal(read(S, COPY), content, 'the copy did not stay as it was');
      assert.ok(await acts.conflicts.record(id), 'the conflict was closed');
    }

    it('comes after the record of the kept file: it waits for the placing, then replaces the file, and the record names its bytes', async () => {
      const { id, content } = await conflict();
      let arrived, go;
      const reached = new Promise(r => { arrived = r; });
      const gate = new Promise(r => { go = r; });
      stored.setMoveStepsForTest({ unlink: async (p) => { arrived(); await gate; await fsp.unlink(p); } });
      const resolving = acts.conflicts.resolve(id, 'keep-both', { rename: 'meet.txt' });
      try {
        assert.ok((await settleWithin(reached, 10_000)).settled, 'fixture: the resolution never came to the old name');
        const uploading = upload('meet.txt', 'uploaded meanwhile');
        assert.equal((await settleWithin(uploading, 300)).settled, false, 'the upload ended while the kept file was being placed');
        assert.equal(read(S, 'meet.txt'), content, 'the upload replaced the file while it was being placed');
        go();
        const [res, up] = await Promise.all([resolving, uploading]);
        assert.equal(res.code, 200, say(res));
        assert.ok([201, 202].includes(up.code), say(up));
        assert.deepEqual(await wrongWith(S, 'meet.txt', 'uploaded meanwhile'), []);
      } finally { go(); await resolving; }
    });

    it('writes its record first, while the copy is being placed: the name is taken off the copy again', async () => {
      const { id, content } = await conflict();
      const gate = park.arm(`${S}_files`);
      const resolving = acts.conflicts.resolve(id, 'keep-both', { rename: 'meet.txt' });
      try {
        assert.ok((await settleWithin(gate.reached, 10_000)).settled, 'the resolution never wrote a record');
        assert.equal(read(S, 'meet.txt'), content, 'the record is written before the file has its name');
        assert.equal(read(S, COPY), content, 'the copy lost its old name before its record was written');
        const uploading = upload('meet.txt', 'uploaded meanwhile');
        await waitFor(async () => await rowOf(S, 'meet.txt') !== null, 10_000, 20, undefined, { what: 'the record of the upload' });
        assert.equal((await settleWithin(uploading, 300)).settled, false, 'the upload ended while the kept file was being placed');
        gate.release();
        await uploadKeptTheName(await resolving, await uploading, { id, content, uploaded: 'uploaded meanwhile' });
      } finally { gate.release(); await resolving; }
    });

    it('writes its record after the name was found free and before the copy\'s record is read: the record stays the upload\'s', async () => {
      const { id, content } = await conflict();
      let uploading;
      store.setStoreFileStepsForTest({ beforeRow: async ({ sha256 }) => {
        if (sha256 !== sha(content)) return;
        uploading = upload('meet.txt', 'uploaded meanwhile');
        await waitFor(async () => await rowOf(S, 'meet.txt') !== null, 10_000, 20, undefined, { what: 'the record of the upload' });
      } });
      const res = await acts.conflicts.resolve(id, 'keep-both', { rename: 'meet.txt' });
      assert.ok(uploading, 'fixture: the resolution never came to its record');
      await uploadKeptTheName(res, await uploading, { id, content, uploaded: 'uploaded meanwhile' });
    });

    it('writes its record over that of a deleted file, while the copy\'s is written: the record stays the upload\'s', async () => {
      const { id, content } = await conflict();
      const { retireFileMeta } = await import('../../server/dist/files/file-meta.js');
      let gate, resolving;
      loader.getConfig().softDeleteFileMeta = true;
      try {
        const deleted = await upload('meet.txt', 'a file that was deleted');
        assert.ok([201, 202].includes(deleted.code), say(deleted));
        fs.rmSync(abs(S, 'meet.txt'));
        await retireFileMeta(S, 'meet.txt');
        const isLive = async () => (await rowOf(S, 'meet.txt'))?.deletedAt === undefined;
        assert.equal(await isLive(), false, 'fixture: the record of the deleted file was not kept');
        gate = park.arm(`${S}_files`);
        resolving = acts.conflicts.resolve(id, 'keep-both', { rename: 'meet.txt' });
        assert.ok((await settleWithin(gate.reached, 10_000)).settled, 'the resolution never wrote a record');
        const uploading = upload('meet.txt', 'uploaded meanwhile');
        await waitFor(isLive, 10_000, 20, undefined, { what: 'the record of the upload' });
        gate.release();
        await uploadKeptTheName(await resolving, await uploading, { id, content, uploaded: 'uploaded meanwhile' });
      } finally { gate?.release(); await resolving; loader.getConfig().softDeleteFileMeta = false; }
    });

    it('control: has its record and not yet its bytes: the resolution is refused before anything is placed', async () => {
      const { id, content } = await conflict();
      let arrived, go;
      const reached = new Promise(r => { arrived = r; });
      const gate = new Promise(r => { go = r; });
      store.setStoreFileStepsForTest({ afterRow: async () => { arrived(); await gate; } });
      const uploading = upload('meet.txt', 'uploaded first');
      let res;
      try {
        assert.ok((await settleWithin(reached, 10_000)).settled, 'fixture: the upload never wrote its record');
        res = await acts.conflicts.resolve(id, 'keep-both', { rename: 'meet.txt' });
        assert.equal(has(S, 'meet.txt'), false, 'the copy was placed under the name of the upload');
      } finally { go(); }
      await uploadKeptTheName(res, await uploading, { id, content, uploaded: 'uploaded first' });
    });
  });

  describe('acts that meet at one name, from random starting points and with a random fault', () => {
    const RUNS = 40;
    const NAME = 'meeting.txt';
    const SECOND = 'doc_2026-09-02T00-00-00-000Z_Peer.txt';
    const failing = (code) => async () => { throw Object.assign(new Error(`${code}: injected`), { code }); };

    /** A generator from a number, so a run that fails is repeated by it (mulberry32). */
    function numbers(seed) {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), a | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }

    /** One run: two resolutions and an upload that all want `NAME`, begun after a random number of reads of the disk, under one random fault. */
    async function run(seed) {
      await reset();
      const next = numbers(seed);
      const first = await conflict({ content: `first ${seed}` });
      const second = await conflict({ content: `second ${seed}`, conflict: SECOND });
      const later = async (act) => { for (let n = Math.floor(next() * 12); n > 0; n--) await fsp.lstat(acts.rootOf(S)); return act(); };
      const fault = ['none', 'none', 'record refused', 'old name stays', 'no hard links'][Math.floor(next() * 5)];
      const withUpload = next() < 0.6;
      if (fault === 'old name stays') stored.setMoveStepsForTest({ unlink: (p) => ([COPY, SECOND].includes(path.basename(p)) ? failing('EBUSY')() : fsp.unlink(p)) });
      if (fault === 'no hard links') stored.setMoveStepsForTest({ link: failing('EPERM') });
      const meet = () => Promise.all([
        later(() => acts.conflicts.resolve(first.id, 'keep-both', { rename: NAME })),
        later(() => acts.conflicts.resolve(second.id, 'keep-both', { rename: NAME })),
        withUpload ? later(() => upload(NAME, `uploaded ${seed}`)) : null,
      ]);
      const [a, b, up] = fault === 'record refused'
        ? await withValidator(acts.door.mongo.getDb(), `${S}_files`, { sha256: { $ne: sha(first.content) } }, meet) : await meet();
      stored.setMoveStepsForTest(null);
      const uploaded = up !== null && [201, 202].includes(up.code);

      const wrong = [];
      const check = async (when) => {
        const names = fs.readdirSync(acts.rootOf(S));
        assert.ok(names.length > 0, `${when}: the space lists no file, not even the one in conflict`);
        for (const p of names) {
          if ([ORIGINAL, COPY, SECOND].includes(p)) continue;
          const row = await rowOf(S, p);
          if (row?.sha256 !== sha(read(S, p))) wrong.push(`${when}: the record of ${p} names ${row?.sha256 ?? 'nothing'}, the file is "${read(S, p)}"`);
        }
        for (const row of await acts.door.coll(S, 'files').find({}).toArray()) if (!has(S, row._id)) wrong.push(`${when}: a record names ${row._id}, and no file stands there`);
        for (const [{ id, content }, copy] of [[first, COPY], [second, SECOND]]) {
          const open = await acts.conflicts.record(id) !== null;
          const held = fs.readdirSync(acts.rootOf(S)).some(p => read(S, p) === content);
          if (open && !(has(S, copy) && read(S, copy) === content)) wrong.push(`${when}: the conflict of "${content}" is open and its copy is not at its name`);
          // An upload that came after the placing replaces the kept file, as it replaces any file: the one way a kept version may be gone.
          if (!open && !held && !uploaded) wrong.push(`${when}: "${content}" was kept and lies nowhere`);
        }
      };
      await check('after the meeting');
      for (const [i, { id }] of [first, second].entries()) {
        if (await acts.conflicts.record(id) === null) continue;
        let res = await acts.conflicts.resolve(id, 'keep-both', { rename: NAME });
        if (res.code === 409) res = await acts.conflicts.resolve(id, 'keep-both', { rename: `other-${i}.txt` });
        if (res.code !== 200) wrong.push(`the conflict of copy ${i} cannot be closed once the fault is gone: ${say(res)}`);
      }
      await check('after the open conflicts were closed');
      return { wrong: wrong.map(w => `run ${seed} (${fault}${withUpload ? ', upload' : ''}): ${w}`), fault, placed: [a, b].filter(r => r.code === 200).length, refused: [a, b].filter(r => r.code === 409).length };
    }

    it('no kept version is lost, every record names its file, and every conflict can be closed', async () => {
      const runs = [];
      for (let seed = 1; seed <= RUNS; seed++) runs.push(await run(seed));
      // What the runs were about, before what they found: a mix that refuses everything, or in which nothing meets, proves nothing.
      // The first share is what the draws alone give: with no upload and no fault that refuses, one copy gets the name, whoever comes first.
      assert.ok(runs.filter(r => r.placed === 1).length >= RUNS * 0.2, `fixture: only ${runs.filter(r => r.placed === 1).length} of ${RUNS} runs kept a copy under the name`);
      assert.ok(runs.filter(r => r.refused > 0).length >= RUNS * 0.25, `fixture: only ${runs.filter(r => r.refused > 0).length} of ${RUNS} runs had two acts want the name`);
      assert.equal(new Set(runs.map(r => r.fault)).size, 4, 'fixture: a fault never came up');
      assert.deepEqual(runs.flatMap(r => r.wrong), []);
    });
  });
});
