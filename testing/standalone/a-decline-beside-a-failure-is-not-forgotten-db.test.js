/**
 * A member's decline keeps its two consequences when something else goes wrong in the same turn: the marks go with it, and the history names it.
 *
 * ## Why
 *
 * - **The marks (Q-1168).** A decline with a reason forgets how far this instance had sent and read the space, because the member may carry a new, empty one
 *   later. A `not-carried` from a member that announces an unknown space is judged a failure instead, and that branch forgot nothing: the new space was
 *   sent from the old mark on, and the older records never arrived.
 * - **The name (Q-1148).** Once a day a declined space stands among the spaces to ask again. When this instance's store stopped answering earlier in the
 *   turn, the loop skipped the space without reading its decline, and the history read as if the member had accepted it.
 *
 * ## The guard a hand-written copy drops
 *
 * The records have to lie BELOW the mark. One above it travels with or without the mark, so such a case passes on the broken code.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-decline-beside-a-failure-is-not-forgotten-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { injectStoreFault } from './_write-faults.mjs';
import { build } from './_push-door.mjs';
import { PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { positioned, readMark } from './_b81b-positions.mjs';
import { CREW, FREE, SEEDED, SENTINEL, HOUR, declineOf, declinedRow, openMemberLackingASpace } from './_a-member-lacking-a-space.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

/** The name the member announces and this network does not know: it turns a `not-carried` into a failure. */
const OWN_NAME = 'q1168crew-own-name';
/** How far the space had been sent and read before the member lost it: above both old records, below the tombstone the rig owes the member (50). */
const OLD_MARK = 40;
const OLD_POSITION = 20;

let rig, door, proto, forgetPositionsReady;

describe('forgetting the marks beside a decline that is not stored', () => {
  it('says whether there was a mark, so a state that lasts writes the config once and not every cycle; a stored decline and other marks stay', async () => {
    const { forgetMarksWithoutDecline } = await import('../../server/dist/sync/stored-decline.js');
    assert.equal(typeof forgetMarksWithoutDecline, 'function', 'nothing forgets the marks of a space whose decline is not stored');
    const declineReasons = { 'net-id': { reason: 'not-carried', since: '2026-12-20T00:00:00.000Z' } };
    const lost = { instanceId: 'p1', declinedSpaces: ['net-id'], declineReasons, lastPosPushed: { mine: 9, other: 7 }, lastPosReceived: { mine: 9 } };
    const beside = { instanceId: 'p2', lastPosPushed: { mine: 5 } };
    const net = { id: 'n1', spaces: ['mine', 'other'], spaceMap: { 'net-id': 'mine' }, members: [lost, beside], pendingRounds: [] };
    assert.equal(forgetMarksWithoutDecline(net, lost, 'net-id'), true);
    assert.deepEqual([lost.lastPosPushed, lost.lastPosReceived, beside.lastPosPushed], [{ other: 7 }, {}, { mine: 5 }]);
    assert.deepEqual([lost.declinedSpaces, lost.declineReasons], [['net-id'], declineReasons]);
    assert.equal(forgetMarksWithoutDecline(net, lost, 'net-id'), false, 'with no mark left there is nothing to write');
  });
});

