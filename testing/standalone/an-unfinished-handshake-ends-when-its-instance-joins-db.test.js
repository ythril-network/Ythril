/**
 * A token of an unfinished handshake lives no longer than that handshake.
 *
 *  - When an instance becomes a member here and was a peer in no network before, every other unfinished handshake under its id ends, and its token
 *    is no longer valid. That holds at every place that stores a member.
 *  - A handshake that ended cannot be finished: nothing is stored, and the refusal says to ask for a new invite.
 *  - A join held for a vote is unfinished until the vote admits the instance. The same holds for it, and an instance that proves itself with the token
 *    of that join goes on with both. A join the administrator opened belongs to no handshake, so none can end it.
 *  - One handshake is answered once and finished once, also when two requests arrive at the same time.
 *  - An instance that left its last network here while a join of it waits starts again: until a network admits it, none of its handshakes is finished.
 *  - The first start with this rule finds the joins that are held already, and they follow it from there on. A step back to an older version and the
 *    update after it end no token of a member.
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
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { listenApp } from '../_shared/in-process-app.mjs';
import { tempInstanceDir, removeInstanceDir, bootInstance, startFakePeer, allowEngineToDialPrivatePeers } from './_vote-round-instance.mjs';
import { SELF, P1 } from './_vote-round-sites.mjs';
import { member, network } from './_governance-cycle.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { stripComments } from './_strip-comments.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const skip = await mongoSkipReason();
const bcrypt = createRequire(new URL('../../server/package.json', import.meta.url))('bcrypt');
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT', 'SKIP_SYNC_RATE_LIMIT']) process.env[k] = 'true';
allowEngineToDialPrivatePeers();
const dir = tempInstanceDir('ythril-unfinished-handshake-');

/** Greater than SELF, so this instance is the one that opens a pairing. */
const JOINER = 'ffffffff-0000-4000-8000-0000000000a2';
const PARENT = 'ffffffff-0000-4000-8000-0000000000c3';
const STRANGER = 'ffffffff-0000-4000-8000-0000000000d4';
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

