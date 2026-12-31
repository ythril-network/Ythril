/**
 * The incoming version that a person chose (`keep-incoming`) is recorded in the same step as it takes the file's place.
 *
 * ## The rule
 *
 * `keep-incoming` puts the member's version where the file of this instance stood. The bytes are the member's, so the record takes them as
 * it takes every version that a member sends: the hash and size of what stands there now, nothing that the earlier bytes made (excerpt,
 * state and parts of their analysis), a queued analysis of the new ones, and no new version of the record, so the member's own next change
 * of the details still counts. What a person wrote stays. A file without a record gets one that names the member. Held on both routes and
 * both MCP tools.
 *
 * ## What a failure leaves
 *
 *  - The record cannot be written: nothing moved, the conflict is open, and the same choice works later.
 *  - The file cannot be put in place: the record names the bytes that stand there, the conflict is open, and either choice works later.
 *  - A stop between the record and the placing: the same choice finishes it, with the analysis; every other choice leaves a record of the
 *    file that stays.
 *  - Where the file had been deleted here, both of these leave no record: none names a file that is not there.
 *  - A copy whose content is damaged holds up no choice that only deletes it. One that could not be read this time does, since the record may name it.
 *  - A stop between the placing and the closing: the same choice closes the conflict, and no older copy takes the place of the chosen one.
 *  - An upload of the file at the same moment: the record names the bytes that stand there, and the chosen version is either in place, or
 *    replaced by an upload that came after it, or still the copy of an open conflict. That last end is answered `409 write_race_lost`.
 *
 * What a copy leaves that is kept beside the file is `a-kept-conflict-copy-has-a-record-db`'s.
 *
 * Run: node --test testing/standalone/the-incoming-version-a-person-chose-is-recorded-db.test.js
 * (requires the harness Mongo and a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openFileActDoors, RESOLUTION_DOORS } from './_file-act-doors.mjs';
import { parkWrites, settleWithin, withValidator } from './_write-faults.mjs';
import { clearActEntries, deferred, seedActEntry } from './_space-act-harness.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'chosenincoming';
/** The space a copy is saved to. */
const T = 'chosenincoming-target';
/** The member the conflict names (`conflicts.seed`). */
const MEMBER = 'a-peer';
const FILE = 'doc.txt';
const COPY = 'doc_2026-09-01T00-00-00-000Z_Peer.txt';
const OLDER_COPY = 'doc_2026-08-30T00-00-00-000Z_Peer.txt';
const OURS = 'the version of this instance';
const THEIRS = 'the version of the member, which is longer';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

let acts, stored, mediaJobs, loader;
const abs = (p) => path.join(acts.rootOf(S), p);
const read = (p) => fs.readFileSync(abs(p), 'utf8');
const has = (p) => acts.onDiskIn(S, p);
const rowOf = (id = FILE) => acts.door.coll(S, 'files').findOne({ _id: id });
const jobOf = (id = FILE) => acts.door.mongo.col(mediaJobs(S)).findOne({ _id: id });
const conflictOf = (id) => acts.conflicts.record(id);
const say = (res) => `${res.code} ${JSON.stringify(res.body)}`;
/** The code of the refusal, wherever the door puts it. */
const codeOf = ({ res }) => res.body?.failed?.[0]?.code ?? res.body?.code;
const keepIncoming = (id) => acts.conflicts.resolve(id, 'keep-incoming');
const upload = (content, file = FILE) => acts.post('upload', { query: { path: file }, body: Buffer.from(content), headers: { 'content-type': 'application/octet-stream' } });

/** What the analysis of our version left on the record, and what a person wrote there. */
const ANALYSED = { embeddingStatus: 'complete', excerpt: 'what our version says', chunkCount: 2, mediaJobError: 'a remark about our version' };
const WRITTEN = { description: 'what a person wrote', tags: ['kept'] };

