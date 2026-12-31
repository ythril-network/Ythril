/**
 * Our file is sent over a member's other content only when the member's version lies here after this cycle's pull.
 *
 * ## The rule
 *
 * This instance and a member hold different content for one path, and no version is agreed. The pull brings the member's version here as a
 * conflict copy, and the newer file is sent to the member. What is sent replaces what the member holds, so the member's version must be
 * here first: as the copy this cycle stored, or as the one an open conflict keeps already. It is decided by what ARRIVED, whatever the
 * reason a version did not, so each way a fetch can fail is one row of a table here and a new one needs no new rule.
 *
 *  - Not arrived: nothing is sent and nothing is lost, in as many cycles as it lasts, and the counter says it once per cycle
 *    (`ythril_sync_file_arrivals_total{door="pull", outcome="not_fetched"}`).
 *  - Arrived in a later cycle: the copy lies here, then our file goes out.
 *  - A version that a deletion here erased is not wanted: our file, created again, goes out. One whose deletion cannot be decided yet waits, and so does
 *    one that is refused for its path only: the deletion of an entry without content names none, so it does not say that this version was erased.
 *    (Both are asked with no record at the path: a live record of other content says already that the path was created again.)
 *  - An agreed version, and a member this instance only sends to, are decided as before.
 *
 * Run: node --test testing/standalone/a-file-is-sent-over-other-content-only-when-that-lies-here-db.test.js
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
import { build } from './_push-door.mjs';
import { openPullDoor, PEER } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'sentover';
const FILE = 'note.txt';
const OURS = 'our file, the newer of the two';
const THEIRS = 'the version of the member';
const OLDER = new Date('2026-09-01T00:00:00.000Z');
const T0 = OLDER.toISOString();
const GiB = 1024 ** 3;

const sha = (text) => createHash('sha256').update(text).digest('hex');

let door, metrics, invalidateUsageCache;

const uploads = () => door.state.fileUploads.filter(u => u.path === FILE).map(u => u.sha256);
/** What lies here: the file, the copies beside it, the open conflicts and the record. */
async function here() {
  const root = door.localFilesRoot(S);
  const names = fs.readdirSync(root).sort();
  return {
    file: fs.readFileSync(path.join(root, FILE), 'utf8'),
    copies: names.filter(n => n !== FILE).map(n => fs.readFileSync(path.join(root, n), 'utf8')),
    conflicts: await door.coll(S, 'conflicts').countDocuments({}),
    record: await door.coll(S, 'files').findOne({ _id: FILE }, { projection: { sha256: 1, sizeBytes: 1, seq: 1, author: 1, syncBase: 1 } }),
  };
}

/** What `ythril_sync_file_arrivals_total{pull, not_fetched}` has counted; `undefined` while the outcome does not exist. */
async function notFetched() {
  const { values } = await metrics.syncFileArrivalsTotal.get();
  return values.find(v => v.labels.door === 'pull' && v.labels.outcome === 'not_fetched')?.value;
}

/** Each way the member's version does not arrive: `arm` makes it so, `clear` lets the next fetch through. */
const HINDRANCES = {
  'the member answers with an error': { arm: () => { door.state.fileDownload = (_info, res) => { res.status(500).json({ error: 'scripted' }); return true; }; } },
  'the member no longer finds it': { arm: () => { door.state.fileDownload = (_info, res) => { res.status(404).json({ error: 'scripted' }); return true; }; } },
  'the connection ends': { arm: () => { door.state.fileDownload = (_info, res) => { res.destroy(); return true; }; } },
  'the body is not what the member declared': { arm: () => { door.state.fileDownload = (_info, res) => { res.type('application/octet-stream').send(Buffer.from(THEIRS.replace('member', 'MEMBER'))); return true; }; } },
  'this instance has no room': {
    arm: () => { door.config().storage = { files: { hardLimitGiB: 1 / GiB } }; invalidateUsageCache(); },
    clear: () => { delete door.config().storage; invalidateUsageCache(); },
  },
};
const clearAll = () => { door.state.fileDownload = null; HINDRANCES['this instance has no room'].clear(); };

