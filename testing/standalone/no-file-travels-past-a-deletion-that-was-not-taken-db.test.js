/**
 * No file travels past a deletion that was not taken.
 *
 * ## Why
 *
 * A cycle asks for a member's file deletions first and exchanges files after it. When the deletions could not be read, the files were exchanged all the
 * same: a member that holds a deletion but never held the file has no hash to refuse the bytes by, so it was given the deleted file, and kept it, because a
 * deletion it holds already is not applied a second time.
 *
 * ## The rule
 *
 *  1. The member's deletions could not be read, or it could not take ours, for a reason that passes (429, 5xx, no connection, an answer nobody can read):
 *     no file goes in either direction in this cycle, the cycle's result says so, and the log says it once for as long as it lasts.
 *  2. The member refuses the request itself (400, 403, 404): that does not pass by waiting, and the files go.
 *  3. What fails HERE is no answer of the member's that was missed: the files go.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/no-file-travels-past-a-deletion-that-was-not-taken-db.test.js
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { eacces } from './_unreadable-paths.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'delfirst';
const GONE = 'deleted-there.txt', NEW_THERE = 'new-there.txt', NEW_HERE = 'new-here.txt';

let door;
const at = (n) => new Date(Date.parse('2026-09-01T00:00:00.000Z') + n * 1000).toISOString();
const tomb = (path, n) => ({ _id: `ft-${path}`, spaceId: door.peerSide(S), path, deletedAt: at(n), positionAt: at(n), issuer: PEER, rowSeq: 3 });
const sentPaths = () => door.state.fileUploads.map(u => u.path);
/** A file of the member's, held here with its row, as an earlier exchange left it. */
async function heldFromMember(path) {
  door.writeLocalFile(S, path, `bytes of ${path}`);
  await door.coll(S, 'files').insertOne(build.filemeta(S, path, 3, { author: PEER_AUTHOR, sizeBytes: 9 }));
}

const realUnlink = fsp.unlink;
/** This instance may not remove `name`, as in a folder it has no right to write in. `chmod` cannot stage it: the test runner is root. */
function refuseTheRemovalOf(name) {
  const refused = path.join(door.localFilesRoot(S), name);
  fsp.unlink = async function refusing(target, ...rest) {
    if (path.resolve(String(target)) === refused) throw eacces(target, 'unlink');
    return realUnlink.call(this, target, ...rest);
  };
}
const allowEveryRemoval = () => { fsp.unlink = realUnlink; };

