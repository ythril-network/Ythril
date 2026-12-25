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
 * or a broken connection inside the file leg is not a refusal and stays a warning: a member with many files can need longer for its list than one request has.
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
  '423 space_held': { answer: { status: 423, body: { error: 'scripted: held', code: 'space_held' } }, outcome: 'success' },
};

/** Where the member refuses, each set up so the request is really made; `reached` is the proof. */
const FILE_LEGS = {
  'the file list': {
    async set(a) { door.state.manifest = (_req, res) => refuse(a)(res); },
    reached: () => door.state.manifestRequests.length > 0,
  },
  'the pull of file deletions': {
    async set(a) { door.state.fileTombstoneGet = (_req, res) => refuse(a)(res); },
    reached: () => door.state.fileTombstoneRequests.length > 0,
  },
  'the push of file deletions': {
    async set(a) {
      const at = new Date(Date.now() - 60_000).toISOString();
      await door.coll(FREE, 'file_tombstones').insertOne({
        _id: 'q1125-gone', spaceId: FREE, path: 'q1125/gone.txt', deletedAt: at, positionAt: at, rowSeq: 3, issuer: door.instanceId,
      });
      door.state.fileTombstonePost = (_req, res) => refuse(a)(res);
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
        await how.set(answer);
        const { verdict, historyErrors } = await run();
        assert.ok(how.reached(), 'control: the request was never made');
        assert.deepEqual(verdict, onARecordPage);
        if (outcome === 'failed') assert.ok(historyErrors.some(e => e.includes(FREE)), `the space is not named: ${JSON.stringify(historyErrors)}`);
      });
    }
  }

  it('a file list that is no JSON fails the member and names the space', async () => {
    door.state.manifest = (_req, res) => { res.status(200).type('text/html').send('<html>gateway-page-word</html>'); };
    const { verdict, historyErrors } = await run();
    assert.deepEqual(verdict, { outcome: 'failed', status: 'failed', failures: SEEDED + 1 });
    assert.ok(!historyErrors.some(e => e.includes('gateway-page-word')), 'the history quotes the page');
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