describe('a decline beside a failure keeps its consequences', { skip }, () => {
  before(async () => {
    rig = await openMemberLackingASpace('q1168decline');
    door = rig.door;
    ({ forgetPositionsReady } = await import('../../server/dist/sync/positions-ready.js'));
    proto = Object.getPrototypeOf(door.mongo.col('ythril_counters'));
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await rig.seed(); });

  describe('Q-1168: the marks of a space the member does not carry, although the decline is judged a failure', () => {
    beforeEach(async () => {
      const me = { instanceId: door.instanceId, instanceLabel: 'Receiver' };
      await door.coll(CREW, 'facts').insertOne(positioned(build.fact(CREW, 'q1168-old-here', OLD_POSITION, { author: me }), { writtenHere: true }));
      await door.seedPeerRecords(CREW, 'facts', [positioned(build.fact(CREW, 'q1168-old-there', OLD_POSITION, { author: PEER_AUTHOR }))]);
      rig.persist((_n, m) => { m.lastPosPushed[CREW] = OLD_MARK; m.lastPosReceived[CREW] = OLD_MARK; });
      door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
      door.state.membersAnswer = { spaces: [FREE, OWN_NAME] };
    });

    it('the turn still fails and names the unknown space, and nothing is stored as declined', async () => {
      const { out, row, historyErrors } = await door.cycle();
      rig.refusalReached();
      assert.deepEqual(rig.verdictOf(out, row), { outcome: 'failed', status: 'failed', failures: SEEDED + 1 });
      assert.ok(historyErrors.some(e => e.includes(OWN_NAME)), `the unknown space is not named: ${JSON.stringify(historyErrors)}`);
      assert.equal(door.member().declinedSpaces, undefined, 'a decline judged a failure was stored');
    });

    it('both marks of that space go, and the marks of the space beside it move on', async () => {
      await door.cycle();
      rig.refusalReached();
      assert.deepEqual({ pushed: readMark(door, 'pushed', CREW), received: readMark(door, 'received', CREW) }, { pushed: undefined, received: undefined },
        'the member does not carry the space, and the marks say how far it had been exchanged');
      assert.ok(readMark(door, 'pushed', FREE) > SENTINEL && readMark(door, 'received', FREE) > SENTINEL, 'the marks of the carried space did not move');
    });

    it('when the member then carries a new space under that id, the records below the old marks travel both ways', async () => {
      await door.cycle();
      rig.refusalReached();
      delete door.state.tombstonePushRefusals[CREW];
      door.state.membersAnswer = { spaces: [FREE, CREW] };
      await door.cycle();
      assert.ok(door.state.pushedRecords.some(r => r._id === 'q1168-old-here'), 'a record below the old mark never reached the new, empty space');
      assert.ok(await door.coll(CREW, 'facts').findOne({ _id: 'q1168-old-there' }), 'a record of the member below the old mark was never read');
    });
  });

  describe('Q-1148: a declined space that is due is named although this instance\'s store went down before it', () => {
    /** One cycle in which the store fails at `FREE`, the first space, before `CREW` is reached. */
    async function cycleWithTheStoreDownAtTheFirstSpace() {
      rig.persist((n) => { n.spaces = [FREE, CREW]; });
      forgetPositionsReady(FREE);
      const fault = await injectStoreFault(proto, ['findOne'], 'ythril_counters');
      try { return await door.cycle(); } finally {
        fault.restore();
        forgetPositionsReady(FREE);
        assert.ok(fault.fired() > 0, 'fixture check: the store never failed');
      }
    }
    const marksOfCrew = () => ({ pushed: readMark(door, 'pushed', CREW), received: readMark(door, 'received', CREW) });

    it('the history names the space with its reason, and no mark moves', async () => {
      const since = new Date(Date.now() - 48 * HOUR).toISOString();
      rig.persist((_n, m) => { m.declinedSpaces = [CREW]; m.declineReasons = { [CREW]: { reason: 'not-carried', since } }; });
      const { out, row } = await cycleWithTheStoreDownAtTheFirstSpace();
      assert.equal(door.memberOf(out)?.outcome, 'local-fault', 'control: the turn did not end as this instance\'s own fault');
      assert.deepEqual(declinedRow(row, CREW)?.reasons, { [PEER]: 'not-carried' }, `the row does not name the declined space: ${JSON.stringify(row.declined)}`);
      assert.deepEqual(marksOfCrew(), { pushed: SENTINEL, received: SENTINEL });
      assert.equal(door.state.tombstonePushes.length, 0, 'the member was asked for the space while this instance\'s store was down');
    });

    it('an unknown space the member announces does not turn this instance\'s own fault into a failure of the member', async () => {
      const since = new Date(Date.now() - 48 * HOUR).toISOString();
      rig.persist((_n, m) => { m.declinedSpaces = [CREW]; m.declineReasons = { [CREW]: { reason: 'not-carried', since } }; });
      door.state.membersAnswer = { spaces: [FREE, OWN_NAME] };
      const { out, row } = await cycleWithTheStoreDownAtTheFirstSpace();
      assert.ok(door.state.memberPosts.length > 0, 'control: the member never announced its spaces');
      assert.equal(door.memberOf(out)?.outcome, 'local-fault', 'the member was not asked for the space, and reads as failed over it');
      assert.deepEqual(declinedRow(row, CREW)?.reasons, { [PEER]: 'not-carried' }, `the row does not name the declined space: ${JSON.stringify(row.declined)}`);
    });

    it('control: a space without a decline is skipped without an entry', async () => {
      const { row } = await cycleWithTheStoreDownAtTheFirstSpace();
      assert.equal(declinedRow(row, CREW), undefined);
      assert.deepEqual(marksOfCrew(), { pushed: SENTINEL, received: SENTINEL });
    });
  });
});