describe('no file travels past a deletion that was not taken', { skip }, () => {
  before(async () => { door = await openPullDoor({ suite: 'delfirst', spaces: [S], files: true, type: 'closed', direction: 'both' }); });
  after(async () => { await door?.close(); });
  afterEach(allowEveryRemoval);
  beforeEach(async () => {
    await door.reset();
    door.seedPeerFile(S, NEW_THERE, 'made there');
    door.writeLocalFile(S, NEW_HERE, 'made here');
  });

  /** What passes by itself, on each of the two requests about deletions. */
  const PASSES = {
    'a 503': (_req, res) => { res.status(503).json({ error: 'scripted: try again' }); },
    'a 429': (_req, res) => { res.status(429).json({ error: 'scripted: too many' }); },
    'an answer that breaks off': (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '4096' });
      res.write('{"tombstones":['); setTimeout(() => res.destroy(), 20);
    },
    'a page of a gateway': (_req, res) => { res.status(200).type('text/html').send('<html>gateway</html>'); },
  };
  const LEGS = {
    'the pull of deletions': {
      seed: () => {},
      answerWith: (answer) => { door.state.fileTombstoneGet = answer; },
      reached: () => door.state.fileTombstoneRequests.length > 0,
    },
    'the push of deletions': {
      seed: () => door.coll(S, 'file_tombstones').insertOne({ ...tomb(GONE, 1), spaceId: S, issuer: door.instanceId }),
      answerWith: (answer) => { door.state.fileTombstonePost = answer; },
      reached: () => door.state.fileTombstonePosts.length > 0,
    },
  };

  for (const [leg, how] of Object.entries(LEGS)) {
    for (const [said, answer] of Object.entries(PASSES)) {
      it(`${said} on ${leg}: no file goes in either direction, the cycle says so, and the next whole cycle brings both`, async () => {
        await how.seed();
        how.answerWith(answer);
        const first = await door.logsDuring(() => door.cycle());
        assert.ok(how.reached(), 'control: the request was never made');
        assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths()], [false, []], 'a file travelled past a deletion that was not taken');
        assert.ok(first.result.historyErrors.some(e => e.includes(S) && /files left out/.test(e)), `the result does not say that files were left out: ${JSON.stringify(first.result.historyErrors)}`);
        const saysLeftOut = (lines) => lines.filter(l => /no files are exchanged/i.test(l)).length;
        assert.equal(saysLeftOut(first.lines), 1, 'the log does not say it');
        assert.equal(saysLeftOut((await door.logsDuring(() => door.cycle())).lines), 0, 'the log says it again in the next cycle, although nothing changed');

        how.answerWith(null);
        await door.cycle();
        assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths()], [true, [NEW_HERE]]);

        how.answerWith(answer);
        assert.equal(saysLeftOut((await door.logsDuring(() => door.cycle())).lines), 1, 'the log does not say it when it begins again');

        how.answerWith(null);
        await door.cycle();   // the wait ends here, or the next case finds it said already
      });
    }

    it(`a 403 on ${leg} does not pass by waiting: the files go`, async () => {
      await how.seed();
      how.answerWith((_req, res) => { res.status(403).json({ error: 'scripted refusal' }); });
      await door.cycle();
      assert.ok(how.reached(), 'control: the request was never made');
      assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths()], [true, [NEW_HERE]]);
    });
  }

  it('a member that cannot take our deletions for a moment is not reported as whole, and is offered them again', async () => {
    // The answer of a member whose clock of deletions cannot be read yet.
    await LEGS['the push of deletions'].seed();
    door.state.fileTombstonePost = (_req, res) => { res.status(503).json({ error: 'scripted: retry it', code: 'positions_seed_unavailable' }); };
    const first = await door.cycle();
    assert.equal(door.state.fileTombstonePosts.length, 1, 'control: our deletions were not sent');
    assert.notEqual(first.history, 'success', 'the cycle reads as success, and the member did not take our deletions');
    assert.equal(door.member().lastFileTombstoneAckedAt?.[S], undefined, 'a 503 was counted as the member taking the deletions');
    door.state.fileTombstonePost = null;
    const second = await door.cycle();
    assert.equal(door.state.fileTombstonesReceived.filter(t => t._id === `ft-${GONE}`).length, 2, 'the deletion was not offered again');
    assert.ok(door.member().lastFileTombstoneAckedAt?.[S], 'the deletion the member took is not recorded as taken');
    assert.equal(second.history, 'success');
  });

  it('a member that never held a deleted file is not given it', async () => {
    // It holds the deletion without a hash; we still have the file, and cannot read its deletions in this cycle.
    await door.seedPeerFileTombstones(S, [tomb(GONE, 1)]);
    await heldFromMember(GONE);
    door.state.fileTombstoneGet = PASSES['a 503'];
    await door.cycle();
    assert.ok(!sentPaths().includes(GONE), 'the deleted file was given to the member that deleted it');
    door.state.fileTombstoneGet = null;
    await door.cycle();
    assert.deepEqual([door.localFileExists(S, GONE), sentPaths().includes(GONE)], [false, false]);
  });

  it('a deletion that fails here is no answer of the member\'s that was missed: the other files go, and the result does not say that files were left out', async () => {
    await door.seedPeerFileTombstones(S, [tomb(GONE, 1)]);
    await heldFromMember(GONE);
    refuseTheRemovalOf(GONE);
    const { historyErrors } = await door.cycle();
    assert.ok(door.localFileExists(S, GONE), 'control: the deletion was applied');
    assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths().includes(NEW_HERE)], [true, true], 'an unrelated file was held back');
    assert.ok(!historyErrors.some(e => /files left out/i.test(e)), `the result says that the files waited: ${JSON.stringify(historyErrors)}`);
    allowEveryRemoval();
    await door.cycle();   // the failure ends here, or a later case finds it said already
  });
});
