/**
 * A space that a member of its network declined as one it does not carry reads `incomplete` on the space chip, not idle (Q-1123 U1, server half).
 *
 * ## Why
 *
 * Once such a decline stops failing the member (its counter resets), the chip would read `idle`: it degrades only on a failure counter of
 * `DEGRADE_THRESHOLD` or more, so a space that never reaches a member looked healthy. `spaceNetworkInfo` now reads the member's stored decline
 * (`declinedSpaces` with `declineReasons[space].reason` `not-carried` or `waiting`, S-D3) and answers `incomplete` for that space.
 *
 * ## The rules
 *
 * - a member that declined THIS space as `not-carried` or `waiting`: `incomplete`;
 * - the same member's decline of ANOTHER space leaves this space `idle` (per space, not per network);
 * - a left space (a decline with no reason, pub/sub) is the member's own choice and stays `idle`;
 * - a failing peer still reads `degraded` (a failure is never softened into incomplete).
 *
 * Red at d03b04db8: no state `incomplete` exists; every row reads `idle`.
 *
 * Run: node --test testing/standalone/a-space-a-member-does-not-carry-reads-incomplete-on-its-chip.test.js
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spaceNetworkInfo, DEGRADE_THRESHOLD } from '../../server/dist/spaces/network-status.js';

const ME = 'me-instance';
const since = '2026-12-19T00:00:00.000Z';
const net = (members, type = 'club') => ({ id: 'n1', label: 'shared network', type, spaces: ['team-notes', 'notes'], members, pendingRounds: [] });
const member = (extra = {}) => ({ instanceId: 'member-b', label: 'member-b', consecutiveFailures: 0, ...extra });
const declined = (space, reason) => member({ declinedSpaces: [space], ...(reason ? { declineReasons: { [space]: { reason, since } } } : {}) });
const status = (networks, space) => spaceNetworkInfo(networks, space, () => false, ME)?.networkStatus;

describe('a space a member does not carry reads incomplete on its chip (Q-1123 U1)', () => {
  for (const reason of ['not-carried', 'waiting']) {
    it(`a member declined the space as ${reason}: incomplete`, () => {
      assert.equal(status([net([declined('team-notes', reason)])], 'team-notes'), 'incomplete',
        'a space that never reaches a member read as healthy on the chip');
    });
  }

  it('the decline is per space: the network\'s other space stays idle', () => {
    assert.equal(status([net([declined('team-notes', 'not-carried')])], 'notes'), 'idle');
  });

  it('a left space (a pub/sub decline with no reason) stays idle', () => {
    assert.equal(status([net([declined('team-notes', undefined)], 'pubsub')], 'team-notes'), 'idle');
  });

  it('a failing peer still reads degraded, whatever it declined', () => {
    assert.equal(status([net([{ ...declined('team-notes', 'not-carried'), consecutiveFailures: DEGRADE_THRESHOLD }])], 'team-notes'), 'degraded');
  });
});
