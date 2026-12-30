/**
 * Past a storage limit every write that makes a space bigger is refused with one answer, on REST and on MCP, and stores nothing (Q-982).
 *
 * ## What it holds
 *
 * - Each row of `_storage-limit-writes.mjs` is sent to a space that is past its own limit (`maxGiB`), and again while the instance is past its limit
 *   (`storage.total`). Both times it is refused `507` with `code: 'storage_exceeded'`, the limit that was met, what it would take and what is allowed,
 *   and a sentence that names what is full. The record, the type or the space it would have made is not there afterwards.
 * - The same rows succeed once there is no limit. Without this a row whose body no door ever takes would look refused for the limit.
 * - A limit is the space's own: while one space is full, the one beside it takes a save.
 * - `POST /api/<tool>` answers as the other two doors do.
 *
 * ## Why a table and not a case per door
 *
 * The limit was enforced by the doors that remembered it, each with an answer of its own, so an entity passed where a fact was refused. One table, held
 * to the mounted routes by `every-write-that-makes-a-space-bigger-asks-for-room.test.js`, is what a new door cannot stay out of.
 *
 * Run: node --test testing/standalone/a-write-past-a-storage-limit-answers-507-on-every-door-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { BESIDE, openStorageLimitDoors, S, writesOf } from './_storage-limit-doors.mjs';

const skip = await mongoSkipReason();
/** One byte: whatever stands in the space is past it. */
const ONE_BYTE = 2 ** -30;

/** The two limits, each with how it is set and taken away, and the words its refusal names what is full with. */
const LIMITS = [
  { key: 'space', limit: 'space', full: new RegExp(`Space '${S}'`), title: 'the space is past its own limit',
    set: (cfg) => { cfg.spaces.find(s => s.id === S).maxGiB = ONE_BYTE; }, unset: (cfg) => { delete cfg.spaces.find(s => s.id === S).maxGiB; } },
  { key: 'instance', limit: 'total', full: /instance/i, title: 'the instance is past its limit',
    set: (cfg) => { cfg.storage = { total: { softLimitGiB: ONE_BYTE, hardLimitGiB: ONE_BYTE } }; }, unset: (cfg) => { delete cfg.storage; } },
];

describe('a write past a storage limit answers 507 on every door (real routes, real MCP, real MongoDB)', { skip, timeout: 300_000 }, () => {
  let d;
  before(async () => { d = await openStorageLimitDoors({ suite: 'storage-limit-doors', rounds: [...LIMITS.map(l => l.key), 'room'] }); });
  after(async () => { await d?.close(); });

  function assertRefused(answer, { limit, full }) {
    const said = answer.text.slice(0, 400);
    assert.ok(answer.refused, `it was taken: ${said}`);
    if (answer.status !== undefined) assert.equal(answer.status, 507, said);
    const { error, usedGiB, limitGiB, code, storageExceeded, limit: met } = answer.body;
    assert.deepEqual({ code, storageExceeded, limit: met }, { code: 'storage_exceeded', storageExceeded: true, limit }, said);
    assert.ok(usedGiB > limitGiB, `what it would take is not above what is allowed: ${said}`);
    assert.match(error, full, 'the sentence does not say what is full');
  }

  for (const at of LIMITS) {
    describe(`while ${at.title}`, () => {
      before(() => d.loader.mutateConfig(at.set));
      after(() => d.loader.mutateConfig(at.unset));

      for (const { title, write, door, mark } of writesOf(at.key, (w) => at.key === 'instance' || !w.makesTheSpace)) {
        it(title, async () => {
          assertRefused(await d.through(door, write, mark, at.key), at);
          assert.equal(await d.isStored(write, mark, door), false, 'it was refused and is stored all the same');
        });
      }

      it('the tool over REST, POST /api/save_fact', async () => {
        const a = await d.send({ route: 'POST /api/save_fact' }, { body: { space: S, fact: `over-rest-${at.key}`, checkDuplicates: false } }, at.key);
        // This door answers `{ ok, error, code, data }`: what the tool says beside its sentence is in `data`.
        assertRefused({ refused: a.status >= 400, status: a.status, body: { ...a.body?.data, error: a.body?.error }, text: a.text }, at);
        assert.equal(await d.door.coll(S, 'facts').findOne({ fact: `over-rest-${at.key}` }), null);
      });

      it(at.key === 'space' ? 'the space beside it takes a save' : 'no space takes a save', async () => {
        const a = await d.send({ route: 'POST /api/brain/spaces/:spaceId/facts' }, { params: { spaceId: BESIDE }, body: { fact: `beside-${at.key}` } }, at.key);
        assert.equal(a.status < 300, at.key === 'space', `${a.status} ${a.text.slice(0, 200)}`);
      });
    });
  }

  describe('with no limit', () => {
    for (const { title, write, door, mark } of writesOf('room')) {
      it(title, async () => {
        const answer = await d.taken(door, write, mark, 'room');
        assert.equal(await d.isStored(write, mark, door), true, `it was taken and is not stored: ${answer.text.slice(0, 400)}`);
      });
    }
  });
});
