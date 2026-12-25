/**
 * A notice sent in this instance's own name is an administrator's, whatever it announces; only a ping is free (Q-1246).
 *
 * ## The rule, over every kind of notice the route knows
 *
 *  - In this instance's name, every kind but `ping` needs an instance administrator's token. A refusal is a 403 that keeps no event, starts no
 *    sync and leaves the networks, their members and the tokens as they were.
 *  - A ping in this instance's name passes with every token the route admits.
 *  - An administrator passes with every kind, and a member's own token passes with the member's own id.
 *  - A token bound to one instance never passes with the id of another, not even for a ping.
 *
 * The kinds are read from the route's own schema, so a new one is covered without a change here.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-notice-in-this-instances-name-needs-an-administrator-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { tempInstanceDir, removeInstanceDir, bootInstance, settled } from './_vote-round-instance.mjs';
import { openMountedDoor } from './_mounted-door.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
const dir = tempInstanceDir('ythril-own-notice-q1246-');

const SELF = 'own-notice-self';
const MEMBER = 'own-notice-member';
const NET = 'own-notice-net';
const SPACE = 'on-shared';
const OTHER = 'on-other';

const DATA = (rung) => ({ knowledge: rung, files: rung, schema: rung, dataQuality: rung });
const rights = (over) => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: {}, ...over });

/** Every kind of caller that is no instance administrator, from the weakest token to the strongest. */
const NOT_ADMINISTRATORS = {
  'a token that may read one space outside the network': { rights: rights({ perSpace: { [OTHER]: { ...DATA('read'), networks: 'none' } } }) },
  'a person who may write every space and its networks': { rights: rights({ createSpaces: true, floor: { ...DATA('write'), networks: 'write' } }) },
  'the administrator of the shared space': { rights: rights({ spaceAdmin: { floor: false, spaces: [SPACE] } }) },
  "a member's own token": { rights: rights({ perSpace: { [SPACE]: { ...DATA('write'), networks: 'none' } } }), peerInstanceId: MEMBER },
  "a token bound to this instance's own id": { rights: rights({ perSpace: { [SPACE]: { ...DATA('write'), networks: 'none' } } }), peerInstanceId: SELF },
};

const member = (instanceId) => ({
  instanceId, label: instanceId, url: `https://${instanceId}.invalid`, tokenHash: 'x', direction: 'both', lastSeqReceived: {}, consecutiveFailures: 0,
});
/** The instance has a row of its own among the members: a departure in its name would take that row out. */
const network = () => ({
  id: NET, label: 'Own notice', type: 'closed', spaces: [SPACE], votingDeadlineHours: 1, merkle: false,
  members: [member(SELF), member(MEMBER)], pendingRounds: [], createdAt: '2026-01-01T00:00:00.000Z',
});

