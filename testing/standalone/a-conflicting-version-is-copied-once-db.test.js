/**
 * A member's version of a file that conflicts with the one here is stored beside it once, not once per sync.
 *
 * ## The defect
 *
 * Two instances hold different bytes for one path and have agreed on none of them. The one that fetches keeps its own file and stores the
 * other version as a conflict copy. No agreed hash comes of that, and nothing asked whether the copy was here already: every sync fetched the
 * whole file again, stored one more copy and added one more conflict, until somebody chose a version or the disk was full.
 *
 * ## The rule (`keptConflictCopies`, `sync/file-sync.ts`)
 *
 *  1. A version that an open conflict with THIS member at THIS path keeps already, by its hash, is not fetched again. It holds on both sides
 *     of the difference: where the old file stands and where the new one does.
 *  2. Any other version is stored: the member's next one, one kept for another member, one kept for another path.
 *  3. A conflict counts only while its copy stands at its recorded path with those bytes. When somebody deleted, renamed or changed the
 *     copy by hand, the version is stored once more, so its only copy is never missing.
 *
 * Run: node --test testing/standalone/a-conflicting-version-is-copied-once-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR, LATERAL } from './_pull-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'copiedonce';
const FILE = 'plan.txt';
const HERE = 'the version that stands here';
const THERE = 'the version of the other member';
const NEXT = 'the version the other member saved after that';
const CREATED = '2026-09-01T00:00:00.000Z';

describe('a conflicting version is stored beside the local file once', { skip }, () => {
  let door;
  const root = () => door.localFilesRoot(S);
  const read = (rel) => fs.readFileSync(path.join(root(), rel), 'utf8');
  /** Every file here beside `FILE`, by name, with its text. */
  const beside = () => Object.fromEntries(fs.readdirSync(root(), { withFileTypes: true }).filter(e => e.isFile() && e.name !== FILE)
    .map(e => e.name).sort().map(n => [n, read(n)]));
  const texts = () => Object.values(beside()).sort();
  const rows = () => door.coll(S, 'conflicts').find({}).sort({ detectedAt: 1, _id: 1 }).toArray();
  const fetched = () => door.state.fileDownloads.length;
  const syncs = async (n) => { for (let i = 0; i < n; i++) await door.sync(); };

  /** A file of this instance and another version of it at the member, with no version the two ever agreed on. */
  async function differ({ here = HERE, there = THERE, author = PEER_AUTHOR } = {}) {
    door.writeLocalFile(S, FILE, here);
    await door.coll(S, 'files').insertOne(build.filemeta(S, FILE, 7, { author, createdAt: CREATED, updatedAt: CREATED, sizeBytes: here.length }));
    door.seedPeerFile(S, FILE, there);
  }
  /** The conflict of the first sync: its row, with the copy it names on disk. */
  async function firstConflict() {
    await differ();
    await door.sync();
    const [row, ...more] = await rows();
    assert.ok(row && more.length === 0 && read(row.conflictPath) === THERE, 'fixture: the first sync did not store the member\'s version as one conflict copy');
    return row;
  }

  before(async () => {
    door = await openPullDoor({ suite: 'copiedonce', spaces: [S], files: true, meta: { [S]: { suppressEmbeddings: true } } });
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.reset(); });

  for (const [side, here, there] of [['where the old file stands', 'old', 'new'], ['where the new file stands, with its old deletion on record', 'new', 'old']]) {
    it(`three syncs leave one copy, one conflict and one transfer: ${side}`, async () => {
      const self = { instanceId: door.instanceId, instanceLabel: 'Receiver' };
      await differ({ here, there, author: here === 'new' ? self : PEER_AUTHOR });
      if (here === 'new') {
        await door.coll(S, 'file_tombstones').insertOne({ _id: 'old-deletion', spaceId: S, path: FILE, deletedAt: '2026-08-01T00:00:00.000Z', positionAt: '2026-08-01T00:00:00.000Z' });
      }
      await syncs(3);
      assert.equal(read(FILE), here, 'the file that stood here was changed');
      assert.deepEqual({ copies: texts(), conflicts: (await rows()).length, transfers: fetched() }, { copies: [there], conflicts: 1, transfers: 1 });
    });
  }

  it('the next version of the member arrives as a copy of its own while the conflict is open, once, and the first one stays', async () => {
    await firstConflict();
    door.seedPeerFile(S, FILE, NEXT);
    await syncs(3);
    assert.deepEqual(texts(), [NEXT, THERE].sort(), 'the newer version is not kept beside the first, once');
    assert.equal((await rows()).length, 2);
    door.seedPeerFile(S, FILE, THERE);
    await syncs(2);
    assert.equal(fetched(), 2, 'the member went back to a version that is kept here, and it was fetched again');
  });

  const byHand = {
    deleted: { act: (abs) => fs.rmSync(abs), left: [] },
    renamed: { act: (abs) => fs.renameSync(abs, path.join(path.dirname(abs), 'kept by hand.txt')), left: [THERE] },
    changed: { act: (abs) => fs.writeFileSync(abs, 'edited by hand'), left: ['edited by hand'] },
  };
  for (const [what, { act, left }] of Object.entries(byHand)) {
    it(`a copy that somebody ${what} by hand holds nothing back: the version is stored once more, and only once`, async () => {
      const { conflictPath } = await firstConflict();
      act(path.join(root(), conflictPath));
      await syncs(3);
      assert.deepEqual(texts(), [...left, THERE].sort());
      assert.equal(fetched(), 2);
      const named = (await rows()).map(r => r.conflictPath).filter(p => fs.existsSync(path.join(root(), p)) && read(p) === THERE);
      assert.equal(named.length, 1, 'no open conflict names the copy that holds the member\'s version');
    });
  }

  it('bytes kept for another member, or for another path, do not stand in for this member\'s version', async () => {
    await differ();
    const kept = { spaceId: S, peerInstanceLabel: 'Other', detectedAt: CREATED };
    door.writeLocalFile(S, 'of-another-member.txt', THERE);
    door.writeLocalFile(S, 'of-another-path.txt', THERE);
    await door.coll(S, 'conflicts').insertMany([
      { _id: 'another-member', ...kept, originalPath: FILE, conflictPath: 'of-another-member.txt', peerInstanceId: LATERAL },
      { _id: 'another-path', ...kept, originalPath: 'other.txt', conflictPath: 'of-another-path.txt', peerInstanceId: PEER },
    ]);
    await syncs(2);
    assert.deepEqual((await rows()).filter(r => r.originalPath === FILE && r.peerInstanceId === PEER).length, 1);
    assert.equal(fetched(), 1);
  });

  it('an open conflict over the file\'s metadata names no copy and holds nothing back: the version is stored, once', async () => {
    await differ();
    await door.coll(S, 'conflicts').insertOne({ _id: 'metadata', spaceId: S, kind: 'metadata', originalPath: FILE, losing: { description: 'what stood here' }, seq: 5,
      peerInstanceId: PEER, peerInstanceLabel: 'Peer', detectedAt: CREATED });
    await syncs(2);
    assert.deepEqual(texts(), [THERE], 'the member\'s version is not kept beside the local file, once');
    assert.equal(fetched(), 1);
  });

  it('a copy that an earlier release stored many times is not stored again, and nothing of it is removed', async () => {
    const { conflictPath, ...row } = await firstConflict();
    const again = Array.from({ length: 3 }, (_, i) => `plan_2026-09-0${i + 1}T00-00-00-000Z_Peer.txt`);
    for (const p of again) door.writeLocalFile(S, p, THERE);
    await door.coll(S, 'conflicts').insertMany(again.map((p, i) => ({ ...row, _id: `earlier-${i}`, conflictPath: p, detectedAt: `2026-09-0${i + 1}T00:00:00.000Z` })));
    await syncs(2);
    assert.deepEqual(Object.keys(beside()), [conflictPath, ...again].sort());
    assert.equal(fetched(), 1);
  });
});
