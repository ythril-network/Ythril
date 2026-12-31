/**
 * The pull never removes a file because its record is missing, never records bytes as its own that a member authored, never lets a refused
 * body pass unsaid, and bounds the work of its repair.
 *
 * ## The rule
 *
 *  1. BYTES HELD WITH NO ROW stay. When a member offers the same content, the member is asked for its record of that one file. The
 *     record is taken over by the rules every arriving record meets, and the bytes are recorded where they lie: the row names the MEMBER as
 *     author and deliverer, nothing is fetched, and nothing leaves the disk on the way. A member without a record leaves the file
 *     as it is, and is not asked again about the same content. An answer nobody can use is no answer: asked again next cycle. Nothing is
 *     recorded when the file changed, or was deleted, while the member was asked. A record this instance does not take (an earlier file
 *     of that name was deleted here) leaves the bytes recorded as every arriving file is: from the member, without its tags
 *  2. a row that names OTHER bytes than the disk's (`stale_row`) is brought up to date in place, and its author and deliverer are
 *     the ones it had; counted `repaired_stale_row`
 *  3. a pulled body that fails verification (not the hash it declared, longer than its size, or shorter) leaves the stored file
 *     and its row as they were, is SAID once per window with the space and the path, and is COUNTED `refused_body`
 *  4. a repair candidate that a held tombstone shadows (or that cannot be looked at) costs a read, so it counts against the
 *     per-cycle cap: the reads of a cycle do not grow with the number of such paths
 *  5. `removeUnrecordedBytes` KEEPS the bytes when the lookup that would prove them unrecorded fails (the store is not answering),
 *     and says so once; it removes them only when the lookup answered "no row". When the failure that left the bytes unrecorded
 *     was itself the store not answering, it does not ask at all (the read would retry inside its bound and hold the door's answer)
 *
 * ## Seen red
 *
 * Each on the code before its rule: 1 on a file that is gone after one cycle, 3 on a line that names no space and a counter outcome that
 * did not exist, 4 on one read more per shadowed path, 5 on bytes removed under a failing lookup. 2 and its controls were green (the
 * stale repair never touched the author): they pin what the rules must not change.
 *
 * Run: YTHRIL_TEST_MONGO_PORT=27219 YTHRIL_TEST_MONGO_CREDS=ythril:ythril-test-pw node --test testing/standalone/a-pull-takes-back-bytes-nothing-names-db.test.js
 * (requires a prior `npm run build:server`)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { withCollectionAsView } from './_write-faults.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'takeback';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const HELD_AT = '2026-09-01T00:00:05.000Z';
const MODIFIED = '2026-10-01T00:00:00.000Z';
const CYCLES = 4;

let door, metrics, removeUnrecordedBytes, repairCap, deletePath;

const rowOf = (id) => door.coll(S, 'files').findOne({ _id: id });
const onDisk = (rel) => door.localFileExists(S, rel);
const readLocal = (rel) => fs.readFileSync(path.join(door.localFilesRoot(S), rel), 'utf8');
const downloaded = () => door.state.fileDownloads.map(d => d.path).sort();

/** What `ythril_sync_file_arrivals_total{pull, <outcome>}` has counted so far. */
async function counted(outcome, doorName = 'pull') {
  const { values } = await metrics.syncFileArrivalsTotal.get();
  return values.find(v => v.labels.door === doorName && v.labels.outcome === outcome)?.value ?? 0;
}

/** Advertise one file with the size and hash the peer DECLARES, whatever its disk then serves. */
const advertise = (p, { sha256, size }) => {
  door.state.manifest = (_req, res) => { res.json({ spaceId: S, manifest: [{ path: p, sha256, size, modifiedAt: MODIFIED }] }); };
};

/** A held tombstone that shadows exactly these bytes at `p` (the tombstone an earlier delete of them left). */
const shadow = (p, content) => door.coll(S, 'file_tombstones').insertOne({
  _id: `held-${p}`, spaceId: S, path: p, deletedAt: HELD_AT, positionAt: HELD_AT, rowSeq: 5, contentHash: sha(content), issuer: PEER,
});

