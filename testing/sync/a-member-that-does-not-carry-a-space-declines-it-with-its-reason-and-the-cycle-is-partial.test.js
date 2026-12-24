/**
 * Two real instances: a member that does not carry one of the network's spaces answers the sender's doors `423 space_declined` with its reason,
 * and the sender's cycle is `partial`, names each space with its reason, and never counts the member failed (Q-1123, T4, S-D2, U5, S-O1).
 *
 * ## The three states, each made the way it arises
 *
 * A organises a club network and B joins it by invite, with a token that B revokes later. Then A adds three spaces:
 *
 * - **waiting** (`WAITING`): added after B revoked the token it joined with, so nobody on B stands for adopting it; it stays pending on B
 *   ("Announced, waiting for you"), and B's door answers A's requests for it `reason: 'waiting'`;
 * - **a name B already uses** (`COLLIDE`): B holds a space of its own under that name, so the passed round leaves it alone: B neither carries the
 *   network's space nor holds it pending (`spaceAdditionTarget`), and B's door answers `reason: 'not-carried'`;
 * - **never adopted** (`GHOST`, S-D2): B's network lists the space and B holds no configured space for it (the state the sender's own loop skips
 *   at `space-exchange.ts`); made by taking B's configured space out of its config after the adoption, and B's door answers `reason: 'not-carried'`.
 *
 * A carried space (`FIRST`) moves as ever. A's waited cycle then says, for member B: the outcome `not-carried`; the cycle `partial`; the history row
 * lists the three under `declined`, each with `reasons: { [B]: <its reason> }`; and A's record of B keeps `consecutiveFailures` 0 and the reasons
 * beside `declinedSpaces`.
 *
 * ## Red at d03b04db8
 *
 * B answers A's requests for a space it does not carry with a bare `403`, which A counts as a failed transfer of the whole member: the cycle is
 * `failed`, B's outcome `failed`, and no row carries a reason. A real member is needed (a fake one answering `space_declined` is green at the base).
 *
 * Run: node --test testing/sync/a-member-that-does-not-carry-a-space-declines-it-with-its-reason-and-the-cycle-is-partial.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'url';
import { SPACE_AREAS } from '../../server/dist/config/rights-shape.js';
import {
  INSTANCES, post, get, del, delWithBody, triggerSync, waitFor, getInstanceId, readContainerConfig, patchContainerNetwork, reloadConfig,
} from './helpers.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIGS = path.join(__dirname, 'configs');
const RUN = Date.now();
const FIRST = `q1123-first-${RUN}`;
const WAITING = `q1123-waiting-${RUN}`;
const COLLIDE = `q1123-collide-${RUN}`;
const GHOST = `q1123-ghost-${RUN}`;

let tokenA, tokenB, networkId, instanceIdB;

const netOn = (container) => readContainerConfig(container).networks.find(n => n.id === networkId);

/** A adds `spaceId` to the network; on a club its own yes passes the round at once. */
const addOnA = async (spaceId) => {
  const r = await post(INSTANCES.a, tokenA, `/api/networks/${networkId}/spaces`, { spaceId });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};

/** Run B's cycles until `holds` is true of B's record of the network. */
const syncBUntil = (holds, what) => waitFor(async () => {
  await triggerSync(INSTANCES.b, tokenB, networkId).catch(() => {});
  return holds(netOn('ythril-b'));
}, 30_000, 1_500, () => `${what}; B's network: ${JSON.stringify(netOn('ythril-b'))}`);

