/**
 * What a sender STORES of a member's not-carried or waiting decline, and how the stored decline is read later (Q-1123: S-R2, S-D1, S-S2, I4, S-O1).
 *
 * ## The rules (the contract the change meets)
 *
 * - **S-S2.** The reason is parsed against a closed list (`not-carried`, `waiting`); any other value is stored as `unknown` and never echoed - not
 *   on the member record, not in the history row, not in the cycle's answer.
 * - **S-R2.** A decline stored with no reason (an older sender recorded the space as `left`) is dropped once at every start, on every network type, so
 *   the member is asked again and its coded reason is learned on the next turn. A subscriber that did leave the space declines once more with no
 *   reason, and is not asked again until the next start. An older release that lifted a decline and left its reason behind is healed the same way.
 * - **S-D1.** When a decline is lifted (the member announces the space again), with a reason or without, that member's marks for the space are
 *   dropped, so a space re-created on the member is sent whole (a mark too high misses rows); the member's marks for its other spaces stay. They
 *   go too when the member dismisses the space, and already when a decline with a reason is STORED: an announcement can lift it
 *   during a turn that asks again, and a mark that turn writes then stands on a read from the start.
 * - **I4.** A stored not-carried or waiting decline is asked again once a day (a dismiss or an adoption on the member is learned without gossip);
 *   inside the day it is not asked. An answer from one of the space's own doors lifts it, also an answer that holds the space or one family, and
 *   also when another leg of the turn failed; no answer leaves it standing and listed, also while the space is held here and so is not asked for. And `sync.cycle.partial` fires on a change of the declined or held set, or when a transfer beside
 *   it reached its page bound, not every cycle; its entry lists the declined space with `reasons: { [instanceId]: reason }`, `members[]` unchanged
 *   (S-O1, I7).
 *
 * ## Red at d03b04db8
 *
 * Nothing stores a reason (`declineReasons` does not exist), a stored decline is never asked for again (neither after a day nor after an
 * upgrade), a lift keeps the marks, and the cycle with a not-carried decline is `success`, so `sync.cycle.completed` fires every cycle and
 * `sync.cycle.partial` never. The inside-the-day row passes there on purpose (a control).
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-stored-not-carried-decline-keeps-its-reason-is-asked-again-daily-and-lifts-with-its-marks-db.test.js
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { PEER, PEER_LABEL } from './_pull-door.mjs';
import { positioned, positionedTombstone, readMark } from './_b81b-positions.mjs';
import { build } from './_push-door.mjs';
import { callRoute } from './_vote-round-instance.mjs';
import { captureWebhooks } from './_webhook-capture.mjs';
import { CREW, FREE, HOUR, SENTINEL,declineOf, declinedRow, openMemberLackingASpace } from './_a-member-lacking-a-space.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();

/** A reason no release sends: what a peer could put in the answer to reach this instance's pages. */
const FOREIGN = '<img src=x onerror=alert(1)>';
/** A mark well above the sentinel: what a member's marks stand at once the space has moved for a while. */
const HIGH = 500;

let rig, door, loader, members;

/** Did the cycle ask the member for `space` at all (a page, a tombstone page, a push)? */
const askedFor = (space) => door.state.familyRequests.some(q => q.spaceId === space)
  || door.state.requests.some(q => q.spaceId === space)
  || door.state.tombstonePushes.some(p => p.spaceId === space);

/** Store a decline of CREW as an earlier cycle left it. */
function storeDecline({ reason, sinceMs = Date.now() }) {
  rig.persist((_n, m) => {
    m.declinedSpaces = [CREW];
    if (reason) m.declineReasons = { [CREW]: { reason, since: new Date(sinceMs).toISOString() } };
    else delete m.declineReasons;
  });
}

