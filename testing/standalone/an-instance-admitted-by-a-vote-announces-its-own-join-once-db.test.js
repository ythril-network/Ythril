/**
 * The instance that joins a network by vote announces its own join, once, when it first sees itself admitted (Q-147, review of aff04044f).
 *
 * ## What was true before
 *
 * A join answered `vote_pending` put the inviter on the joiner's roster through the silent `pending` via, and the joiner announced nothing.
 * When the round later passed on the inviter, the joiner had no path that said so: a receiver watching that instance's joins heard nothing
 * for ever, and a re-run of join-remote skips an inviter already on the roster. The decision between the two answers also lived inside
 * `joinRemoteAct`, reached only by an integration case.
 *
 * ## What holds now
 *
 * - `recordInviterOnRoster` is join-remote's own branch: an answer of `joined` (or none) adds the inviter and announces THIS instance as
 *   joined; `vote_pending` adds the inviter silently and marks the join as not yet announced (`joinUnannouncedAs`, the label it joined under).
 * - The first answer of a peer's roster that lists this instance (`mergePeerRoster`, which every gossip pull reads) raises the one
 *   `network.member.joined` for it and clears the mark, so a second answer raises none; a roster that does not list it says nothing and keeps
 *   the mark. On every network type, a directional one included.
 *
 * ## Seen red
 *
 * On aff04044f `recordInviterOnRoster` is not exported and no sync after the vote announces the join.
 *
 * Run: node --test testing/standalone/an-instance-admitted-by-a-vote-announces-its-own-join-once-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { M3, SELF, member, tempInstance, networkOf, boot, databaseTakesCollections } from './_round-open-fixtures.mjs';
import { captureWebhooks } from './_webhook-capture.mjs';

const dir = tempInstance('ythril-q147-own-join-');
const skip = await mongoSkipReason();
const SELF_LABEL = 'the joiner';
const WHO = { instanceId: SELF, label: SELF_LABEL };
const INVITER = { instanceId: M3, label: 'inviter', url: 'https://a3.example.com', tokenHash: 'h', direction: 'both', lastSeqReceived: {} };

describe('an instance admitted by a vote announces its own join once', { skip }, () => {
  let dispatcher, store, joinRemote, introductions, loader, rig;
  before(async () => {
    const mongo = await openTestMongo('q147_own_join');
    await databaseTakesCollections(mongo);
    dispatcher = await import('../../server/dist/webhooks/dispatcher.js');
    store = await import('../../server/dist/webhooks/store.js');
    joinRemote = await import('../../server/dist/networks/join-remote-act.js');
    introductions = await import('../../server/dist/networks/member-introductions.js');
  });
  afterEach(async () => { await rig?.stop(); rig = null; });
  after(async () => { await closeTestMongo(); removeInstanceDir(dir); });

  /** A joiner with a network of `type` it has just created from the invite, no member yet. */
  const start = async (type = 'closed') => {
    await rig?.stop();
    loader = await boot(dir, { networks: [networkOf(type, [], { id: 'net-j' })], spaces: ['notes'] });
    rig = await captureWebhooks({ dispatcher, store });
    return loader.getConfig().networks.find(n => n.id === 'net-j');
  };
  const record = (net, status) => {
    assert.equal(typeof joinRemote.recordInviterOnRoster, 'function', 'networks/join-remote-act.ts exports no recordInviterOnRoster');
    joinRemote.recordInviterOnRoster(net, WHO, { ...INVITER }, status);
  };
  const peerRoster = (...ids) => ids.map(id => member(id));

  it('join-remote\'s branch: an answer of vote_pending adds the inviter silently and marks the join unannounced', async () => {
    const net = await start();
    record(net, 'vote_pending');
    assert.deepEqual(net.members.map(m => m.instanceId), [M3], 'the inviter was not recorded');
    assert.equal(net.joinUnannouncedAs, SELF_LABEL, 'the join is not marked as still to announce');
    await rig.settle('notes');
    assert.deepEqual(rig.of('network.member.joined'), [], 'a join still held by a vote was announced');
  });

  it('join-remote\'s branch: an answer of joined, or one that names no status, announces THIS instance once and marks nothing', async () => {
    for (const status of ['joined', undefined]) {
      const net = await start();
      record(net, status);
      assert.deepEqual(net.members.map(m => m.instanceId), [M3], `status ${status}: the inviter was not recorded`);
      assert.equal('joinUnannouncedAs' in net, false, `status ${status}: a join already announced is marked`);
      const [body] = await rig.seen('network.member.joined');
      assert.deepEqual([body.entry.member, body.entry.via], [{ instanceId: SELF, label: SELF_LABEL }, 'join'], `status ${status}`);
    }
  });

  it('a join held by a vote and then answered joined through another inviter announces once and clears the mark, so no later roster announces it again', async () => {
    const net = await start();
    record(net, 'vote_pending');
    joinRemote.recordInviterOnRoster(net, WHO, { ...INVITER, instanceId: 'inviter-b' }, 'joined');
    const [body] = await rig.seen('network.member.joined');
    assert.deepEqual(body.entry.member, { instanceId: SELF, label: SELF_LABEL });
    assert.equal('joinUnannouncedAs' in net, false, 'a join answered joined leaves the earlier pending mark set');
    const again = introductions.mergePeerRoster(net, SELF, M3, peerRoster(M3, SELF), []);
    assert.equal(again.changed, false, 'a roster listing this instance still found a mark to clear');
    await rig.settle('notes');
    assert.equal(rig.of('network.member.joined').length, 1, 'the join was announced a second time by the first roster that listed this instance');
  });

  it('leaving a network whose join was never announced raises no network.member.left; one announced still does', async () => {
    const roster = await import('../../server/dist/networks/roster.js');
    const net = await start();
    record(net, 'vote_pending');
    roster.announceOwnDeparture(net, WHO, 'left', 'self');
    await rig.settle('notes');
    assert.deepEqual(rig.of('network.member.left'), [], 'a departure from a join never announced was announced');
    const joined = await start();
    record(joined, 'joined');
    roster.announceOwnDeparture(joined, WHO, 'left', 'self');
    const [left] = await rig.seen('network.member.left');
    assert.deepEqual([left.entry.member, left.entry.via], [{ instanceId: SELF, label: SELF_LABEL }, 'self']);
  });

  for (const type of ['closed', 'club', 'braintree']) {
    it(`${type}: the first roster that lists this instance announces the join, and a second sync announces nothing`, async () => {
      const net = await start(type);
      record(net, 'vote_pending');
      // Not yet admitted: the inviter's roster does not list this instance.
      const notYet = introductions.mergePeerRoster(net, SELF, M3, peerRoster(M3), []);
      assert.equal(net.joinUnannouncedAs, SELF_LABEL, 'a roster that does not list this instance cleared the mark');
      assert.equal(notYet.changed, false);
      // The round passed on the inviter: its roster lists this instance.
      const first = introductions.mergePeerRoster(net, SELF, M3, peerRoster(M3, SELF), []);
      assert.equal(first.changed, true, 'the cleared mark was not reported as a change, so the caller would not save it');
      assert.equal('joinUnannouncedAs' in net, false, 'the mark stays after the announcement');
      const [body] = await rig.seen('network.member.joined');
      assert.deepEqual([body.entry.member, body.entry.via, body.network], [{ instanceId: SELF, label: SELF_LABEL }, 'join', { id: 'net-j', label: 'Net net-j' }]);
      const second = introductions.mergePeerRoster(net, SELF, M3, peerRoster(M3, SELF), []);
      assert.equal(second.changed, false, 'a second sync reported a change');
      await rig.settle('notes');
      assert.equal(rig.of('network.member.joined').length, 1, 'the join was announced more than once');
    });
  }
});
