/**
 * A member that refuses a space's file list or its file deletions is judged as one that refuses the space's records (Q-1125).
 *
 * ## Why
 *
 * A record page answered `403` without a code failed the member and raised its counter. The same `403` on the file list was one line in the log, and on a
 * pushed file deletion a line at debug level: the cycle read `success` while no file ever travelled.
 *
 * ## The rule
 *
 * Every row asks the record leg and the file leg the SAME answer and compares what each cycle came to, so neither expectation is written by hand. A timeout
 * or a broken connection on the file list is not a refusal and stays a warning: a member with many files can need longer for its list than one request has.
 * On the file deletions it fails the member: `no-file-travels-past-a-deletion-that-was-not-taken-db`.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-refused-file-leg-is-judged-like-a-refused-record-leg-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { CREW, FREE, SEEDED, openMemberLackingASpace } from './_a-member-lacking-a-space.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

let rig, door;

/** Answer with the status and the body of `a`, whatever the request asks for. */
const refuse = (a) => (res) => { res.status(a.status).json(a.body); };

const ANSWERS = {
  'a 403 without a code': { answer: { status: 403, body: { error: 'scripted refusal' } }, outcome: 'failed' },
  'a 500': { answer: { status: 500, body: { error: 'scripted failure' } }, outcome: 'failed' },
  '507 storage_exceeded': { answer: { status: 507, body: { error: 'scripted: no room', code: 'storage_exceeded', storageExceeded: true, limit: 'space' } }, outcome: 'failed' },
  '423 space_held': { answer: { status: 423, body: { error: 'scripted: held', code: 'space_held' } }, outcome: 'success' },
};

/** What a gateway answers with status 200, with a word that must never reach the history. */
const gatewayPage = (res) => { res.status(200).type('text/html').send('<html>gateway-page-word</html>'); };

/** Where the member gives the answer, each set up so the request is really made; `reached` is the proof. */
const FILE_LEGS = {
  'the file list': {
    async set(answer) { door.state.manifest = (_req, res) => answer(res); },
    reached: () => door.state.manifestRequests.length > 0,
  },
  'the pull of file deletions': {
    async set(answer) { door.state.fileTombstoneGet = (_req, res) => answer(res); },
    reached: () => door.state.fileTombstoneRequests.length > 0,
  },
  'the push of file deletions': {
    async set(answer) {
      const at = new Date(Date.now() - 60_000).toISOString();
      await door.coll(FREE, 'file_tombstones').insertOne({
        _id: 'q1125-gone', spaceId: FREE, path: 'q1125/gone.txt', deletedAt: at, positionAt: at, rowSeq: 3, issuer: door.instanceId,
      });
      door.state.fileTombstonePost = (_req, res) => answer(res);
    },
    reached: () => door.state.fileTombstonePosts.length > 0,
  },
};