describe("a notice in this instance's own name", { skip }, () => {
  let door, loader, tokens, notify, runner, history, admin, kinds;

  before(async () => {
    loader = await bootInstance(dir, {
      instanceId: SELF, spaces: [SPACE, OTHER].map(id => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true } })),
    });
    await openTestMongo('ownnotice');
    const { initSpace } = await import('../../server/dist/spaces/lifecycle.js');
    for (const s of [SPACE, OTHER]) await initSpace(s);
    tokens = await import('../../server/dist/auth/tokens.js');
    notify = await import('../../server/dist/api/notify.js');
    runner = await import('../../server/dist/sync/network-cycle-runner.js');
    history = await import('../../server/dist/sync/history.js');
    door = await openMountedDoor();
    admin = (await door.mint('own-notice admin', 'admin')).key;
    kinds = notify.NotifyBody.shape.event.options;
    assert.ok(kinds.length >= 8 && kinds.includes('ping'), `the kinds of notice were not read from the route's schema: ${kinds}`);
  });
  after(async () => {
    await cyclesEnded();
    await door?.close();
    await loader?.flushConfig();
    await closeTestMongo();
    removeInstanceDir(dir);
  });
  beforeEach(() => startAgain());

  /** The network as at the start, so that a notice that did act does not hide what the next one does. */
  function startAgain() {
    const cfg = loader.getConfig();
    cfg.networks = [network()];
    delete cfg.ejectedFromNetworks;
    loader.saveConfig(cfg);
  }
  async function keyOf(who, { rights: held, peerInstanceId }) {
    return (await tokens.createToken({ name: `own-notice ${who}`, rights: held, ...(peerInstanceId ? { peerInstanceId } : {}) })).plaintext;
  }
  const send = (key, event, instanceId = SELF) => door.rest(key, 'POST', '/api/notify', { networkId: NET, instanceId, event });
  /** What a notice can change: the networks with their members, the mark of an ejection, the tokens, and the kept events. */
  const state = () => {
    const cfg = loader.getConfig();
    return {
      networks: cfg.networks.map(n => ({ id: n.id, members: n.members.map(m => m.instanceId) })),
      ejected: cfg.ejectedFromNetworks ?? [], tokens: cfg.tokens.map(t => t.id), events: notify.notifyRing.list().map(e => e.id),
    };
  };
  const cyclesEnded = () => waitFor(async () => (await settled(() => runner.syncCyclesInFlight())) === 0, 30_000, 50, 'a sync cycle did not end');
  const cycles = async () => (await history.getSyncHistory(NET, 100)).length;

  /** Every kind of `events` that is not refused, or that changes the instance, when a token of `held` sends it with the id `instanceId`. */
  async function notRefused(who, held, events, instanceId) {
    const wrong = [];
    for (const event of events) {
      startAgain();
      const key = await keyOf(`${who} ${event}`, held);
      const was = state();
      const { status, body } = await send(key, event, instanceId);
      const is = await settled(state);
      if (status !== 403 || !/not authorised for the claimed instanceId/.test(String(body?.error))) wrong.push(`${event}: answered ${status}`);
      if (JSON.stringify(is) !== JSON.stringify(was)) wrong.push(`${event}: changed the instance`);
    }
    return wrong;
  }

  for (const [who, held] of Object.entries(NOT_ADMINISTRATORS)) {
    it(`is refused for every kind but ping, and changes nothing: ${who}`, async () => {
      assert.deepEqual(await notRefused(who, held, kinds.filter(k => k !== 'ping'), SELF), []);
    });
  }

  it("is refused in a member's name too, a ping included, with a token bound to another instance", async () => {
    const stranger = { ...NOT_ADMINISTRATORS["a member's own token"], peerInstanceId: 'own-notice-stranger' };
    assert.deepEqual(await notRefused('stranger', stranger, kinds, MEMBER), []);
  });

  it('starts no sync when it is refused, and one when an administrator sends it', async () => {
    const key = await keyOf('sync', NOT_ADMINISTRATORS["a member's own token"]);
    await cyclesEnded();
    const before = await cycles();
    await send(key, 'sync_available');
    await cyclesEnded();
    assert.equal(await cycles(), before, 'a refused notice started a sync cycle');
    assert.equal((await send(admin, 'sync_available')).status, 204);
    await waitFor(async () => (await cycles()) === before + 1, 30_000, 50, 'the control never saw a cycle: this case could not have seen a refused one either');
  });

  it('passes as a ping with every valid token', async () => {
    for (const [who, held] of Object.entries(NOT_ADMINISTRATORS)) {
      const { status, body } = await send(await keyOf(`ping ${who}`, held), 'ping');
      assert.equal(status, 204, `${who}: ${JSON.stringify(body)}`);
    }
  });

  it('passes for every kind with an administrator, and still acts', async () => {
    for (const event of kinds) {
      startAgain();
      const { status, body } = await send(admin, event);
      assert.equal(status, 204, `${event}: ${JSON.stringify(body)}`);
      if (event === 'member_removed') assert.deepEqual([state().networks, state().ejected], [[], [NET]], 'an administrator could not eject this instance');
      if (event === 'member_departed') assert.deepEqual(state().networks, [{ id: NET, members: [MEMBER] }], 'the row of this instance stayed');
    }
  });

  it("does not touch what members send: a member's own token passes with the member's own id for every kind", async () => {
    for (const event of kinds) {
      startAgain();
      const { status, body } = await send(await keyOf(`member ${event}`, NOT_ADMINISTRATORS["a member's own token"]), event, MEMBER);
      assert.equal(status, 204, `${event}: ${JSON.stringify(body)}`);
      await cyclesEnded();
    }
  });
});
