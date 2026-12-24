/**
 * What a network stores of a member's declined space is read by the space's own key, and goes when the space leaves the network (Q-1123).
 *
 * ## What it prevents
 *
 * - **By its own key.** `declineReasons` is a plain object keyed by space id, and `constructor` is a valid space id. Read as `map[id]`, a decline
 *   of that space with no reason answered the function every object inherits: the decline then looked as if it had a reason, so the start step never
 *   dropped it and the member was never asked for the space again.
 * - **Leaves with the space.** `takeSpaceOutOfNetwork` forgot everything the network held for a space but the members' declines of it. A space
 *   added again under the id then inherited the old decline: it read incomplete, and was not sent, before anyone was asked.
 *
 * Run: node --test testing/standalone/a-members-decline-of-a-space-is-read-by-its-own-key-and-leaves-with-the-space.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const { storedDecline, storeDecline, liftDecline } = await import('../../server/dist/sync/stored-decline.js');
const { forgetReasonlessDeclinesOnBoot } = await import('../../server/dist/config/reasonless-declines.js');
const { takeSpaceOutOfNetwork } = await import('../../server/dist/networks/take-space-out-of-network.js');

const SINCE = '2026-12-20T00:00:00.000Z';
const memberOf = (declinedSpaces, declineReasons) => ({ instanceId: 'p1', label: 'p1', declinedSpaces, ...(declineReasons ? { declineReasons } : {}) });
const netOf = (spaces, member, spaceMap) => ({ id: 'n1', label: 'n1', type: 'club', spaces, members: [member], pendingRounds: [], ...(spaceMap ? { spaceMap } : {}) });
const waiting = () => ({ reason: 'waiting', since: SINCE });

describe('a decline is read by the space\'s own key', () => {
  it('a decline of the space `constructor` with no reason has none, beside another space\'s reason', () => {
    const member = memberOf(['constructor', 'other'], { other: waiting() });
    const net = netOf(['constructor', 'other'], member);
    assert.deepEqual(storedDecline(net, member, 'constructor'), {}, 'the decline answers something every object inherits');
    forgetReasonlessDeclinesOnBoot({ networks: [net] }, () => {});
    assert.deepEqual([member.declinedSpaces, member.declineReasons], [['other'], { other: waiting() }], 'the start step took an inherited value for a reason and kept the decline');
  });

  it('a reason stored for it is read, repeated and lifted as any other', () => {
    const member = memberOf([], undefined);
    const net = netOf(['constructor'], member);
    assert.equal(storeDecline(net, member, 'constructor', 'waiting', Date.parse(SINCE)), true, 'the first reason of the space is not new');
    assert.deepEqual(storedDecline(net, member, 'constructor'), waiting());
    assert.equal(liftDecline(net, member, 'constructor'), true);
    assert.deepEqual([storedDecline(net, member, 'constructor'), member.declineReasons], [null, undefined]);
  });
});

describe('a decline leaves with the space', () => {
  it('a space taken out of its network leaves no decline of it, named by its network id, and the other space\'s stays', () => {
    const member = memberOf(['net-id', 'other'], { 'net-id': waiting(), other: waiting() });
    const net = netOf(['mine', 'other'], member, { 'net-id': 'mine' });
    assert.equal(takeSpaceOutOfNetwork(net, 'mine').carried, true);
    assert.deepEqual([member.declinedSpaces, member.declineReasons], [['other'], { other: waiting() }],
      'the network kept a decline of a space it no longer carries: added again, the space is not sent before anyone was asked');
  });
});
