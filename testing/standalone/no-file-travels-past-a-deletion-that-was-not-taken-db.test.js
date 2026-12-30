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
 *  2. The member refuses the request itself (400, 403, 404), or says that another try does not help (`retryable: false`, its answer about a file it
 *     cannot remove): that does not pass by waiting, and the files go.
 *  3. One deletion that cannot be applied HERE holds up no other: the rest of its page and the pages behind it are applied, its path stays out in both
 *     directions, and every other file goes. A failure of this instance's database is not one deletion's, whether it meets the member's deletions or the
 *     page of our own: no file goes in that cycle, and the cycle counts it as this instance's failure and not as the member's.
 *  4. A deletion from before positions existed is never left out unsaid. A request writes nothing in the space it reads, so until such a deletion has its
 *     place the answer is `503 positions_building`, with a cursor and without. It reads as "held": no file of the space goes, and no failure is counted. A
 *     deletion that can get no place holds nothing up. This instance places its own before it sends them; a clock that is not read is rule 3.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/no-file-travels-past-a-deletion-that-was-not-taken-db.test.js
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { MongoNetworkError } from 'mongodb';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { eacces } from './_unreadable-paths.mjs';
import { failWrites, STORE_WRITE_METHODS } from './_write-faults.mjs';
import { failTheSeedRead } from './_b81c-seed-fault.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

const S = 'delfirst';
const GONE = 'deleted-there.txt', NEW_THERE = 'new-there.txt', NEW_HERE = 'new-here.txt';
const PAGE = 500;

let door;
const at = (n) => new Date(Date.parse('2026-09-01T00:00:00.000Z') + n * 1000).toISOString();
const tomb = (path, n) => ({ _id: `ft-${path}`, spaceId: door.peerSide(S), path, deletedAt: at(n), positionAt: at(n), issuer: PEER, rowSeq: 3 });
const sentPaths = () => door.state.fileUploads.map(u => u.path);
/** The same deletion as an instance stored it before positions existed: it has none. */
const unplaced = (path, n) => { const { positionAt: _none, ...t } = tomb(path, n); return t; };
const placeAt = async (space, path) => (await door.coll(space, 'file_tombstones').findOne({ _id: `ft-${path}` }))?.positionAt;
/** A file of the member's, held here with its row, as an earlier exchange left it. */
async function heldFromMember(path) {
  door.writeLocalFile(S, path, `bytes of ${path}`);
  await door.coll(S, 'files').insertOne(build.filemeta(S, path, 3, { author: PEER_AUTHOR, sizeBytes: 9 }));
}