/** Our file, uploaded here and analysed, and an open conflict whose copy holds the member's version. */
let seq = 0;
async function conflict({ ours = OURS, theirs = THEIRS, file = FILE } = {}) {
  const up = await upload(ours, file);
  assert.ok([201, 202].includes(up.code), `fixture: the upload was refused: ${say(up)}`);
  await acts.door.coll(S, 'files').updateOne({ _id: file }, { $set: { ...ANALYSED, ...WRITTEN } });
  await acts.door.mongo.col(mediaJobs(S)).updateOne({ _id: file }, { $set: { status: 'complete' } });
  return acts.conflicts.seed({ id: `chosen-${++seq}`, original: file, originalContent: ours, conflict: COPY, conflictContent: theirs });
}

/** Add an older copy to the conflict, as two arrivals of the member leave it. Answers what it holds. */
async function withAnOlderCopy(id) {
  const older = 'an older version of the member';
  await acts.files.writeFile(S, OLDER_COPY, older);
  await acts.door.coll(S, 'conflicts').updateOne({ _id: id }, { $set: { size: Buffer.byteLength(THEIRS), sha256: sha(THEIRS),
    olderCopies: [{ path: OLDER_COPY, detectedAt: '2026-08-30T00:00:00.000Z', size: Buffer.byteLength(older), sha256: sha(older) }] } });
  return older;
}

/** What is wrong with the record of the file that holds `content`, as a list, so one run shows everything. */
async function wrongWith(content) {
  const wrong = [];
  if (!has(FILE)) return ['no file stands there'];
  if (read(FILE) !== content) wrong.push(`the file holds "${read(FILE)}"`);
  const row = await rowOf();
  if (!row) return [...wrong, 'the file has no record'];
  if (row.sha256 !== sha(content)) wrong.push(`the record names the hash ${row.sha256}`);
  if (row.sizeBytes !== Buffer.byteLength(content)) wrong.push(`the record names ${row.sizeBytes} bytes`);
  return wrong;
}

/** What still speaks of our version on a record that names the member's, and what is owed for the new bytes. */
async function leftOfOurs() {
  const [row, job] = [await rowOf(), await jobOf()];
  return [
    ...Object.keys(ANALYSED).filter(k => row?.[k] === ANALYSED[k]).map(k => `${k} is the one of the earlier bytes`),
    ...(job?.sha256 === sha(THEIRS) && job.status !== 'complete' ? [] : [`the analysis of the new bytes is not queued: ${JSON.stringify(job && { sha256: job.sha256, status: job.status })}`]),
  ];
}

/** Our file and its record are gone, as a deletion leaves them. */
async function deleteOurs() {
  fs.rmSync(abs(FILE));
  await acts.door.coll(S, 'files').deleteMany({ _id: FILE });
}

/** The record of the file, unless it is that of a deleted one. */
const liveRow = async () => { const row = await rowOf(); return row?.deletedAt === undefined ? row : null; };

async function reset() {
  stored.setMoveStepsForTest(null);
  for (const space of [S, T]) {
    for (const part of ['files', 'file_tombstones', 'conflicts', 'links']) await acts.door.coll(space, part).deleteMany({});
    await acts.door.mongo.col(mediaJobs(space)).deleteMany({});
    fs.rmSync(acts.rootOf(space), { recursive: true, force: true });
    fs.mkdirSync(acts.rootOf(space), { recursive: true });
  }
}

/** `fn` while no file can be renamed onto `FILE`; answers how often that was tried. */
async function whileNothingIsPlaced(fn) {
  const real = fsp.rename;
  let refused = 0;
  fsp.rename = (from, to) => {
    if (path.resolve(String(to)) !== path.resolve(abs(FILE))) return real(from, to);
    refused++;
    return Promise.reject(Object.assign(new Error(`EBUSY: resource busy or locked, rename '${from}'`), { code: 'EBUSY' }));
  };
  try { return { answer: await fn(), refused }; } finally { fsp.rename = real; }
}

