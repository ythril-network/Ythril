/**
 * A member's version of a file that conflicts with the one here is stored beside it once, not once per sync and not once per upload.
 *
 * ## The rule (`heldConflictCopies`, `sync/file-agreement.ts`), asked by both doors that bytes of a member come in by
 *
 *  1. A version that the open conflict with THIS member at THIS path keeps already, by the bytes that lie on the disk, is neither fetched nor stored
 *     again. It holds on both sides of the difference: where the old file stands and where the new one does.
 *  2. Any other version is stored: the member's next one, one kept for another member, one kept for another path.
 *  3. A copy counts only while it stands at its recorded path with those bytes. When somebody deleted, renamed or changed it by hand, or closed the
 *     conflict, the version is stored once more, so its only copy is never missing.
 *  4. A copy that was recorded for one version never counts for another, also when somebody put the other one into it by hand: the record and the page
 *     that shows it would name the wrong version.
 *  5. The version the member holds NOW is the one the conflict shows as the incoming one (`showHeldCopy`), also when the member went back to one that
 *     is kept here already: its copy takes the first place again, whatever stands at the path. Two versions the member offers at once keep their places, and
 *     a list the member was asked for before the newest copy came changes nothing.
 *  6. While a copy in an open conflict holds the version that the file's record names, the file on the disk says which version is ours, not the record: a
 *     choice that stopped before its version was in place leaves a record that names that version, over a file that is still ours. A record that names
 *     no copy is taken at its word, as without a conflict.
 *
 * Run: node --test testing/standalone/a-conflicting-version-is-copied-once-db.test.js   (requires a prior build of server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build, peerToken } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR, LATERAL } from './_pull-door.mjs';
import { openByteDoor } from './_byte-door.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'copiedonce';
const FILE = 'plan.txt';
const HERE = 'the version that stands here';
const THERE = 'the version of the other member';
const NEXT = 'the version the other member saved after that';
const CREATED = '2026-09-01T00:00:00.000Z';

describe('a conflicting version is stored beside the local file once', { skip }, () => {
  let door, bytes, idOf;
  const root = () => door.localFilesRoot(S);
  const read = (rel) => fs.readFileSync(path.join(root(), rel), 'utf8');
  /** Every file here beside `FILE`, by name, with its text. */
  const beside = () => Object.fromEntries(fs.readdirSync(root(), { withFileTypes: true }).filter(e => e.isFile() && e.name !== FILE)
    .map(e => e.name).sort().map(n => [n, read(n)]));
  const texts = () => Object.values(beside()).sort();
  const record = () => door.coll(S, 'conflicts').findOne({ _id: idOf(S, FILE, PEER) });
  /** The copies the open conflict of the member at `FILE` names, newest first. */
  const named = async () => {
    const doc = await record();
    return doc ? [doc.conflictPath, ...(doc.olderCopies ?? []).map(c => c.path)] : [];
  };
  const fetched = () => door.state.fileDownloads.length;

  /** The record of `FILE` names `text`, whatever the file holds. */
  const recordNames = (text) => door.coll(S, 'files').updateOne({ _id: FILE }, { $set: { sha256: door.sha256Of(text), sizeBytes: text.length } });

  /** A file of this instance and another version of it at the member, with no version the two ever agreed on. */
  async function differ({ here = HERE, there = THERE, author = PEER_AUTHOR } = {}) {
    door.writeLocalFile(S, FILE, here);
    await door.coll(S, 'files').insertOne(build.filemeta(S, FILE, 7, { author, createdAt: CREATED, updatedAt: CREATED, sizeBytes: here.length,
      sha256: door.sha256Of(here) }));
    door.seedPeerFile(S, FILE, there);
  }

  /** The two doors: each delivers the member's version as it stands at the member now, `n` times. */
  const DOORS = {
    'a sync that fetches': async (n) => { for (let i = 0; i < n; i++) await door.sync(); },
    'an upload of the member': async (n) => {
      const text = fs.readFileSync(path.join(door.peerFilesRoot(S), FILE));
      for (let i = 0; i < n; i++) {
        const answer = await bytes.post({ space: S, path: FILE, bytes: text, token: peerToken(PEER) });
        assert.equal(answer.code, 200, JSON.stringify(answer.body));
        assert.equal(typeof answer.body.conflict?.path, 'string', `the sender is not told that its version was kept beside ours: ${JSON.stringify(answer.body)}`);
        assert.equal(read(answer.body.conflict.path), text.toString(), 'the answer names a copy that does not hold the version');
      }
    },
  };

  before(async () => {
    door = await openPullDoor({ suite: 'copiedonce', spaces: [S], files: true, meta: { [S]: { suppressEmbeddings: true } } });
    const { createHash } = await import('node:crypto');
    door.sha256Of = (text) => createHash('sha256').update(text).digest('hex');
    bytes = await openByteDoor();
    ({ fileConflictIdFor: idOf } = await import('../../server/dist/sync/metadata-conflict.js'));
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.reset(); });

  for (const [by, deliver] of Object.entries(DOORS)) {
    /** The conflict of the first delivery: the path of its one copy. */
    const firstConflict = async () => {
      await differ();
      await deliver(1);
      const paths = await named();
      assert.ok(paths.length === 1 && read(paths[0]) === THERE, 'fixture: the first delivery did not store the member\'s version as one conflict copy');
      return paths[0];
    };

    for (const [side, here, there] of [['where the old file stands', 'old', 'new'], ['where the new file stands', 'new', 'old']]) {
      it(`${by}, three times: one copy, named once: ${side}`, async () => {
        await differ({ here, there, author: here === 'new' ? { instanceId: door.instanceId, instanceLabel: 'Receiver' } : PEER_AUTHOR });
        await deliver(3);
        assert.equal(read(FILE), here, 'the file that stood here was changed');
        assert.deepEqual({ copies: texts(), named: (await named()).length }, { copies: [there], named: 1 });
      });
    }

    it(`${by}: the next version of the member is a copy of its own, once, and the first one stays`, async () => {
      await firstConflict();
      door.seedPeerFile(S, FILE, NEXT);
      await deliver(3);
      assert.deepEqual(texts(), [NEXT, THERE].sort(), 'the newer version is not kept beside the first, once');
      assert.equal((await named()).length, 2);
      door.seedPeerFile(S, FILE, THERE);
      await deliver(2);
      assert.deepEqual(texts(), [NEXT, THERE].sort(), 'the member went back to a version that is kept here, and it was stored again');
    });

    it(`${by}: a version the member goes back to is the one the conflict shows, and the one it left stands behind it`, async () => {
      const first = await firstConflict();
      door.seedPeerFile(S, FILE, NEXT);
      await deliver(1);
      const second = (await named())[0];
      assert.ok(second !== first && read(second) === NEXT, 'fixture: the next version is not the one the conflict shows');
      door.seedPeerFile(S, FILE, THERE);
      await deliver(1);
      const shown = await record();
      assert.deepEqual([shown.conflictPath, shown.sha256, shown.size], [first, door.sha256Of(THERE), THERE.length], 'the conflict shows a version the member no longer holds');
      assert.deepEqual((shown.olderCopies ?? []).map(c => [c.path, c.sha256]), [[second, door.sha256Of(NEXT)]], 'the version it left is not kept behind it');
      await deliver(2);
      assert.deepEqual(await record(), shown, 'a version that is shown already was written to the record again');
    });

    const byHand = {
      deleted: { act: (abs) => fs.rmSync(abs), left: [] },
      renamed: { act: (abs) => fs.renameSync(abs, path.join(path.dirname(abs), 'kept by hand.txt')), left: [THERE] },
      changed: { act: (abs) => fs.writeFileSync(abs, 'edited by hand'), left: ['edited by hand'] },
      // The same size and other bytes: a look that compares sizes alone takes it for the version.
      'changed without a change of its size': { act: (abs) => fs.writeFileSync(abs, 'x'.repeat(THERE.length)), left: ['x'.repeat(THERE.length)] },
    };
    for (const [what, { act, left }] of Object.entries(byHand)) {
      it(`${by}: a copy that somebody ${what} by hand holds nothing back: the version is stored once more, and only once`, async () => {
        act(path.join(root(), await firstConflict()));
        await deliver(3);
        assert.deepEqual(texts(), [...left, THERE].sort());
        const holding = (await named()).filter(p => fs.existsSync(path.join(root(), p)) && read(p) === THERE);
        assert.equal(holding.length, 1, 'the open conflict does not name the one copy that holds the member\'s version');
      });
    }

    it(`${by}: a copy of one version, into which somebody put the next one by hand, does not count for the next one`, async () => {
      const first = await firstConflict();
      door.seedPeerFile(S, FILE, NEXT);
      fs.writeFileSync(path.join(root(), first), NEXT);
      await deliver(3);
      assert.deepEqual(texts(), [NEXT, NEXT]);
      const [newest, ...older] = await named();
      assert.ok(newest !== first && read(newest) === NEXT, 'the open conflict names no copy of its own for the next version');
      assert.deepEqual(older, [first]);
    });

    it(`${by}: the record names the version that is kept beside the file, and the file still holds ours: the file stays`, async () => {
      const first = await firstConflict();
      await recordNames(THERE);
      await deliver(2);
      assert.equal(read(FILE), HERE, 'the version of the member took the place of ours');
      assert.deepEqual({ copies: texts(), named: await named() }, { copies: [THERE], named: [first] });
    });

    it(`${by}: once the conflict is closed, the version is shown again`, async () => {
      await firstConflict();
      await door.coll(S, 'conflicts').deleteMany({});
      await deliver(2);
      assert.equal((await named()).length, 1, 'no open conflict names the member\'s version');
      assert.equal(texts().filter(t => t === THERE).length, 2, 'control: the closed conflict\'s copy stays, and one new copy is named');
    });

    it(`${by}: bytes kept for another member, or for another path, do not stand in for this member's version`, async () => {
      await differ();
      const kept = { spaceId: S, peerInstanceLabel: 'Other', detectedAt: CREATED, sha256: door.sha256Of(THERE), size: THERE.length };
      door.writeLocalFile(S, 'of-another-member.txt', THERE);
      door.writeLocalFile(S, 'of-another-path.txt', THERE);
      await door.coll(S, 'conflicts').insertMany([
        { _id: idOf(S, FILE, LATERAL), ...kept, originalPath: FILE, conflictPath: 'of-another-member.txt', peerInstanceId: LATERAL },
        { _id: idOf(S, 'other.txt', PEER), ...kept, originalPath: 'other.txt', conflictPath: 'of-another-path.txt', peerInstanceId: PEER },
      ]);
      await deliver(2);
      assert.equal((await named()).length, 1);
    });

    const NOT_ON_OFFER = {
      'whose newest copy is missing, which the page does not list': (first) => ({ $unset: { conflictPath: '', sha256: '', size: '' },
        $set: { olderCopies: [{ path: first, detectedAt: CREATED, sha256: door.sha256Of(THERE) }] } }),
      'whose copy a resolution is still to delete': (first) => ({ $set: { deleteOnlyPaths: [first] } }),
    };
    for (const [which, change] of Object.entries(NOT_ON_OFFER)) {
      it(`${by}: a record ${which} holds nothing back: the version is stored once more, and only once`, async () => {
        const first = await firstConflict();
        await door.coll(S, 'conflicts').updateOne({ _id: idOf(S, FILE, PEER) }, change(first));
        await deliver(3);
        assert.deepEqual(texts(), [THERE, THERE]);
        const [newest] = await named();
        assert.ok(newest !== first && read(newest) === THERE, 'the open conflict shows no copy that can be taken');
      });
    }

    it(`${by}: a copy whose record carries no hash, as an earlier release wrote it, counts by its bytes, also behind a newer one`, async () => {
      const first = await firstConflict();
      door.writeLocalFile(S, 'plan_newer.txt', NEXT);
      await door.coll(S, 'conflicts').updateOne({ _id: idOf(S, FILE, PEER) },
        { $set: { conflictPath: 'plan_newer.txt', olderCopies: [{ path: first, detectedAt: CREATED }] }, $unset: { sha256: '', size: '' } });
      await deliver(2);
      assert.deepEqual(texts(), [NEXT, THERE].sort());
    });
  }

  it('the record names the version kept for one member, and another member uploads the same: ours stays, and the conflict with that member shows it', async () => {
    await differ();
    await door.sync();
    await recordNames(THERE);
    door.configure({ lateral: true });
    const answer = await bytes.post({ space: S, path: FILE, bytes: Buffer.from(THERE), token: peerToken(LATERAL) });
    assert.equal(answer.code, 200, JSON.stringify(answer.body));
    assert.equal(read(FILE), HERE, 'the version of the other member took the place of ours');
    const shown = await door.coll(S, 'conflicts').findOne({ _id: idOf(S, FILE, LATERAL) });
    assert.ok(shown, 'no open conflict names the version of the other member');
    assert.deepEqual([shown.conflictPath, read(shown.conflictPath)], [answer.body.conflict?.path, THERE]);
  });

  /** `text` from a second member, for `FILE`. */
  const fromAnother = async (text) => {
    door.configure({ lateral: true });
    const answer = await bytes.post({ space: S, path: FILE, bytes: Buffer.from(text), token: peerToken(LATERAL) });
    assert.ok([200, 201, 202].includes(answer.code), JSON.stringify(answer.body));
    return answer;
  };
  for (const [which, unset] of [['', null], [' (an earlier release recorded that copy without its hash)', { sha256: '', size: '' }]]) {
    it(`the record names the version kept for one member${which}, and another member that agreed on that version sends the next one: ours stays, and the next one is kept beside it`, async () => {
      await differ();
      await door.sync();
      await recordNames(THERE);
      await door.coll(S, 'files').updateOne({ _id: FILE }, { $set: { [`syncBase.${LATERAL}`]: door.sha256Of(THERE) } });
      if (unset) await door.coll(S, 'conflicts').updateOne({ _id: idOf(S, FILE, PEER) }, { $unset: unset });
      const answer = await fromAnother(NEXT);
      assert.equal(read(FILE), HERE, 'the version of the other member took the place of ours');
      assert.equal(answer.body.conflict?.path && read(answer.body.conflict.path), NEXT, `the next version is not kept beside ours: ${JSON.stringify(answer.body)}`);
    });
  }

  it('a damaged file takes the version that its record names, also while a conflict with another version is open', async () => {
    await differ();
    await door.sync();
    door.writeLocalFile(S, FILE, 'x'.repeat(HERE.length));
    const answer = await fromAnother(HERE);
    assert.equal(read(FILE), HERE, 'the damaged file stays');
    assert.equal(answer.body.conflict, undefined, 'a version that is no other one is kept as a conflict');
    assert.deepEqual(texts(), [THERE]);
  });

  const SPELLED = ['caf\u00e9.txt', 'cafe\u0301.txt'];
  const STANDS_THERE = {
    'a file': async () => {
      door.writeLocalFile(S, SPELLED[0], HERE);
      await door.coll(S, 'files').insertOne(build.filemeta(S, SPELLED[0], 8, { author: PEER_AUTHOR, createdAt: CREATED, updatedAt: CREATED, sizeBytes: HERE.length,
        sha256: door.sha256Of(HERE) }));
    },
    'a folder': async () => { fs.mkdirSync(path.join(root(), SPELLED[0]), { recursive: true }); },
  };
  for (const [what, put] of Object.entries(STANDS_THERE)) it(`where ${what} stands, a member that lists two spellings of one name offers two versions, and a copy of one says nothing of the other`, async () => {
    const [nfc, nfd] = SPELLED;
    await put();
    const listed = [[nfc, THERE], [nfd, NEXT]];
    for (const [name, text] of listed) door.seedPeerFile(S, name, text);
    door.state.manifest = (req, res) => { res.json({ spaceId: String(req.query.spaceId), unreadable: [], unreadableTruncated: false,
      manifest: listed.map(([name, text]) => ({ path: name, sha256: door.sha256Of(text), size: text.length, modifiedAt: CREATED })) }); };
    const copies = () => Object.entries(beside()).filter(([name]) => name.normalize('NFC') !== nfc);
    await door.sync();
    assert.deepEqual(copies().map(([, text]) => text).sort(), [NEXT, THERE].sort(), 'fixture: the two versions were not stored as one copy each');
    fs.rmSync(path.join(root(), copies().find(([, text]) => text === NEXT)[0]));
    for (let i = 0; i < 2; i++) await door.sync();
    assert.deepEqual(copies().map(([, text]) => text).sort(), [NEXT, THERE].sort(), 'the version whose copy is gone was not stored again');
    const settled = await door.coll(S, 'conflicts').findOne({ _id: idOf(S, nfc, PEER) });
    assert.equal(settled?.olderCopies?.length >= 1, true, 'control: the two versions are not in one record');
    for (let i = 0; i < 2; i++) await door.sync();
    assert.deepEqual(await door.coll(S, 'conflicts').findOne({ _id: idOf(S, nfc, PEER) }), settled, 'two versions offered at once change places on every sync');
  });

  it('a conflict that is resolved while the member\'s version is on its way back stays as the resolution left it', async () => {
    const { showHeldCopy } = await import('../../server/dist/sync/file-agreement.js');
    await differ();
    await door.sync();
    const [first] = await named();
    const comesBack = () => showHeldCopy(S, FILE, { path: first, shown: false }, { instanceId: PEER, label: 'Peer' }, { size: THERE.length, sha256: door.sha256Of(THERE) });
    const at = { _id: idOf(S, FILE, PEER) };
    const behind = { conflictPath: 'plan_newer.txt', olderCopies: [{ path: first, detectedAt: CREATED }] };
    await door.coll(S, 'conflicts').updateOne(at, { $set: { ...behind, deleteOnlyPaths: [first] } });
    await comesBack();
    assert.equal((await record()).conflictPath, 'plan_newer.txt', 'a copy that a resolution is to delete is shown again');
    await door.coll(S, 'conflicts').deleteOne(at);
    await comesBack();
    assert.equal(await record(), null, 'a resolved conflict is open again');
    await door.coll(S, 'conflicts').insertOne({ ...at, spaceId: S, originalPath: FILE, peerInstanceId: PEER, peerInstanceLabel: 'Peer', detectedAt: CREATED, ...behind });
    await comesBack();
    assert.equal((await record()).conflictPath, first, 'control: a copy that the open conflict still names is shown');
  });

  it('where a folder stands, a version the member goes back to is the one the conflict shows', async () => {
    fs.mkdirSync(path.join(root(), FILE), { recursive: true });
    const shows = async (text) => {
      door.seedPeerFile(S, FILE, text);
      await door.sync();
      return read((await named())[0]);
    };
    assert.deepEqual([await shows(THERE), await shows(NEXT)], [THERE, NEXT], 'fixture: the two versions were not stored as copies');
    assert.equal(await shows(THERE), THERE, 'the conflict shows a version the member no longer holds');
    assert.deepEqual(texts(), [NEXT, THERE].sort());
  });

  /** The member's list says that it holds `text`; `meanwhile` runs after it was asked for and before it is answered. */
  const memberLists = (text, { size = text.length, meanwhile = async () => {} } = {}) => {
    door.state.manifest = async (req, res) => {
      await meanwhile();
      res.json({ spaceId: String(req.query.spaceId), unreadable: [], unreadableTruncated: false, manifest: [{ path: FILE, sha256: door.sha256Of(text), size, modifiedAt: CREATED }] });
    };
  };

  it('a version the member uploads after its list was asked for stays the one that is shown', async () => {
    const LATEST = 'the version it saved while its list was on the way';
    const upload = async (text) => {
      door.seedPeerFile(S, FILE, text);
      await DOORS['an upload of the member'](1);
    };
    await differ();
    await door.sync();
    await upload(NEXT);
    memberLists(THERE, { meanwhile: () => upload(LATEST) });
    await door.sync();
    const [newest, ...older] = await named();
    assert.deepEqual([read(newest), older.map(read)], [LATEST, [NEXT, THERE]], 'a list from before the upload changed what is shown');
    memberLists(THERE);
    await door.sync();
    assert.equal(read((await named())[0]), THERE, 'control: a list that was asked for after the upload is not followed');
  });

  it('the conflict names the size of the copy, whatever size the member lists', async () => {
    await differ();
    await door.sync();
    door.seedPeerFile(S, FILE, NEXT);
    await door.sync();
    memberLists(THERE, { size: 1 });
    await door.sync();
    const { sha256, size } = await record();
    assert.deepEqual([sha256, size], [door.sha256Of(THERE), THERE.length]);
  });

  const STANDS_AT_THE_PATH = {
    'a file': differ,
    'a folder': async () => { fs.mkdirSync(path.join(root(), FILE), { recursive: true }); door.seedPeerFile(S, FILE, THERE); },
  };
  for (const [what, put] of Object.entries(STANDS_AT_THE_PATH)) it(`a sync fetches a version once while it is kept beside ${what}`, async () => {
    await put();
    for (let i = 0; i < 3; i++) await door.sync();
    assert.deepEqual(texts(), [THERE], 'fixture: the version was not kept');
    assert.equal(fetched(), 1, 'the whole file was transferred again');
  });
});
