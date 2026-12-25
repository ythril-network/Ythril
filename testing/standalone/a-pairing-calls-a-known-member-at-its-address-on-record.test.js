/**
 * A pairing with an instance this one already knows, from any network, calls the address on record; only an unknown instance is called at the
 * address its introduction names.
 *
 * - A member's address is its own word, so an introduction does not change it.
 * - A pairing that fails or is refused leaves the token held for that member, and the one it holds here, as they were.
 * - Any address on record counts, from any network; the introduced one is called when it is among them.
 * - A pairing called at an address on record is finished once it is confirmed, and stored at the address on record then.
 * - An instance that became known while its pairing was open is not paired at another address than the one on record.
 * - An unknown instance is stored at the address that was called, whatever its introduction says by then.
 * - A pairing replaces the tokens between two instances, so one runs at a time, whatever the network.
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
    [onRecord, named] = await Promise.all([0, 1].map(() => startFakePeer(async () => {
      await meanwhile();
      return { status, body: status === 200 ? { status: 'paired' } : { error: 'refused' } };
    })));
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

  it('stores the instance at the address that was called, also when its introduction names another by then', async () => {
    const loader = await boot('club', false);
    status = 200;
    meanwhile = () => {
      const net = loader.getConfig().networks.find(n => n.id === NET);
      const again = { instanceId: SUBJECT, label: 'Subject', url: onRecord.url, admittedAt: '2026-03-01T00:00:00.000Z' };
      pairing.mergePeerRoster(net, SELF, P1, [again], [{ instanceId: SUBJECT, removedAt: '2026-02-01T00:00:00.000Z' }]);
      assert.equal(net.introductions[0].url, onRecord.url, 'the introduction was not replaced, so this case asks nothing');
    };
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.deepEqual(calls(), { onRecord: 0, named: 1 });
    assert.equal(listed(loader)?.url, named.url);
  });

  it('keeps the introduced address after a failure, and calls it as soon as it is on record', async () => {
    const loader = await boot('club', true);
    await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED });
    assert.deepEqual(calls(), { onRecord: 1, named: 0 });
    loader.getConfig().networks.push(network('closed', [member(SUBJECT, { url: named.url })], { id: 'net-3', label: 'Third' }));
    await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED });
    assert.deepEqual(calls(), { onRecord: 1, named: 1 });
  });

  it('uses the spelling on record, and calls it without the slashes at its end', async () => {
    const loader = await boot('club', true, { url: `${onRecord.url}///` });
    loader.getConfig().networks.find(n => n.id === 'net-2').members[0].url = `${onRecord.url}/`;
    status = 200;
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.deepEqual(onRecord.seen.map(s => s.url), [`/api/sync/networks/${NET}/pair/confirm`]);
    assert.equal(listed(loader)?.url, `${onRecord.url}/`);
  });

  it('runs one pairing with an instance at a time, whatever the network', async () => {
    const loader = await boot('club', false);
    const cfg = loader.getConfig();
    cfg.networks.push(network('club', [member(P1)], { id: 'net-4', label: 'Fourth', introductions: [{ ...cfg.networks[0].introductions[0] }] }));
    status = 200;
    let second;
    meanwhile = async () => { second ??= await pairing.answerPairing('net-4', { instanceId: SUBJECT, token: 'ythril_of-the-second' }); };
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.equal(second.status, 409);
    assert.deepEqual(calls(), { onRecord: 0, named: 1 });
    assert.equal(held(loader).outbound, HANDED);
    assert.equal(held(loader).inbound.length, 1);
  });

  describe('confirmed to the opener', () => {
    /** Confirms the pairing this instance has open, as the instance it called does. */
    const confirm = (loader) => {
      const { pairingTokenId } = loader.getConfig().networks.find(n => n.id === NET).introductions[0];
      return pairing.confirmPairing(NET, { id: pairingTokenId, peerInstanceId: SUBJECT }, { instanceId: SUBJECT, token: HANDED });
    };

    it('stores a known member at the address on record, also when it announces a new one meanwhile', async () => {
      const loader = await boot('club', true);
      status = 200;
      const moved = 'https://moved.example';
      let confirmed;
      meanwhile = async () => {
        loader.getConfig().networks.find(n => n.id === 'net-2').members[0].url = moved;
        confirmed = await confirm(loader);
      };
      await pairing.pairIntroduced(NET);
      assert.equal(confirmed.status, 200);
      assert.equal(listed(loader)?.url, moved);
      assert.equal(held(loader).outbound, HANDED);
    });

    it('is refused when another address is on record by then', async () => {
      const loader = await boot('club', false);
      status = 200;
      let confirmed;
      meanwhile = async () => {
        loader.getConfig().networks.push(network('closed', [member(SUBJECT, { url: onRecord.url })], { id: 'net-2', label: 'Other' }));
        loader.getSecrets().peerTokens[SUBJECT] = HELD;
        confirmed = await confirm(loader);
      };
      await pairing.pairIntroduced(NET);
      assert.equal(confirmed.status, 409);
      assert.equal(listed(loader), undefined);
      assert.deepEqual(held(loader), { outbound: HELD, inbound: [] });
    });

    it('is refused after a restart in the middle, stores nothing, and a later cycle starts the pairing anew', async () => {
      // The config a restart finds: the introduction with the token of a pairing whose request died with the process.
      const loader = await boot('club', true, { pairingTokenId: 'token-of-the-pairing', attempts: 1, lastAttemptAt: '2026-01-01T00:00:00.000Z' });
      assert.equal((await confirm(loader)).status, 403);
      assert.deepEqual(held(loader), UNTOUCHED);
      assert.equal(listed(loader), undefined);

      status = 200;
      let confirmed;
      meanwhile = async () => { confirmed = await confirm(loader); };
      await pairing.pairIntroduced(NET);
      assert.equal(confirmed.status, 200);
      assert.equal(listed(loader)?.url, onRecord.url);
      assert.equal(held(loader).outbound, HANDED);
    });

    it('a pairing that hangs ends at its deadline and frees the place for another network, and the first network keeps a live token', async (t) => {
      const { findMatchingToken } = await import('../../server/dist/auth/tokens.js');
      const loader = await boot('club', true);
      const cfg = loader.getConfig();
      cfg.networks.find(n => n.id === 'net-2').spaces = ['general'];
      cfg.networks.push(network('club', [member(P1)], { id: 'net-4', label: 'Fourth', spaces: ['notes'], introductions: [{ ...cfg.networks[0].introductions[0] }] }));

      const deadline = AbortSignal.timeout.bind(AbortSignal);
      t.mock.method(AbortSignal, 'timeout', () => deadline(300));
      let release;
      let entered;
      const called = new Promise(resolve => { entered = resolve; });
      meanwhile = () => { entered(); return new Promise(resolve => { release = resolve; }); };
      const hanging = pairing.pairIntroduced(NET);
      await called;
      await pairing.pairIntroduced('net-4');
      assert.deepEqual(calls(), { onRecord: 1, named: 0 }, 'a second pairing with that instance was opened beside the first');
      await hanging;
      release();
      t.mock.restoreAll();
      assert.deepEqual(held(loader), UNTOUCHED);

      status = 200;
      let confirmed;
      meanwhile = async () => {
        const { pairingTokenId } = loader.getConfig().networks.find(n => n.id === 'net-4').introductions[0];
        confirmed = await pairing.confirmPairing('net-4', { id: pairingTokenId, peerInstanceId: SUBJECT }, { instanceId: SUBJECT, token: HANDED });
      };
      await pairing.pairIntroduced('net-4');
      assert.equal(confirmed.status, 200);
      const live = await findMatchingToken(JSON.parse(onRecord.seen.at(-1).body).token);
      assert.deepEqual(held(loader), { outbound: HANDED, inbound: [live?.id] });
      assert.equal(live.expiresAt, null);
      assert.deepEqual(Object.keys(live.rights.perSpace).sort(), ['general', 'notes'], 'the token the two share reaches the spaces of both networks');
    });
  });
});
