/**
 * A pairing with an instance this one already knows, from any network, calls the address on record; only an unknown instance is called at the
 * address its introduction names.
 *
 * - A member's address is its own word, so an introduction does not change it.
 * - A pairing that fails or is refused leaves the token held for that member, and the one it holds here, as they were.
 * - Any address on record counts, from any network; the introduced one is called when it is among them.
 * - A pairing called at an address on record is finished once it is confirmed, and stored at the address on record then.
 * - An instance that became known while its pairing was open is not paired at another address than the one on record.
 *
 * Run: node --test testing/standalone/a-pairing-calls-a-known-member-at-its-address-on-record.test.js  (requires a prior server build)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, removeInstanceDir, bootInstance, startFakePeer, allowEngineToDialPrivatePeers } from './_vote-round-instance.mjs';
import { SELF, P1 } from './_vote-round-sites.mjs';
import { NET, member, network } from './_governance-cycle.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';

const dir = tempInstanceDir('ythril-known-pairing-');
/** Greater than SELF, so this instance is the one that opens. */
const SUBJECT = 'ffffffff-0000-4000-8000-0000000000a2';
const HELD = 'token-held-for-the-member';
const HANDED = 'ythril_handed-over-by-the-pairing';

describe('a pairing with an introduced instance', { skip: privateAddressSkipReason() }, () => {
  let onRecord, named, pairing;
  let status = 404;
  /** What happens here while the peer is answering. */
  let meanwhile = () => {};
  before(async () => {
    allowEngineToDialPrivatePeers();
    [onRecord, named] = await Promise.all([0, 1].map(() => startFakePeer(() => { meanwhile(); return { status, body: status === 200 ? { status: 'paired' } : { error: 'refused' } }; })));
    pairing = await import('../../server/dist/networks/member-introductions.js');
  });
  after(async () => { await Promise.all([onRecord, named].map(p => p?.close())); removeInstanceDir(dir); });
  beforeEach(() => { status = 404; meanwhile = () => {}; onRecord.seen.length = 0; named.seen.length = 0; });

  const other = () => network('closed', [member(SUBJECT, { url: onRecord.url })], { id: 'net-2', label: 'Other' });
  const tokenOnRecord = () => ({
    id: 'token-of-the-member', name: 'peer', hash: 'h', prefix: 'ythril_x', createdAt: '2026-01-01T00:00:00.000Z', lastUsed: null, expiresAt: null,
    peerInstanceId: SUBJECT, spaces: [],
  });
  const boot = (type, known, intro = {}) => bootInstance(dir, {
    instanceId: SELF, tokens: known ? [tokenOnRecord()] : [], peerTokens: known ? { [SUBJECT]: HELD } : {},
    networks: [
      network(type, [member(P1)], { introductions: [{ instanceId: SUBJECT, label: 'Subject', url: named.url, introducedBy: P1, introducedAt: '2026-01-01T00:00:00.000Z', ...intro }] }),
      ...(known ? [other()] : []),
    ],
  });
  const calls = () => ({ onRecord: onRecord.seen.length, named: named.seen.length });
  const held = (loader) => ({ outbound: loader.getSecrets().peerTokens[SUBJECT], inbound: loader.getConfig().tokens.filter(t => t.peerInstanceId === SUBJECT).map(t => t.id) });
  const listed = (loader) => loader.getConfig().networks.find(n => n.id === NET).members.find(m => m.instanceId === SUBJECT);
  const UNTOUCHED = { outbound: HELD, inbound: ['token-of-the-member'] };

  for (const type of ['club', 'closed', 'democratic']) {
    it(`${type}: opened here, calls a known member at the address on record, and a refusal changes no token`, async () => {
      const loader = await boot(type, true);
      await pairing.pairIntroduced(NET);
      assert.deepEqual(calls(), { onRecord: 1, named: 0 });
      assert.deepEqual(held(loader), UNTOUCHED);
      assert.equal(listed(loader), undefined);
    });

    it(`${type}: answered here, calls a known member at the address on record, and a refusal changes no token`, async () => {
      const loader = await boot(type, true);
      const answer = await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED });
      assert.equal(answer.status, 502);
      assert.deepEqual(calls(), { onRecord: 1, named: 0 });
      assert.deepEqual(held(loader), UNTOUCHED);
      assert.equal(listed(loader), undefined);
    });
  }

  it('stores a known member that confirmed at the address on record', async () => {
    const loader = await boot('club', true);
    status = 200;
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.deepEqual(calls(), { onRecord: 1, named: 0 });
    assert.equal(listed(loader)?.url, onRecord.url);
    assert.equal(held(loader).outbound, HANDED);
  });

  it('calls an unknown instance at the address its introduction names, and stores it there', async () => {
    const loader = await boot('club', false);
    status = 200;
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.deepEqual(calls(), { onRecord: 0, named: 1 });
    assert.equal(listed(loader)?.url, named.url);
  });

  it('calls the introduced address when it is on record in one network and an older one in another', async () => {
    const loader = await boot('club', true);
    const cfg = loader.getConfig();
    cfg.networks.push(network('closed', [member(SUBJECT, { url: `${named.url}/` })], { id: 'net-3', label: 'Third' }));
    status = 200;
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.deepEqual(calls(), { onRecord: 0, named: 1 });
  });

  it('finishes a pairing confirmed at the address on record, also when the member announces a new one meanwhile', async () => {
    const loader = await boot('club', true);
    status = 200;
    const moved = 'https://moved.example';
    meanwhile = () => { loader.getConfig().networks.find(n => n.id === 'net-2').members[0].url = moved; };
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.equal(listed(loader)?.url, moved);
    assert.equal(held(loader).outbound, HANDED);
  });

  for (const [name, recorded, answered] of [
    ['is not paired when another address is on record by then', () => onRecord.url, 409],
    ['is paired when the same address is on record by then', () => `${named.url}/`, 200],
  ]) {
    it(`an instance that becomes known while its pairing is open ${name}`, async () => {
      const loader = await boot('club', false);
      status = 200;
      meanwhile = () => {
        loader.getConfig().networks.push(network('closed', [member(SUBJECT, { url: recorded() })], { id: 'net-2', label: 'Other' }));
        loader.getSecrets().peerTokens[SUBJECT] = HELD;
      };
      assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, answered);
      assert.equal(listed(loader) !== undefined, answered === 200);
      const now = held(loader);
      assert.equal(now.outbound, answered === 200 ? HANDED : HELD);
      assert.equal(now.inbound.length, answered === 200 ? 1 : 0, 'the token minted for the pairing is kept only when it is finished');
    });
  }

  it('does not finish a pairing called at another address than the one now on record', async () => {
    const loader = await boot('club', true, { pairingTokenId: 'token-of-the-pairing' });
    const answer = await pairing.confirmPairing(NET, { id: 'token-of-the-pairing', peerInstanceId: SUBJECT }, { instanceId: SUBJECT, token: HANDED });
    assert.equal(answer.status, 409);
    assert.deepEqual(held(loader), UNTOUCHED);
    assert.equal(listed(loader), undefined);
  });
});
