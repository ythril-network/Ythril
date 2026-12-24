/**
 * A member's door answers a peer asking for a space this member does not carry `423 space_declined` WITH ITS REASON, on every door that serves or
 * stores a space - and only when the request names the network that lacks it (Q-1123, the A1 ruling with U5, U6, F3, F8, S-S1, S-S2, S-D2, T1).
 *
 * ## What was true before
 *
 * One space that a member does not carry failed that member's whole cycle, every cycle: the member answered every data door for the space
 * with a bare `403`, which the sender reads as a failed transfer (`transferRefusal`), so the member was `failed`, `consecutiveFailures` rose and PEER
 * UNREACHABLE followed. The `423 space_declined` every sender at the peer floor already reads as a skip was answered only for a space this member
 * LEFT (pub/sub, `dismissedSpaces`).
 *
 * ## The rules (the contract the change meets)
 *
 * Asked by a peer WITH a networkId, a member answers `423 { error, code: 'space_declined', reason }`:
 *
 * - `reason: 'not-carried'` when that network does not carry the space (never adopted, or carried by another network only), and when the network
 *   lists the space but no configured space exists here (S-D2);
 * - `reason: 'waiting'` when the space is pending here (announced, not accepted; U5: never 'pending');
 * - a space this member left keeps today's answer, `space_declined` with no reason or the reason `left` (U6);
 * - each reason has its own error sentence (U6), and the answer never carries a pending entry's `why` (S-S2).
 *
 * The halves a change forgets, held here beside each decline:
 *
 * - with NO networkId the door answers as today: `403` for a space no network shared with the peer carries (F3, S-S1);
 * - a space the network carries but the token does not reach keeps its `403` (Q-48: a refused sync is not a skip);
 * - a peer in two networks is declined only for the network that lacks the space or that this member left it in (S-S1), also when the request names none;
 * - the file door reads the networkId from its query, and without one keeps today's answer (S-S1, I8);
 * - the schema doors (`GET /meta`, `GET /schema-snapshot`) answer the same decline (F8).
 *
 * ## Red at d03b04db8
 *
 * Every decline row: the never-carried, the pending and the listed-but-unconfigured space answer `403` (or, for the unconfigured one, whatever the
 * handler meets) on every door, and no answer carries a `reason`. The `403` halves, the left-space row and the second network's row pass there on
 * purpose: they are the controls that keep each decline row meaning "declined for this reason, here only".
 *
 * Run: a Mongo the harness accepts, then node --test testing/standalone/a-space-a-member-does-not-carry-is-declined-with-its-reason-at-every-door-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build, openPushDoor, peerToken } from './_push-door.mjs';
import { callRoute, fakeRes } from './_vote-round-instance.mjs';

const skip = await mongoSkipReason();

const PEER = 'q1123-door-peer';
const NET_A = 'q1123-net-a';
const NET_B = 'q1123-net-b';
/** Carried by network A. */
const CARRIED = 'q1123carried';
/** Carried by network B only: the peer is a member of both (S-S1). */
const ONLY_B = 'q1123onlyb';
/** A configured space no network carries (the member never adopted it). */
const NEVER = 'q1123never';
/** No configured space and no network: the id a sender names for a space this member never had. */
const ABSENT = 'q1123absent';
/** Listed by network A, with no configured space here (S-D2). */
const GHOST = 'q1123ghost';
/** Pending on network A: announced, not accepted (U5 'waiting'). */
const WAIT = 'q1123wait';
/** Dismissed from network A: this member left it (the decline before Q-1123). */
const GONE = 'q1123gone';
/** The token's own space, for the token that does not reach `CARRIED`. */
const OTHER = 'q1123other';
/** A pending entry's why: an operator's text that must never cross to a peer (S-S2). */
const WHY = 'q1123-secret-why-the-operator-wrote';
/** The derived data doors number at least the document, tombstone and manifest routes the routers register: an empty derivation passes every loop. */
const DOOR_FLOOR = 20;

const iso = () => new Date().toISOString();
const member = () => ({ instanceId: PEER, label: 'Door peer', url: 'http://192.0.2.1:9', tokenHash: 'x', direction: 'both' });
const network = (id, spaces) => ({
  id, label: id, type: 'club', origin: 'joined', spaces, votes: [], votingDeadlineHours: 24, pendingRounds: [], members: [member()],
});

let door, loader, routers, filesRequest;