describe('our file is sent over other content only when that content lies here', { skip }, () => {
  before(async () => {
    door = await openPullDoor({ suite: S, spaces: [S], files: true, direction: 'both', meta: { [S]: { suppressEmbeddings: true } } });
    metrics = await import('../../server/dist/metrics/registry.js');
    ({ invalidateUsageCache } = await import('../../server/dist/quota/quota.js'));
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await door.reset({ direction: 'both' });
    door.seedPeerFile(S, FILE, THEIRS);
    fs.utimesSync(path.join(door.peerFilesRoot(S), FILE), OLDER, OLDER);
    door.writeLocalFile(S, FILE, OURS);
    await door.coll(S, 'files').insertOne(build.filemeta(S, FILE, 1, {
      author: { instanceId: door.instanceId, instanceLabel: 'Receiver' }, sizeBytes: Buffer.byteLength(OURS), sha256: sha(OURS), embeddingStatus: 'complete',
    }));
  });
  afterEach(clearAll);

  for (const [what, { arm }] of Object.entries(HINDRANCES)) {
    it(`${what}: nothing is sent in two cycles and the state stays; once it arrives, the copy lies here and our file goes out`, async () => {
      const before = await here();
      const counted = await notFetched();
      arm();
      for (const cycle of [1, 2]) {
        await door.sync();
        assert.deepEqual(uploads(), [], `cycle ${cycle}: our file was sent over a version that lies nowhere else`);
        assert.deepEqual(await here(), before, `cycle ${cycle}: something changed here`);
        assert.equal(await notFetched(), counted + cycle, `cycle ${cycle}: the version that did not arrive was not counted`);
      }
      clearAll();
      await door.sync();
      assert.deepEqual((await here()).copies, [THEIRS], 'the member\'s version does not lie beside ours');
      assert.deepEqual(uploads(), [sha(OURS)], 'our file did not go out although the member\'s version lies here');
      assert.equal(await notFetched(), counted + 2, 'a version that arrived was counted as one that did not');
    });
  }

  it('a file name so long that its copy would not fit on the disk: the copy lies here under a shorter name, and our file goes out', async () => {
    // 238 bytes: the longest name the store takes, because a file is written under a temporary name 17 bytes longer first.
    const LONG = `${'n'.repeat(234)}.txt`;
    door.seedPeerFile(S, LONG, THEIRS);
    fs.utimesSync(path.join(door.peerFilesRoot(S), LONG), OLDER, OLDER);
    door.writeLocalFile(S, LONG, OURS);
    await door.sync();
    const open = await door.coll(S, 'conflicts').find({ originalPath: LONG }).toArray();
    assert.equal(open.length, 1, 'not one conflict says that there are two versions');
    const [conflict] = open;
    assert.equal(fs.readFileSync(path.join(door.localFilesRoot(S), conflict.conflictPath), 'utf8'), THEIRS);
    assert.equal(fs.readFileSync(path.join(door.localFilesRoot(S), LONG), 'utf8'), OURS);
    assert.deepEqual(door.state.fileUploads.filter(u => u.path === LONG).map(u => u.sha256), [sha(OURS)]);
  });

  it('the version an open conflict keeps counts as here: our file is offered again while the member cannot be read', async () => {
    door.state.fileUpload = (_info, res) => { res.status(500).json({ error: 'scripted' }); return true; };
    await door.sync();
    assert.deepEqual((await here()).copies, [THEIRS], 'fixture: the first cycle kept no copy');
    assert.equal(uploads().length, 1, 'fixture: the first cycle did not offer our file');
    HINDRANCES['the member answers with an error'].arm();
    await door.sync();
    assert.equal(uploads().length, 2, 'our file waits although the member\'s version lies here');
    assert.equal((await here()).conflicts, 1);
  });

  it('a version that a deletion here erased is not wanted: a file created again goes out, and no copy is stored', async () => {
    await door.coll(S, 'files').deleteMany({});
    await door.coll(S, 'file_tombstones').insertOne({ _id: `held-${FILE}`, spaceId: S, path: FILE, deletedAt: T0, positionAt: T0, rowSeq: 1,
      contentHash: sha(THEIRS), issuer: door.instanceId });
    const counted = await notFetched();
    await door.sync();
    assert.deepEqual(uploads(), [sha(OURS)], 'the file created after the deletion was held back');
    assert.deepEqual((await here()).copies, [], 'the erased version came back as a copy');
    assert.equal(await notFetched(), counted, 'an erased version was counted as one that is missing');
  });

  it('a version that a deletion here erases while it is on its way is not wanted either: our file goes out in the same cycle', async () => {
    await door.coll(S, 'files').deleteMany({});
    door.state.fileDownload = async () => {
      await door.coll(S, 'file_tombstones').insertOne({ _id: `held-${FILE}`, spaceId: S, path: FILE, deletedAt: T0, positionAt: T0, rowSeq: 1,
        contentHash: sha(THEIRS), issuer: door.instanceId });
      return false;
    };
    await door.sync();
    assert.equal(door.state.fileDownloads.length, 1, 'fixture: the version was not on its way');
    assert.deepEqual((await here()).copies, [], 'the erased version came back as a copy');
    assert.deepEqual(uploads(), [sha(OURS)], 'our file was held back by a version that nobody wants');
  });

  describe('a version that a deletion of an entry without content keeps out was not erased by it: it waits, and our file with it', () => {
    const entryDeleted = () => door.coll(S, 'file_tombstones').insertOne({ _id: `held-${FILE}`, spaceId: S, path: FILE, deletedAt: T0, positionAt: T0, rowSeq: 1,
      issuer: door.instanceId, issuedHere: true });
    const MADE = {
      'held before the cycle': entryDeleted,
      'made while the version is on its way': () => { door.state.fileDownload = async () => { await entryDeleted(); return false; }; },
    };
    for (const [when, make] of Object.entries(MADE)) {
      it(when, async () => {
        await door.coll(S, 'files').deleteMany({});
        await make();
        const counted = await notFetched();
        await door.sync();
        assert.equal(await door.coll(S, 'file_tombstones').countDocuments({ path: FILE }), 1, 'fixture: no deletion is held');
        assert.deepEqual((await here()).copies, [], 'fixture: the version was not kept out');
        assert.deepEqual(uploads(), [], 'our file was sent over a version that lies nowhere else');
        assert.equal(await notFetched(), counted + 1, 'the version that waits was not counted');
      });
    }
  });

  it('a version whose deletion cannot be decided yet waits, and our file with it', async () => {
    await door.coll(S, 'files').deleteMany({});
    await door.coll(S, 'file_tombstones').insertOne({ _id: `pending-${FILE}`, spaceId: S, path: FILE, deletedAt: T0, writtenAt: T0, settleAt: T0, pending: true,
      rowSeq: 1, contentHash: sha(THEIRS) });
    const counted = await notFetched();
    const realLstat = fsp.lstat;
    fsp.lstat = function (p, ...rest) {
      if (String(p).endsWith(`${path.sep}${FILE}`)) return Promise.reject(Object.assign(new Error(`EACCES: permission denied, lstat '${p}'`), { code: 'EACCES', syscall: 'lstat' }));
      return realLstat.call(this, p, ...rest);
    };
    try { await door.sync(); } finally { fsp.lstat = realLstat; }
    assert.deepEqual((await here()).copies, [], 'fixture: the deletion was decided, and the version fetched');
    assert.deepEqual(uploads(), [], 'our file was sent although nothing says what became of the member\'s version');
    assert.equal(await notFetched(), counted + 1, 'the version that waits was not counted');
  });

  it('control: an agreed version is replaced by our edit, whatever the member would answer to a fetch', async () => {
    await door.coll(S, 'files').updateOne({ _id: FILE }, { $set: { syncBase: { [PEER]: sha(THEIRS) } } });
    HINDRANCES['the member answers with an error'].arm();
    await door.sync();
    assert.deepEqual(uploads(), [sha(OURS)], 'our edit of the agreed version was held back');
  });

  it('control: a member this instance only sends to gets the newer file, as before', async () => {
    await door.reset({ direction: 'push' });
    door.seedPeerFile(S, FILE, THEIRS);
    fs.utimesSync(path.join(door.peerFilesRoot(S), FILE), OLDER, OLDER);
    door.writeLocalFile(S, FILE, OURS);
    await door.sync();
    assert.deepEqual(uploads(), [sha(OURS)]);
    assert.deepEqual(door.state.fileDownloads, [], 'fixture: a cycle that only sends fetched something');
  });
});