describe('the pull keeps what nothing names, and says what it refuses', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: 'takeback', spaces: [S], files: true, monitorCommands: true, meta: { [S]: { suppressEmbeddings: true } } });
    metrics = await import('../../server/dist/metrics/registry.js');
    ({ removeUnrecordedBytes } = await import('../../server/dist/files/unrecorded-bytes.js'));
    ({ MAX_FILE_REPAIRS_PER_CYCLE: repairCap } = await import('../../server/dist/sync/file-sync.js'));
    ({ deletePath } = await import('../../server/dist/files/delete-cascade.js'));
    assert.ok(Number.isInteger(repairCap) && repairCap >= 1 && repairCap <= 500, `the cap is ${repairCap}: the cases seed more than it`);
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.reset(); });

  describe('bytes held with no row (rule 1)', () => {
    const FILES = [['orphan.html', 'bytes of a document without a record'], ['orphan.log', 'bytes of a plain file without a record']];
    const inode = (rel) => fs.statSync(path.join(door.localFilesRoot(S), rel)).ino;
    const asked = () => door.state.recordRequests.map(q => q.id).sort();
    const hold = ([rel, content]) => { door.writeLocalFile(S, rel, content); door.seedPeerFile(S, rel, content); };

    /** The member's records of `files`, delivered here in an earlier cycle and lost since: no later page brings them again. */
    async function recordsLost(files) {
      await door.seedPeerRecords(S, 'filemeta', files.map(([rel, content], i) => build.filemeta(S, rel, i + 1, {
        author: PEER_AUTHOR, sizeBytes: Buffer.byteLength(content), sha256: sha(content), tags: ['set by the member'],
      })));
      door.state.family = door.serveFamily;
      await door.sync();
      door.state.family = null;
      for (const [rel] of files) assert.ok(await rowOf(rel), `fixture: the member's record of ${rel} never arrived`);
      await door.coll(S, 'files').deleteMany({ _id: { $in: files.map(([rel]) => rel) } });
    }

    it('are recorded where they lie with the member\'s record: its author, its deliverer, its tags, nothing fetched and nothing removed', async () => {
      await recordsLost(FILES);
      FILES.forEach(hold);
      const files = FILES.map(([n]) => inode(n));
      const repaired = await counted('repaired_missing_row');
      await door.sync();
      const wrong = [];
      for (const [i, [n, content]] of FILES.entries()) {
        if (!onDisk(n)) { wrong.push(`${n}: the file is gone`); continue; }
        if (inode(n) !== files[i]) wrong.push(`${n}: another file stands there`);
        const row = await rowOf(n);
        if (!row) { wrong.push(`${n}: no record`); continue; }
        if (row.author?.instanceId !== PEER) wrong.push(`${n}: author is ${JSON.stringify(row.author)}, want the member ${PEER}`);
        if (row.deliveredBy !== PEER) wrong.push(`${n}: deliveredBy is ${JSON.stringify(row.deliveredBy)}, want ${PEER}`);
        if (row.sha256 !== sha(content) || row.sizeBytes !== Buffer.byteLength(content)) wrong.push(`${n}: the row names other bytes (${row.sha256}, ${row.sizeBytes})`);
        if (row.tags?.[0] !== 'set by the member') wrong.push(`${n}: the record is not the member's (tags ${JSON.stringify(row.tags)})`);
        if (row.embeddingStatus === undefined) wrong.push(`${n}: the file was never offered to the processing`);
        if (row.syncBase?.[PEER] !== sha(content)) wrong.push(`${n}: the version both sides hold is not remembered (${JSON.stringify(row.syncBase)})`);
      }
      assert.deepEqual(wrong, [], 'what the pull did with bytes nothing named');
      assert.deepEqual(downloaded(), [], 'the bytes were fetched although they lie here');
      assert.deepEqual(asked(), FILES.map(([n]) => n).sort(), 'the member was not asked once for each file');
      assert.equal(await counted('repaired_missing_row') - repaired, FILES.length, 'each completed file is counted once, under the outcome the docs name');
      await door.sync();
      assert.equal(asked().length, FILES.length, 'a completed file was asked about again');
    });

    it('stay as they are when the member has no record either, and are asked about once for the same content', async () => {
      FILES.forEach(hold);
      const files = FILES.map(([n]) => inode(n));
      const repaired = await counted('repaired_missing_row');
      for (let cycle = 1; cycle <= CYCLES; cycle++) {
        await door.sync();
        for (const [i, [n]] of FILES.entries()) {
          assert.ok(onDisk(n), `cycle ${cycle}: ${n} was removed because no record names it`);
          assert.equal(inode(n), files[i], `cycle ${cycle}: another file stands at ${n}`);
          assert.equal(await rowOf(n), null, `cycle ${cycle}: ${n} was recorded although nobody says who made it`);
        }
      }
      assert.deepEqual(asked(), FILES.map(([n]) => n).sort(), 'the same question was asked again in a later cycle');
      assert.deepEqual(downloaded(), []);
      assert.equal(await counted('repaired_missing_row'), repaired, 'a file that stayed as it was is counted as repaired');

      const [[changed]] = FILES;
      hold([changed, 'the same new content on both sides']);
      await door.sync();
      assert.equal(asked().filter(n => n === changed).length, 2, 'other content is a new question');
    });

    it('without a record at the member do not hold up the others: more of them than a cycle repairs, and the one with a record is completed in the second cycle', async () => {
      const LAST = ['z-last.html', 'the file the member has a record of'];
      await recordsLost([LAST]);
      const many = Array.from({ length: repairCap + 5 }, (_, i) => [`many/f${String(i).padStart(4, '0')}.log`, `file ${i}`]);
      [...many, LAST].forEach(hold);
      await door.sync();
      await door.sync();
      assert.equal((await rowOf(LAST[0]))?.sha256, sha(LAST[1]), 'the file behind them was not completed');
      assert.deepEqual(asked(), [...many, LAST].map(([n]) => n).sort(), 'every file is asked about once');
      assert.equal(many.filter(([n]) => !onDisk(n)).length, 0, 'files without a record were removed');
    });

    const NO_ANSWER = {
      'an error': (_req, res) => { res.status(500).json({ error: 'scripted' }); },
      'a text that is no record': (_req, res) => { res.type('text/html').send('<html>a page of a proxy</html>'); },
      'the record of another file': (_req, res) => { res.json(build.filemeta(S, 'another.html', 1, { author: PEER_AUTHOR })); },
      'a list': (req, res) => { res.json([build.filemeta(S, req.params.id, 1, { author: PEER_AUTHOR })]); },
      'nothing, and the connection ends': (_req, res) => { res.destroy(); },
    };
    for (const [what, answer] of Object.entries(NO_ANSWER)) {
      it(`stay when the member answers ${what}, and are completed when it answers with the record in a later cycle`, async () => {
        const [file] = FILES;
        await recordsLost([file]);
        hold(file);
        const before = inode(file[0]);
        door.state.record = answer;
        for (const cycle of [1, 2]) {
          await door.sync();
          assert.ok(onDisk(file[0]), `cycle ${cycle}: the file was removed`);
          assert.equal(await door.coll(S, 'files').countDocuments({}), 0, `cycle ${cycle}: something was recorded from an answer that is none`);
          assert.equal(asked().length, cycle, `cycle ${cycle}: the member was asked ${asked().length} times in all`);
        }
        door.state.record = null;
        await door.sync();
        assert.equal((await rowOf(file[0]))?.sha256, sha(file[1]), 'the file was not completed');
        assert.equal(inode(file[0]), before);
      });
    }

    it('that change while the member is asked are not recorded under the content they had', async () => {
      const [file] = FILES;
      const NOW = 'what somebody saved in the meantime';
      await recordsLost([file]);
      hold(file);
      const record = await door.mongo.col(`${door.peerSide(S)}_files`).findOne({ _id: file[0] });
      door.state.record = (_req, res) => { door.writeLocalFile(S, file[0], NOW); res.json(record); };
      await door.sync();
      assert.ok(asked().length > 0, 'the member was never asked, so nothing changed meanwhile');
      assert.equal(readLocal(file[0]), NOW, 'the new content is not on the disk');
      assert.notEqual((await rowOf(file[0]))?.sha256, sha(file[1]), 'the record names the content the file had before');
      door.state.record = null;
      await door.sync();
      assert.equal(readLocal(file[0]), NOW, 'the new content was replaced');
    });

    it('that are deleted while the member is asked get no record', async () => {
      const [file] = FILES;
      await recordsLost([file]);
      hold(file);
      const record = await door.mongo.col(`${door.peerSide(S)}_files`).findOne({ _id: file[0] });
      door.state.record = async (_req, res) => { await shadow(file[0], file[1]); res.json(record); };
      const repaired = await counted('repaired_missing_row');
      await door.sync();
      assert.ok(asked().length > 0, 'the member was never asked, so nothing was deleted meanwhile');
      assert.equal(await rowOf(file[0]), null, 'a deleted file has a live record again');
      assert.equal(await counted('repaired_missing_row'), repaired, 'a deleted file is counted as completed');
    });

    it('that a person deletes while the member is asked get no record: the file is gone, and nothing says it is there', async () => {
      const file = ['deleted-meanwhile.html', 'a file that a person deletes while the member is asked'];
      await recordsLost([file]);
      hold(file);
      const record = await door.mongo.col(`${door.peerSide(S)}_files`).findOne({ _id: file[0] });
      door.state.record = async (_req, res) => { await deletePath(S, file[0]); res.json(record); };
      const repaired = await counted('repaired_missing_row');
      await door.sync();
      assert.ok(asked().length > 0, 'the member was never asked, so nothing was deleted meanwhile');
      assert.equal(onDisk(file[0]), false, 'fixture: the file was not deleted');
      assert.equal(await rowOf(file[0]), null, 'a live record names a file that is not there');
      assert.equal(await counted('repaired_missing_row'), repaired, 'a deleted file is counted as completed');
    });

    it('that a person deletes stay deleted although the member still offers them, and another version of the member arrives', async () => {
      const file = ['deleted-for-good.html', 'a file without a record that a person deletes'];
      const LATER = 'what the member wrote afterwards';
      await recordsLost([file]);
      hold(file);
      door.state.record = NO_ANSWER['an error'];
      await door.sync();
      assert.equal(await rowOf(file[0]), null, 'fixture: the file has its record');
      assert.ok(onDisk(file[0]), 'fixture: the file is not there');
      await deletePath(S, file[0]);
      assert.equal(onDisk(file[0]), false, 'fixture: the file was not deleted');
      door.state.record = null;
      for (const cycle of [1, 2]) {
        await door.sync();
        assert.equal(onDisk(file[0]), false, `cycle ${cycle}: the deleted file is back`);
        assert.equal(await rowOf(file[0]), null, `cycle ${cycle}: a record names the deleted file`);
      }
      assert.deepEqual(downloaded(), [], 'the deleted content was fetched');
      door.seedPeerFile(S, file[0], LATER);
      await door.sync();
      assert.equal(onDisk(file[0]) && readLocal(file[0]), LATER, 'the deletion keeps away a version that it did not erase');
    });

    it('that are deleted together, one of which cannot be looked at: every other deletion names what it erased, and that one says that it does not know', async () => {
      const { writePendingFileTombstones } = await import('../../server/dist/files/tombstones.js');
      const [unseen, listed, recorded] = ['unseen', 'listed', 'recorded'].map(n => [`folder/${n}.html`, `the content of ${n}`]);
      const all = [unseen, listed, recorded];
      all.forEach(hold);
      await door.coll(S, 'files').insertOne(build.filemeta(S, recorded[0], 3, { author: PEER_AUTHOR, sizeBytes: recorded[1].length, sha256: sha(recorded[1]) }));
      door.state.record = NO_ANSWER['an error'];
      await door.sync();
      const real = fsp.lstat;
      let refused = 0;
      fsp.lstat = (at, ...how) => {
        if (path.resolve(String(at)) !== path.resolve(door.localFilesRoot(S), unseen[0])) return real(at, ...how);
        refused++;
        return Promise.reject(Object.assign(new Error(`EIO: i/o error, lstat '${at}'`), { code: 'EIO', errno: -5, syscall: 'lstat', path: String(at) }));
      };
      let docs;
      try { ({ docs } = await writePendingFileTombstones(S, all.map(([n]) => n))); } finally { fsp.lstat = real; }
      assert.ok(refused > 0, 'fixture: nobody looked at the file');
      assert.deepEqual(docs.map(d => ({ path: d.path, contentHash: d.contentHash, versionUnknown: d.versionUnknown })), [
        { path: unseen[0], contentHash: undefined, versionUnknown: true },
        { path: listed[0], contentHash: sha(listed[1]), versionUnknown: undefined },
        { path: recorded[0], contentHash: sha(recorded[1]), versionUnknown: undefined },
      ]);
    });

    it('whose record is not taken, because an earlier file of that name was deleted here, are recorded as arrived from the member', async () => {
      const [P, content] = ['name-used-before.html', 'a new file under the name of one that was deleted here'];
      const { instanceId, instanceLabel } = door.config();
      hold([P, content]);
      await door.coll(S, 'file_tombstones').insertOne({ _id: `earlier-${P}`, spaceId: S, path: P, deletedAt: HELD_AT, positionAt: HELD_AT, rowSeq: 40,
        contentHash: sha('the earlier file of that name'), issuer: instanceId });
      const record = build.filemeta(S, P, 0, { author: { instanceId, instanceLabel }, sizeBytes: Buffer.byteLength(content), sha256: sha(content), tags: ['set by the member'] });
      door.state.record = (_req, res) => { res.json(record); };
      const file = fs.statSync(path.join(door.localFilesRoot(S), P)).ino;
      const repaired = await counted('repaired_missing_row');
      await door.sync();
      assert.deepEqual(asked(), [P], 'the member was not asked once');
      assert.equal(fs.statSync(path.join(door.localFilesRoot(S), P)).ino, file, 'another file stands there');
      const row = await rowOf(P);
      assert.ok(row, 'the file has no record');
      assert.deepEqual(row.tags, [], 'fixture: the record of the member was taken');
      assert.deepEqual([row.sha256, row.sizeBytes, row.author?.instanceId, row.deliveredBy], [sha(content), Buffer.byteLength(content), PEER, PEER]);
      assert.equal(await counted('repaired_missing_row') - repaired, 1);
      await door.sync();
      assert.deepEqual(asked(), [P], 'a completed file was asked about again');
      assert.deepEqual(downloaded(), [], 'the bytes were fetched although they lie here');
    });

    it('that replaced a file of this instance stay when their record fails, also when the row went away meanwhile', async () => {
      const AGREED = 'the version both held';
      const THEIRS = 'the version the member changed it to';
      const P = 'replaced.html';
      door.writeLocalFile(S, P, AGREED);
      door.seedPeerFile(S, P, THEIRS);
      await door.coll(S, 'files').insertOne(build.filemeta(S, P, 3, {
        author: PEER_AUTHOR, deliveredBy: PEER, sizeBytes: Buffer.byteLength(AGREED), sha256: sha(AGREED), syncBase: { [PEER]: sha(AGREED) },
      }));
      await door.failRecordWrite(S, sha(THEIRS));
      door.state.fileDownload = async () => { await door.coll(S, 'files').deleteOne({ _id: P }); return false; };
      await door.sync();
      assert.deepEqual(downloaded(), [P], 'fixture: the member\'s version was never fetched');
      assert.equal(await rowOf(P), null, 'fixture: the record of the new version was written');
      assert.ok(onDisk(P), 'the only copy here was removed because its record failed');
      assert.equal(readLocal(P), THEIRS);
    });

    it('control: a member\'s deletion of a path this instance has no record of removes nothing', async () => {
      const [file] = FILES;
      door.writeLocalFile(S, ...file);
      await door.seedPeerFileTombstones(S, [{ _id: `gone-${file[0]}`, spaceId: S, path: file[0], deletedAt: HELD_AT, positionAt: HELD_AT, rowSeq: 5, contentHash: sha(file[1]), issuer: PEER }]);
      await door.sync();
      await door.sync();
      assert.ok(door.state.fileTombstoneRequests.length > 0, 'fixture: the deletion was never read');
      assert.equal(readLocal(file[0]), file[1]);
    });

    it('a file the pull delivered itself is not touched: control, recorded once with its deliverer and no repair', async () => {
      door.seedPeerFile(S, 'fresh.html', 'a file only the peer holds');
      const removed = await counted('repaired_missing_row');
      await door.sync();
      const row = await rowOf('fresh.html');
      assert.equal(row?.deliveredBy, PEER);
      assert.equal(row?.author?.instanceId, PEER);
      assert.equal(await counted('repaired_missing_row'), removed, 'a file that was never held was counted as completed');
    });
  });

  describe('a row that names other bytes (rule 2)', () => {
    it('is brought up to date in place: the bytes stay, nothing is downloaded, and the author and deliverer are the row\'s own', async () => {
      const NOW = 'the bytes both instances hold now';
      door.writeLocalFile(S, 'stale.html', NOW);
      door.seedPeerFile(S, 'stale.html', NOW);
      await door.coll(S, 'files').insertOne(build.filemeta(S, 'stale.html', 3, {
        author: PEER_AUTHOR, deliveredBy: PEER, sizeBytes: 9, sha256: sha('the bytes a failed record never replaced'), syncBase: { [PEER]: sha(NOW) },
      }));
      const before = await counted('repaired_stale_row');
      await door.sync();
      const row = await rowOf('stale.html');
      assert.equal(row?.sha256, sha(NOW), 'the row still names the other bytes');
      assert.equal(row?.sizeBytes, Buffer.byteLength(NOW));
      assert.equal(row?.author?.instanceId, PEER, 'the repair changed the row\'s author');
      assert.equal(row?.deliveredBy, PEER, 'the repair changed the row\'s deliverer');
      assert.equal(row?.seq, 3, 'the repair stamped a seq on a row it did not author');
      assert.equal(readLocal('stale.html'), NOW, 'the bytes were taken back: a row that exists is brought up to date, not redelivered');
      assert.deepEqual(downloaded(), [], 'the repair downloaded bytes it already held');
      assert.equal(await counted('repaired_stale_row') - before, 1);
    });
  });

  describe('a body that fails verification (rule 3)', () => {
    const DECLARED = 'the bytes the manifest declared, exactly so';
    const WRONG = [
      { name: 'the declared size and another hash', served: DECLARED.replace('exactly so', 'exactly no') },
      { name: 'more than the declared size', served: `${DECLARED} and then some more that nobody declared` },
      { name: 'fewer than the declared size', served: DECLARED.slice(0, 12) },
    ];
    for (const [i, { name, served }] of WRONG.entries()) {
      it(`${name}: nothing is stored, the refusal is counted, and it is said once per window with the space and path`, async () => {
        if (name.startsWith('the declared size')) assert.equal(Buffer.byteLength(served), Buffer.byteLength(DECLARED), 'fixture: the served body is not the declared size');
        // A path of its own per case: the reporter's window outlives a case, so a shared path is said once for all three.
        const P = `refused-${i}.bin`;
        door.seedPeerFile(S, P, served);
        advertise(P, { sha256: sha(DECLARED), size: Buffer.byteLength(DECLARED) });
        const before = await counted('refused_body');
        const first = await door.logsDuring(() => door.sync());
        const again = await door.logsDuring(() => door.sync());
        const about = [...first.lines, ...again.lines].filter(l => l.includes(S) && l.includes(P));
        assert.equal(about.length, 1, `the refusal was said ${about.length} times over two cycles (want once): ${JSON.stringify([...first.lines, ...again.lines])}`);
        assert.equal(await counted('refused_body') - before, 2, 'each refused body is counted, once per cycle it was served');
        assert.deepEqual(downloaded(), [P, P], 'fixture: the body was not fetched twice');
        assert.equal(onDisk(P), false, 'a refused body was stored');
        assert.equal(await rowOf(P), null, 'a refused body was recorded');
      });
    }
  });

  describe('the work of a repair is bounded (rule 4)', () => {
    const STALE = 'stale/repair-me.html';
    const STALE_BYTES = 'bytes the row does not name yet';

    /**
     * One cycle with `n` shadowed paths held (bytes, no row, a tombstone for exactly those bytes) and, when `withStale`, one file
     * a repair can bring up to date (bytes here and at the peer, a row naming other bytes): the held-tombstone reads it made.
     */
    async function oneCycle(n, { withStale = false } = {}) {
      await door.reset();
      for (let i = 0; i < n; i++) {
        const p = `shadowed/s${String(i).padStart(4, '0')}.html`;
        const content = `bytes of ${p}`;
        door.writeLocalFile(S, p, content);
        door.seedPeerFile(S, p, content);
        await shadow(p, content);
      }
      if (withStale) {
        door.writeLocalFile(S, STALE, STALE_BYTES);
        door.seedPeerFile(S, STALE, STALE_BYTES);
        await door.mongo.getDb().collection(`${S}_files`).insertOne({
          _id: STALE, spaceId: S, path: STALE, tags: [], sizeBytes: 1, sha256: '0'.repeat(64),
          createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', seq: 1,
        });
      }
      const commands = await door.commandsDuring(() => door.sync());
      return commands.filter(c => /^find .*file_tombstones/.test(c) && c.includes(S)).length;
    }

    it('shadowed repair candidates are asked about together: more of them cost no more reads', async () => {
      const atCap = await oneCycle(repairCap);
      const pastCap = await oneCycle(repairCap + 10);
      assert.ok(atCap > 0, 'fixture: the shadowed candidates were never asked about, so the case measures nothing');
      assert.equal(pastCap, atCap, `${repairCap + 10} shadowed candidates cost ${pastCap} reads and ${repairCap} cost ${atCap}: the deletion question is asked per candidate`);
    });

    it('shadowed candidates do not use the cycle\'s repair budget: a repairable file behind more of them than the cap is repaired at once', async () => {
      const before = await counted('repaired_stale_row');
      await oneCycle(repairCap + 10, { withStale: true });
      assert.equal((await rowOf(STALE))?.sha256, sha(STALE_BYTES), 'the stale row was not brought up to date: the shadowed candidates used up the budget');
      assert.equal(await counted('repaired_stale_row') - before, 1, 'the repair was not counted once');
      for (let i = 0; i < 3; i++) {
        assert.equal(await rowOf(`shadowed/s${String(i).padStart(4, '0')}.html`), null, 'a shadowed path was recorded again');
      }
    });
  });

  describe('a lookup that fails keeps the bytes (rule 5)', () => {
    const KEPT = 'kept.html';
    const hasRowAfter = async () => (await rowOf(KEPT)) !== null;

    it('control: no row at all, the lookup answers, and the bytes are removed', async () => {
      door.writeLocalFile(S, KEPT, 'bytes with no row');
      const removed = await removeUnrecordedBytes(S, KEPT, null);
      assert.equal(onDisk(KEPT), false, 'bytes with no row stayed');
      assert.equal(removed, true, 'the answer does not say the bytes were taken back');
    });

    it('the lookup throws: the bytes stay on disk, nothing throws, and it is said once with the space and path', async () => {
      door.writeLocalFile(S, KEPT, 'bytes whose row nobody can read');
      const db = door.mongo.getDb();
      // The files collection becomes a view whose READS fail for the row of this path (a source document the stage cannot convert).
      await db.collection(`${S}_files_src`).drop().catch(() => {});
      await db.collection(`${S}_files_src`).insertOne({ _id: KEPT, junk: 'not a number' });
      const lines = [];
      let answer;
      await withCollectionAsView(db, `${S}_files`, `${S}_files_src`, async () => {
        const out = await door.logsDuring(async () => { answer = await removeUnrecordedBytes(S, KEPT, null); await removeUnrecordedBytes(S, KEPT, null); });
        lines.push(...out.lines);
      }, { pipeline: [{ $addFields: { _x: { $toInt: '$junk' } } }] });
      await db.collection(`${S}_files_src`).drop().catch(() => {});
      assert.equal(onDisk(KEPT), true, 'the bytes were removed although nothing proved they are unrecorded');
      assert.equal(answer, false, 'the answer says the bytes were taken back');
      const about = lines.filter(l => l.includes(S) && l.includes(KEPT));
      assert.equal(about.length, 1, `the failed lookup was said ${about.length} times for two calls (want once): ${JSON.stringify(lines)}`);
      assert.equal(await hasRowAfter(), false, 'fixture: the view was not put back');
    });

    it('the record failed because the store did not answer: the store is not asked, and the bytes stay', async () => {
      door.writeLocalFile(S, KEPT, 'bytes whose record the store never answered');
      const { MongoNetworkError } = await import('mongodb');
      // No row names the path, so a cleanup that ASKED would be answered "no row" and remove the bytes: the bytes staying is
      // what tells "not asked" apart. Asked, the read retries inside its bound against a store already known not to answer,
      // and the door's answer waits that bound out.
      const answer = await removeUnrecordedBytes(S, KEPT, new MongoNetworkError('connection closed'));
      assert.equal(onDisk(KEPT), true, 'the bytes were removed: the cleanup asked a store that had just failed to answer');
      assert.equal(answer, false, 'the answer says the bytes were taken back');
    });

    it('control: a failure that is not the store\'s (a refused write) still asks, and bytes no row names are removed', async () => {
      door.writeLocalFile(S, KEPT, 'bytes whose record was refused');
      const removed = await removeUnrecordedBytes(S, KEPT, new Error('a refused write'));
      assert.equal(onDisk(KEPT), false, 'bytes with no row stayed');
      assert.equal(removed, true, 'the answer does not say the bytes were taken back');
    });
  });

  describe('a name this instance stores decomposed (NFD) is the one file its NFC key names (bundle-111 lens S1)', () => {
    // The pull is keyed by the NFC row id; the bytes are where the manifest found them. Both cases go red with the disk touched at the key.
    const NFC = 'Café.html'.normalize('NFC');
    const NFD = NFC.normalize('NFD');
    const names = () => fs.readdirSync(door.localFilesRoot(S)).filter(n => n.normalize('NFC') === NFC);

    it('bytes held under the NFD name with no row are recorded under the key and stay under the name they have', async () => {
      assert.notEqual(NFD, NFC, 'the fixture name has no decomposed form');
      const content = 'bytes under a decomposed name without a record';
      await door.seedPeerRecords(S, 'filemeta', [build.filemeta(S, NFC, 1, { author: PEER_AUTHOR, sizeBytes: Buffer.byteLength(content), sha256: sha(content) })]);
      door.state.family = door.serveFamily;
      await door.sync();
      door.state.family = null;
      const { deletedCount } = await door.coll(S, 'files').deleteOne({ _id: NFC });
      assert.equal(deletedCount, 1, 'fixture: the member\'s record never arrived');
      door.writeLocalFile(S, NFD, content);
      door.seedPeerFile(S, NFC, content);
      const repaired = await counted('repaired_missing_row');
      await door.sync();
      assert.deepEqual(names(), [NFD], 'the one file is gone, or lies here under a second spelling');
      assert.equal((await rowOf(NFC))?.sha256, sha(content), 'no record under the key names the bytes');
      assert.equal(await counted('repaired_missing_row') - repaired, 1);
    });

    it('a change the peer alone made replaces the NFD file in place: no conflict copy and no second spelling', async () => {
      const AGREED = 'the version both instances last agreed on';
      const THEIRS = 'the version only the peer changed since';
      door.writeLocalFile(S, NFD, AGREED);
      await door.coll(S, 'files').insertOne(build.filemeta(S, NFC, 3, {
        author: PEER_AUTHOR, deliveredBy: PEER, sizeBytes: Buffer.byteLength(AGREED), sha256: sha(AGREED), syncBase: { [PEER]: sha(AGREED) },
      }));
      door.seedPeerFile(S, NFC, THEIRS);
      await door.sync();
      assert.equal(await door.coll(S, 'conflicts').countDocuments({}), 0, 'a change only the peer made became a conflict copy');
      assert.equal(names().length, 1, `the file is on disk under ${names().length} spellings: ${JSON.stringify(names())}`);
      assert.equal(fs.readFileSync(path.join(door.localFilesRoot(S), names()[0]), 'utf8'), THEIRS, 'the peer\'s change did not replace the file');
    });
  });
});
