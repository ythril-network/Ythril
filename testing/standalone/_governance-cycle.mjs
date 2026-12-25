/**
 * One governance exchange with one peer: *"after this instance's cycle with a peer that serves THESE rounds and THIS roster, what does its own
 * roster look like, and which of the other instances heard from it?"*
 *
 * ## The guards a hand-written copy drops
 *
 * - **The cycle ends after governance.** {@link serving} stores the peer below the version floor, so no case needs a space or a database.
 * - **A cycle that asked for nothing proves nothing.** {@link cycleWith} fails when the peer was never asked for its rounds and its roster.
 * - **The state is read once it holds still** (`settled`), never after a delay.
 *
 * It does not pick what to assert: a caller reads the snapshot it gets.
 */
import assert from 'node:assert/strict';
import { bootInstance, settled, startFakePeer } from './_vote-round-instance.mjs';
import { SELF, P1, P2 } from './_vote-round-sites.mjs';

export const NET = 'net-1';
export const PARENT = 'aaaaaaaa-0000-4000-8000-0000000000c1';
const HOUR = 3_600_000;
const iso = (ms) => new Date(ms).toISOString();

export const member = (instanceId, extra = {}) => ({
  instanceId, label: `m${instanceId.slice(-2)}`, url: `https://${instanceId.slice(-2)}.example`, tokenHash: 'h', direction: 'both', ...extra,
});

export const network = (type, members, extra = {}) => ({
  id: NET, label: 'Net', type, origin: 'joined', syncSchedule: '', spaces: [], votingDeadlineHours: 24, createdAt: '2026-01-01T00:00:00.000Z',
  members, pendingRounds: [], ...extra,
});

/** The member the cycle runs with: below the version floor, so the cycle ends once governance has been exchanged. */
export const serving = (peer, extra = {}) => member(P1, { url: peer.url, version: '1.0.0', versionCheckedAt: iso(Date.now() - HOUR), ...extra });

/** A peer that serves `state.rounds` and `state.members`, answers an announcement with `state.self`, and records what reaches it. */
export async function startGovernancePeer() {
  const state = { rounds: [], members: [], self: undefined };
  const peer = await startFakePeer((method, url) => {
    if (method === 'GET' && /\/votes$/.test(url)) return { status: 200, body: { rounds: state.rounds } };
    if (method === 'GET' && /\/members$/.test(url)) return { status: 200, body: { members: state.members } };
    if (method === 'POST' && url === '/api/notify') return { status: 204, body: undefined };
    if (method === 'POST') return { status: 200, body: { status: 'ok', ...(state.self ? { self: state.self } : {}) } };
    return undefined;
  });
  return Object.assign(peer, { state });
}

/** How many notices reached `peer`. */
export const noticesAt = (peer) => peer.seen.filter(s => s.method === 'POST' && s.url === '/api/notify').length;

/** Boot this instance with `net`, run one cycle with `peer`, and answer the network once it holds still. `others` are watched too. */
export async function cycleWith(dir, peer, net, { rounds = [], members = [], self, others = {} } = {}) {
  for (const p of [peer, ...Object.values(others)]) p.seen.length = 0;
  Object.assign(peer.state, { rounds, members, self });
  const loader = await bootInstance(dir, {
    instanceId: SELF, networks: [net], peerTokens: { [P1]: 'token-p1', [P2]: 'token-p2', [PARENT]: 'token-parent' },
  });
  const { runSyncForPeer } = await import('../../server/dist/sync/engine.js');
  await runSyncForPeer(P1);
  for (const asked of ['votes', 'members']) {
    assert.ok(peer.seen.some(s => s.method === 'GET' && s.url.endsWith(`/${asked}`)), `the cycle never asked for the ${asked}, so this case proves nothing`);
  }
  return settled(() => {
    const n = loader.getConfig().networks.find(x => x.id === NET);
    const held = n.pendingRounds.find(r => r.roundId === 'round-1');
    return {
      members: n.members.map(m => m.instanceId).sort(),
      urls: Object.fromEntries(n.members.map(m => [m.instanceId, m.url])), labels: Object.fromEntries(n.members.map(m => [m.instanceId, m.label])),
      held: !!held, passed: held?.passed === true,
      notices: Object.fromEntries(Object.entries(others).map(([name, p]) => [name, noticesAt(p)])),
    };
  });
}
