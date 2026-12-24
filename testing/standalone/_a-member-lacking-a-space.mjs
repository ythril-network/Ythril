/**
 * A pull door whose fake peer is a member that does not carry one space of the network (Q-1123), for every test that asks what
 * a sender does with such a member's decline.
 *
 * ## What it sets up, once per case (`seed`)
 *
 * A club network carrying `CREW` and `FREE` with the fake peer as its one member (`both` ways). `CREW` holds a tombstone written here and owed to
 * the member (the member lacks the space, so its tombstone push is what meets the refusal); `FREE` holds a record written here to push and one on
 * the member to pull, so a case can show the carried space moved while the other was declined. Both marks start at `SENTINEL`, the member's
 * failure counter at `SEEDED`, and no decline is stored. A case scripts the refusal through `door.state.tombstonePushRefusals[CREW]`
 * (`declineOf(reason)` for the coded `423`).
 *
 * ## The guard a hand-written copy drops
 *
 * Every change to the member or the network is SAVED (`persist`): the cycle's own config writes (`recordDecline` is a `mutateConfig`) reload the
 * file, so a field set only in memory is lost mid-cycle and a case would assert on a state it never ran with. And `refusalReached` is the control
 * every case asks: a cycle that never pushed the tombstone passes every "not failed" assertion by there being nothing to fail.
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import { listenOnPrivateAddress } from '../_shared/local-server.mjs';
import { privateHostAddress } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openPullDoor, PEER, PEER_AUTHOR } from './_pull-door.mjs';
import { clearPositionMarks, positioned, positionedTombstone } from './_b81b-positions.mjs';

/** The space the member does not carry, with a tombstone owed to it. */
export const CREW = 'q1123crew';
/** A space the member carries. */
export const FREE = 'q1123free';
/** Where both marks start: below every fixture position, and not 0 (which also reads as absent). */
export const SENTINEL = 3;
/** The member's failure counter at the start of each case. */
export const SEEDED = 3;
export const HOUR = 3_600_000;

/** The member's coded refusal of a space: `423 space_declined`, with `reason` when given (none: the answer of a pub/sub member that left it). */
export const declineOf = (reason) => ({ status: 423, body: { error: 'scripted: this member does not carry the space', code: 'space_declined', ...(reason ? { reason } : {}) } });

/** The history row's declined entry for `space`, or undefined. */
export const declinedRow = (row, space) => (row.declined ?? []).find(d => d.spaceId === space);

/** Does `answer` name `space` with `reason`, however deep (a `reason` beside the space id, or a `reasons` map naming the peer)? */
export function namesDecline(answer, space, reason) {
  let found = false;
  const walk = (v) => {
    if (found || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v.spaceId === space && (v.reason === reason || v.reasons?.[PEER] === reason)) { found = true; return; }
    Object.values(v).forEach(walk);
  };
  walk(answer);
  return found;
}

/**
 * An address on this host nothing listens on: a member that went offline (refused at once, never a timeout). Not `closedLoopbackPort`: the
 * sync client's SSRF guard blocks loopback, so a loopback url would be refused by the guard and never reach the network.
 */
export async function deadAddress() {
  const gone = await listenOnPrivateAddress(net.createServer(), privateHostAddress());
  await gone.close();
  return gone.url;
}

/**
 * Open the door. ONE per process (the pull door's rule).
 *
 * @param {string} suite  the harness database slug
 * @param {{ files?: boolean }} [o]  `files`: the member serves its file routes too (`_pull-door.mjs`)
 */
export async function openMemberLackingASpace(suite, { files = false } = {}) {
  const door = await openPullDoor({ suite, spaces: [CREW, FREE], type: 'club', direction: 'both', files });
  const loader = await import('../../server/dist/config/loader.js');
  const { log } = await import('../../server/dist/util/log.js');
  const ME = { instanceId: door.instanceId, instanceLabel: 'Receiver' };

  /** Change the live network and the member, and save. */
  function persist(apply) {
    const cfg = loader.getConfig();
    const n = cfg.networks.find(x => x.id === door.NET);
    apply(n, n.members.find(m => m.instanceId === PEER), cfg);
    loader.saveConfig(cfg);
  }

  /** The case's starting state, described in the module docblock. */
  async function seed() {
    await door.reset({ direction: 'both' });
    clearPositionMarks(door);
    persist((n, m) => {
      n.type = 'club'; n.origin = 'joined'; n.spaces = [CREW, FREE]; n.pendingRounds = [];
      delete m.declinedSpaces; delete m.declineReasons; delete m.lastSyncAt;
      m.url = door.url; m.direction = 'both'; m.consecutiveFailures = SEEDED;
      m.lastPosPushed = { [CREW]: SENTINEL, [FREE]: SENTINEL };
      m.lastPosReceived = { [CREW]: SENTINEL, [FREE]: SENTINEL };
    });
    door.state.family = door.serveFamily;
    await door.coll(CREW, 'tombstones').insertOne(positionedTombstone(CREW, 'q1123-crew-t', 'fact', 50, { instanceId: door.instanceId, issuedHere: true }));
    await door.raiseVersionTo(CREW, 50);
    await door.coll(FREE, 'facts').insertOne(positioned(build.fact(FREE, 'q1123-free-here', 30, { author: ME }), { writtenHere: true }));
    await door.raiseVersionTo(FREE, 30);
    await door.seedPeerRecords(FREE, 'facts', [positioned(build.fact(FREE, 'q1123-free-there', 40, { author: PEER_AUTHOR }))]);
  }

  /** The control: the tombstone of `CREW` was pushed and refused, so the cycle met the decline it is asserted about. */
  function refusalReached() {
    assert.ok(door.state.tombstonePushes.some(p => p.spaceId === CREW && p.status !== 200),
      `control: the tombstone of ${CREW} was never pushed to the member and refused (pushes: ${JSON.stringify(door.state.tombstonePushes)})`);
  }

  /** Every info, warn and error line the server logs while `fn` runs, and its result. */
  async function linesDuring(fn) {
    const lines = [];
    const orig = { info: log.info, warn: log.warn, error: log.error };
    for (const level of Object.keys(orig)) log[level] = (...a) => { lines.push(a.map(String).join(' ')); };
    try { return { result: await fn(), lines }; } finally { Object.assign(log, orig); }
  }

  /** The member's verdict after a cycle: its outcome on the answer, the cycle's status (scheduled door only) and the failure counter. */
  const verdictOf = (out, row) => ({
    outcome: door.memberOf(out)?.outcome, ...(row ? { status: row.status } : {}), failures: door.member().consecutiveFailures ?? 0,
  });

  return { door, loader, persist, seed, refusalReached, linesDuring, verdictOf };
}