/** `fn` while the file at `rel` cannot be opened; answers how often that was tried. */
async function whileNotOpened(rel, fn) {
  const real = fsp.open;
  let refused = 0;
  fsp.open = (at, ...how) => {
    if (path.resolve(String(at)) !== path.resolve(abs(rel))) return real(at, ...how);
    refused++;
    return Promise.reject(Object.assign(new Error(`EMFILE: too many open files, open '${at}'`), { code: 'EMFILE', errno: -24, syscall: 'open', path: String(at) }));
  };
  try { return { answer: await fn(), refused }; } finally { fsp.open = real; }
}

describe('the incoming version a person chose is recorded as it takes the file\'s place', { skip }, () => {
  before(async () => {
    acts = await openFileActDoors({ suite: S, space: S, otherSpaces: [T] });
    stored = await import('../../server/dist/files/stored-bytes.js');
    loader = await import('../../server/dist/config/loader.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    mediaJobs = (space) => spaceCollection(space, 'mediaJobs');
  });
  after(async () => { await acts?.close(); });
  beforeEach(reset);

  for (const { door, resolve } of RESOLUTION_DOORS) {
    it(`${door}: the record names the new bytes, its version and what a person wrote stay, and the analysis is that of an arrival`, async () => {
      const id = await conflict();
      const before = await rowOf();
      const answer = await resolve(acts, id, 'keep-incoming', {});
      assert.ok(answer.done, `the resolution was refused: ${say(answer.res)}`);
      assert.deepEqual([...await wrongWith(THEIRS), ...await leftOfOurs()], []);
      const row = await rowOf();
      assert.deepEqual({ seq: row.seq, author: row.author, description: row.description, tags: row.tags },
        { seq: before.seq, author: before.author, ...WRITTEN }, 'the record was written as a new version of this instance');
      assert.ok(row.pos > before.pos, 'the record took no new position, so no reader hears that the file changed');
      assert.equal((await jobOf()).arrival, true, 'the analysis does not know that the bytes came from a member');
      assert.equal(has(COPY), false, 'the copy still lies beside the file');
      assert.equal(await conflictOf(id), null, 'the conflict is still open');
    });
  }

  it('a file without a record gets one that names the member as its author and deliverer', async () => {
    const id = await conflict();
    await acts.door.coll(S, 'files').deleteMany({});
    const res = await keepIncoming(id);
    assert.equal(res.code, 200, say(res));
    assert.deepEqual(await wrongWith(THEIRS), []);
    const row = await rowOf();
    assert.deepEqual([row.author?.instanceId, row.deliveredBy, row.seq], [MEMBER, MEMBER, 0]);
  });

  it('the newest copy is gone: the older one that takes the file\'s place is the one that is recorded', async () => {
    const id = await conflict();
    const older = await withAnOlderCopy(id);
    fs.rmSync(abs(COPY));
    const res = await keepIncoming(id);
    assert.equal(res.code, 200, say(res));
    assert.deepEqual(await wrongWith(older), []);
    assert.equal(await conflictOf(id), null);
  });

  it('both versions are the same bytes: the record and its analysis stay as they are', async () => {
    const id = await conflict({ theirs: OURS });
    const before = await rowOf();
    const res = await keepIncoming(id);
    assert.equal(res.code, 200, say(res));
    assert.deepEqual(await rowOf(), before);
    assert.equal(has(COPY), false);
  });

  describe('a step that fails', () => {
    for (const { door, resolve } of RESOLUTION_DOORS) {
      it(`${door}: the record is refused: nothing moved, the conflict is open, and the same choice works later`, async () => {
        const id = await conflict();
        const before = await rowOf();
        const refused = await withValidator(acts.door.mongo.getDb(), `${S}_files`, { sha256: { $ne: sha(THEIRS) } }, () => resolve(acts, id, 'keep-incoming', {}));
        assert.equal(refused.done, false, `answered as done although the record was refused: ${say(refused.res)}`);
        // The one tool answers what the database refused as every tool does: `400` in our words.
        assert.ok(refused.status >= (door === 'the tool' ? 400 : 500), `a fault of this server was answered ${say(refused.res)}`);
        assert.deepEqual([read(FILE), read(COPY)], [OURS, THEIRS], 'a file moved');
        assert.deepEqual(await rowOf(), before, 'the record changed');
        assert.ok(await conflictOf(id), 'the conflict was closed');
        const again = await resolve(acts, id, 'keep-incoming', {});
        assert.ok(again.done, say(again.res));
        assert.deepEqual([...await wrongWith(THEIRS), ...await leftOfOurs()], []);
      });
    }

    for (const { door, resolve } of RESOLUTION_DOORS) {
      it(`${door}: the space closes for an act: refused with the act's code, nothing moved, and the same choice works later`, async () => {
        const id = await conflict();
        const before = await rowOf();
        await seedActEntry(loader, { kind: 'wipe', localId: S, state: 'registered' });
        let refused;
        try { refused = await resolve(acts, id, 'keep-incoming', {}); } finally { clearActEntries(loader); }
        assert.deepEqual({ done: refused.done, status: refused.status, code: codeOf(refused) }, { done: false, status: 409, code: 'space_being_wiped' }, say(refused.res));
        assert.deepEqual([read(FILE), read(COPY)], [OURS, THEIRS], 'a file moved');
        assert.deepEqual(await rowOf(), before, 'the record changed');
        const again = await resolve(acts, id, 'keep-incoming', {});
        assert.ok(again.done, say(again.res));
      });
    }

    for (const next of ['keep-incoming', 'keep-local']) {
      it(`the file cannot be put in place: the record names what stands there, the conflict is open, and ${next} works later`, async () => {
        const id = await conflict();
        const { answer, refused } = await whileNothingIsPlaced(() => keepIncoming(id));
        assert.ok(refused > 0, 'fixture: no file was put in place');
        assert.ok(answer.code >= 500, `answered ${say(answer)} although the file could not be put in place`);
        assert.deepEqual(await wrongWith(OURS), [], 'the record names a version that is not there');
        assert.equal(read(COPY), THEIRS);
        assert.ok(await conflictOf(id), 'the conflict was closed');
        const again = await acts.conflicts.resolve(id, next);
        assert.equal(again.code, 200, say(again));
        assert.deepEqual(await wrongWith(next === 'keep-local' ? OURS : THEIRS), []);
        assert.equal(await conflictOf(id), null);
      });
    }

    it('the file was deleted here and the version cannot be put in place: no record is left, and the same choice works later', async () => {
      const id = await conflict();
      await deleteOurs();
      const { answer, refused } = await whileNothingIsPlaced(() => keepIncoming(id));
      assert.ok(refused > 0, 'fixture: no file was put in place');
      assert.ok(answer.code >= 500, `answered ${say(answer)} although the file could not be put in place`);
      assert.equal(await liveRow(), null, 'a record names a file that is not there');
      assert.equal(read(COPY), THEIRS);
      const again = await keepIncoming(id);
      assert.equal(again.code, 200, say(again));
      assert.deepEqual(await wrongWith(THEIRS), []);
    });
  });

  describe('a stop after the record, before the file is in place', () => {
    /** The state such a stop leaves: the record is the new bytes', the file is not. */
    async function stopped(file = FILE) {
      const id = await conflict({ file });
      const { recordArrivedFile } = await import('../../server/dist/files/file-meta.js');
      await recordArrivedFile(S, file, Buffer.byteLength(THEIRS), sha(THEIRS), { instanceId: MEMBER, instanceLabel: 'A peer' });
      return id;
    }

    it('keep-incoming finishes it, and the new bytes are analysed', async () => {
      const id = await stopped();
      const res = await keepIncoming(id);
      assert.equal(res.code, 200, say(res));
      assert.deepEqual([...await wrongWith(THEIRS), ...await leftOfOurs()], []);
      assert.equal(await conflictOf(id), null);
    });

    for (const [action, opts, stays] of [['keep-local', {}, false], ['keep-both', {}, true], ['save-to-space', { targetSpaceId: T }, false]]) {
      it(`${action} leaves a record of the file that stays`, async () => {
        const id = await stopped();
        const res = await acts.conflicts.resolve(id, action, opts);
        assert.equal(res.code, 200, say(res));
        assert.deepEqual(await wrongWith(OURS), []);
        assert.equal(has(COPY), stays);
        assert.equal(await conflictOf(id), null);
      });
    }

    for (const kept of [false, true]) {
      it(`keep-local, where the file had been deleted here: no record is left (records of deleted files are ${kept ? '' : 'not '}kept)`, async () => {
        const id = await stopped();
        fs.rmSync(abs(FILE));
        loader.getConfig().softDeleteFileMeta = kept;
        try {
          const res = await acts.conflicts.resolve(id, 'keep-local');
          assert.equal(res.code, 200, say(res));
        } finally { loader.getConfig().softDeleteFileMeta = false; }
        assert.equal(await liveRow(), null, 'a record names a file that is not there');
        assert.equal(has(COPY), false);
        assert.equal(await conflictOf(id), null);
      });
    }

    it('keep-local, where our file lies under the decomposed spelling of its name: the record is that of our file again, with what a person wrote', async () => {
      const [NAME, HELD] = ['caf\u00e9.txt', 'cafe\u0301.txt'];
      const id = await stopped(NAME);
      fs.renameSync(abs(NAME), abs(HELD));
      const res = await acts.conflicts.resolve(id, 'keep-local');
      assert.equal(res.code, 200, say(res));
      assert.equal(read(HELD), OURS);
      const row = await rowOf(NAME);
      assert.deepEqual({ sha256: row?.sha256, description: row?.description, tags: row?.tags }, { sha256: sha(OURS), ...WRITTEN });
    });

    it('keep-local, where the copy cannot be opened this time: nothing is deleted, and the same choice works later', async () => {
      const id = await stopped();
      const { answer, refused } = await whileNotOpened(COPY, () => acts.conflicts.resolve(id, 'keep-local'));
      assert.ok(refused > 0, 'fixture: the copy was never opened');
      assert.ok(answer.code >= 500, `answered ${say(answer)} although nobody knows whether the record names the copy`);
      assert.deepEqual([read(FILE), has(COPY) && read(COPY)], [OURS, THEIRS]);
      assert.ok(await conflictOf(id), 'the conflict was closed');
      const again = await acts.conflicts.resolve(id, 'keep-local');
      assert.equal(again.code, 200, say(again));
      assert.deepEqual(await wrongWith(OURS), []);
      assert.equal(has(COPY), false);
    });
  });

  it('a stop after the file is in place: the same choice closes the conflict, and no older copy takes the place of the chosen one', async () => {
    const id = await conflict();
    await withAnOlderCopy(id);
    const row = await conflictOf(id);
    const first = await keepIncoming(id);
    assert.equal(first.code, 200, say(first));
    // What the stop leaves: the version in place and recorded, the conflict and its older copy as they were.
    await acts.door.coll(S, 'conflicts').insertOne(row);
    await acts.files.writeFile(S, OLDER_COPY, 'an older version of the member');
    const again = await keepIncoming(id);
    assert.equal(again.code, 200, say(again));
    assert.deepEqual(await wrongWith(THEIRS), []);
    assert.equal(has(OLDER_COPY), false, 'the older copy still lies beside the file');
    assert.equal(await conflictOf(id), null);
  });

  describe('an upload of the file at the same moment', () => {
    it('comes while the record of the chosen version is written: the record names what stands there, and no version is lost unseen', async () => {
      const id = await conflict();
      const park = parkWrites(Object.getPrototypeOf(acts.door.mongo.col('x')));
      try {
        const gate = park.arm(`${S}_files`);
        const choosing = keepIncoming(id);
        assert.ok((await settleWithin(gate.reached, 10_000)).settled, 'the resolution never wrote a record');
        const uploading = upload('uploaded meanwhile');
        await settleWithin(uploading, 300);
        gate.release();
        const [res, up] = await Promise.all([choosing, uploading]);
        assert.ok([201, 202].includes(up.code), say(up));
        assert.deepEqual(await wrongWith(read(FILE)), [], 'the record names other bytes than the file holds');
        const open = await conflictOf(id) !== null;
        assert.equal(open, res.code !== 200, `answered ${say(res)} and the conflict is ${open ? 'open' : 'closed'}`);
        if (open) assert.equal(read(COPY), THEIRS, 'the conflict is open and its copy is gone');
      } finally { park.restore(); }
    });

    for (const { door, resolve } of RESOLUTION_DOORS) {
      it(`${door}: comes between the record and the placing: 409 write_race_lost, the upload stands, and the same choice works later`, async () => {
        const id = await conflict();
        const hold = deferred();
        // Whoever holds the file's path keeps both writers after their records and before their placings.
        const holding = stored.withPathLock(abs(FILE), async () => { hold.arrive(); await hold.promise; });
        try {
          await hold.reached;
          const choosing = resolve(acts, id, 'keep-incoming', {});
          await waitFor(async () => (await rowOf())?.sha256 === sha(THEIRS), 15_000, 20, () => 'the record never named the chosen version', { what: 'the record of the choice' });
          const uploading = upload('uploaded meanwhile');
          await waitFor(async () => (await rowOf())?.sha256 === sha('uploaded meanwhile'), 15_000, 20, () => 'the record never named the upload', { what: 'the record of the upload' });
          hold.release();
          const [answer, up] = await Promise.all([choosing, uploading]);
          assert.ok([201, 202].includes(up.code), say(up));
          assert.deepEqual({ done: answer.done, status: answer.status, code: codeOf(answer) },
            { done: false, status: 409, code: 'write_race_lost' }, say(answer.res));
          assert.deepEqual(await wrongWith('uploaded meanwhile'), []);
          assert.equal(read(COPY), THEIRS, 'the chosen version is gone');
          assert.ok(await conflictOf(id), 'the conflict was closed');
        } finally { hold.release(); await holding; }
        const again = await resolve(acts, id, 'keep-incoming', {});
        assert.ok(again.done, say(again.res));
        assert.deepEqual(await wrongWith(THEIRS), []);
      });
    }

    it('meets the choice at random moments, with a random fault: every record names its file, and every open conflict can be closed', async () => {
      const RUNS = 40;
      const wrong = [], seen = { chosen: 0, uploaded: 0, open: 0 };
      for (let run = 1; run <= RUNS; run++) {
        await reset();
        const id = await conflict();
        // Numbers from the run's own, so that a run that fails is the same run again.
        const draw = (n, of) => createHash('sha256').update(`${run}:${n}`).digest().readUInt32BE(0) % of;
        const later = async (act, n) => { for (let i = draw(n, 14); i > 0; i--) await fsp.lstat(acts.rootOf(S)); return act(); };
        const choose = () => keepIncoming(id), send = () => upload(`uploaded ${run}`);
        // Who wins a meeting depends on the machine. So the first two runs are none: one act begins once the other has answered, each way once.
        const inTurn = { 1: async () => [await choose(), await send()], 2: async () => [await send(), await choose()].reverse() }[run];
        const meet = inTurn ?? (() => Promise.all([later(choose, 1), later(send, 2)]));
        const fault = ['none', 'none', 'the record is refused'][draw(3, 3)];
        const [res, up] = fault === 'none' ? await meet()
          : await withValidator(acts.door.mongo.getDb(), `${S}_files`, { sha256: { $ne: sha(THEIRS) } }, meet);
        const note = (what) => wrong.push(`run ${run} (${fault}; choice ${res.code}, upload ${up.code}): ${what}`);
        const check = async (when) => { for (const w of await wrongWith(read(FILE))) note(`${when}: ${w}`); };
        await check('after the meeting');
        const open = await conflictOf(id) !== null;
        seen[open ? 'open' : read(FILE) === THEIRS ? 'chosen' : 'uploaded']++;
        if (open !== (res.code !== 200)) note(`the conflict is ${open ? 'open' : 'closed'}`);
        if (open && !(has(COPY) && read(COPY) === THEIRS)) note('the conflict is open and its copy is gone');
        if (!open) continue;
        const again = await keepIncoming(id);
        if (again.code !== 200) note(`the conflict cannot be closed once the fault is gone: ${say(again)}`);
        for (const w of await wrongWith(THEIRS)) note(`after the second choice: ${w}`);
      }
      // Each end was checked, on a machine of any speed: the first two runs give one each, and a refused record leaves the conflict open.
      assert.ok(Object.values(seen).every((n) => n > 0), `fixture: the runs ended ${JSON.stringify(seen)}`);
      assert.deepEqual(wrong, []);
    });
  });

  it('a file that is encrypted on the disk is recorded by the hash and size of its content', async () => {
    process.env['YTHRIL_MASTER_KEY'] = 'cd'.repeat(32);
    stored.resetStoredKeyCacheForTests();
    try {
      const id = await conflict();
      assert.ok(!fs.readFileSync(abs(COPY)).includes(THEIRS), 'fixture: the copy lies in the clear');
      const res = await keepIncoming(id);
      assert.equal(res.code, 200, say(res));
      const row = await rowOf();
      assert.deepEqual({ sha256: row.sha256, sizeBytes: row.sizeBytes }, { sha256: sha(THEIRS), sizeBytes: Buffer.byteLength(THEIRS) });
    } finally {
      delete process.env['YTHRIL_MASTER_KEY'];
      stored.resetStoredKeyCacheForTests();
    }
  });

  it('a copy that cannot be read is deleted by keep-local, and our file and its record stay', async () => {
    process.env['YTHRIL_MASTER_KEY'] = 'cd'.repeat(32);
    stored.resetStoredKeyCacheForTests();
    try {
      const id = await conflict();
      const sealed = fs.readFileSync(abs(COPY));
      sealed[sealed.length - 1] ^= 1;
      fs.writeFileSync(abs(COPY), sealed);
      await assert.rejects(stored.readStored(abs(COPY)), 'fixture: the copy can be read');
      const res = await acts.conflicts.resolve(id, 'keep-local');
      assert.equal(res.code, 200, say(res));
      assert.equal(has(COPY), false);
      assert.equal((await stored.readStored(abs(FILE))).toString(), OURS);
      assert.equal((await rowOf())?.sha256, sha(OURS));
    } finally {
      delete process.env['YTHRIL_MASTER_KEY'];
      stored.resetStoredKeyCacheForTests();
    }
  });

  it('a copy that cannot be opened is deleted by keep-local where the record names our file, or where there is no record', async () => {
    for (const recorded of [true, false]) {
      await reset();
      const id = await conflict();
      if (!recorded) await acts.door.coll(S, 'files').deleteMany({ _id: FILE });
      const { answer } = await whileNotOpened(COPY, () => acts.conflicts.resolve(id, 'keep-local'));
      const was = recorded ? 'recorded' : 'without a record';
      assert.equal(answer.code, 200, `our file ${was}: ${say(answer)}`);
      assert.deepEqual([read(FILE), has(COPY), (await rowOf())?.sha256], [OURS, false, recorded ? sha(OURS) : undefined], `our file ${was}`);
      assert.equal(await conflictOf(id), null, `our file ${was}: the conflict is still open`);
    }
  });
});