describe('a stored not-carried decline keeps its reason, is asked again daily, and lifts with its marks', { skip }, () => {
  before(async () => {
    rig = await openMemberLackingASpace('q1123stored', { files: true });
    door = rig.door;
    loader = rig.loader;
    members = (await import('../../server/dist/api/sync/members.js')).syncMembersRouter;
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await rig.seed(); });

  it('S-S2: a reason outside the closed list is stored as unknown and never echoed', async () => {
    door.state.tombstonePushRefusals[CREW] = declineOf(FOREIGN);
    const { out, row } = await door.cycle();
    rig.refusalReached();
    assert.equal(door.member().declineReasons?.[CREW]?.reason, 'unknown', `the stored reason: ${JSON.stringify(door.member().declineReasons)}`);
    assert.equal(declinedRow(row, CREW)?.reasons?.[PEER], 'unknown', `the history row's reason: ${JSON.stringify(row.declined)}`);
    for (const [where, value] of [['the member record', door.member()], ['the history row', row], ['the cycle\'s answer', out]]) {
      assert.ok(!JSON.stringify(value).includes(FOREIGN), `${where} echoes the peer's own reason text`);
    }
  });

  describe('S-R2: a decline stored with no reason, at upgrade', () => {
    /** The boot of an upgraded instance: the config read from its file. */
    const boot = () => { loader.loadConfig(); };

    it('on a network that is not pub/sub it is dropped, so the member is asked again and its reason learned', async () => {
      storeDecline({ reason: undefined });
      boot();
      door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
      await door.cycle();
      assert.ok(askedFor(CREW), 'a decline an older sender stored with no reason (as left) was kept on a club network: the space reads success for ever');
      assert.equal(door.member().declineReasons?.[CREW]?.reason, 'not-carried', 'the member\'s coded reason was not learned on the next turn');
    });

    /** A pub/sub publisher whose one subscriber is the member. */
    const asPublisher = () => rig.persist((n, m) => { n.type = 'pubsub'; delete n.origin; m.direction = 'push'; });

    it('on a pub/sub network too: a subscriber that has not accepted the space yet is asked, and its reason learned', async () => {
      asPublisher();
      storeDecline({ reason: undefined });
      boot();
      door.state.tombstonePushRefusals[CREW] = declineOf('waiting');
      const { row } = await door.cycle();
      assert.ok(askedFor(CREW), 'a publisher that stored the decline before the reasons existed never asks again: the waiting space reads as left, and the cycle as a success');
      assert.equal(door.member().declineReasons?.[CREW]?.reason, 'waiting');
      assert.equal(row.status, 'partial', `the cycle: ${JSON.stringify(row)}`);
    });

    it('a subscriber that did leave the space is asked once after a start, declines with no reason, and is left alone', async () => {
      asPublisher();
      storeDecline({ reason: undefined });
      boot();
      door.state.tombstonePushRefusals[CREW] = declineOf(undefined);
      const first = await door.cycle();
      rig.refusalReached();
      assert.deepEqual([door.member().declinedSpaces, door.member().declineReasons, first.row.status], [[CREW], undefined, 'success']);
      const asked = door.state.tombstonePushes.filter(p => p.spaceId === CREW).length;
      await door.cycle();
      assert.equal(door.state.tombstonePushes.filter(p => p.spaceId === CREW).length, asked, 'a space the subscriber left is asked for every cycle');
    });

    it('the marks of a decline dropped at the start go with it, also of one an older release lifted and left its reason behind', () => {
      const marksAfterBoot = () => { boot(); return [readMark(door, 'pushed', CREW), readMark(door, 'pushed', FREE), door.member().declineReasons]; };
      const high = () => rig.persist((_n, m) => { m.lastPosPushed = { [CREW]: HIGH, [FREE]: HIGH }; });
      storeDecline({ reason: undefined });
      high();
      assert.deepEqual(marksAfterBoot(), [undefined, HIGH, undefined], 'the space may be a new one on the member, and the rows below the kept mark are never sent');
      storeDecline({ reason: 'waiting' });
      high();
      rig.persist((_n, m) => { delete m.declinedSpaces; });   // what a release that knows only the list does when the member announces the space
      assert.deepEqual(marksAfterBoot(), [undefined, HIGH, undefined], 'a reason with no decline beside it was kept, and with it the marks of the space');
    });
  });

  /** The member announces that it carries both spaces, on the announce route. */
  async function announceBoth() {
    const res = await callRoute(members, 'post', '/networks/:networkId/members', {
      params: { networkId: door.NET }, body: { instanceId: PEER, label: PEER_LABEL, spaces: [CREW, FREE] },
      authToken: { peerInstanceId: PEER, rights: { instanceAdmin: false } },
    });
    assert.equal(res.code, 200, JSON.stringify(res.body));
  }

  describe('S-D1: lifting a decline drops that member\'s marks for the space', () => {
    it('the marks go when the decline is stored, so a turn that asks again sends the rows below them, also when the space is announced during it', async () => {
      const LOW = 'q1123-crew-below-the-mark';
      await door.coll(CREW, 'tombstones').insertOne(positionedTombstone(CREW, LOW, 'fact', SENTINEL - 1, { instanceId: door.instanceId, issuedHere: true }));
      door.state.membersAnswer = { spaces: [FREE] };   // the gossip before a turn does not lift the decline
      door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
      await door.cycle();
      rig.refusalReached();
      assert.equal(door.member().declineReasons?.[CREW]?.reason, 'not-carried', 'control: the decline was not stored');
      assert.deepEqual({ pushed: readMark(door, 'pushed', CREW), received: readMark(door, 'received', CREW) }, { pushed: undefined, received: undefined },
        'the stored decline kept the marks: a turn that asks again starts from them, and what it writes after a lift hides the rows below them for good');
      assert.ok(readMark(door, 'pushed', FREE) > 0, 'the decline of one space dropped the marks of another');

      storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });   // a day later
      delete door.state.tombstonePushRefusals[CREW];
      let announced = 0;
      door.state.family = async (req, res, family) => {
        if (req.query.spaceId === CREW && announced++ === 0) await announceBoth();
        return door.serveFamily(req, res, family);
      };
      await door.cycle();
      assert.ok(announced > 0, 'control: the space was not asked again, so nothing announced it during its turn');
      assert.deepEqual(door.member().declinedSpaces ?? [], [], 'control: the announcement did not lift the decline');
      assert.ok(door.state.received.some(t => t._id === LOW), 'the row below the old mark was never sent, and no decline is left to say so');
    });

    for (const reason of ['not-carried', 'waiting', undefined]) {
      it(`${reason ?? 'no reason'}: announced again on the announce route, the decline and the space's marks go, the other space's marks stay`, async () => {
        storeDecline({ reason });
        rig.persist((_n, m) => {
          m.lastPosPushed = { [CREW]: HIGH, [FREE]: HIGH };
          m.lastPosReceived = { [CREW]: HIGH, [FREE]: HIGH };
        });
        await announceBoth();
        assert.deepEqual(door.member().declinedSpaces ?? [], [], 'control: the announcement did not lift the decline');
        assert.equal(door.member().declineReasons?.[CREW], undefined, 'the lift left the reason behind');
        assert.deepEqual({ pushed: readMark(door, 'pushed', CREW), received: readMark(door, 'received', CREW) }, { pushed: undefined, received: undefined },
          'the lift kept the member\'s marks for the space: a space re-created on the member is never sent the rows below them');
        assert.deepEqual({ pushed: readMark(door, 'pushed', FREE), received: readMark(door, 'received', FREE) }, { pushed: HIGH, received: HIGH },
          'the lift dropped the marks of a space that was never declined');
      });
    }
  });

  describe('I4: a stored decline is asked again once a day', () => {
    it('a decline stored more than a day ago is asked again', async () => {
      storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });
      door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
      await door.cycle();
      assert.ok(askedFor(CREW), 'a decline stored a day ago was never asked again: a dismiss or an adoption on the member is learned only through gossip');
      assert.ok(askedFor(FREE), 'control: the carried space was not exchanged');
    });

    it('control: a decline stored within the day is not asked', async () => {
      storeDecline({ reason: 'not-carried', sinceMs: Date.now() - HOUR });
      await door.cycle();
      assert.ok(askedFor(FREE), 'control: the carried space was not exchanged, so the absence below means nothing');
      assert.ok(!askedFor(CREW), 'a decline stored an hour ago was asked again: every cycle asks a member for a space it does not carry');
    });

    it('asked again and exchanged, the decline goes, and with it the marks of the space', async () => {
      storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });
      door.state.membersAnswer = { spaces: [FREE] };   // it answers and does not announce the space, so only the exchange can lift the decline
      const { row } = await door.cycle();
      assert.ok(askedFor(CREW), 'control: the space was not asked again');
      assert.equal(row.status, 'success', `the cycle: ${JSON.stringify(row.errors)}`);
      assert.deepEqual(door.member().declinedSpaces ?? [], [], 'the member exchanged the space and its decline still stands: it is asked for once a day for ever');
      assert.deepEqual({ pushed: readMark(door, 'pushed', CREW), received: readMark(door, 'received', CREW) }, { pushed: undefined, received: undefined },
        'the exchange lifted the decline and kept the marks of a space that may be a new one there');
    });

    it('asked again with nothing to send and no answer about the space, the decline stands and is listed', async () => {
      rig.persist((n, m) => {
        n.type = 'pubsub'; delete n.origin; m.direction = 'push';
      });
      await door.coll(CREW, 'tombstones').deleteMany({});   // the space holds nothing to send, so no push asks the member's door
      storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });
      door.state.membersAnswer = { spaces: [FREE] };
      door.state.manifest = (req) => { req.socket.destroy(); };   // the one door left to ask, and the connection breaks: no answer, and no refusal either
      const { row } = await door.cycle();
      assert.ok(door.state.memberPosts.length > 0, 'control: the member never answered its gossip');
      assert.ok(door.state.manifestRequests.some(q => q.spaceId === CREW), 'control: the space was not asked for');
      assert.deepEqual(door.member().declinedSpaces, [CREW], 'a file route that answered nothing was read as "it carries the space now"');
      assert.equal(door.member().declineReasons?.[CREW]?.reason, 'not-carried');
      assert.deepEqual([row.status, declinedRow(row, CREW)?.reasons], ['partial', { [PEER]: 'not-carried' }], `the history row hides the space: ${JSON.stringify(row)}`);
    });

    it('due again while the space is held here: listed as declined, not as held, and counted once', async () => {
      const { heldExchangePairs, declinedExchangePairs } = await import('../../server/dist/sync/space-exchange-set.js');
      storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });
      rig.persist((_n, _m, cfg) => { cfg.pendingSpaceOp = { type: 'rename', spaceId: CREW, newId: 'q1123crew-new', startedAt: new Date().toISOString() }; });
      try {
        assert.deepEqual([heldExchangePairs().get(door.NET), declinedExchangePairs().get(door.NET)], [0, 1], 'one pair is counted by both gauges');
        const { row } = await door.cycle();
        assert.ok(!askedFor(CREW), 'control: a held space was asked for');
        assert.deepEqual([row.status, declinedRow(row, CREW)?.reasons, (row.held ?? []).map(h => h.spaceId)], ['partial', { [PEER]: 'not-carried' }, []],
          `a space the member does not carry reads as a success while it is held here: ${JSON.stringify(row)}`);
      } finally { rig.persist((_n, _m, cfg) => { delete cfg.pendingSpaceOp; }); }
    });

    it('due again while the hold shows only inside the turn (the space owes its positions): listed as declined, not as held', async () => {
      const { holdPositionsUntilDetected, releasePositionsHold } = await import('../../server/dist/sync/positions-ready.js');
      storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });
      door.state.membersAnswer = { spaces: [FREE] };
      holdPositionsUntilDetected();
      try {
        const { row } = await door.cycle();
        assert.ok(!askedFor(CREW), 'control: a space that owes its positions was asked for');
        assert.deepEqual([row.status, declinedRow(row, CREW)?.reasons, (row.held ?? []).map(h => h.spaceId)], ['partial', { [PEER]: 'not-carried' }, [FREE]],
          `the declined space reads as held only, and the cycle as a success: ${JSON.stringify(row)}`);
      } finally { releasePositionsHold(); }
    });

    /** What a member that carries the space can answer beside a clean exchange, and what the cycle then says of the space. */
    const ANSWERS_THAT_CARRY = [
      { what: 'it holds the space', held: true, script: () => { door.state.tombstonePushRefusals[CREW] = { status: 423, body: { error: 'scripted', code: 'space_held' } }; } },
      { what: 'it holds the edges family', held: true, script: async () => {
        await door.coll(CREW, 'edges').insertOne(positioned(build.edge(CREW, 'q1123-crew-e', 60), { writtenHere: true }));
        await door.raiseVersionTo(CREW, 60);
        door.state.batchUpsert = (key) => (key === 'edges' ? { status: 503, body: { error: 'scripted', code: 'edge_identity_building' } } : undefined);
      } },
      { what: 'it served its pages and failed on the push', held: false, script: () => { door.state.tombstonePushRefusals[CREW] = { status: 500 }; } },
    ];
    for (const { what, held, script } of ANSWERS_THAT_CARRY) {
      it(`due again and answered by a door of the space (${what}): the decline goes, and the space is not listed as declined`, async () => {
        storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });
        door.state.membersAnswer = { spaces: [FREE] };
        await script();
        const { row } = await door.cycle();
        assert.ok(askedFor(CREW), 'control: the space was not asked again');
        assert.deepEqual([door.member().declinedSpaces ?? [], door.member().declineReasons], [[], undefined], 'the member answered as one that carries the space, and its decline still stands');
        assert.deepEqual([declinedRow(row, CREW), (row.held ?? []).some(h => h.spaceId === CREW)], [undefined, held], `the history row: ${JSON.stringify(row)}`);
      });
    }

    for (const when of ['declined again', 'declined for the first time']) {
      it(`${when} by a sync beside the cycle, before the space's turn: listed, not left out`, async () => {
        if (when === 'declined again') storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });
        rig.persist((n) => { n.spaces = [FREE, CREW]; });
        door.state.membersAnswer = { spaces: [FREE] };
        let beside = 0;
        door.state.family = (req, res, family) => {
          if (req.query.spaceId === FREE && beside++ === 0) {
            loader.reloadConfig();   // the write beside the cycle reads the file, so what the cycle read before is a copy from here on
            storeDecline({ reason: 'not-carried' });
          }
          return door.serveFamily(req, res, family);
        };
        const { row } = await door.cycle();
        assert.ok(beside > 0 && !askedFor(CREW), 'control: the space was asked for, so the fresh decline did not come before its turn');
        assert.deepEqual([row.status, declinedRow(row, CREW)?.reasons], ['partial', { [PEER]: 'not-carried' }], `the cycle hides the space: ${JSON.stringify(row)}`);
      });
    }

    it('due again for a space this instance no longer has: listed, not silent', async () => {
      storeDecline({ reason: 'not-carried', sinceMs: Date.now() - 25 * HOUR });
      door.state.membersAnswer = { spaces: [FREE] };
      let row;
      const kept = loader.getConfig().spaces;
      rig.persist((_n, _m, cfg) => { cfg.spaces = kept.filter(s => s.id !== CREW); });
      try { ({ row } = await door.cycle()); } finally { rig.persist((_n, _m, cfg) => { cfg.spaces = kept; }); }
      assert.deepEqual([row.status, declinedRow(row, CREW)?.reasons], ['partial', { [PEER]: 'not-carried' }], `the cycle hides the space: ${JSON.stringify(row)}`);
    });

    it('a waiting space the member then dismissed (a decline with no reason) loses its marks', async () => {
      storeDecline({ reason: 'waiting', sinceMs: Date.now() - 25 * HOUR });
      door.state.tombstonePushRefusals[CREW] = declineOf(undefined);
      await door.cycle();
      rig.refusalReached();
      assert.deepEqual([door.member().declinedSpaces, door.member().declineReasons], [[CREW], undefined], 'the decline with no reason was not stored in place of waiting');
      assert.deepEqual({ pushed: readMark(door, 'pushed', CREW), received: readMark(door, 'received', CREW) }, { pushed: undefined, received: undefined },
        'the marks outlived the reason: once the member takes the space after all, the rows below them are never sent');
    });
  });

  describe('I4: sync.cycle.partial fires on a change of the declined set, not every cycle', () => {
    let hooks;
    afterEach(async () => { await hooks?.stop(); hooks = null; });

    it('two cycles with the same decline raise one partial event, which names the space with its reason', async () => {
      hooks = await captureWebhooks({
        dispatcher: await import('../../server/dist/webhooks/dispatcher.js'),
        store: await import('../../server/dist/webhooks/store.js'),
      });
      door.state.tombstonePushRefusals[CREW] = declineOf('not-carried');
      const first = await door.cycle();
      rig.refusalReached();
      assert.equal(first.row.status, 'partial', `the cycle with a not-carried decline is ${first.row.status}, not partial`);
      const [body] = await hooks.seen('sync.cycle.partial');
      const entry = (body.entry?.declined ?? []).find(d => d.spaceId === CREW);
      assert.ok(entry, `the partial event does not list ${CREW} under declined: ${JSON.stringify(body.entry)}`);
      assert.deepEqual(entry.members, [PEER], 'the event\'s members[] changed shape (I7: unchanged, the reasons beside it)');
      assert.deepEqual(entry.reasons, { [PEER]: 'not-carried' }, `the event does not say why: ${JSON.stringify(entry)}`);

      await door.cycle();
      await hooks.settle(FREE);
      assert.equal(hooks.of('sync.cycle.partial').length, 1,
        'a second cycle with the same declined set raised sync.cycle.partial again: a lasting partial pages the operator every cycle');
    });

    it('a space newly held beside the same declined set raises the event again, and so does a member that is catching up', async () => {
      hooks = await captureWebhooks({
        dispatcher: await import('../../server/dist/webhooks/dispatcher.js'),
        store: await import('../../server/dist/webhooks/store.js'),
      });
      const { announceCycle } = await import('../../server/dist/sync/cycle-webhook.js');
      const { REASONS } = await import('../../server/dist/sync/cycle-outcome.js');
      const at = new Date().toISOString();
      const cycle = (held, catchingUp = false) => announceCycle({
        network: { id: 'q1123-held-net', label: 'held' }, verdict: 'partial', status: 'partial', triggeredAt: at, completedAt: at, pulled: {}, pushed: {},
        members: [{ instanceId: PEER, label: PEER_LABEL, outcome: 'not-carried', reason: '' }], errorCount: 0, catchingUp,
        declined: [{ spaceId: CREW, members: [PEER], reasons: { [PEER]: 'not-carried' } }], ...(held ? { held } : {}),
      }, REASONS);
      const HELD = [{ spaceId: FREE, members: [PEER] }];
      cycle(undefined); cycle(undefined); cycle(HELD); cycle(HELD);
      await hooks.settle(FREE);
      assert.deepEqual(hooks.of('sync.cycle.partial').map(b => (b.entry.held ?? []).map(h => h.spaceId)), [[], [FREE]],
        'a space that stopped syncing was not said, because the declined set beside it was the same');
      cycle(HELD, true);
      await hooks.settle(FREE);
      assert.equal(hooks.of('sync.cycle.partial').length, 3, 'a transfer that reached its page bound was not said: the member still reads not-carried, as in the cycle before');
      cycle(HELD);
      await hooks.settle(FREE);
      assert.equal(hooks.of('sync.cycle.partial').length, 3, 'the end of the catch-up raised the event again, although neither set had changed');
    });
  });
});
