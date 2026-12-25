/**
 * A token of an unfinished handshake lives no longer than that handshake.
 *
 *  - When an instance becomes a member here and was a peer in no network before, every other unfinished handshake under its id ends, and its token
 *    is no longer valid. That holds at every place that stores a member.
 *  - A handshake that ended cannot be finished: nothing is stored, and the refusal says to ask for a new invite.
 *  - A join held for a vote is unfinished until the vote admits the instance. The same holds for it, and an instance that proves itself with the token
 *    of that join goes on with both.
 *  - A pairing asks for the address on record again right before it calls, and one that ends without a member leaves no token.
 *
 * The invites, the votes and the members go through the mounted application; the pairings and this instance's own joins meet a real HTTP peer.
 *
 * Run: node --test testing/standalone/an-unfinished-handshake-ends-when-its-instance-joins-db.test.js
 * (requires a prior server build and the test MongoDB: the application writes its audit entries there)
 */
import { describe, it, before, after, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { createRequire } from 'node:module';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstanceDir, removeInstanceDir, bootInstance, startFakePeer, allowEngineToDialPrivatePeers } from './_vote-round-instance.mjs';
import { SELF, P1 } from './_vote-round-sites.mjs';
import { member, network } from './_governance-cycle.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';

const skip = await mongoSkipReason();
const bcrypt = createRequire(new URL('../../server/package.json', import.meta.url))('bcrypt');
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
allowEngineToDialPrivatePeers();
const dir = tempInstanceDir('ythril-unfinished-handshake-');

/** Greater than SELF, so this instance is the one that opens a pairing. */
const JOINER = 'ffffffff-0000-4000-8000-0000000000a2';
const PARENT = 'ffffffff-0000-4000-8000-0000000000c3';
const [CLUB, OTHER, VOTED, TREE, THIRD] = ['1', '2', '3', '4', '5'].map(n => `dddddddd-0000-4000-8000-00000000000${n}`);
const HOME = 'https://joiner.example';
const ELSEWHERE = 'https://elsewhere.example';
const KEY = 'ythril_invite_the-key-of-the-club-network';
const SPACES = ['general', 'notes'].map(id => ({ id, label: id, folders: [], ...(id === 'general' ? { builtIn: true } : {}) }));

const pair = crypto.generateKeyPairSync('rsa', {
  modulusLength: 4096, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});
