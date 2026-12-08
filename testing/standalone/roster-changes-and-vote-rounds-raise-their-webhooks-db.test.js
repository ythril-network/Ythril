/**
 * A member joining, leaving or being ejected, and a vote round opening or concluding, raise their webhooks from the one place each
 * happens (Q-147).
 *
 * ## What was true before
 *
 * Roster changes were pushes and splices at nine sites, vote rounds were opened in `round-local-state.ts` and recorded concluded in
 * `round-outcomes.ts`, and none of them told a webhook: an operator could not alert on an ejected member or a vote waiting for them.
 *
 * ## What holds now
 *
 * - `admitToRoster` adds a member and raises `network.member.joined`; `takeOffRoster` removes one and raises `network.member.left` or
 *   `network.member.ejected` by its cause; a parent recorded by a re-parent is admitted silently (it is no join). Each entry carries the
 *   member's id and label and how it happened (`via`), and no URL or token hash.
 * - A real site goes through it: removing a member of a club by the operator's act raises `ejected` via `admin`.
 * - `openRoundHere` and `adoptPeerRound` raise `vote.round.opened` (with `proposedHere` true for ours, false for an adopted one);
 *   `recordRoundOutcome` raises `vote.round.concluded` once per round, with its outcome: a second record of the same round raises nothing.
 * - Each envelope carries the catalogue's four fields and `network`, and no `spaceId`.
 * - An emit that throws inside the dispatcher reaches none of them: the member is still added and removed, the round still stored and
 *   recorded.
 *
 * ## Seen red
 *
 * On 2d9b14d72 `networks/roster.ts` does not exist and no round or member event is raised.
 *
 * Run: node --test testing/standalone/roster-changes-and-vote-rounds-raise-their-webhooks-db.test.js
 * (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { removeInstanceDir } from './_vote-round-instance.mjs';
import { M1, M2, M3, SELF, ADMIN, member, tempInstance, networkOf, boot, databaseTakesCollections, route } from './_round-open-fixtures.mjs';
import { captureWebhooks, networkEnvelope } from './_webhook-capture.mjs';

const dir = tempInstance('ythril-q147-roster-');
const skip = await mongoSkipReason();
const NET = { id: 'net-1', label: 'Net net-1' };
const SOLO = { id: 'net-solo', label: 'Net net-solo' };

describe('roster changes and vote rounds raise their webhooks', { skip }, () => {
  let dispatcher, store, catalogue, roster, rounds, outcomes, memberActs, networkActs, introductions, governance, retention, notify, loader, rig;
  before(async () => {
    const mongo = await openTestMongo('q147_roster');
    await databaseTakesCollections(mongo);
    dispatcher = await import('../../server/dist/webhooks/dispatcher.js');
    store = await import('../../server/dist/webhooks/store.js');
    rounds = await import('../../server/dist/networks/round-local-state.js');
    outcomes = await import('../../server/dist/networks/round-outcomes.js');
    memberActs = await import('../../server/dist/networks/member-acts.js');
    networkActs = await import('../../server/dist/networks/network-acts.js');
    introductions = await import('../../server/dist/networks/member-introductions.js');
    governance = await import('../../server/dist/sync/governance.js');
    retention = await import('../../server/dist/sync/vote-round-retention.js');
    notify = await import('../../server/dist/api/notify.js');
    catalogue = await import('../../server/dist/webhooks/event-catalogue.js').catch(() => null);
    roster = await import('../../server/dist/networks/roster.js').catch(err => ({ missing: err }));
  });
  afterEach(async () => { dispatcher?.setNetworkEmitFaultForTest?.(null); await rig?.stop(); rig = null; });
  after(async () => { await closeTestMongo(); removeInstanceDir(dir); });

  const row = (id) => { assert.ok(catalogue, 'webhooks/event-catalogue.js is not built'); return catalogue.catalogueRow(id); };
  const need = (name) => { assert.equal(typeof roster[name], 'function', `networks/roster.ts exports no ${name}: ${roster.missing?.message ?? ''}`); return roster[name]; };
  const start = async () => {
    loader = await boot(dir, { networks: [networkOf('club', [M1, M2]), networkOf('club', [], { id: SOLO.id })], spaces: ['notes'] });
    rig = await captureWebhooks({ dispatcher, store });
    return loader.getConfig().networks.find(n => n.id === NET.id);
  };
  const future = () => new Date(Date.now() + 3_600_000).toISOString();
  /**
   * A round as a peer could hand it over, carrying everything the events must leave out: casts, a pending member with its token hash and
   * URL, and a subject URL. Each secret is one marker text, so a body that leaks any of them is caught by `noLeak`.
   */
  const round = (over = {}) => ({
    roundId: `r-${Math.random().toString(36).slice(2)}`, type: 'remove', subjectInstanceId: M2, subjectLabel: 'ma2', subjectUrl: 'https://subject-url-marker.example.com',
    openedAt: new Date().toISOString(), deadline: future(),
    votes: [{ instanceId: M1, vote: 'yes', castAt: '2026-01-02T03:04:05.000Z' }],
    pendingMember: member(M3, { url: 'https://pending-url-marker.example.com', tokenHash: 'pending-token-hash-marker' }),
    ...over,
  });
  const LEAKED = /subject-url-marker|pending-url-marker|pending-token-hash-marker|castAt|"vote"|pendingMember|votes|tokenHash/;
  const noLeak = (body) => assert.doesNotMatch(JSON.stringify(body), LEAKED, `${body.event}: the entry carries a cast, a pending member, a URL or a token hash`);

  it('admitting a member raises network.member.joined with the member and how it came, and no credential', async () => {
    const net = await start();
    need('admitToRoster')(net, member(M3), 'admin');
    assert.ok(net.members.some(m => m.instanceId === M3), 'the member was not added');
    const [body] = await rig.seen('network.member.joined');
    networkEnvelope(assert, body, row('network.member.joined'), NET);
    assert.deepEqual(body.entry.member, { instanceId: M3, label: 'ma3' });
    assert.equal(body.entry.via, 'admin');
    assert.match(body.entry.at, /^\d{4}-\d{2}-\d{2}T/);
    assert.equal(JSON.stringify(body).includes('example.com') || 'tokenHash' in body.entry.member, false, 'the entry carries the member\'s URL or token hash');
  });

  it('a parent recorded by a re-parent is admitted without a join event', async () => {
    const net = await start();
    need('admitToRoster')(net, member(M3), 'reparent');
    assert.ok(net.members.some(m => m.instanceId === M3), 'the parent was not recorded');
    await rig.settle('notes');
    assert.deepEqual(rig.of('network.member.joined'), [], 'a re-parent was announced as a join');
  });

  it('taking a member off raises left or ejected by its cause, and the member is gone', async () => {
    const net = await start();
    const takeOff = need('takeOffRoster');
    takeOff(net, M1, 'left', 'notice');
    takeOff(net, M2, 'ejected', 'round');
    assert.deepEqual(net.members.map(m => m.instanceId), []);
    const [left] = await rig.seen('network.member.left');
    const [ejected] = await rig.seen('network.member.ejected');
    networkEnvelope(assert, left, row('network.member.left'), NET);
    networkEnvelope(assert, ejected, row('network.member.ejected'), NET);
    assert.deepEqual([left.entry.member.instanceId, left.entry.via], [M1, 'notice']);
    assert.deepEqual([ejected.entry.member.instanceId, ejected.entry.via], [M2, 'round']);
  });

  it('the operator removing a club member goes through the roster and raises ejected via admin', async () => {
    await start();
    const res = memberActs.removeMemberAct(NET.id, M1);
    assert.equal(res.status, 204, JSON.stringify(res));
    const [body] = await rig.seen('network.member.ejected');
    assert.deepEqual([body.entry.member.instanceId, body.entry.via], [M1, 'admin']);
  });

  it('opening a round here and adopting a peer\'s raise vote.round.opened, telling ours from adopted', async () => {
    const net = await start();
    const ours = rounds.openRoundHere(net, round());
    const theirs = rounds.adoptPeerRound(net, round({ subjectInstanceId: M1, subjectLabel: 'ma1', proposedHere: true }));
    const bodies = await rig.seen('vote.round.opened', 2);
    for (const b of bodies) { networkEnvelope(assert, b, row('vote.round.opened'), NET); noLeak(b); }
    const byId = new Map(bodies.map(b => [b.entry.roundId, b.entry]));
    assert.deepEqual(
      { type: byId.get(ours.roundId)?.type, subject: byId.get(ours.roundId)?.subject, proposedHere: byId.get(ours.roundId)?.proposedHere },
      { type: 'remove', subject: { instanceId: M2, label: 'ma2' }, proposedHere: true },
    );
    assert.equal(byId.get(theirs.roundId)?.proposedHere, false, 'an adopted round was announced as proposed here');
    for (const e of byId.values()) for (const k of ['openedAt', 'deadline']) assert.match(e[k], /^\d{4}-\d{2}-\d{2}T/, `entry.${k}`);
  });

  it('recording a round\'s outcome raises vote.round.concluded once, with the outcome', async () => {
    const net = await start();
    const r = round({ concluded: true, outcome: 'vetoed', concludedAt: new Date().toISOString() });
    outcomes.recordRoundOutcome(net, r, Date.now());
    outcomes.recordRoundOutcome(net, r, Date.now());
    const [body] = await rig.seen('vote.round.concluded');
    await rig.settle('notes');
    assert.equal(rig.of('vote.round.concluded').length, 1, 'a round recorded twice was announced twice');
    networkEnvelope(assert, body, row('vote.round.concluded'), NET);
    noLeak(body);
    assert.deepEqual([body.entry.roundId, body.entry.type, body.entry.outcome], [r.roundId, 'remove', 'vetoed']);
    assert.match(body.entry.concludedAt, /^\d{4}-\d{2}-\d{2}T/);
  });

  // ── Q-147 fix round: what a pending join, a prune, a relayed removal and a departure say ───────────────────────────────────────────

  it('the inviter of a join still held by a vote goes onto the roster and no network.member.joined is raised', async () => {
    const net = await start();
    need('admitToRoster')(net, member(M3), 'pending', { instanceId: SELF, label: 'self' });
    assert.ok(net.members.some(m => m.instanceId === M3), 'the inviter was not recorded');
    await rig.settle('notes');
    assert.deepEqual(rig.of('network.member.joined'), [], 'a join still held by a vote was announced as joined');
  });

  it('a round pruned after fifty newer outcomes pushed it out of the log is not announced concluded a second time', async () => {
    const net = await start();
    const old = round({ concluded: true, outcome: 'passed', concludedAt: new Date(Date.now() - 7_200_000).toISOString(), deadline: new Date(Date.now() - 3_600_000).toISOString() });
    outcomes.recordRoundOutcome(net, old, Date.now());
    net.pendingRounds.push(old);
    for (let i = 0; i < outcomes.ROUND_OUTCOMES_KEPT + 5; i++) {
      outcomes.recordRoundOutcome(net, round({ concluded: true, outcome: 'vetoed', concludedAt: new Date().toISOString() }), Date.now());
    }
    assert.equal(net.roundOutcomes.some(e => e.roundId === old.roundId), false, 'the premise failed: the old outcome is still in the log');
    await rig.seen('vote.round.concluded', outcomes.ROUND_OUTCOMES_KEPT + 6);
    assert.equal(retention.pruneExpiredRounds(net, Date.now()), 1, 'the premise failed: the old round was not pruned');
    await rig.settle('notes');
    assert.equal(rig.of('vote.round.concluded').filter(b => b.entry.roundId === old.roundId).length, 1, 'a pruned round was announced concluded twice');
  });

  it('a removal a club member relays is announced ejected via removal, not via introduction', async () => {
    const net = await start();
    const out = introductions.mergePeerRoster(net, SELF, M1, [], [{ instanceId: M2, removedAt: new Date().toISOString() }]);
    assert.deepEqual(out.removed, [M2], 'the premise failed: the relayed removal was not applied');
    const [body] = await rig.seen('network.member.ejected');
    assert.deepEqual([body.entry.member.instanceId, body.entry.via], [M2, 'removal']);
  });

  it('a departure notice raises left via notice for the member that went', async () => {
    await start();
    const res = await route(notify.notifyRouter, 'post', '/', { body: { networkId: NET.id, instanceId: M1, event: 'member_departed' }, authToken: { peerInstanceId: M1 } });
    assert.equal(res.code, 204, JSON.stringify(res.body));
    const [body] = await rig.seen('network.member.left');
    networkEnvelope(assert, body, row('network.member.left'), NET);
    assert.deepEqual([body.entry.member.instanceId, body.entry.via], [M1, 'notice']);
  });

  it('an ejection notice raises ejected via notice for this instance, with the network as it was', async () => {
    await start();
    const res = await route(notify.notifyRouter, 'post', '/', { body: { networkId: NET.id, instanceId: M1, event: 'member_removed' }, authToken: { peerInstanceId: M1 } });
    assert.equal(res.code, 204, JSON.stringify(res.body));
    const [body] = await rig.seen('network.member.ejected');
    networkEnvelope(assert, body, row('network.member.ejected'), NET);
    assert.deepEqual([body.entry.member.instanceId, body.entry.via], [SELF, 'notice']);
  });

  it('this instance leaving a network raises left via self, naming this instance and the network it left', async () => {
    await start();
    const res = await networkActs.leaveNetworkAct(ADMIN, SOLO.id);
    assert.ok(res.status < 300, JSON.stringify(res));
    const [body] = await rig.seen('network.member.left');
    networkEnvelope(assert, body, row('network.member.left'), SOLO);
    assert.deepEqual([body.entry.member.instanceId, body.entry.via], [SELF, 'self']);
  });

  it('a remove round that passes takes its subject off the roster and raises ejected via round', async () => {
    const net = await start();
    net.type = 'closed';
    const r = round({ votes: [{ instanceId: M1, vote: 'yes', castAt: new Date(Date.now() - 120_000).toISOString() }, { instanceId: SELF, vote: 'yes', castAt: new Date(Date.now() - 120_000).toISOString() }] });
    net.pendingRounds.push(r);
    assert.equal(governance.concludeRoundIfReady(net, r, Date.now()), true, 'the premise failed: the round did not pass');
    assert.deepEqual(net.members.map(m => m.instanceId), [M1]);
    const [body] = await rig.seen('network.member.ejected');
    assert.deepEqual([body.entry.member.instanceId, body.entry.via], [M2, 'round']);
  });

  it('what a peer wrote into a label is cut to 200 characters in the event, the network\'s and the member\'s alike', async () => {
    const net = await start();
    net.label = 'N'.repeat(5000);
    need('admitToRoster')(net, member(M3, { label: 'M'.repeat(5000) }), 'admin');
    const [body] = await rig.seen('network.member.joined');
    assert.equal(body.network.label, 'N'.repeat(200), 'the network label was not cut');
    assert.equal(body.entry.member.label, 'M'.repeat(200), 'the member label was not cut');
  });

  it('a member id a peer wrote is cut to 200 characters in the event, as its label is', async () => {
    const net = await start();
    const long = 'I'.repeat(5000);
    need('admitToRoster')(net, member(long), 'introduction');
    need('takeOffRoster')(net, long, 'ejected', 'removal');
    const [joined] = await rig.seen('network.member.joined');
    const [ejected] = await rig.seen('network.member.ejected');
    assert.equal(joined.entry.member.instanceId, 'I'.repeat(200), 'the joined member\'s id was not cut');
    assert.equal(ejected.entry.member.instanceId, 'I'.repeat(200), 'the ejected member\'s id was not cut');
  });

  it('an emit that throws inside the dispatcher reaches no roster or round caller', async () => {
    const net = await start();
    assert.equal(typeof dispatcher.setNetworkEmitFaultForTest, 'function', 'the dispatcher has no seam to make its network emit throw');
    dispatcher.setNetworkEmitFaultForTest(() => { throw new Error('emit fault'); });
    need('admitToRoster')(net, member(M3), 'admin');
    need('takeOffRoster')(net, M1, 'ejected', 'admin');
    const opened = rounds.openRoundHere(net, round());
    outcomes.recordRoundOutcome(net, { ...opened, concluded: true, outcome: 'passed', concludedAt: new Date().toISOString() }, Date.now());
    assert.deepEqual(net.members.map(m => m.instanceId).sort(), [M2, M3].sort());
    assert.ok(net.pendingRounds.includes(opened), 'the round was not stored');
    assert.ok(net.roundOutcomes.some(e => e.roundId === opened.roundId), 'the outcome was not recorded');
  });
});
