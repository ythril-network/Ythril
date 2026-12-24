/**
 * A member that does not carry one space of the network fails only that space: the other spaces move, the space is named with its reason, the cycle
 * reads `partial`, and the member is never counted failed (Q-1123: F1, F5, F6, S-R1, S-R3, S-O1, S-O2).
 *
 * ## What was true before
 *
 * An instance pushed the tombstones of a space to a member that does not carry it. The member answered a bare `403`, the push stopped early, the stop
 * reached `incomplete`, and `classifyMemberTurn` made the WHOLE member `failed`: `consecutiveFailures` rose every cycle towards PEER UNREACHABLE,
 * though every other space moved. A member that answers `423 space_declined` instead was read as a pub/sub member that LEFT the space: `success`,
 * which hides a space that never syncs behind a green cycle week after week (F1, the Q-48 symptom).
 *
 * ## The rules (the contract the change meets)
 *
 * The fake peer is the member (`_a-member-lacking-a-space.mjs`): it serves every space but answers the tombstone push of `CREW`
 * `423 { code: 'space_declined', reason }`.
 *
 * - the other space's marks advance, both ways, and its records move;
 * - the member's outcome is `not-carried` (a word of `MEMBER_OUTCOMES`), the cycle is `partial`, `consecutiveFailures` resets to 0 (S-R1);
 * - the history row lists the space under `declined` with `reasons: { [instanceId]: reason }`, `members[]` unchanged (S-O1, I7); the member
 *   record keeps `declinedSpaces` (string[]) and `declineReasons: { [spaceId]: { reason, since } }` beside it (S-D3);
 * - `runSyncForPeer`'s answer names the space and its reason (F5);
 * - `declinedExchangePairs()` (`sync/space-exchange-set.ts`, a gauge beside `heldExchangePairs`) counts the pair (F1);
 * - the stop the tombstone push reports (`tombstone-transfer.ts:191`) never reaches `incomplete` or the cycle's errors on a decline (F6);
 * - `recordDecline` logs one line naming the member, the space and the reason when the decline is first stored, and never again for it (S-O2);
 * - a member whose every space is declined and which then goes offline still reaches PEER UNREACHABLE (S-R3).
 *
 * The halves a change forgets, held here: a pub/sub member that LEFT the space (no reason) still reads `success` and declined; a bare `403` for a
 * space the member announces stays `failed` (Q-48).
 *
 * ## Red at d03b04db8
 *
 * The fake peer's coded `423` is read as a left space: the outcome is `success` (no `not-carried` word exists), the cycle is `success`, the history
 * and the member record carry no reason, `declinedExchangePairs` does not exist, no decline is logged, and a member with every space declined reads
 * `success` while offline, so its counter resets instead of reaching PEER UNREACHABLE. The marks, the `403` row and the pub/sub row pass there on
 * purpose (controls). Every case asserts the behaviour first, so a missing export is never its first red line.
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-space-a-member-does-not-carry-fails-only-that-space-and-the-cycle-is-partial-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { PEER, PEER_LABEL } from './_pull-door.mjs';
import { readMark } from './_b81b-positions.mjs';
import {
  CREW, FREE, SENTINEL, SEEDED, HOUR, declineOf, declinedRow, namesDecline, deadAddress, openMemberLackingASpace,
} from './_a-member-lacking-a-space.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

let rig, door, cycleOutcome;

describe('a space a member does not carry fails only that space, and the cycle is partial', { skip }, () => {
  before(async () => {
    rig = await openMemberLackingASpace('q1123cycle');
    door = rig.door;
    cycleOutcome = await import('../../server/dist/sync/cycle-outcome.js');
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await rig.seed(); });

  it('the scheduled door: the carried space moves, the member is not-carried, the cycle partial, the counter 0, and the space is named with its reason', async () => {
    door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
    const { out, row } = await door.cycle();
    rig.refusalReached();
    // The other space moved, both ways, and its marks advanced (green at the base too: the defect is the verdict, not the transfer).
    assert.ok(door.state.pushedRecords.some(r => r._id === 'q1123-free-here'), 'the carried space\'s record was not pushed');
    assert.ok(await door.coll(FREE, 'facts').findOne({ _id: 'q1123-free-there' }), 'the carried space\'s record was not pulled');
    assert.ok((readMark(door, 'pushed', FREE) ?? 0) > SENTINEL, `the push mark of the carried space did not advance: ${readMark(door, 'pushed', FREE)}`);
    assert.ok((readMark(door, 'received', FREE) ?? 0) > SENTINEL, `the receive mark of the carried space did not advance: ${readMark(door, 'received', FREE)}`);
    // The verdict (red at the base: success, success).
    assert.deepEqual(rig.verdictOf(out, row), { outcome: 'not-carried', status: 'partial', failures: 0 },
      'a space the member does not carry must make the member not-carried and the cycle partial (never success, which hides a space that never syncs; never failed)');
    const entry = declinedRow(row, CREW);
    assert.ok(entry, `the history row does not list ${CREW} under declined: ${JSON.stringify(row.declined)}`);
    assert.deepEqual(entry.members, [PEER], 'members[] of a declined space changed shape (S-O1: unchanged, the reasons beside it)');
    assert.deepEqual(entry.reasons, { [PEER]: 'not-carried' }, `the history row does not say why the member declined ${CREW}: ${JSON.stringify(entry)}`);
    const m = door.member();
    assert.ok((m.declinedSpaces ?? []).includes(CREW), `declinedSpaces does not hold ${CREW}: ${JSON.stringify(m.declinedSpaces)}`);
    assert.equal(m.declineReasons?.[CREW]?.reason, 'not-carried', `declineReasons does not hold the reason beside the list (S-D3): ${JSON.stringify(m.declineReasons)}`);
    assert.ok(Number.isFinite(Date.parse(m.declineReasons[CREW].since)), `declineReasons.since is not a time: ${JSON.stringify(m.declineReasons[CREW])}`);
  });

  it('the stop the tombstone push reports never reaches incomplete or the cycle\'s errors on a decline (F6)', async () => {
    door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
    const { out, row, historyErrors } = await door.cycle();
    rig.refusalReached();
    assert.equal(door.memberOf(out)?.outcome, 'not-carried', `the member's outcome: ${JSON.stringify(door.memberOf(out))}`);
    assert.equal(out.errors, 0, `a decline counted an error: ${JSON.stringify(out)}`);
    assert.deepEqual(historyErrors.filter(e => /stopped early|answered 423|did not complete/i.test(e)), [],
      `the decline reached the cycle's errors as a stopped transfer: ${JSON.stringify(row.errors)}`);
  });

  it('a decline with the reason waiting makes the cycle partial too, and says waiting', async () => {
    door.state.tombstonePushRefusals[CREW] = declineOf('waiting');
    const { out, row } = await door.cycle();
    rig.refusalReached();
    assert.deepEqual(rig.verdictOf(out, row), { outcome: 'not-carried', status: 'partial', failures: 0 });
    assert.deepEqual(declinedRow(row, CREW)?.reasons, { [PEER]: 'waiting' }, `the history row: ${JSON.stringify(row.declined)}`);
    assert.equal(door.member().declineReasons?.[CREW]?.reason, 'waiting');
  });

  it('the manual door: runSyncForPeer\'s answer names the declined space with its reason (F5)', async () => {
    door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
    const out = await door.sync();
    rig.refusalReached();
    assert.deepEqual(rig.verdictOf(out), { outcome: 'not-carried', failures: 0 }, 'the manual door read the decline otherwise than the scheduled door');
    assert.ok(namesDecline(out, CREW, 'not-carried'), `runSyncForPeer's answer does not name ${CREW} with its reason, so network_sync with a peer cannot say why: ${JSON.stringify(out)}`);
  });

  it('the gauge beside heldExchangePairs counts the declined pair (F1)', async () => {
    door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
    const { out } = await door.cycle();
    rig.refusalReached();
    assert.equal(door.memberOf(out)?.outcome, 'not-carried', 'the decline was not recorded as not-carried');
    const set = await import('../../server/dist/sync/space-exchange-set.js');
    assert.equal(typeof set.declinedExchangePairs, 'function', 'sync/space-exchange-set.js exports no declinedExchangePairs: a space that never syncs has no gauge to alert on');
    const pairs = set.declinedExchangePairs();
    assert.ok(pairs instanceof Map, 'declinedExchangePairs does not return a Map');
    assert.equal(pairs.get(door.NET), 1, `the gauge does not count the one declined (member, space) pair: ${JSON.stringify([...pairs])}`);
    assert.equal(set.heldExchangePairs().get(door.NET), 0, 'a declined pair was counted as held');
  });

  it('recordDecline logs one line naming the member, the space and the reason, once (S-O2)', async () => {
    door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
    const { lines } = await rig.linesDuring(async () => {
      await door.cycle();
      // Asked again (a stored decline is asked again once a day, I4): the same decline met a second time is not a second line.
      rig.persist((_n, m) => { if (m.declineReasons?.[CREW]) m.declineReasons[CREW].since = new Date(Date.now() - 25 * HOUR).toISOString(); });
      await door.cycle();
    });
    rig.refusalReached();
    const said = lines.filter(l => l.includes(CREW) && (l.includes(PEER) || l.includes(PEER_LABEL)) && /not-carried|not carried|does not carry/i.test(l));
    assert.equal(said.length, 1, `the decline was logged ${said.length} time(s), not once, naming the member, the space and the reason:\n  ${said.join('\n  ') || lines.join('\n  ')}`);
  });

  it('a member whose every space is declined and which then goes offline still reaches PEER UNREACHABLE (S-R3)', async () => {
    const threshold = cycleOutcome.STALE_FAILURE_THRESHOLD;
    const since = new Date().toISOString();
    const offline = await deadAddress();
    rig.persist((_n, m) => {
      m.declinedSpaces = [CREW, FREE];
      m.declineReasons = { [CREW]: { reason: 'not-carried', since }, [FREE]: { reason: 'not-carried', since } };
      m.consecutiveFailures = threshold - 1;
      m.url = offline;
    });
    try {
      const { lines } = await rig.linesDuring(() => door.cycle());
      assert.equal(door.member().consecutiveFailures ?? 0, threshold,
        'a member that answered nothing (every space declined, gossip unanswered) reset its counter: an offline member never reaches PEER UNREACHABLE');
      assert.ok(lines.some(l => l.includes('PEER UNREACHABLE')), `PEER UNREACHABLE was not logged at the threshold: ${lines.join(' | ')}`);
    } finally {
      rig.persist((_n, m) => { m.url = door.url; });
    }
  });

  it('an offline member whose declines are a day old and to which nothing is owed counts as failed too (S-R3)', async () => {
    const since = new Date(Date.now() - 25 * HOUR).toISOString();
    const offline = await deadAddress();
    rig.persist((n, m) => {
      // A subscriber this instance only pushes to, sent everything: asking it again makes no request but the file routes', whose failure is a warning.
      n.type = 'pubsub'; delete n.origin; m.direction = 'push';
      m.declinedSpaces = [CREW, FREE];
      m.declineReasons = { [CREW]: { reason: 'not-carried', since }, [FREE]: { reason: 'not-carried', since } };
      m.lastPosPushed = { [CREW]: 500, [FREE]: 500 };
      m.url = offline;
    });
    try {
      const { out, row } = await door.cycle();
      assert.deepEqual(rig.verdictOf(out, row), { outcome: 'failed', status: 'failed', failures: SEEDED + 1 },
        'asking an offline member again counted as an answer, so its failure counter was reset');
      assert.deepEqual([...(door.member().declinedSpaces ?? [])].sort(), [CREW, FREE].sort(), 'an offline member\'s declines were lifted');
    } finally {
      rig.persist((_n, m) => { m.url = door.url; });
    }
  });

  describe('the halves a change forgets', () => {
    it('a pub/sub member that LEFT the space (no reason) still reads success and declined', async () => {
      rig.persist((n, m) => { n.type = 'pubsub'; delete n.origin; m.direction = 'push'; });
      door.state.tombstonePushRefusals[CREW] = declineOf(undefined);
      const { out, row } = await door.cycle();
      rig.refusalReached();
      assert.deepEqual(rig.verdictOf(out, row), { outcome: 'success', status: 'success', failures: 0 },
        'a subscriber that left a space is not a partial cycle (the publisher goes on as before)');
      assert.ok(declinedRow(row, CREW), `the left space is not listed as declined: ${JSON.stringify(row.declined)}`);
    });

    it('a bare 403 for a space the member announces stays failed (Q-48)', async () => {
      door.state.membersAnswer = { spaces: [CREW, FREE] };
      door.state.tombstonePushRefusals[CREW] = { status: 403, body: { error: 'Forbidden' } };
      const { out, row } = await door.cycle();
      rig.refusalReached();
      assert.ok(door.state.memberPosts.length > 0, 'control: the member never announced its spaces');
      assert.deepEqual(rig.verdictOf(out, row), { outcome: 'failed', status: 'failed', failures: SEEDED + 1 },
        'a refused transfer of a space the member carries was read as a skip (Q-48)');
      assert.ok(!(door.member().declinedSpaces ?? []).includes(CREW), 'a bare 403 was stored as a decline');
    });
  });
});