/** Every data route of the sync routers that carries a space (the schema door and the gossip are asked apart). */
function doors() {
  const out = [];
  for (const [name, router] of Object.entries(routers)) {
    if (name === 'meta' || name === 'members') continue;
    for (const layer of router.stack) {
      if (!layer.route) continue;
      for (const method of Object.keys(layer.route.methods)) out.push({ router, method, path: layer.route.path, label: `${method.toUpperCase()} ${layer.route.path}` });
    }
  }
  return out;
}

/** The schema doors (F8). */
const SCHEMA_DOORS = () => [
  { router: routers.meta, method: 'get', path: '/meta', label: 'GET /meta' },
  { router: routers.meta, method: 'get', path: '/schema-snapshot', label: 'GET /schema-snapshot' },
];

/** A well-formed schema fingerprint: the snapshot door reads its shape before it asks for the space, and a malformed one answers 400 for every space. */
const FINGERPRINT = 'a'.repeat(64);

/** Ask door `d` for `space` with `token`, naming `networkId` (`null`: none), in the shape a current sender asks (by position). */
async function ask(d, space, { networkId, token = peerToken(PEER) }) {
  const net = networkId === null ? {} : { networkId };
  const req = {
    params: { id: 'nothing' },
    query: { spaceId: space, ...net, full: 'true', afterPos: '0', limit: '10', fp: FINGERPRINT },
    body: { spaceId: space, ...net, tombstones: [], facts: [build.fact(space, 'q1123-f1', 7)] },
    authToken: token,
  };
  try { return await callRoute(d.router, d.method, d.path, req); } catch (err) { return { code: -1, body: { error: String(err) } }; }
}

/** The file door's peer guard (`GET`/`POST /api/files/:spaceId`), with the networkId in its query as file sync sends it. */
async function askFileDoor(space, act, { networkId, token = peerToken(PEER) }) {
  const res = fakeRes();
  let passed = false;
  const req = { params: { spaceId: space }, query: { path: 'a.txt', ...(networkId === null ? {} : { networkId }) }, authToken: token, headers: {}, get: () => undefined };
  filesRequest.peerFileDoor(act)(req, res, () => { passed = true; });
  return { code: passed ? 'passed' : res.code, body: res.body, passed };
}

const isDeclined = (r) => r.code === 423 && r.body?.code === 'space_declined';
const show = (r) => `${r.code} ${JSON.stringify(r.body ?? null).slice(0, 100)}`;

/** Every door in `list` whose answer to `space` is not declined with `reason`. */
async function notDeclinedWith(list, space, reason, networkId) {
  const wrong = [];
  for (const d of list) {
    const r = await ask(d, space, { networkId });
    if (!isDeclined(r) || r.body.reason !== reason) wrong.push(`${d.label} -> ${show(r)}`);
  }
  return wrong;
}