describe('a refused file leg is judged like a refused record leg', { skip }, () => {
  before(async () => {
    rig = await openMemberLackingASpace('q1125files', { files: true });
    door = rig.door;
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => {
    await rig.seed();
    rig.persist((n) => { n.spaces = [FREE]; });
    await door.coll(FREE, 'file_tombstones').deleteMany({});
  });

  const run = async () => { const { out, row, historyErrors } = await door.cycle(); return { verdict: rig.verdictOf(out, row), historyErrors }; };

  it('control: with every answer whole the member is success', async () => {
    assert.deepEqual((await run()).verdict, { outcome: 'success', status: 'success', failures: 0 });
  });

  for (const [said, { answer, outcome }] of Object.entries(ANSWERS)) {
    for (const [leg, how] of Object.entries(FILE_LEGS)) {
      it(`${said} on ${leg} comes to what it comes to on a record page`, async () => {
        door.state.family = async (req, res, family) => { if (family === 'facts') refuse(answer)(res); else await door.serveFamily(req, res, family); };
        const onARecordPage = (await run()).verdict;
        assert.equal(onARecordPage.outcome, outcome, 'control: the record leg does not come to what the table says');

        await rig.seed();
        rig.persist((n) => { n.spaces = [FREE]; });
        await how.set(refuse(answer));
        const { verdict, historyErrors } = await run();
        assert.ok(how.reached(), 'control: the request was never made');
        assert.deepEqual(verdict, onARecordPage);
        if (outcome === 'failed') assert.ok(historyErrors.some(e => e.includes(FREE)), `the space is not named: ${JSON.stringify(historyErrors)}`);
      });
    }
  }

  // An answer counts only when it carries what was asked for. Read as an empty list, each of these would say that the member has nothing.
  const NOT_THE_MEMBERS = { 'is no JSON': gatewayPage, 'says only `ok`': (res) => { res.json({ status: 'ok' }); }, 'is null': (res) => { res.json(null); } };
  for (const [leg, how] of Object.entries(FILE_LEGS)) {
    for (const [what, answer] of Object.entries(NOT_THE_MEMBERS)) {
      it(`a 200 that ${what} on ${leg} fails the member and names the space`, async () => {
        await how.set(answer);
        const { verdict, historyErrors } = await run();
        assert.ok(how.reached(), 'control: the request was never made');
        assert.deepEqual(verdict, { outcome: 'failed', status: 'failed', failures: SEEDED + 1 });
        assert.ok(historyErrors.some(e => e.includes(FREE)), `the space is not named: ${JSON.stringify(historyErrors)}`);
        assert.ok(!historyErrors.some(e => e.includes('gateway-page-word')), 'the history quotes the page');
      });
    }
  }

  it('what the member refused on one page of deletions is said, also when the next page gets an answer nobody can read', async () => {
    const from = Date.now() - 3_600_000;
    await door.coll(FREE, 'file_tombstones').insertMany(Array.from({ length: 501 }, (_, i) => {
      const at = new Date(from + i).toISOString();
      return { _id: `q1225-gone-${i}`, spaceId: FREE, path: `q1225/gone-${i}.txt`, deletedAt: at, positionAt: at, rowSeq: 3, issuer: door.instanceId };
    }));
    let pages = 0;
    door.state.fileTombstonePost = (_req, res) => { if (++pages === 1) res.json({ applied: 498, refused: 2 }); else gatewayPage(res); };
    const { lines } = await rig.linesDuring(run);
    assert.equal(pages, 2, 'control: the deletions did not go out in two pages');
    assert.ok(lines.some(l => /the peer refused 2 /.test(l)), `nothing says that the member refused two deletions: ${JSON.stringify(lines)}`);
  });

  it('a pushed file deletion counts as taken only when the answer could be read: until every member took it, it is not pruned here', async () => {
    const taken = () => door.member().lastFileTombstoneAckedAt?.[FREE];
    rig.persist((_n, m) => { delete m.lastFileTombstoneAckedAt; });
    const push = FILE_LEGS['the push of file deletions'];
    await push.set(gatewayPage);
    await run();
    assert.ok(push.reached(), 'control: the deletion was never pushed');
    assert.equal(taken(), undefined, 'a page of a gateway was counted as the member taking the deletion');
    for (const body of [{ status: 'ok' }, null]) {
      door.state.fileTombstonePost = (_req, res) => { res.json(body); };
      await run();
      assert.equal(taken(), undefined, `${JSON.stringify(body)} says nothing about the deletion and was counted as the member taking it`);
    }
    door.state.fileTombstonePost = (_req, res) => { res.status(204).end(); };
    const { verdict } = await run();
    assert.equal(taken(), undefined, 'a 204 says nothing about the deletion and was counted as the member taking it');
    assert.equal(verdict.outcome, 'failed', 'a member whose answer says nothing about the deletion reads as synced');
    door.state.fileTombstonePost = (_req, res) => { res.status(202).json({ applied: 0 }); };
    await run();
    assert.equal(taken(), undefined, 'a 202 is no release\'s answer to a page of deletions and was counted as the member taking it');
    // The shortest answer a release gives: 5.x sends no `refused` and no `declined`.
    door.state.fileTombstonePost = (_req, res) => { res.json({ applied: 0 }); };
    await run();
    assert.ok(taken(), 'control: an answer of the member itself does not count either');
  });

  it('control: a connection that breaks on the file list does not fail a member whose records travelled', async () => {
    door.state.manifest = (req) => { req.socket.destroy(); };
    const { verdict } = await run();
    assert.ok(door.state.manifestRequests.length > 0, 'control: the list was never asked for');
    assert.deepEqual(verdict, { outcome: 'success', status: 'success', failures: 0 });
  });

  it('the refusal of one space leaves the space behind it exchanged', async () => {
    rig.persist((n) => { n.spaces = [CREW, FREE]; });
    door.state.manifest = (req, res) => {
      if (req.query.spaceId === CREW) { res.status(403).json({ error: 'scripted refusal' }); return; }
      res.json({ manifest: [], spaceId: FREE });
    };
    const { verdict } = await run();
    assert.equal(verdict.outcome, 'failed');
    assert.ok(await door.coll(FREE, 'facts').findOne({ _id: 'q1123-free-there' }), 'the space behind the refused one was not exchanged');
  });
});