const oaep = (key) => ({ key, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' });
const sealed = (token) => crypto.publicEncrypt(oaep(pair.publicKey), Buffer.from(token)).toString('base64');

let app, loader, tokens, admin, voter;

/** Boot with the five networks; the two tokens of the harness are made once. */
async function boot() {
  const keep = [admin, voter].filter(Boolean).map(t => ({ ...t.record }));
  loader = await bootInstance(dir, {
    instanceId: SELF, spaces: SPACES, tokens: keep, peerTokens: {},
    networks: [
      network('club', [], { id: CLUB, spaces: ['general'] }),
      network('club', [], { id: OTHER, spaces: ['notes'], inviteKeyHash: bcrypt.hashSync(KEY, 4) }),
      network('closed', [member(P1)], { id: VOTED, spaces: ['general'] }),
      network('braintree', [member(PARENT)], { id: TREE, spaces: ['general'], myParentInstanceId: PARENT }),
      network('closed', [member(P1)], { id: THIRD, spaces: ['notes'] }),
    ],
  });
}

before(async () => {
  if (skip) return;
  await openTestMongo('unfinished_handshake');
  // Every key pair of this file is the same one: making a pair takes seconds, and no case is about it.
  mock.method(crypto, 'generateKeyPairSync', () => pair);
  tokens = await import('../../server/dist/auth/tokens.js');
  await boot();
  admin = await tokens.createToken({ name: 'admin', admin: true });
  voter = await tokens.createToken({ name: 'peer', peerInstanceId: P1, spaces: ['general', 'notes'] });
  app = await listenApp();
});
after(async () => { mock.restoreAll(); await app?.close(); if (!skip) await closeTestMongo(); removeInstanceDir(dir); });
beforeEach(async () => { if (!skip) await boot(); });

/** Change the config, and save it: a reload from disk would take back a change that is in memory only. */
function change(edit) {
  const cfg = loader.getConfig();
  edit(cfg);
  loader.saveConfig(cfg);
}

async function call(method, url, body, key) {
  const r = await fetch(`${app.url}${url}`, {
    method, signal: AbortSignal.timeout(60_000),
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : undefined };
}
const asAdmin = (method, url, body) => call(method, url, body, admin.plaintext);

/** Ask for an invite and answer it under the joiner's id: the handshake, with the token it was handed. */
async function applied(networkId, { url = HOME, proof } = {}) {
  const invite = await asAdmin('POST', '/api/invite/generate', { networkId });
  assert.equal(invite.status, 201, JSON.stringify(invite.body));
  const { handshakeId } = invite.body;
  const r = await call('POST', '/api/invite/apply', {
    handshakeId, networkId, instanceId: JOINER, instanceLabel: 'Joiner', instanceUrl: url, rsaPublicKeyPem: pair.publicKey,
  }, proof);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { handshakeId, token: crypto.privateDecrypt(oaep(pair.privateKey), Buffer.from(r.body.encryptedTokenForB, 'base64')).toString() };
}
const finalize = (handshake, token) => call('POST', '/api/invite/finalize', { handshakeId: handshake.handshakeId, encryptedTokenForA: sealed(token) });
async function joined(networkId, token, opts) {
  const handshake = await applied(networkId, opts);
  const r = await finalize(handshake, token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { ...handshake, answer: r.body };
}
/** The one vote a round here waits for. */
async function voteYes(networkId, roundId) {
  const r = await call('POST', `/api/sync/networks/${networkId}/votes/${roundId}`, { vote: 'yes', instanceId: P1 }, voter.plaintext);
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

const networkOf = (id) => loader.getConfig().networks.find(n => n.id === id);
const memberOf = (id) => networkOf(id).members.find(m => m.instanceId === JOINER);
const outbound = () => loader.getSecrets().peerTokens[JOINER];
const tokensOfJoiner = () => loader.getConfig().tokens.filter(t => t.peerInstanceId === JOINER);
const isValid = async (token) => (await tokens.findMatchingToken(token)) !== null;
/** What a refused step must leave as it was: the members, the token we call with, and every token of the id. */
const standing = () => structuredClone({
  members: loader.getConfig().networks.map(n => n.members), outbound: outbound(),
  tokens: tokensOfJoiner().map(({ lastUsed: _l, ...t }) => t),
});

/** The handshake is over: its token is none any more, and finishing it is refused and stores nothing. */
async function assertEnded(handshake) {
  assert.equal(await isValid(handshake.token), false, 'the token of the unfinished handshake is still accepted');
  const was = standing();
  const r = await finalize(handshake, 'ythril_of-the-unfinished-handshake');
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.match(r.body.error, /new invite/);
  assert.deepEqual(standing(), was);
}

describe('an unfinished handshake ends when its instance becomes a member', { skip }, () => {
  const doors = {
    'by another invite': async () => { await joined(OTHER, 'ythril_of-the-joiner'); return OTHER; },
    'added by the administrator': async () => {
      const r = await asAdmin('POST', `/api/networks/${OTHER}/members`, { instanceId: JOINER, label: 'Joiner', url: HOME, token: 'ythril_of-the-joiner' });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return OTHER;
    },
    'by the invite key': async () => {
      const r = await asAdmin('POST', `/api/networks/${OTHER}/join`, { inviteKey: KEY, instanceId: JOINER, label: 'Joiner', url: HOME, token: 'ythril_of-the-joiner' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return OTHER;
    },
    'by a vote': async () => {
      const r = await asAdmin('POST', `/api/networks/${VOTED}/members`, { instanceId: JOINER, label: 'Joiner', url: HOME, token: 'ythril_of-the-joiner' });
      assert.equal(r.status, 202, JSON.stringify(r.body));
      await voteYes(VOTED, r.body.roundId);
      return VOTED;
    },
    'as the new parent of this instance': async () => {
      const r = await asAdmin('POST', `/api/networks/${TREE}/reparent-self`, {
        newParentInstanceId: JOINER, newParentLabel: 'Joiner', newParentUrl: HOME, tokenForNewParent: 'ythril_of-the-joiner', originalParentInstanceId: PARENT,
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return TREE;
    },
  };
  for (const [name, join] of Object.entries(doors)) {
    it(name, async () => {
      const unfinished = await applied(CLUB, { url: ELSEWHERE });
      assert.ok(await isValid(unfinished.token), 'the handshake was not open, so this case asks nothing');
      const where = await join();
      assert.ok(memberOf(where));
      await assertEnded(unfinished);
      assert.equal(memberOf(CLUB), undefined);
    });
  }

  it('and a token the administrator made for that instance stays', async () => {
    const made = await tokens.createToken({ name: 'made by hand', peerInstanceId: JOINER, spaces: ['notes'], expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    await doors['added by the administrator']();
    assert.ok(await isValid(made.plaintext));
  });
});

it('no door answers that a token belongs to an unfinished handshake', { skip }, async () => {
  const { token } = await applied(CLUB);
  const [stored] = tokensOfJoiner();
  assert.ok(stored.unfinished, 'the token does not say so itself, so this case asks nothing');
  const own = await call('GET', '/api/tokens/me', undefined, token);
  const list = await asAdmin('GET', '/api/tokens');
  for (const a of [own, list]) {
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.ok(JSON.stringify(a.body).includes(stored.id));
    assert.doesNotMatch(JSON.stringify(a.body), /unfinished/);
  }
});

describe('finishing an invite', { skip }, () => {
  it('is refused when its instance is a peer by then, also when the membership came with a new config', async () => {
    const unfinished = await applied(CLUB, { url: ELSEWHERE });
    change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
    loader.saveSecrets({ ...loader.getSecrets(), peerTokens: { [JOINER]: 'ythril_of-the-joiner' } });
    const r = await finalize(unfinished, 'ythril_of-the-unfinished-handshake');
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /new invite/);
    assert.equal(outbound(), 'ythril_of-the-joiner');
    assert.equal(memberOf(CLUB), undefined);
    assert.equal(await isValid(unfinished.token), false, 'the token of a refused handshake is still valid');
  });

  it('of an instance that joins two networks one after the other works, and one token reaches both', async () => {
    const first = await joined(CLUB, 'ythril_first');
    const second = await joined(OTHER, 'ythril_second', { proof: first.token });
    assert.ok(memberOf(CLUB) && memberOf(OTHER));
    assert.equal(outbound(), 'ythril_second');
    assert.equal(tokensOfJoiner().length, 1);
    for (const id of [CLUB, OTHER]) assert.equal((await call('GET', `/api/sync/networks/${id}/members`, undefined, second.token)).status, 200);
  });

  it('of two first handshakes at once needs one repeat, and the repeat works', async () => {
    const [one, two] = [await applied(CLUB), await applied(OTHER)];
    assert.equal((await finalize(one, 'ythril_one')).status, 200);
    await assertEnded(two);
    await joined(OTHER, 'ythril_two', { proof: one.token });
    assert.ok(memberOf(CLUB) && memberOf(OTHER));
  });

  it('of an instance that is a peer already goes on beside another one', async () => {
    const { token } = await joined(CLUB, 'ythril_first');
    change(() => { networkOf(THIRD).type = 'club'; });
    const [one, two] = [await applied(OTHER, { proof: token }), await applied(THIRD, { proof: token })];
    for (const [handshake, sent] of [[one, 'ythril_one'], [two, 'ythril_two']]) assert.equal((await finalize(handshake, sent)).status, 200);
    assert.ok(memberOf(OTHER) && memberOf(THIRD));
    assert.ok(await isValid(two.token));
  });
});

describe('a join held for a vote', { skip }, () => {
  it('ends when its instance joins another network without its token, and the vote then stores nobody', async () => {
    const held = await joined(VOTED, 'ythril_of-the-held-join', { url: ELSEWHERE });
    assert.equal(held.answer.status, 'vote_pending');
    await joined(OTHER, 'ythril_of-the-joiner');
    assert.equal(await isValid(held.token), false, 'the token of the held join is still valid');
    const was = standing();
    await voteYes(VOTED, held.answer.roundId);
    assert.deepEqual(standing(), was);
  });

  it('is not stored when another join of the same id took its place', async () => {
    const held = await joined(VOTED, 'ythril_of-the-held-join', { url: ELSEWHERE });
    const later = await joined(THIRD, 'ythril_of-the-joiner');
    await voteYes(VOTED, held.answer.roundId);
    assert.equal(memberOf(VOTED), undefined);
    await voteYes(THIRD, later.answer.roundId);
    assert.equal(memberOf(THIRD)?.url, HOME);
    assert.ok(await isValid(later.token));
  });

  it('goes on beside another join that shows its token, and so do both memberships', async () => {
    const held = await joined(VOTED, 'ythril_first');
    const second = await joined(OTHER, 'ythril_second', { proof: held.token });
    await voteYes(VOTED, held.answer.roundId);
    assert.ok(memberOf(VOTED) && memberOf(OTHER));
    assert.equal(outbound(), 'ythril_second');
    assert.deepEqual([await isValid(held.token), await isValid(second.token)], [false, true]);
  });

  it('admits its instance when the vote passes, and its token stays', async () => {
    const held = await joined(VOTED, 'ythril_first');
    await voteYes(VOTED, held.answer.roundId);
    assert.equal(memberOf(VOTED)?.url, HOME);
    assert.ok(await isValid(held.token));
    const next = await joined(OTHER, 'ythril_second', { proof: held.token });
    assert.ok(await isValid(next.token));
  });

  /** A round from before this rule: it does not say which token belongs to it. */
  for (const [name, recorded, stored] of [['another address', ELSEWHERE, false], ['the same address', HOME, true]]) {
    it(`opened without a note of its token stores ${stored ? 'its instance' : 'nobody'} when the instance is a peer at ${name} by then`, async () => {
      const r = await asAdmin('POST', `/api/networks/${VOTED}/join`, { inviteKey: 'x', instanceId: JOINER, label: 'Joiner', url: HOME, token: 'ythril_t' });
      assert.equal(r.status, 400, 'that network has no key yet');
      change(() => { networkOf(VOTED).inviteKeyHash = bcrypt.hashSync(KEY, 4); });
      const present = () => asAdmin('POST', `/api/networks/${VOTED}/join`, { inviteKey: KEY, instanceId: JOINER, label: 'Joiner', url: HOME, token: 'ythril_t' });
      const opened = await present();
      assert.equal(opened.status, 202, JSON.stringify(opened.body));
      change(() => networkOf(OTHER).members.push(member(JOINER, { url: recorded })));
      await voteYes(VOTED, opened.body.roundId);
      const answer = await present();
      assert.equal(answer.status, stored ? 200 : 410, JSON.stringify(answer.body));
      if (!stored) assert.match(answer.body.error, /new invite/);
      assert.equal(memberOf(VOTED) !== undefined, stored);
    });
  }

  it('shows the id of its token at no door that answers a round', async () => {
    const held = await joined(VOTED, 'ythril_first');
    const [{ id }] = tokensOfJoiner();
    const { roundId } = held.answer;
    const round = networkOf(VOTED).pendingRounds.find(r => r.roundId === roundId);
    assert.ok(JSON.stringify(round).includes(id), 'the round does not name its token, so this case asks nothing');
    const answers = [
      await call('GET', `/api/sync/networks/${VOTED}/votes`, undefined, voter.plaintext),
      await asAdmin('GET', `/api/networks/${VOTED}/votes`),
      await asAdmin('GET', `/api/networks/${VOTED}`),
      await asAdmin('POST', `/api/networks/${VOTED}/votes/${roundId}`, { vote: 'yes' }),
    ];
    for (const a of answers) {
      assert.equal(a.status, 200, JSON.stringify(a.body));
      assert.ok(!JSON.stringify(a.body).includes(id), `a door answers the token's id: ${JSON.stringify(a.body)}`);
    }
    assert.ok(answers.slice(0, 2).every(a => JSON.stringify(a.body).includes(roundId)), 'the round was not in the answer, so this case asks nothing');
  });
});

describe('with another instance on the line', { skip: skip || privateAddressSkipReason() }, () => {
  let peer, pairing;
  /** What the peer answers, and what happens here before it does. */
  let answer = () => ({ status: 404 });
  before(async () => {
    peer = await startFakePeer((...request) => answer(...request));
    pairing = await import('../../server/dist/networks/member-introductions.js');
  });
  after(() => peer?.close());
  beforeEach(() => { peer.seen.length = 0; answer = () => ({ status: 200, body: { status: 'paired' } }); });

  const introduce = (networkId = CLUB) => {
    const introduction = { instanceId: JOINER, label: 'Joiner', url: peer.url, introducedBy: P1, introducedAt: '2026-01-01T00:00:00.000Z' };
    change(() => { networkOf(networkId).introductions = [introduction]; });
  };
  const askToPair = (networkId = CLUB) => call('POST', `/api/sync/networks/${networkId}/pair`, { instanceId: JOINER, token: 'ythril_of-the-joiner' });

  it('an unfinished handshake ends when its instance pairs', async () => {
    const unfinished = await applied(OTHER, { url: ELSEWHERE });
    introduce();
    assert.equal((await askToPair()).status, 200);
    await assertEnded(unfinished);
  });

  it('an unfinished handshake ends when this instance joins a network of that instance', async () => {
    const unfinished = await applied(OTHER, { url: ELSEWHERE });
    await joinOut();
    await assertEnded(unfinished);
  });

  /** This instance joins a network the peer invites it to. A join takes no private address written as a number, so the peer has a name. */
  async function joinOut(beforeFinalize = () => {}) {
    const { hostname, port } = new URL(peer.url);
    const lookup = mock.method(dns, 'lookup', async () => [{ address: hostname, family: 4 }]);
    answer = async (_method, url, raw) => {
      if (url.endsWith('/finalize')) { await beforeFinalize(); return { status: 200, body: { status: 'joined', members: [] } }; }
      return { status: 200, body: {
        encryptedTokenForB: crypto.publicEncrypt(oaep(JSON.parse(raw).rsaPublicKeyPem), Buffer.from('ythril_of-the-inviter')).toString('base64'), rsaPublicKeyPem: pair.publicKey,
        instanceId: JOINER, instanceLabel: 'Inviter', networkId: JOINED, networkLabel: 'Net', networkType: 'club', spaces: ['general'], networkSpaces: ['general'],
      } };
    };
    try {
      return await asAdmin('POST', '/api/networks/join-remote', {
        handshakeId: CLUB, inviteUrl: `http://inviter.example:${port}/api/invite/apply`, rsaPublicKeyPem: pair.publicKey, networkId: JOINED, myUrl: 'https://self.example', syncSchedule: '',
      });
    } finally { lookup.mock.restore(); }
  }
  const JOINED = 'dddddddd-0000-4000-8000-000000000009';

  it('a join of this instance stores nothing when its inviter is a peer at another address by then', async () => {
    let was;
    const r = await joinOut(async () => {
      await asAdmin('POST', `/api/networks/${OTHER}/members`, { instanceId: JOINER, label: 'Joiner', url: HOME, token: 'ythril_of-the-joiner' });
      was = { ...standing(), tokens: [] };
    });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /new invite/);
    assert.deepEqual(standing(), was);
    assert.equal(networkOf(JOINED), undefined);
  });

  it('a join of this instance is finished when its inviter is a peer at that address by then', async () => {
    const { port } = new URL(peer.url);
    const r = await joinOut(() => asAdmin('POST', `/api/networks/${OTHER}/members`, {
      instanceId: JOINER, label: 'Joiner', url: `http://inviter.example:${port}`, token: 'ythril_of-the-joiner',
    }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(tokensOfJoiner().length, 1);
  });

  describe('a pairing', () => {
    /** The instance becomes a member at another address while the token of the pairing is made. */
    const joinsElsewhereMeanwhile = (t) => {
      const hash = bcrypt.hash;
      t.mock.method(bcrypt, 'hash', async (...args) => {
        const made = await hash.apply(bcrypt, args);
        change(() => { networkOf(OTHER).members = [member(JOINER, { url: HOME })]; });
        return made;
      });
    };

    it('that is answered here asks for the address on record again before it calls', async (t) => {
      introduce();
      joinsElsewhereMeanwhile(t);
      assert.notEqual((await askToPair()).status, 200);
      assert.deepEqual(peer.seen, []);
      assert.deepEqual(tokensOfJoiner(), []);
    });

    it('that is opened here asks for the address on record again before it calls', async (t) => {
      introduce();
      joinsElsewhereMeanwhile(t);
      await pairing.pairIntroduced(CLUB);
      assert.deepEqual(peer.seen, []);
      assert.deepEqual(tokensOfJoiner(), []);
      assert.match(networkOf(CLUB).introductions[0].lastError, /not on record/);
    });

    it('is not stored when its instance is a member at another address by then', async () => {
      introduce();
      answer = async () => {
        await asAdmin('POST', `/api/networks/${OTHER}/members`, { instanceId: JOINER, label: 'Joiner', url: HOME, token: 'ythril_of-the-joiner' });
        return { status: 200, body: {} };
      };
      assert.equal((await askToPair()).status, 409);
      assert.equal(memberOf(CLUB), undefined);
      assert.deepEqual(tokensOfJoiner(), []);
    });

    for (const [name, start] of [['opened', () => pairing.pairIntroduced(CLUB)], ['answered', () => askToPair()]]) {
      it(`that was ${name} here and ends without a member leaves no token, also when its network is gone by then`, async () => {
        introduce();
        answer = async () => {
          assert.equal(tokensOfJoiner().length, 1, 'the pairing made no token, so this case asks nothing');
          change(cfg => { cfg.networks = cfg.networks.filter(n => n.id !== CLUB); });
          return { status: 200, body: {} };
        };
        await start();
        assert.equal(peer.seen.length, 1);
        assert.deepEqual(tokensOfJoiner(), []);
      });
    }

    it('goes on in a second network when the first one stored its instance at the address both call', async () => {
      introduce();
      introduce(OTHER);
      let other;
      answer = async () => {
        answer = () => ({ status: 200, body: {} });
        other = await askToPair(OTHER);
        return { status: 200, body: {} };
      };
      assert.equal((await askToPair()).status, 200);
      assert.equal(other.status, 200);
      assert.ok(memberOf(CLUB) && memberOf(OTHER));
      assert.equal(tokensOfJoiner().length, 1);
    });
  });
});