describe('a space a member does not carry is declined with its reason at every door, and only on the network that lacks it', { skip }, () => {
  before(async () => {
    door = await openPushDoor({
      suite: 'q1123door',
      spaces: [CARRIED, ONLY_B, NEVER, OTHER].map(id => ({ id, label: id, folders: [], meta: {} })),
      networks: [network(NET_A, [CARRIED]), network(NET_B, [ONLY_B])],
    });
    loader = await import('../../server/dist/config/loader.js');
    filesRequest = await import('../../server/dist/api/files-request.js');
    routers = {
      docs: (await import('../../server/dist/api/sync/docs.js')).syncDocsRouter,
      tombstones: (await import('../../server/dist/api/sync/tombstones.js')).syncTombstonesRouter,
      manifest: (await import('../../server/dist/api/sync/manifest.js')).syncManifestRouter,
      meta: (await import('../../server/dist/api/sync/meta.js')).syncMetaRouter,
      members: (await import('../../server/dist/api/sync/members.js')).syncMembersRouter,
    };
  });
  after(async () => { await door?.close(); });

  beforeEach(() => {
    loader.mutateConfig((cfg) => {
      const a = cfg.networks.find(n => n.id === NET_A);
      a.spaces = [CARRIED, GHOST];
      a.pendingSpaces = [{ networkId: WAIT, localId: WAIT, why: WHY, from: PEER, at: iso() }];
      a.dismissedSpaces = [GONE];
      cfg.networks.find(n => n.id === NET_B).spaces = [ONLY_B];
    });
  });

  it('the derivation found the data doors, at or above the floor, and the schema doors exist', () => {
    const found = doors();
    assert.ok(found.length >= DOOR_FLOOR, `only ${found.length} sync route(s) found (floor ${DOOR_FLOOR}): ${found.map(d => d.label).join(', ')}`);
    for (const d of SCHEMA_DOORS()) assert.ok(d.router.stack.some(l => l.route?.path === d.path), `${d.label} is not registered on the meta router`);
  });

  describe('asked with the networkId of the network that lacks the space', () => {
    it('a configured space the network never carried, and an id with no space here at all: 423 space_declined, reason not-carried, on every data door', async () => {
      const wrong = [...await notDeclinedWith(doors(), NEVER, 'not-carried', NET_A), ...(await notDeclinedWith(doors(), ABSENT, 'not-carried', NET_A)).map(w => `(absent) ${w}`)];
      assert.deepEqual(wrong, [], 'these doors answered a space this member does not carry as a refusal the sender counts as a failed transfer of the whole member:\n  ' + wrong.join('\n  '));
      assert.equal(await door.coll(NEVER, 'facts').findOne({ _id: 'q1123-f1' }), null, 'a push into a space this member does not carry was stored');
    });

    it('a space pending here (announced, not accepted): reason waiting, never pending (U5), and the pending entry\'s why never crosses (S-S2)', async () => {
      const wrong = await notDeclinedWith(doors(), WAIT, 'waiting', NET_A);
      assert.deepEqual(wrong, [], 'these doors did not answer a pending space as declined, waiting:\n  ' + wrong.join('\n  '));
      for (const d of doors()) {
        const r = await ask(d, WAIT, { networkId: NET_A });
        assert.ok(!JSON.stringify(r.body ?? '').includes(WHY), `${d.label} handed the peer the operator's why of a pending space: ${show(r)}`);
      }
    });

    it('a space the network lists with no configured space here (S-D2): reason not-carried', async () => {
      const wrong = await notDeclinedWith(doors(), GHOST, 'not-carried', NET_A);
      assert.deepEqual(wrong, [], 'a listed space this member holds no configured space for was not declined as not carried:\n  ' + wrong.join('\n  '));
    });

    it('each reason says its own sentence (U6), and a space this member left keeps space_declined with no reason or the reason left', async () => {
      const [d] = doors().filter(x => x.method === 'get');
      const notCarried = await ask(d, NEVER, { networkId: NET_A });
      const waiting = await ask(d, WAIT, { networkId: NET_A });
      const left = await ask(d, GONE, { networkId: NET_A });
      assert.ok(isDeclined(left), `the left space is no longer declined: ${show(left)}`);
      assert.ok(left.body.reason === undefined || left.body.reason === 'left', `a left space answered the reason ${JSON.stringify(left.body.reason)}`);
      assert.equal(notCarried.body?.reason, 'not-carried', `fixture: ${show(notCarried)}`);
      assert.equal(waiting.body?.reason, 'waiting', `fixture: ${show(waiting)}`);
      const sentences = [notCarried, waiting, left].map(r => r.body?.error);
      for (const s of sentences) assert.ok(typeof s === 'string' && s.length > 0, `a decline carries no error sentence: ${JSON.stringify(sentences)}`);
      assert.equal(new Set(sentences).size, 3, `the three declines do not each say their own sentence (U6): ${JSON.stringify(sentences)}`);
      assert.deepEqual(Object.keys(notCarried.body).sort(), ['code', 'error', 'reason'], `the answer carries more than the error, the code and the reason: ${show(notCarried)}`);
    });

    it('the schema doors answer the same decline (F8)', async () => {
      const wrong = [...await notDeclinedWith(SCHEMA_DOORS(), NEVER, 'not-carried', NET_A), ...await notDeclinedWith(SCHEMA_DOORS(), WAIT, 'waiting', NET_A)];
      assert.deepEqual(wrong, [], 'a schema door answered a space this member does not carry as a refusal (the sender logs it and backs off every cycle):\n  ' + wrong.join('\n  '));
    });

    it('the file door reads the networkId from its query and declines with the reason', async () => {
      const wrong = [];
      for (const act of ['read', 'write']) {
        for (const [space, reason] of [[NEVER, 'not-carried'], [ONLY_B, 'not-carried'], [WAIT, 'waiting']]) {
          const r = await askFileDoor(space, act, { networkId: NET_A });
          if (!isDeclined(r) || r.body.reason !== reason) wrong.push(`${act} ${space} -> ${show(r)}`);
        }
      }
      assert.deepEqual(wrong, [], 'the file door did not decline a space the named network lacks:\n  ' + wrong.join('\n  '));
    });
  });

  describe('the halves that keep a decline a decline (F3, S-S1, Q-48)', () => {
    it('with no networkId, a space no network shared with the peer carries keeps its 403 on every data and schema door, and on the file door', async () => {
      const wrong = [];
      for (const d of [...doors(), ...SCHEMA_DOORS()]) {
        const r = await ask(d, NEVER, { networkId: null });
        if (r.code !== 403 || isDeclined(r)) wrong.push(`${d.label} -> ${show(r)}`);
      }
      for (const act of ['read', 'write']) {
        const r = await askFileDoor(NEVER, act, { networkId: null });
        if (r.code !== 403) wrong.push(`file door ${act} -> ${show(r)}`);
      }
      assert.deepEqual(wrong, [], 'a request that names no network was answered other than today\'s 403: a refusal on another network would be read as a skip:\n  ' + wrong.join('\n  '));
    });

    it('a space the network carries but the token does not reach keeps its 403, with and without a networkId (Q-48)', async () => {
      const narrow = Object.freeze({ rights: { perSpace: {}, spaceAdmin: { floor: false, spaces: [OTHER] } }, peerInstanceId: PEER });
      const wrong = [];
      for (const d of [...doors(), ...SCHEMA_DOORS()]) {
        for (const networkId of [NET_A, null]) {
          const r = await ask(d, CARRIED, { networkId, token: narrow });
          if (r.code !== 403 || isDeclined(r)) wrong.push(`${d.label} (networkId ${networkId}) -> ${show(r)}`);
        }
      }
      assert.deepEqual(wrong, [], 'a carried space the token does not reach stopped answering 403: a refused sync would read as a skip (Q-48):\n  ' + wrong.join('\n  '));
    });

    it('a peer in two networks is declined only for the network that lacks the space (S-S1)', async () => {
      const declinedOnA = await notDeclinedWith(doors(), ONLY_B, 'not-carried', NET_A);
      assert.deepEqual(declinedOnA, [], 'asked on the network that lacks it, the space was not declined:\n  ' + declinedOnA.join('\n  '));
      const wrong = [];
      for (const d of doors()) {
        for (const networkId of [NET_B, null]) {
          const r = await ask(d, ONLY_B, { networkId });
          if (isDeclined(r) || r.code === 403) wrong.push(`${d.label} (networkId ${networkId}) -> ${show(r)}`);
        }
      }
      assert.deepEqual(wrong, [], 'the space was refused on the network that carries it, or with no networkId: one network\'s lack stopped the other\'s sync:\n  ' + wrong.join('\n  '));
    });

    it('the file door without a networkId keeps today\'s answer for a space a second network carries (S-S1, I8)', async () => {
      for (const act of ['read', 'write']) {
        const r = await askFileDoor(ONLY_B, act, { networkId: null });
        assert.ok(r.passed, `the file door ${act} without a networkId refused a space network B shares with the peer: ${show(r)}`);
        const onB = await askFileDoor(ONLY_B, act, { networkId: NET_B });
        assert.ok(onB.passed, `the file door ${act} on network B refused a space network B carries: ${show(onB)}`);
      }
    });

    // A sender below this version names no network at its file download, so one network's dismissal ended the other network's file sync there.
    it('a space this member left in one network and carries in another is declined on the first alone, also when the request names none', async () => {
      loader.mutateConfig(cfg => { cfg.networks.find(n => n.id === NET_A).dismissedSpaces = [GONE, ONLY_B]; });
      const answers = async (networkId) => {
        const out = [];
        for (const d of [...doors(), ...SCHEMA_DOORS()]) out.push([d.label, await ask(d, ONLY_B, { networkId })]);
        for (const act of ['read', 'write']) out.push([`file door ${act}`, await askFileDoor(ONLY_B, act, { networkId })]);
        return out;
      };
      const kept = (await answers(NET_A)).filter(([, r]) => !isDeclined(r)).map(([label, r]) => `${label} -> ${show(r)}`);
      assert.deepEqual(kept, [], 'the network this member left the space in was not declined:\n  ' + kept.join('\n  '));
      const wrong = [];
      for (const networkId of [NET_B, null]) {
        for (const [label, r] of await answers(networkId)) if (isDeclined(r) || r.code === 403) wrong.push(`${label} (networkId ${networkId}) -> ${show(r)}`);
      }
      assert.deepEqual(wrong, [], 'leaving the space in one network stopped its sync in the network that carries it:\n  ' + wrong.join('\n  '));
    });

    it('a carried space is never declined, on any door', async () => {
      const declined = [];
      for (const d of [...doors(), ...SCHEMA_DOORS()]) if (isDeclined(await ask(d, CARRIED, { networkId: NET_A }))) declined.push(d.label);
      assert.deepEqual(declined, [], 'a carried space was declined');
    });
  });
});