before(async () => {
  tokenA = fs.readFileSync(path.join(CONFIGS, 'a', 'token.txt'), 'utf8').trim();
  tokenB = fs.readFileSync(path.join(CONFIGS, 'b', 'token.txt'), 'utf8').trim();
  instanceIdB = getInstanceId('ythril-b');
  for (const [base, token, id] of [...[FIRST, WAITING, COLLIDE, GHOST].map(s => [INSTANCES.a, tokenA, s]), [INSTANCES.b, tokenB, COLLIDE]]) {
    const r = await post(base, token, '/api/spaces', { id, label: id });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const net = await post(INSTANCES.a, tokenA, '/api/networks', { label: `q1123-${RUN}`, type: 'club', spaces: [FIRST] });
  assert.equal(net.status, 201, JSON.stringify(net.body));
  networkId = net.body.id;
  const inv = await post(INSTANCES.a, tokenA, '/api/invite/generate', { networkId });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  const rights = { instanceAdmin: true, createSpaces: true, perSpace: {}, floor: Object.fromEntries(SPACE_AREAS.map(a => [a, 'admin'])) };
  const joiner = await post(INSTANCES.b, tokenB, '/api/tokens', { name: `q1123-joiner-${RUN}`, rights });
  assert.equal(joiner.status, 201, JSON.stringify(joiner.body));
  const join = await post(INSTANCES.b, joiner.body.plaintext, '/api/networks/join-remote', {
    handshakeId: inv.body.handshakeId, inviteUrl: 'http://ythril-a:3200/api/invite/apply', rsaPublicKeyPem: inv.body.rsaPublicKeyPem,
    networkId, myUrl: 'http://ythril-b:3200',
  });
  assert.equal(join.status, 200, JSON.stringify(join.body));
  // Added after B joined, while the token it joined with still stands: B adopts GHOST and leaves COLLIDE alone.
  await addOnA(COLLIDE);
  await addOnA(GHOST);
  await syncBUntil(n => (n?.spaces ?? []).includes(GHOST), 'B never adopted the added space');
  // The token B joined with is revoked, so the next added space waits for B's operator.
  const revoked = await del(INSTANCES.b, tokenB, `/api/tokens/${joiner.body.token.id}`);
  assert.equal(revoked.status, 204, JSON.stringify(revoked.body));
  await addOnA(WAITING);
  await syncBUntil(n => (n?.pendingSpaces ?? []).some(p => p.networkId === WAITING), 'B never held the added space as pending');
  // S-D2: B's network lists GHOST, and B holds no configured space for it. A reload puts a space the file merely lacks back, so the file names it
  // in `removeSpaces`; that removal leaves the network's own list as it is.
  patchContainerNetwork('ythril-b', networkId,
    `cfg.spaces = cfg.spaces.filter(s => s.id !== ${JSON.stringify(GHOST)}); cfg.removeSpaces = [${JSON.stringify(GHOST)}];`);
  await reloadConfig(INSTANCES.b, tokenB);
  const onB = readContainerConfig('ythril-b');
  const netB = onB.networks.find(n => n.id === networkId);
  assert.ok(netB?.spaces.includes(GHOST) && !onB.spaces.some(s => s.id === GHOST),
    'fixture check: B is not in the never-adopted state (its network lists the space and no configured space exists)');
  assert.deepEqual([WAITING, COLLIDE].filter(s => netB.spaces.includes(s)), [], 'fixture check: B carries a space it should lack');
  assert.deepEqual((netB.pendingSpaces ?? []).map(p => p.networkId), [WAITING], 'fixture check: exactly the space added after the revoke waits on B');
  // Something of each space to send, so A's cycle asks B's doors for every one of them.
  for (const spaceId of [FIRST, WAITING, COLLIDE, GHOST]) {
    const w = await post(INSTANCES.a, tokenA, `/api/brain/spaces/${spaceId}/facts`, { fact: `q1123 ${spaceId}` });
    assert.equal(w.status, 201, JSON.stringify(w.body));
  }
});

after(async () => {
  if (networkId) {
    await del(INSTANCES.b, tokenB, `/api/networks/${networkId}`).catch(() => {});
    await del(INSTANCES.a, tokenA, `/api/networks/${networkId}`).catch(() => {});
  }
  for (const id of [FIRST, WAITING, COLLIDE, GHOST]) {
    await delWithBody(INSTANCES.a, tokenA, `/api/spaces/${id}`, { confirm: true }).catch(() => {});
    await delWithBody(INSTANCES.b, tokenB, `/api/spaces/${id}`, { confirm: true }).catch(() => {});
  }
});

describe('a member that does not carry a space declines it with its reason, and the cycle is partial', () => {
  it('A\'s waited cycle: B is not-carried, the cycle partial, each space named with its reason, the counter 0', async () => {
    const before = (await get(INSTANCES.a, tokenA, `/api/networks/${networkId}/sync-history`)).body?.history?.length ?? 0;
    const trig = await post(INSTANCES.a, tokenA, `/api/networks/${networkId}/sync?wait=true`, {});
    assert.equal(trig.status, 200, JSON.stringify(trig.body));
    const b = (trig.body.members ?? []).find(m => m.instanceId === instanceIdB);
    assert.deepEqual({ outcome: trig.body.outcome, member: b?.outcome }, { outcome: 'partial', member: 'not-carried' },
      `a member that does not carry three of the network's spaces was read as ${JSON.stringify(trig.body)}`);

    let entry;
    await waitFor(async () => {
      const h = await get(INSTANCES.a, tokenA, `/api/networks/${networkId}/sync-history`);
      if ((h.body?.history?.length ?? 0) > before) { entry = h.body.history[0]; return true; }
      return false;
    }, 30_000);
    assert.equal(entry.status, 'partial', `the history row: ${JSON.stringify(entry)}`);
    const reasonOf = (space) => (entry.declined ?? []).find(d => d.spaceId === space)?.reasons?.[instanceIdB];
    assert.deepEqual({ waiting: reasonOf(WAITING), nameInUse: reasonOf(COLLIDE), neverAdopted: reasonOf(GHOST), carried: reasonOf(FIRST) },
      { waiting: 'waiting', nameInUse: 'not-carried', neverAdopted: 'not-carried', carried: undefined },
      `the history row does not name each space B lacks with its reason: ${JSON.stringify(entry.declined)}`);

    const recordOfB = netOn('ythril-a').members.find(m => m.instanceId === instanceIdB);
    assert.equal(recordOfB.consecutiveFailures ?? 0, 0, 'A counted B failed for spaces B does not carry');
    const stored = (space) => recordOfB.declineReasons?.[space]?.reason;
    assert.deepEqual({ waiting: stored(WAITING), nameInUse: stored(COLLIDE), neverAdopted: stored(GHOST) },
      { waiting: 'waiting', nameInUse: 'not-carried', neverAdopted: 'not-carried' },
      `A's record of B: ${JSON.stringify({ declinedSpaces: recordOfB.declinedSpaces, declineReasons: recordOfB.declineReasons })}`);
  });
});