/** An open invite to a network. */
async function invited(networkId) {
  const invite = await asAdmin('POST', '/api/invite/generate', { networkId });
  assert.equal(invite.status, 201, JSON.stringify(invite.body));
  return { handshakeId: invite.body.handshakeId, networkId };
}
const apply = (invite, { url = HOME, proof, instanceId = JOINER } = {}) => call('POST', '/api/invite/apply', {
  ...invite, instanceId, instanceLabel: 'Joiner', instanceUrl: url, rsaPublicKeyPem: pair.publicKey,
}, proof);
/** Ask for an invite and answer it under the joiner's id: the handshake, with the token it was handed. */
async function applied(networkId, opts) {
  const invite = await invited(networkId);
  const r = await apply(invite, opts);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return { ...invite, token: crypto.privateDecrypt(oaep(pair.privateKey), Buffer.from(r.body.encryptedTokenForB, 'base64')).toString() };
}
const finalize = (handshake, token) => call('POST', '/api/invite/finalize', { handshakeId: handshake.handshakeId, encryptedTokenForA: sealed(token) });
async function joined(networkId, token, opts) {
  const handshake = await applied(networkId, opts);
  const r = await finalize(handshake, token);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(memberOf(networkId) !== undefined, r.body.status === 'joined', `the answer says '${r.body.status}'`);
  return { ...handshake, answer: r.body };
}
/** The one vote a round here waits for. */
async function voteYes(networkId, roundId) {
  const r = await call('POST', `/api/sync/networks/${networkId}/votes/${roundId}`, { vote: 'yes', instanceId: P1 }, voter.plaintext);
  assert.equal(r.status, 200, JSON.stringify(r.body));
}
/** The administrator adds the joiner, and lets it in by the network's invite key. */
const added = (networkId, url) => asAdmin('POST', `/api/networks/${networkId}/members`, { instanceId: JOINER, label: 'Joiner', url, token: 'ythril_of-the-joiner' });
const byKey = (networkId, url) => {
  change(() => { networkOf(networkId).inviteKeyHash ??= bcrypt.hashSync(KEY, 4); });
  return asAdmin('POST', `/api/networks/${networkId}/join`, { inviteKey: KEY, instanceId: JOINER, label: 'Joiner', url, token: 'ythril_of-the-joiner' });
};
/** What every start does with the handshakes it finds. */
const starts = async () => (await import('../../server/dist/networks/handshakes-at-start.js')).settleHandshakes();
/** Take the joiner out of a network. */
async function removed(networkId) {
  const r = await asAdmin('DELETE', `/api/networks/${networkId}/members/${JOINER}`);
  assert.equal(r.status, 204, JSON.stringify(r.body));
}
/** Run `step` once while a token is being hashed: between what a request checked before and what it stores after. */
function whileATokenIsHashed(t, step) {
  const { hash } = bcrypt;
  let ran = false;
  t.mock.method(bcrypt, 'hash', async (...args) => {
    const made = await hash.apply(bcrypt, args);
    if (!ran) { ran = true; await step(); }
    return made;
  });
}
const becomesAPeerElsewhere = () => change(() => { networkOf(OTHER).members = [member(JOINER, { url: HOME })]; });
const networkOf = (id) => loader.getConfig().networks.find(n => n.id === id);
const memberOf = (id) => networkOf(id).members.find(m => m.instanceId === JOINER);
const outbound = () => loader.getSecrets().peerTokens[JOINER];
const tokensOfJoiner = () => loader.getConfig().tokens.filter(t => t.peerInstanceId === JOINER);
const isValid = async (token) => (await tokens.findMatchingToken(token)) !== null;
/** When the token of a handshake in flight runs out. */
const soon = () => new Date(Date.now() + 600_000).toISOString();
/** The warnings that name this token while `step` runs. */
async function warningsAbout(id, step) {
  const { lines } = await logLinesDuring(step);
  return lines.filter(l => l.includes('WARN') && l.includes(id));
}
/** As a version before this rule left the config: no token says that its handshake is unfinished, and no round names its token. */
const beforeTheRule = () => change(cfg => {
  for (const t of cfg.tokens) delete t.unfinished;
  for (const r of cfg.networks.flatMap(n => n.pendingRounds)) delete r.joinerTokenId;
});
/** What a version before this rule does when the vote passes: it stores the member, and knows no mark and no note. */
const admittedByAnOlderVersion = (networkId, roundId) => change(() => {
  const net = networkOf(networkId);
  const round = net.pendingRounds.find(r => r.roundId === roundId);
  Object.assign(round, { concluded: true, passed: true, outcome: 'passed', concludedAt: new Date().toISOString() });
  net.members.push(round.pendingMember);
});
/** What a refused step must leave as it was: the members, the token we call with, and every token of the id. As the file holds them: a reload can come any time. */
const standing = () => JSON.parse(JSON.stringify({
  members: loader.getConfig().networks.map(n => n.members), outbound: outbound(),
  tokens: tokensOfJoiner().map(({ lastUsed: _l, ...t }) => t),
}));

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
      const r = await added(OTHER, HOME);
      assert.equal(r.status, 201, JSON.stringify(r.body));
      return OTHER;
    },
    'by the invite key': async () => {
      const r = await byKey(OTHER, HOME);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return OTHER;
    },
    'by a vote': async () => {
      const r = await added(VOTED, HOME);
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

describe('a peer that the administrator lets into a second network at another address is a member there', { skip }, () => {
  for (const [name, ask] of [['added', added], ['by the invite key', byKey]]) {
    for (const alone of [false, true]) {
      it(`${name}, ${alone ? 'where this instance decides alone' : 'when the vote passes'}`, async () => {
        change(() => {
          networkOf(OTHER).members.push(member(JOINER, { url: HOME }));
          if (alone) networkOf(VOTED).members = [];
        });
        const r = await ask(VOTED, ELSEWHERE);
        if (alone) assert.ok([200, 201].includes(r.status), JSON.stringify(r.body));
        else await voteYes(VOTED, r.body.roundId);
        assert.equal(memberOf(VOTED)?.url, ELSEWHERE);
      });
    }
  }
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

describe('a start with a config that made an instance a member', { skip }, () => {
  it('ends its unfinished handshake', async () => {
    const unfinished = await applied(CLUB, { url: ELSEWHERE });
    change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
    await starts();
    assert.equal(await isValid(unfinished.token), false);
    assert.deepEqual(JSON.parse(readFileSync(`${dir}/config.json`, 'utf8')).tokens.filter(t => t.peerInstanceId === JOINER), [], 'the file still holds the token');
  });

  it('ends its join that waits for a vote, and the vote then stores nobody', async () => {
    const held = await joined(VOTED, 'ythril_of-somebody', { url: ELSEWHERE });
    change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
    await starts();
    assert.equal(await isValid(held.token), false);
    await voteYes(VOTED, held.answer.roundId);
    assert.equal(memberOf(VOTED), undefined);
  });

  for (const [name, sentTo, stays] of [['stays when it went to the address on record', HOME, true], ['ends when it went to another address', ELSEWHERE, false]]) {
    it(`and the token that this instance sent out ${name}`, async () => {
      const { plaintext } = await tokens.createToken({ name: 'peer:Joiner (club pairing)', peerInstanceId: JOINER, spaces: ['general'], unfinished: { sentTo }, expiresAt: soon() });
      change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
      await starts();
      assert.equal(await isValid(plaintext), stays);
    });
  }

  for (const [name, stays] of [['peer:Joiner (handshake)', false], ['peer:Joiner (club pairing)', false], ['made by hand', true], ['peer:Joiner, made by hand', true]]) {
    it(`and a token '${name}' that still expires ${stays ? 'stays' : 'ends'}, where a version before this rule left it`, async () => {
      const { plaintext } = await tokens.createToken({ name, peerInstanceId: JOINER, spaces: ['general'], expiresAt: soon() });
      change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
      await starts();
      assert.equal(await isValid(plaintext), stays);
    });
  }

  it('leaves the handshake of an instance that is no member alone', async () => {
    const { token } = await applied(CLUB);
    const was = standing();
    await starts();
    assert.deepEqual(standing(), was);
    assert.ok(await isValid(token));
  });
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

  /** A network of this instance alone, a tree with it as the root: it admits whom it invites at once, where a vote is asked its own passes it. */
  const decidesAlone = (networkId, type) => change(() => { Object.assign(networkOf(networkId), { type, members: [], myParentInstanceId: undefined }); });
  for (const type of ['braintree', 'closed', 'democratic', 'club', 'pubsub']) {
    it(`of an instance that is a peer already stores it in a second network at once: ${type}`, async () => {
      decidesAlone(TREE, type);
      const first = await joined(OTHER, 'ythril_first');
      const second = await joined(TREE, 'ythril_second', { proof: first.token });
      assert.equal(second.answer.status, 'joined');
      assert.ok(memberOf(TREE) && memberOf(OTHER));
      assert.equal(outbound(), 'ythril_second');
      assert.equal(tokensOfJoiner().length, 1);
      for (const id of [TREE, OTHER]) assert.equal((await call('GET', `/api/sync/networks/${id}/members`, undefined, second.token)).status, 200);
    });
  }

  it('of an instance whose join waits stores it in a network whose vote passes at once, and that join goes on', async () => {
    decidesAlone(TREE, 'braintree');
    const held = await joined(VOTED, 'ythril_first');
    const second = await joined(TREE, 'ythril_second', { proof: held.token });
    assert.ok(memberOf(TREE) && !memberOf(VOTED));
    await voteYes(VOTED, held.answer.roundId);
    assert.ok(memberOf(VOTED));
    assert.ok(await isValid(second.token));
  });

  it('that moves a member of a tree under this instance is finished, and its token reaches the network', async () => {
    change(() => { networkOf(TREE).members.push(member(JOINER, { url: HOME, parentInstanceId: PARENT, direction: 'push' })); });
    const invite = await asAdmin('POST', '/api/invite/generate', { networkId: TREE, reparentInstanceId: JOINER });
    const answer = await apply({ handshakeId: invite.body.handshakeId, networkId: TREE });
    const token = crypto.privateDecrypt(oaep(pair.privateKey), Buffer.from(answer.body.encryptedTokenForB, 'base64')).toString();
    const r = await finalize(invite.body, 'ythril_after-the-move');
    assert.equal(r.body.status, 'reparented', JSON.stringify(r.body));
    assert.equal(memberOf(TREE).parentInstanceId, SELF);
    assert.equal((await call('GET', '/api/sync/entities?spaceId=general', undefined, token)).status, 200);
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

  it('is refused when the token it was proven with is revoked by then, and the join that names that token is over', async () => {
    const { token } = await joined(CLUB, 'ythril_first');
    const [one, two] = [await applied(VOTED, { proof: token }), await applied(OTHER, { proof: token })];
    const held = await finalize(one, 'ythril_one');
    const proof = tokensOfJoiner().find(t => t.expiresAt === null);
    assert.equal((await asAdmin('DELETE', `/api/tokens/${proof.id}`)).status, 204);
    const was = standing();
    const r = await finalize(two, 'ythril_two');
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /revoked.*new invite/);
    assert.deepEqual(standing(), { ...was, tokens: [] }, 'more than the token of the refused handshake changed');
    await voteYes(VOTED, held.body.roundId);
    assert.equal(memberOf(VOTED), undefined);
  });

  it('happens once: of two requests at the same time one is refused', async (t) => {
    const handshake = await applied(VOTED);
    let first;
    whileATokenIsHashed(t, async () => { first = await finalize(handshake, 'ythril_first'); });
    const second = await finalize(handshake, 'ythril_second');
    assert.deepEqual([first.status, second.status], [200, 401]);
    assert.equal(networkOf(VOTED).pendingRounds.length, 1);
    assert.equal(outbound(), 'ythril_first');
  });
});

describe('answering an invite', { skip }, () => {
  it('is refused when its instance becomes a peer meanwhile, and leaves no token', async (t) => {
    const invite = await invited(CLUB);
    whileATokenIsHashed(t, becomesAPeerElsewhere);
    const r = await apply(invite, { url: ELSEWHERE });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /new invite/);
    assert.deepEqual(tokensOfJoiner(), []);
  });

  for (const [name, finish] of [['applied', false], ['finished', true]]) {
    it(`is refused when another instance has ${name} it meanwhile, and leaves no token`, async (t) => {
      const invite = await invited(CLUB);
      let first;
      whileATokenIsHashed(t, async () => {
        first = await apply(invite);
        if (finish) assert.equal((await finalize(invite, 'ythril_of-the-joiner')).status, 200);
      });
      const late = await apply(invite, { url: ELSEWHERE, instanceId: STRANGER });
      assert.deepEqual([first.status, late.status], [200, 409], JSON.stringify(late.body));
      assert.deepEqual(loader.getConfig().tokens.filter(x => x.peerInstanceId === STRANGER), []);
      if (!finish) assert.equal((await finalize(invite, 'ythril_of-the-joiner')).status, 200);
      assert.deepEqual(networkOf(CLUB).members.map(m => m.instanceId), [JOINER]);
      assert.equal((await finalize(invite, 'ythril_again')).status, 401);
    });
  }
});

describe('an instance that left its last network here while a join of it waits', { skip }, () => {
  /** A member by an invite, with a join held for a vote under the same token, and then no member any more. */
  async function left() {
    const { token } = await joined(CLUB, 'ythril_first');
    const held = await joined(VOTED, 'ythril_second', { proof: token });
    await removed(CLUB);
    assert.ok(await isValid(held.token), 'its token is gone already, so this case asks nothing');
    return held;
  }

  it('goes on with its token when the vote admits it', async () => {
    const held = await left();
    await voteYes(VOTED, held.answer.roundId);
    assert.equal(memberOf(VOTED)?.url, HOME);
    assert.ok(await isValid(held.token));
    await starts();
    assert.ok(await isValid(held.token));
  });

  for (const [name, joinsFirst] of [
    ['another handshake under its id', () => joined(OTHER, 'ythril_of-somebody', { url: ELSEWHERE })],
    ['the administrator', () => added(OTHER, ELSEWHERE)],
  ]) {
    it(`loses its token and that join when ${name} makes it a member first`, async () => {
      const held = await left();
      await joinsFirst();
      assert.ok(memberOf(OTHER), 'nobody joined, so this case asks nothing');
      assert.equal(await isValid(held.token), false);
      await voteYes(VOTED, held.answer.roundId);
      assert.equal(memberOf(VOTED), undefined);
    });
  }

  for (const [name, handOver] of [['', async () => {}], [', also when an older version left it', async () => { beforeTheRule(); await starts(); }]]) {
    it(`loses the token of its invite when a join that the administrator opened admits it, and none that was made by hand${name}`, async () => {
      const opened = await added(VOTED, HOME);
      const { token } = await joined(CLUB, 'ythril_of-somebody', { url: ELSEWHERE });
      const made = [];
      for (const byHand of ['made by hand', 'peer:Joiner, made by hand']) made.push(await tokens.createToken({ name: byHand, peerInstanceId: JOINER, spaces: ['general'] }));
      await removed(CLUB);
      await handOver();
      assert.ok(await isValid(token), 'its token is gone already, so this case asks nothing');
      await voteYes(VOTED, opened.body.roundId);
      assert.equal(memberOf(VOTED)?.url, HOME);
      assert.deepEqual([await isValid(token), await isValid(made[0].plaintext), await isValid(made[1].plaintext)], [false, true, true]);
    });
  }
});

describe('a step back to a version before this rule, and the update again', { skip }, () => {
  /** The token stays and belongs to a finished handshake; the first start says so once. */
  async function assertGoesOn(token) {
    const [{ id }] = tokensOfJoiner();
    const [line, ...more] = await warningsAbout(id, starts);
    assert.deepEqual(more, []);
    assert.match(line, /older version.*delete it under Settings, Tokens/);
    assert.deepEqual(await warningsAbout(id, starts), [], 'a later start says it again');
    assert.ok(await isValid(token), 'the only token of a member has ended');
    assert.equal(tokensOfJoiner()[0].unfinished, undefined);
  }

  for (const [name, kept] of [['', true], [', also when its round is gone by then', false]]) {
    it(`an instance that was admitted meanwhile goes on with its token${name}`, async () => {
      const held = await joined(VOTED, 'ythril_first');
      await starts();
      admittedByAnOlderVersion(VOTED, held.answer.roundId);
      if (!kept) change(() => { networkOf(VOTED).pendingRounds = []; });
      await assertGoesOn(held.token);
    });
  }

  it('an instance that was admitted meanwhile goes on with its token while another join of it still waits, and that join too', async () => {
    const first = await joined(VOTED, 'ythril_first');
    const held = await joined(THIRD, 'ythril_second', { proof: first.token });
    await starts();
    admittedByAnOlderVersion(VOTED, first.answer.roundId);
    await assertGoesOn(held.token);
    await voteYes(THIRD, held.answer.roundId);
    assert.equal(memberOf(THIRD)?.url, HOME);
    assert.ok(await isValid(held.token));
  });

  it('an instance whose invite was finished meanwhile goes on with its token', async () => {
    const { token } = await applied(CLUB);
    change(() => { tokensOfJoiner()[0].expiresAt = null; networkOf(CLUB).members.push(member(JOINER, { url: HOME })); });
    await assertGoesOn(token);
  });

  it('changes nothing for members that did nothing meanwhile, at none of the three starts', async () => {
    for (const [id, name] of [[JOINER, 'peer:Joiner (handshake)'], [STRANGER, 'peer:Stranger (club pairing)'], [P1, 'peer:P1'], [PARENT, 'made by hand']]) {
      await tokens.createToken({ name, peerInstanceId: id, spaces: ['general'] });
      if (id !== PARENT) change(() => networkOf(CLUB).members.push(member(id, { url: HOME })));
    }
    const all = () => JSON.stringify([loader.getConfig().tokens, loader.getConfig().networks]);
    const was = all();
    for (const version of ['the update', 'the step back', 'the update again']) {
      const { lines } = await logLinesDuring(starts);
      assert.deepEqual(lines.filter(l => l.includes('WARN')), [], `${version} names a token`);
      assert.equal(all(), was, `${version} changed something`);
    }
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
    for (const id of [VOTED, OTHER]) assert.equal((await call('GET', `/api/sync/networks/${id}/members`, undefined, second.token)).status, 200, `the token does not reach ${id}`);
    assert.deepEqual(tokensOfJoiner().map(t => Object.keys(t.rights.perSpace).sort()), [['general', 'notes']]);
  });

  it('goes on under the last token of an instance that is a peer and finishes two handshakes', async () => {
    const { token } = await joined(CLUB, 'ythril_first');
    const [one, two] = [await applied(VOTED, { proof: token }), await applied(OTHER, { proof: token })];
    const held = await finalize(one, 'ythril_one');
    assert.equal(held.body.status, 'vote_pending', JSON.stringify(held.body));
    assert.equal((await finalize(two, 'ythril_two')).status, 200);
    await voteYes(VOTED, held.body.roundId);
    assert.ok(memberOf(VOTED) && memberOf(OTHER));
    assert.deepEqual([await isValid(one.token), await isValid(two.token)], [false, true]);
  });

  it('admits its instance when the vote passes, and its token stays', async () => {
    const held = await joined(VOTED, 'ythril_first');
    await voteYes(VOTED, held.answer.roundId);
    assert.equal(memberOf(VOTED)?.url, HOME);
    assert.ok(await isValid(held.token));
    const next = await joined(OTHER, 'ythril_second', { proof: held.token });
    assert.ok(await isValid(next.token));
  });

  for (const [name, recorded, stored] of [['another address', ELSEWHERE, false], ['the same address', HOME, true]]) {
    it(`opened without a note of its token stores ${stored ? 'its instance' : 'nobody'} when the instance is a peer at ${name} by then`, async () => {
      const opened = await byKey(VOTED, HOME);
      assert.equal(opened.status, 202, JSON.stringify(opened.body));
      beforeTheRule();
      change(() => networkOf(OTHER).members.push(member(JOINER, { url: recorded })));
      await voteYes(VOTED, opened.body.roundId);
      // The same key again asks how the vote ended. The network has no other key by then.
      const answer = await asAdmin('POST', `/api/networks/${VOTED}/join`, { inviteKey: KEY, instanceId: JOINER, label: 'Joiner', url: HOME, token: 'ythril_of-the-joiner' });
      assert.equal(answer.status, stored ? 200 : 410, JSON.stringify(answer.body));
      if (!stored) assert.match(answer.body.error, /new invite/);
      assert.equal(memberOf(VOTED) !== undefined, stored);
    });
  }

  describe('since before this rule, after the first start with it', () => {
    const started = () => { beforeTheRule(); return starts(); };

    it('ends when its instance is added at another address, and the vote then stores nobody', async () => {
      const held = await joined(VOTED, 'ythril_of-the-held-join', { url: ELSEWHERE });
      await started();
      assert.equal((await added(OTHER, HOME)).status, 201);
      assert.equal(await isValid(held.token), false, 'the token of the held join is still valid');
      const was = standing();
      await voteYes(VOTED, held.answer.roundId);
      assert.deepEqual(standing(), was);
    });

    it('ends when a join that the administrator opened stores its instance first', async () => {
      const held = await joined(VOTED, 'ythril_of-the-held-join', { url: ELSEWHERE });
      const other = await added(THIRD, HOME);
      await started();
      await voteYes(THIRD, other.body.roundId);
      assert.equal(memberOf(THIRD)?.url, HOME);
      assert.equal(await isValid(held.token), false, 'the token of the held join is still valid');
    });

    it('admits its instance when the vote passes, and its token stays', async () => {
      const held = await joined(VOTED, 'ythril_first');
      await started();
      assert.ok(await isValid(held.token));
      await voteYes(VOTED, held.answer.roundId);
      assert.equal(memberOf(VOTED)?.url, HOME);
      assert.ok(await isValid(held.token));
    });

    it('is over when a later join of the same id took its token, and the later one goes on', async () => {
      const held = await joined(VOTED, 'ythril_of-the-held-join', { url: ELSEWHERE });
      const later = await joined(THIRD, 'ythril_of-the-joiner');
      await started();
      await voteYes(VOTED, held.answer.roundId);
      assert.equal(memberOf(VOTED), undefined);
      await voteYes(THIRD, later.answer.roundId);
      assert.equal(memberOf(THIRD)?.url, HOME);
      assert.ok(await isValid(later.token));
    });

    it('is over when a join of the same id that ran beside it took its token, and that one goes on', async () => {
      const [first, second] = [await applied(VOTED, { url: ELSEWHERE }), await applied(THIRD)];
      const held = await finalize(first, 'ythril_of-the-held-join');
      const later = await finalize(second, 'ythril_of-the-joiner');
      await started();
      await voteYes(VOTED, held.body.roundId);
      assert.equal(memberOf(VOTED), undefined);
      await voteYes(THIRD, later.body.roundId);
      assert.equal(memberOf(THIRD)?.url, HOME);
      assert.ok(await isValid(second.token));
    });

    it('is found by every start, after the tokens nobody needs are gone', () => {
      const start = stripComments(readFileSync(new URL('../../server/src/bootstrap.ts', import.meta.url), 'utf8'));
      const [orphans, replaced, held] = ['orphanedPeerInstanceIds(', 'supersededPeerTokenIds(', 'await settleHandshakes()'].map(call => start.indexOf(call));
      assert.ok(orphans > 0 && replaced > orphans && held > replaced, `the start does not run them in this order: ${[orphans, replaced, held]}`);
    });

    it('takes no token along that no handshake made, and none of an instance that is a member', async () => {
      const made = await tokens.createToken({ name: 'made by hand', peerInstanceId: JOINER, spaces: ['notes'] });
      await joined(VOTED, 'ythril_first');
      const again = await tokens.createToken({ name: 'made by hand', peerInstanceId: JOINER, spaces: ['notes'] });
      assert.equal(await isValid(made.plaintext), false, 'a finished handshake replaces the lasting tokens made before it');
      change(() => networkOf(OTHER).members.push(member(STRANGER)));
      const { plaintext } = await tokens.createToken({ name: 'peer:Stranger (handshake)', peerInstanceId: STRANGER, spaces: ['notes'] });
      await started();
      assert.deepEqual(loader.getConfig().tokens.filter(t => t.unfinished).map(t => [t.name, t.peerInstanceId]), [['peer:Joiner (handshake)', JOINER]]);
      assert.ok(await isValid(again.plaintext) && await isValid(plaintext));
    });

    it('is over when a join that was begun before it and finished after it took its token', async () => {
      const [first, second] = [await applied(VOTED, { url: ELSEWHERE }), await applied(CLUB)];
      const held = await finalize(first, 'ythril_of-the-held-join');
      assert.equal((await finalize(second, 'ythril_of-the-joiner')).status, 200);
      await removed(CLUB);
      assert.ok(await isValid(second.token), 'the token of the second handshake is gone, so this case asks nothing');
      await started();
      await voteYes(VOTED, held.body.roundId);
      assert.equal(memberOf(VOTED), undefined);
    });

    it('is over when two tokens could be its own', async () => {
      const held = await joined(VOTED, 'ythril_first');
      await tokens.createToken({ name: tokensOfJoiner()[0].name, peerInstanceId: JOINER, spaces: ['general'] });
      await started();
      await voteYes(VOTED, held.answer.roundId);
      assert.equal(memberOf(VOTED), undefined);
    });

    it('goes on beside an invite that was answered and not finished', async () => {
      const held = await joined(VOTED, 'ythril_first');
      const open = await applied(THIRD, { url: ELSEWHERE });
      await started();
      await voteYes(VOTED, held.answer.roundId);
      assert.equal(memberOf(VOTED)?.url, HOME);
      assert.deepEqual([await isValid(held.token), await isValid(open.token)], [true, false]);
    });

    for (const [name, joinsFirst] of [['is a member by then', true], ['is added after it', false]]) {
      it(`an invite that was answered and not finished is over when its instance ${name}`, async () => {
        const open = await applied(CLUB, { url: ELSEWHERE });
        if (joinsFirst) change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
        await started();
        if (!joinsFirst) assert.equal((await added(OTHER, HOME)).status, 201);
        assert.equal(await isValid(open.token), false);
      });
    }

    for (const [name, ask] of [['added', added], ['by the invite key', byKey]]) {
      it(`stores a member at another address that the administrator lets in, ${name}`, async () => {
        change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
        const opened = await ask(VOTED, ELSEWHERE);
        await started();
        await voteYes(VOTED, opened.body.roundId);
        assert.equal(memberOf(VOTED)?.url, ELSEWHERE);
      });
    }

    describe('names the token of an invite that only the administrator can judge', () => {
      const named = (step = started) => warningsAbout(tokensOfJoiner().find(t => t.name.endsWith('(handshake)')).id, step);

      it('where its join still waits and its instance is a member by then', async () => {
        const held = await joined(VOTED, 'ythril_first', { url: ELSEWHERE });
        change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
        const [line, ...more] = await named();
        assert.deepEqual(more, []);
        assert.match(line, /peer:Joiner \(handshake\).*last used: never.*still waits for a vote.*delete it under Settings, Tokens/);
        assert.ok(!line.includes(held.token) && !line.includes(tokensOfJoiner()[0].hash));
        assert.ok(await isValid(held.token), 'the start ended a token that its instance may use');
      });

      it('where its instance has another one too, at every start', async () => {
        await joined(CLUB, 'ythril_first');
        await tokens.createToken({ name: 'made by hand', peerInstanceId: JOINER, spaces: ['general'] });
        for (const step of [started, starts]) {
          const [line, ...more] = await named(step);
          assert.deepEqual(more, []);
          assert.match(line, /has another token too/);
        }
      });

      it('where its instance is on record at two addresses', async () => {
        const { token } = await joined(CLUB, 'ythril_first', { url: ELSEWHERE });
        change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
        const [line, ...more] = await named();
        assert.deepEqual(more, []);
        assert.match(line, /two addresses/);
        assert.ok(await isValid(token), 'the start ended a token that its instance may use');
      });

      it('and no other', async () => {
        await joined(CLUB, 'ythril_first');
        change(() => networkOf(OTHER).members.push(member(JOINER, { url: `${HOME}/` })));
        assert.deepEqual(await named(), []);
      });

      it('and none whose join was voted in before the update', async () => {
        const held = await joined(VOTED, 'ythril_first');
        beforeTheRule();
        admittedByAnOlderVersion(VOTED, held.answer.roundId);
        assert.deepEqual(await named(), []);
      });
    });
  });

  it('is left as it is by a later start, also when its instance was a member before', async () => {
    const { token } = await joined(CLUB, 'ythril_first');
    const held = await joined(VOTED, 'ythril_second', { proof: token });
    await removed(CLUB);
    const was = standing();
    await starts();
    assert.deepEqual(standing(), was);
    await voteYes(VOTED, held.answer.roundId);
    assert.equal(memberOf(VOTED)?.url, HOME);
    assert.ok(await isValid(held.token), 'the token that its instance syncs with has ended');
  });

  it('goes on beside the network that its member joins next, whoever adds it there', async () => {
    const { token } = await joined(CLUB, 'ythril_first');
    const held = await joined(VOTED, 'ythril_second', { proof: token });
    assert.equal((await added(OTHER, ELSEWHERE)).status, 201);
    assert.ok(await isValid(held.token), 'the token that its instance syncs with has ended');
    await voteYes(VOTED, held.answer.roundId);
    assert.equal(memberOf(VOTED)?.url, HOME);
  });

  it('goes on beside two more joins that show its token at the same time, and so do they', async () => {
    const FOURTH = 'dddddddd-0000-4000-8000-000000000006';
    change(cfg => { cfg.networks.push({ ...structuredClone(networkOf(THIRD)), id: FOURTH }); });
    const first = await joined(VOTED, 'ythril_first');
    const [one, two] = [await applied(THIRD, { proof: first.token }), await applied(FOURTH, { proof: first.token })];
    const rounds = [[VOTED, first.answer.roundId]];
    for (const [handshake, sent] of [[one, 'ythril_one'], [two, 'ythril_two']]) {
      const r = await finalize(handshake, sent);
      assert.equal(r.body.status, 'vote_pending', JSON.stringify(r.body));
      rounds.push([handshake.networkId, r.body.roundId]);
    }
    assert.deepEqual([await isValid(first.token), await isValid(one.token), await isValid(two.token)], [false, false, true]);
    for (const [networkId, roundId] of rounds) await voteYes(networkId, roundId);
    assert.deepEqual(rounds.map(([id]) => memberOf(id)?.url), [HOME, HOME, HOME]);
    assert.ok(await isValid(two.token));
  });

  it('stores nobody when a new config made its instance a member', async () => {
    const held = await joined(VOTED, 'ythril_of-the-held-join', { url: ELSEWHERE });
    change(() => networkOf(OTHER).members.push(member(JOINER, { url: HOME })));
    await voteYes(VOTED, held.answer.roundId);
    assert.equal(memberOf(VOTED), undefined);
  });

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

describe('an instance reaches no space through a network that it is no member of yet', { skip }, () => {
  /** What three kinds of door answer for a space: the ordinary ones, the file store and the sync routes. */
  const asked = async (token, space) => [
    (await call('POST', '/api/filter', { space, collection: 'entities' }, token)).status,
    (await call('GET', `/api/files/${space}?path=/`, undefined, token)).status,
    (await call('GET', `/api/sync/entities?spaceId=${space}`, undefined, token)).status,
  ];
  const assertReads = async (token, space) => assert.deepEqual(await asked(token, space), [200, 200, 200]);
  const assertRefused = async (token, space) => {
    const answers = await asked(token, space);
    assert.ok(answers.every(s => s === 403 || s === 404), `a door served '${space}': ${answers}`);
  };
  const governance = async (token, networkId) => [
    (await call('GET', `/api/sync/networks/${networkId}/members`, undefined, token)).status,
    (await call('GET', `/api/sync/networks/${networkId}/votes`, undefined, token)).status,
  ];
  // A space that never held a file has no folder to list yet, and its listing answers 404.
  before(async () => {
    for (const { id } of SPACES) {
      const stored = await asAdmin('POST', `/api/files/${id}?path=seeded.txt`, { content: 'seeded' });
      assert.ok(stored.status < 300, JSON.stringify(stored.body));
    }
  });

  it('while its invite is answered and not finished', async () => {
    const handshake = await applied(CLUB);
    await assertRefused(handshake.token, 'general');
    assert.equal((await finalize(handshake, 'ythril_of-the-joiner')).status, 200);
    await assertReads(handshake.token, 'general');
  });

  it('while its join waits for a vote: it reads the members and the votes of that network, and the space at the next call after the vote', async () => {
    const held = await joined(VOTED, 'ythril_of-the-joiner');
    await assertRefused(held.token, 'general');
    assert.deepEqual(await governance(held.token, VOTED), [200, 200]);
    assert.deepEqual(await governance(held.token, THIRD), [403, 403]);
    await voteYes(VOTED, held.answer.roundId);
    await assertReads(held.token, 'general');
  });

  it('and a member of another network goes on there meanwhile', async () => {
    const first = await joined(OTHER, 'ythril_of-the-joiner');
    const held = await joined(VOTED, 'ythril_of-the-joiner', { proof: first.token });
    await assertReads(held.token, 'notes');
    await assertRefused(held.token, 'general');
    await voteYes(VOTED, held.answer.roundId);
    await assertReads(held.token, 'general');
    await assertReads(held.token, 'notes');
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
      await added(OTHER, HOME);
      was = { ...standing(), tokens: [] };
    });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /new invite/);
    assert.deepEqual(standing(), was);
    assert.equal(networkOf(JOINED), undefined);
  });

  it('a join of this instance sends no token when its inviter becomes a peer at another address while that token is made', async (t) => {
    whileATokenIsHashed(t, becomesAPeerElsewhere);
    const r = await joinOut();
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /new invite/);
    assert.deepEqual(peer.seen.map(s => s.url), ['/api/invite/apply']);
    assert.deepEqual(tokensOfJoiner(), []);
    assert.equal(networkOf(JOINED), undefined);
  });

  it('a join of this instance is finished when its inviter is a peer at that address by then', async () => {
    const { port } = new URL(peer.url);
    const r = await joinOut(() => added(OTHER, `http://inviter.example:${port}`));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(tokensOfJoiner().length, 1);
  });

  it('a join of this instance stores nothing when its own token has ended by then', async () => {
    const { port } = new URL(peer.url);
    const r = await joinOut(() => added(OTHER, `http://inviter.example:${port}/another-instance`));
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(r.body.error, /may list this one as a member already; its operator removes it there first/);
    assert.deepEqual(tokensOfJoiner(), []);
    assert.equal(networkOf(JOINED), undefined);
  });

  it('a join of this instance stores nothing when a new config made its inviter a peer at another address', async () => {
    const r = await joinOut(becomesAPeerElsewhere);
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.deepEqual(tokensOfJoiner(), []);
    assert.equal(networkOf(JOINED), undefined);
  });

  const makers = {
    'an invite': { url: () => HOME, make: (shown) => joined(OTHER, 'ythril_of-the-joiner', { proof: shown }) },
    'a pairing': { url: () => peer.url, make: async () => { introduce(); assert.equal((await askToPair()).status, 200); } },
    'a join of this instance': {
      url: () => `http://inviter.example:${new URL(peer.url).port}`,
      make: async () => { const r = await joinOut(); assert.equal(r.status, 200, JSON.stringify(r.body)); },
    },
  };
  for (const [name, { url, make }] of Object.entries(makers)) {
    it(`a token that ${name} makes has no administrator rights, also when an administrator gave them to the one it replaces`, async () => {
      change(() => { networkOf(THIRD).members.push(member(JOINER, { url: url() })); });
      const old = await tokens.createToken({ name: 'peer', peerInstanceId: JOINER, admin: true });
      await make(old.plaintext);
      const [made, ...more] = tokensOfJoiner();
      assert.deepEqual(more, []);
      assert.notEqual(made.id, old.record.id);
      const { instanceAdmin, createSpaces, floor, spaceAdmin } = made.rights;
      assert.deepEqual([instanceAdmin, createSpaces, floor, spaceAdmin ?? null], [false, false, null, null]);
    });
  }

  describe('a pairing', () => {
    it('that is opened here is confirmed with its own token and with no other', async () => {
      introduce();
      introduce(OTHER);
      const areas = Object.fromEntries(['knowledge', 'files', 'schema', 'dataQuality', 'networks'].map(a => [a, 'read']));
      const reader = await tokens.createToken({ name: 'reader', rights: { instanceAdmin: false, createSpaces: false, floor: areas, perSpace: {} } });
      const confirm = async (key) => (await call('POST', `/api/sync/networks/${CLUB}/pair/confirm`, { instanceId: JOINER, token: 'ythril_of-the-joiner' }, key)).status;
      const seen = {};
      answer = async (_method, url, raw) => {
        const { token } = JSON.parse(raw);
        if (url.includes(OTHER)) { seen['of another pairing'] = await confirm(token); return { status: 503 }; }
        await pairing.pairIntroduced(OTHER);
        seen['a person that only reads'] = await confirm(reader.plaintext);
        seen['of a member'] = await confirm(voter.plaintext);
        const own = networkOf(CLUB).introductions[0].pairingTokenId;
        const expires = (at) => change(cfg => { cfg.tokens.find(t => t.id === own).expiresAt = at; });
        const until = loader.getConfig().tokens.find(t => t.id === own).expiresAt;
        expires(new Date(Date.now() - 1000).toISOString());
        seen['its own, run out'] = await confirm(token);
        expires(until);
        seen.members = memberOf(CLUB) ?? null;
        seen['its own'] = await confirm(token);
        return { status: 200, body: { status: 'paired' } };
      };
      await pairing.pairIntroduced(CLUB);
      assert.deepEqual(seen, { 'of another pairing': 403, 'a person that only reads': 403, 'of a member': 403, 'its own, run out': 401, members: null, 'its own': 200 });
      assert.ok(memberOf(CLUB));
    });

    it('that is answered here asks for the address on record again before it calls', async (t) => {
      introduce();
      whileATokenIsHashed(t, becomesAPeerElsewhere);
      assert.notEqual((await askToPair()).status, 200);
      assert.deepEqual(peer.seen, []);
      assert.deepEqual(tokensOfJoiner(), []);
    });

    it('that is opened here asks for the address on record again before it calls', async (t) => {
      introduce();
      whileATokenIsHashed(t, becomesAPeerElsewhere);
      await pairing.pairIntroduced(CLUB);
      assert.deepEqual(peer.seen, []);
      assert.deepEqual(tokensOfJoiner(), []);
      assert.match(networkOf(CLUB).introductions[0].lastError, /not on record/);
    });

    it('is not stored when its instance is a member at another address by then', async () => {
      introduce();
      answer = async () => {
        await added(OTHER, HOME);
        return { status: 200, body: {} };
      };
      assert.equal((await askToPair()).status, 409);
      assert.equal(memberOf(CLUB), undefined);
      assert.deepEqual(tokensOfJoiner(), []);
    });

    for (const [name, meanwhile] of [
      ['a new config made its instance a member at another address', becomesAPeerElsewhere],
      ['its token was revoked', () => change(cfg => { cfg.tokens = cfg.tokens.filter(t => t.peerInstanceId !== JOINER); })],
    ]) {
      it(`is not stored when ${name} by then`, async () => {
        introduce();
        answer = () => { meanwhile(); return { status: 200, body: {} }; };
        assert.equal((await askToPair()).status, 409);
        assert.equal(peer.seen.length, 1, 'the other side was not called, so this case asks nothing');
        assert.equal(memberOf(CLUB), undefined);
        assert.deepEqual(tokensOfJoiner(), []);
      });
    }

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