const realUnlink = fsp.unlink;
/** How many removals were refused since the last `refuseTheRemovalOf`. A page stops at the first one, so each is one application of a page or of a part of it. */
let refusals = 0;
/** This instance may not remove `names`, as in a folder it has no right to write in. `chmod` cannot stage it: the test runner is root. */
const refuseTheRemovalOf = (...names) => refuseTheRemovalIn(door.localFilesRoot(S), names);
/** The same for the instance whose files lie in `root`. */
function refuseTheRemovalIn(root, names) {
  const refused = new Set(names.map(name => path.join(root, name)));
  refusals = 0;
  fsp.unlink = async function refusing(target, ...rest) {
    if (refused.has(path.resolve(String(target)))) { refusals++; throw eacces(target, 'unlink'); }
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
    'a 500 that does not say whether another try helps': (_req, res) => { res.status(500).json({ error: 'scripted: internal' }); },
    'a 429': (_req, res) => { res.status(429).json({ error: 'scripted: too many' }); },
    'a 507 of a member at its storage limit': (_req, res) => { res.status(507).json({ error: 'scripted: no room', code: 'storage_exceeded', storageExceeded: true, limit: 'space' }); },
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

    for (const [said, status, body] of [
      ['a 403', 403, { error: 'scripted refusal' }],
      ['a 500 that says that another try does not help', 500, { error: 'scripted: internal', code: 'internal', retryable: false }],
    ]) {
      it(`${said} on ${leg} does not pass by waiting: the files go, and the member is shown as failed`, async () => {
        await how.seed();
        how.answerWith((_req, res) => { res.status(status).json(body); });
        const { out } = await door.cycle();
        assert.ok(how.reached(), 'control: the request was never made');
        assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths()], [true, [NEW_HERE]], 'the files wait for something that waiting does not change');
        assert.equal(door.memberOf(out)?.outcome, 'failed');
      });
    }
  }

  it('a member that cannot remove one deleted file, by its own door: the other files go in both directions, and the deletion is offered until it is taken', async () => {
    const text = 'bytes of the file that was deleted here';
    const here = { instanceId: door.instanceId, instanceLabel: 'Receiver' };
    door.seedPeerFile(S, GONE, text);
    await door.coll(door.peerSide(S), 'files').insertOne(build.filemeta(door.peerSide(S), GONE, 3, { author: here, sizeBytes: text.length }));
    await door.coll(S, 'file_tombstones').insertOne({ ...tomb(GONE, 1), spaceId: S, issuer: door.instanceId, issuedHere: true, origin: 'own',
      contentHash: createHash('sha256').update(text).digest('hex') });
    refuseTheRemovalIn(door.peerFilesRoot(S), [GONE]);
    await door.cycle();
    assert.ok(refusals > 0, 'control: the member did not try to remove the file');
    assert.equal(door.state.fileTombstonePosts[0]?.answer?.code, 500, `control: the member took the deletion: ${JSON.stringify(door.state.fileTombstonePosts)}`);
    assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths()], [true, [NEW_HERE]], 'one file the member cannot remove keeps every other file back');
    assert.ok(!door.localFileExists(S, GONE), 'the deleted file came back');
    assert.equal(door.member().lastFileTombstoneAckedAt?.[S], undefined, 'the deletion counts as taken');

    allowEveryRemoval();
    await door.cycle();
    assert.ok(door.member().lastFileTombstoneAckedAt?.[S], 'the deletion was not offered again');
    assert.deepEqual([fs.existsSync(path.join(door.peerFilesRoot(S), GONE)), door.localFileExists(S, GONE)], [false, false]);
  });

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

  /** The cycle counts what went wrong as this instance's failure, names the space and says whose database it was. */
  function assertOwnFailure({ out, history, historyErrors }) {
    assert.deepEqual([door.memberOf(out)?.outcome, history], ['local-fault', 'failed'], `the cycle does not count this instance's failure: ${JSON.stringify(historyErrors)}`);
    assert.ok(historyErrors.some(e => e.includes(S) && /this instance's database/.test(e)), `the result does not say it: ${JSON.stringify(historyErrors)}`);
  }

  it('the page of our own deletions cannot be read here: no file goes in that cycle, the failure is this instance\'s, and the next one brings both', async () => {
    const { rereadPositionClocks } = await import('../../server/dist/util/position-clock.js');
    await door.coll(S, 'file_tombstones').insertOne({ ...unplaced(GONE, 1), spaceId: S, issuer: door.instanceId });
    rereadPositionClocks(S);
    const restore = failTheSeedRead(door.mongo, S, { field: 'positionAt', error: new MongoNetworkError('scripted: connection reset') });
    let first;
    try { first = await door.cycle(); } finally { restore(); }
    assert.deepEqual([await placeAt(S, GONE), door.state.fileTombstonePosts.length], [undefined, 0], 'control: the page was read');
    assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths()], [false, []], 'a file travelled past a deletion that was not sent');
    assertOwnFailure(first);

    await door.cycle();
    assert.deepEqual([door.state.fileTombstonesReceived.map(t => t._id), door.localFileExists(S, NEW_THERE), sentPaths()], [[`ft-${GONE}`], true, [NEW_HERE]]);
  });

  it('the member refuses its deletions, and the page of our own cannot be read here: the refusal counts all the same', async () => {
    const { rereadPositionClocks } = await import('../../server/dist/util/position-clock.js');
    await door.coll(S, 'file_tombstones').insertOne({ ...unplaced(GONE, 1), spaceId: S, issuer: door.instanceId });
    rereadPositionClocks(S);
    door.state.fileTombstoneGet = (_req, res) => { res.status(403).json({ error: 'scripted refusal' }); };
    const restore = failTheSeedRead(door.mongo, S, { field: 'positionAt', error: new MongoNetworkError('scripted: connection reset') });
    let cycle;
    try { cycle = await door.cycle(); } finally { restore(); }
    assert.deepEqual([door.state.fileTombstoneRequests.length, door.state.fileTombstonePosts.length], [1, 0], 'control: the page was read, or the member was not asked');
    assert.ok(cycle.historyErrors.some(e => e.includes(S) && /file deletions pull/.test(e)), `the history does not say that the member refused: ${JSON.stringify(cycle.historyErrors)}`);
    assert.equal(door.memberOf(cycle.out)?.outcome, 'failed');
    door.state.fileTombstoneGet = null;
    await door.cycle();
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

  describe('a deletion that cannot be applied here', () => {
    const BESIDE = 'deleted-on-the-same-page.txt', LATER = 'deleted-later.txt';
    beforeEach(async () => { await heldFromMember(GONE); refuseTheRemovalOf(GONE); });

    /** GONE first, BESIDE behind it on the same page, LATER on the page behind that one. */
    const seedTwoPages = async () => {
      for (const p of [BESIDE, LATER]) await heldFromMember(p);
      const filler = Array.from({ length: PAGE - 2 }, (_, i) => tomb(`never-here-${i}.txt`, i + 3));
      await door.seedPeerFileTombstones(S, [tomb(GONE, 1), tomb(BESIDE, 2), ...filler, tomb(LATER, PAGE + 5)]);
    };

    it('the deletions behind it are applied, on its own page and on the next one, and other files go', async () => {
      await seedTwoPages();
      const { lines } = await door.logsDuring(() => door.cycle());
      assert.ok(door.localFileExists(S, GONE), 'control: the deletion was applied');
      assert.deepEqual([door.localFileExists(S, BESIDE), door.localFileExists(S, LATER)], [false, false], 'one deletion kept others from being applied');
      assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths().includes(NEW_HERE)], [true, true], 'an unrelated file was held back');
      assert.ok(lines.some(l => l.includes('File deletion pull') && l.includes('EACCES')), `the log does not say what failed: ${lines.join(' | ')}`);
      // The page of 500, and its part with this deletion after each of at most nine cuts.
      assert.ok(refusals >= 1 && refusals <= 10, `the deletion was tried ${refusals} times in one cycle`);
    });

    it('where none can be applied, one cycle tries a bounded number of times and asks the member no more often, and the next one applies all', async () => {
      const CUTS = 200;   // `MAX_PAGE_CUTS` in sync/file-sync.ts: each cut is at most two applications more
      const names = Array.from({ length: CUTS + 60 }, (_, i) => `deleted-there-${i}.txt`);
      for (const p of names) await heldFromMember(p);
      refuseTheRemovalOf(...names);
      await door.seedPeerFileTombstones(S, names.map((p, i) => tomb(p, i + 1)));
      await door.cycle();
      const asked = door.state.fileTombstoneRequests.length;
      // Without the bound it is one for each deletion and one for each cut between them: more than the bound allows, or this case shows nothing.
      assert.ok(2 * names.length - 1 > 2 * CUTS + 1, 'fixture: too few deletions to reach the bound');
      assert.ok(refusals > CUTS && refusals <= 2 * CUTS + 1, `one cycle tried ${refusals} times`);
      assert.deepEqual([sentPaths().includes(NEW_HERE), sentPaths().filter(p => names.includes(p))], [true, []], 'a deleted file was sent to the member that deleted it');

      allowEveryRemoval();
      await door.cycle();
      assert.deepEqual(names.filter(p => door.localFileExists(S, p)), [], 'a deletion that failed once was never tried again');
      assert.equal(door.state.fileTombstoneRequests.length, 2 * asked, 'the cycle in which none could be applied asked the member more often than a whole one');
    });

    for (const [what, seed] of [['does not have the file', () => {}], ['offers another file at its path', () => door.seedPeerFile(S, GONE, 'made anew under the same name')]]) {
      it(`the member ${what}: the path stays out in both directions until the deletion is applied`, async () => {
        await door.seedPeerFileTombstones(S, [tomb(GONE, 1)]);
        seed();
        await door.cycle();
        assert.ok(!door.state.fileDownloads.some(d => d.path === GONE), 'the path was fetched');
        assert.ok(!sentPaths().includes(GONE), 'the path was sent');

        allowEveryRemoval();
        await door.cycle();
        const here = await fsp.readFile(path.join(door.localFilesRoot(S), GONE), 'utf8').catch(() => null);
        assert.notEqual(here, `bytes of ${GONE}`, 'the deletion that failed once was never tried again');
        assert.ok(!sentPaths().includes(GONE), 'the deleted file was sent');
      });
    }

    it('a failure of this instance\'s database is not one deletion\'s: no file goes in that cycle, the member is not named for it, and the next cycle brings all', async () => {
      const { StoreTimeout } = await import('../../server/dist/db/write-timeout.js');
      allowEveryRemoval();
      await door.seedPeerFileTombstones(S, [tomb(GONE, 1)]);
      const methods = [...STORE_WRITE_METHODS, 'deleteOne', 'deleteMany'];
      const faults = failWrites(Object.getPrototypeOf(door.mongo.col('x')), methods);
      let first;
      try {
        for (const m of methods) faults.fail(m, `${S}_files`, new StoreTimeout('the write'), { times: 100 });
        first = await door.cycle();
        assert.ok(methods.some(m => faults.fired(m, `${S}_files`) > 0), 'fixture: no write of the removal was reached');
      } finally { faults.restore(); }
      assert.deepEqual([door.state.manifestRequests.length, sentPaths()], [0, []], 'the files were exchanged although the deletions were not applied');
      assert.ok(!first.historyErrors.some(e => /files left out/i.test(e)), `the member is named for it: ${JSON.stringify(first.historyErrors)}`);
      assertOwnFailure(first);

      await door.cycle();
      assert.deepEqual([door.localFileExists(S, GONE), door.localFileExists(S, NEW_THERE), sentPaths()], [false, true, [NEW_HERE]]);
    });
  });

  describe('a deletion stored before deletions had a place', () => {
    const PLACED = 'deleted-with-a-place.txt';
    const ours = (t) => ({ ...t, spaceId: S, issuer: door.instanceId });
    /** What the member's own housekeeping does for it. */
    const placeAtTheMember = async () => (await import('../../server/dist/files/tombstones.js')).positionLegacyFileTombstones(door.peerSide(S));

    it('the member has not placed it yet: the space waits, no failure is counted, nothing is written there, and then the deletions come with the files', async () => {
      const there = door.peerSide(S);
      await door.coll(there, 'file_tombstones').insertMany([unplaced(GONE, 1), tomb(PLACED, 2)]);
      for (const p of [GONE, PLACED]) await heldFromMember(p);
      door.member().consecutiveFailures = 0;
      const { out, historyErrors, metric } = await door.cycle();
      assert.equal(door.state.fileTombstoneRequests.length, 1, 'control: the member was not asked');
      assert.equal(await placeAt(there, GONE), undefined, 'a request wrote in the space it reads');
      assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths()], [false, []], 'a file travelled past a deletion that the member did not name');
      assert.deepEqual([door.member().consecutiveFailures ?? 0, metric.failed ?? 0], [0, 0], `the wait counts as a failure: ${JSON.stringify(historyErrors)}`);
      assert.deepEqual((out.held ?? []).map(h => h.spaceId), [S], `the result does not say that the space waits: ${JSON.stringify(out)}`);

      assert.equal(await placeAtTheMember(), 1);
      await door.cycle();
      assert.deepEqual([GONE, PLACED, NEW_THERE].map(p => door.localFileExists(S, p)), [false, false, true]);
      assert.deepEqual(sentPaths(), [NEW_HERE], 'a deleted file was offered to the member that deleted it');
    });

    for (const [asked, cursored] of [['with the cursor of a first page', true], ['without a cursor, as an older release asks', false]]) {
      it(`asked ${asked}: "not ready" and nothing written, and with its place the deletion is in the answer`, async () => {
        const { ISO_START_CURSOR } = await import('../../server/dist/util/seq-keyset.js');
        const query = new URLSearchParams({ spaceId: S, ...(cursored ? { cursor: ISO_START_CURSOR } : {}) });
        const ask = async () => { const r = await fetch(`${door.url}/api/sync/file-tombstones?${query}`); return [r.status, await r.json()]; };
        const there = door.peerSide(S);
        await door.coll(there, 'file_tombstones').insertMany([unplaced(GONE, 1), tomb(PLACED, 2)]);
        const [status, body] = await ask();
        assert.deepEqual([status, body.code, await placeAt(there, GONE)], [503, 'positions_building', undefined]);

        await placeAtTheMember();
        const [then, page] = await ask();
        assert.deepEqual([then, page.tombstones?.map(t => t._id)], [200, [`ft-${PLACED}`, `ft-${GONE}`]]);
      });
    }

    it('one that can get no place, because it carries no date, holds nothing up: the files go', async () => {
      const { deletedAt: _none, ...undated } = unplaced(GONE, 1);
      await door.coll(door.peerSide(S), 'file_tombstones').insertMany([undated, tomb(PLACED, 2)]);
      assert.equal(await placeAtTheMember(), 0, 'control: it got a place');
      await door.cycle();
      assert.deepEqual([door.localFileExists(S, NEW_THERE), sentPaths()], [true, [NEW_HERE]]);
    });

    it('one of our own goes out with the first exchange, and the member\'s answer counts for it', async () => {
      await door.coll(S, 'file_tombstones').insertOne(ours(unplaced(GONE, 1)));
      await door.cycle();
      assert.deepEqual(door.state.fileTombstonesReceived.map(t => t._id), [`ft-${GONE}`], 'our own old deletion was not sent');
      assert.equal(door.member().lastFileTombstoneAckedAt?.[S], await placeAt(S, GONE));
    });

    it('it is placed once: the next exchange leaves its place as it is, and that of the other one', async () => {
      await door.coll(S, 'file_tombstones').insertMany([unplaced(GONE, 1), tomb(PLACED, 2)].map(ours));
      await door.cycle();
      const placed = await placeAt(S, GONE);
      assert.ok(placed > at(2), `it was not placed behind the ones that have a place: ${placed}`);
      await door.cycle();
      assert.deepEqual([await placeAt(S, GONE), await placeAt(S, PLACED)], [placed, at(2)]);
    });
  });
});
