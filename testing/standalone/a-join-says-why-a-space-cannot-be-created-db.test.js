/**
 * A join that cannot create one of its spaces, because the id cannot be used, says so and why.
 *
 * ## The rule
 *
 * A join creates the spaces of the network that this instance has not. When the creation of one is refused because of its id, the answer of the join is
 * `409` with that refusal, on `POST /api/networks/join-remote` and on `network_join_remote`:
 *
 * - the collections of the id still hold links in the form from before 5.0, or
 * - the id is one that this instance keeps from being used again.
 *
 * It answered `500` and pointed at the server log, which the caller of a join often cannot read. The rest is as with every other failure on that way:
 * a space that the join created before stays, the inviter is not told that the join is done, and no network and no token for the inviter is kept. The
 * same join goes through once the id can be used.
 *
 * The accept of a space that a network announced and that waits here creates it in the same way, so it answers the same, on
 * `POST /api/networks/:id/pending-spaces` and on `network_pending_space`: it said `500` and "see its log". The space still waits.
 *
 * ## How it runs
 *
 * The inviter is a small HTTP server that answers the two steps of the handshake as an instance does, with a token encrypted for the key it was sent.
 * It listens on this host's own address, because the server under test calls no loopback address, and is reached by a name, because the join takes no
 * private address in its body.
 *
 * Run: `node --test testing/standalone/a-join-says-why-a-space-cannot-be-created-db.test.js` (a Mongo the harness accepts, a prior
 * `npm run build` in server/).
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openB81cDoor } from './_b81c-door.mjs';
import { allowEngineToDialPrivatePeers, startFakePeer } from './_vote-round-instance.mjs';
import { privateAddressSkipReason, privateHostAddress } from './_private-address.mjs';

const skip = await mongoSkipReason() || privateAddressSkipReason();
allowEngineToDialPrivatePeers();
const T = { timeout: 120_000 };
const ENTITY = 'aaaaaaaa-0000-4000-8000-000000000097';
const HOST = 'inviter.example';
const INVITER = 'bbbbbbbb-0000-4000-8000-000000000001';
const KEYS = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });

let door, db, loader, inviter, spacesOffered;
const realLookup = dns.lookup;

/** The inviter's side of the handshake. */
function answer(method, url, raw) {
  const sent = raw ? JSON.parse(raw) : {};
  if (url.endsWith('/finalize')) return { status: 200, body: { status: 'joined', members: [] } };
  if (!url.endsWith('/apply')) return undefined;
  const token = crypto.publicEncrypt({ key: sent.rsaPublicKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, Buffer.from(`ythril_${'a'.repeat(40)}`));
  return { status: 200, body: {
    encryptedTokenForB: token.toString('base64'), rsaPublicKeyPem: KEYS.publicKey, instanceId: INVITER, instanceLabel: 'Inviter',
    networkId: sent.networkId, networkLabel: 'A club', networkType: 'club', spaces: spacesOffered,
  } };
}
const saved = () => JSON.parse(fs.readFileSync(process.env['CONFIG_PATH'], 'utf8'));
const listed = (id) => saved().spaces.some(s => s.id === id);
const bundle = (networkId) => ({
  handshakeId: crypto.randomUUID(), inviteUrl: `http://${HOST}:${new URL(inviter.url).port}/api/invite/apply`, rsaPublicKeyPem: KEYS.publicKey,
  networkId, myUrl: 'https://joiner.example',
});
const DOORS = {
  rest: { join: b => door.rest('POST', '/api/networks/join-remote', b), refusal: a => { assert.equal(a.status, 409, a.text); return a.body?.error; }, done: a => assert.equal(a.status, 200, a.text) },
  tool: { join: b => door.mcp('network_join_remote', b), refusal: a => { assert.equal(a.isError, true, a.text); assert.match(a.text, /^Error \(409\): /); return a.text; }, done: a => assert.equal(a.isError, false, a.text) },
};
/** The other door that brings a network's space here: the accept of one that waits. */
const ACCEPT = {
  rest: (id, body) => door.rest('POST', `/api/networks/${id}/pending-spaces`, body),
  tool: (id, body) => door.mcp('network_pending_space', { id, ...body }),
};
/** Each way an id cannot be used: how it comes about, a word of its refusal, and how the id is freed. */
const UNUSABLE = {
  'is kept back': {
    reason: /is reserved/,
    plant: id => { const cfg = loader.getConfig(); cfg.retiredSpaceIds = [...(cfg.retiredSpaceIds ?? []), id]; loader.saveConfig(cfg); },
    free: id => { const cfg = loader.getConfig(); cfg.retiredSpaceIds = cfg.retiredSpaceIds.filter(r => r !== id); loader.saveConfig(cfg); },
  },
  'has collections with old link lists': {
    reason: /before 5\.0/,
    plant: id => db.collection(`${id}_facts`).insertOne({ _id: 'a-fact', spaceId: id, fact: 'a fact', entityIds: [ENTITY], seq: 1 }),
    free: id => db.collection(`${id}_facts`).drop(),
  },
};

describe('a join says why a space cannot be created (real MongoDB)', { skip }, () => {
  before(async () => {
    door = await openB81cDoor({ name: 'joinrefused', spaces: ['home'], app: true });
    db = door.mongo.getDb();
    loader = await import('../../server/dist/config/loader.js');
    inviter = await startFakePeer(answer);
    dns.lookup = async (host, options) => {
      if (host !== HOST) return Reflect.apply(realLookup, dns, [host, options]);
      const address = { address: privateHostAddress(), family: 4 };
      return options?.all ? [address] : address;
    };
  });
  after(async () => {
    dns.lookup = realLookup;
    await inviter?.close();
    await door?.close();
  });

  for (const [how, { join, refusal, done }] of Object.entries(DOORS)) {
    it(`(${how}) collections with old link lists: a conflict with the reason, and the join goes through once they are gone`, T, async () => {
      const [first, taken, networkId] = [`${how}-first`, `${how}-old-lists`, crypto.randomUUID()];
      spacesOffered = [first, taken];
      await db.collection(`${taken}_facts`).insertOne({ _id: 'a-fact', spaceId: taken, fact: 'a fact', entityIds: [ENTITY], seq: 1 });
      const data = await db.collection(`${taken}_facts`).find({}).toArray();
      const [seen, tokens, networks] = [inviter.seen.length, saved().tokens.length, saved().networks.length];

      const said = refusal(await join(bundle(networkId)));
      assert.ok(said.includes(`'${taken}'`), `the refusal does not name the space: ${said}`);
      assert.match(said, /before 5\.0/);
      assert.equal(listed(taken), false);
      assert.equal(listed(first), true, 'fixture: the space before it was not created');
      assert.deepEqual(await db.collection(`${taken}_facts`).find({}).toArray(), data, 'the refused join changed a record');
      assert.deepEqual(inviter.seen.slice(seen).map(r => r.url), ['/api/invite/apply'], 'the inviter was told that the join is done');
      assert.deepEqual([saved().tokens.length, saved().networks.length], [tokens, networks], 'the refused join kept a token or a network');

      await db.collection(`${taken}_facts`).drop();
      done(await join(bundle(networkId)));
      assert.equal(listed(taken), true);
      assert.deepEqual(saved().networks.find(n => n.id === networkId)?.spaces, [first, taken]);
    });

    it(`(${how}) an id that this instance keeps from being used again: a conflict with the reason`, T, async () => {
      const kept = `${how}-kept`;
      spacesOffered = [kept];
      const cfg = loader.getConfig();
      cfg.retiredSpaceIds = [kept];
      loader.saveConfig(cfg);
      const [seen, networks] = [inviter.seen.length, saved().networks.length];
      const said = refusal(await join(bundle(crypto.randomUUID())));
      assert.ok(said.includes(`'${kept}'`), `the refusal does not name the space: ${said}`);
      assert.doesNotMatch(said, /server log/, 'the caller is sent to a log instead of being told the reason');
      assert.equal(listed(kept), false);
      assert.equal(saved().networks.length, networks);
      assert.deepEqual(inviter.seen.slice(seen).map(r => r.url), ['/api/invite/apply']);
    });

    for (const [why, { plant, reason, free }] of Object.entries(UNUSABLE)) {
      it(`(${how}) accepting a waiting space whose id ${why}: a conflict with the reason, the space still waits, and the accept goes through once the id is free`, T, async () => {
        const [id, networkId] = [`${how}-waits-${Object.keys(UNUSABLE).indexOf(why)}`, crypto.randomUUID()];
        const waiting = { networkId: id, localId: id, why: 'announced', from: INVITER, at: '2026-01-01T00:00:00.000Z' };
        const cfg = loader.getConfig();
        cfg.networks.push({
          id: networkId, label: 'A club', type: 'club', spaces: ['home'], votingDeadlineHours: 24, members: [], pendingRounds: [], pendingSpaces: [waiting],
        });
        loader.saveConfig(cfg);
        await plant(id);
        const network = () => saved().networks.find(n => n.id === networkId);

        const said = refusal(await ACCEPT[how](networkId, { spaceId: id, action: 'accept' }));
        assert.ok(said.includes(`'${id}'`), `the refusal does not name the space: ${said}`);
        assert.match(said, reason);
        assert.doesNotMatch(said, /see its log/, 'the operator is sent to a log instead of being told the reason');
        assert.match(said, /\. The pending entry is kept\.$/);
        assert.deepEqual(network().pendingSpaces, [waiting], 'the space waits no longer');
        assert.deepEqual([listed(id), network().spaces], [false, ['home']]);

        await free(id);
        done(await ACCEPT[how](networkId, { spaceId: id, action: 'accept' }));
        assert.deepEqual([listed(id), network().spaces, network().pendingSpaces ?? []], [true, ['home', id], []]);
      });
    }
  }
});
