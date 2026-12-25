/**
 * A pairing with an instance this one already knows, from any network, is opened and answered only when the introduced address is on record for
 * it. An unknown instance is called at the address its introduction names.
 *
 * - Where another address is on record, or none, nothing is sent and the introduction says why. It pairs once the administrator has entered it.
 * - A pairing that fails or is refused leaves the token held for that member, and the one it holds here, as they were.
 * - Any address on record counts, from any network. A slash at the end makes no other address.
 * - An instance that became known at another address while its pairing was open is not paired.
 * - A member is stored at the address that was called, whatever its introduction says by then.
 * - A pairing that has ended is not stored, also when its confirmation came in time.
 * - A pairing in one network does not wait for one in another.
 *
 * Run: node --test testing/standalone/a-pairing-calls-a-known-member-at-its-address-on-record.test.js  (requires a prior server build)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { tempInstanceDir, removeInstanceDir, bootInstance, callRoute, startFakePeer, allowEngineToDialPrivatePeers } from './_vote-round-instance.mjs';
import { SELF, P1 } from './_vote-round-sites.mjs';
import { NET, member, network } from './_governance-cycle.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';

const bcrypt = createRequire(new URL('../../server/package.json', import.meta.url))('bcrypt');
const dir = tempInstanceDir('ythril-known-pairing-');
/** Greater than SELF, so this instance is the one that opens. */
const SUBJECT = 'ffffffff-0000-4000-8000-0000000000a2';
const HELD = 'token-held-for-the-member';
const HANDED = 'ythril_handed-over-by-the-pairing';

/** A promise and the function that settles it. */
function gate() {
  let open;
  const opened = new Promise(resolve => { open = resolve; });
  return { opened, open };
}

describe('a pairing with an introduced instance', { skip: privateAddressSkipReason() }, () => {
  let onRecord, named, pairing;
  let status = 404;
  /** What happens here while the peer is answering. */
  let meanwhile = () => {};
  before(async () => {
    allowEngineToDialPrivatePeers();
    [onRecord, named] = await Promise.all([0, 1].map(() => startFakePeer(async (...request) => {
      await meanwhile(...request);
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
  /** A second club that introduces the same instance as the first network does. */
  const alsoIntroducedIn = (cfg, id, extra = {}) =>
    cfg.networks.push(network('club', [member(P1)], { id, label: 'Another', introductions: [{ ...cfg.networks[0].introductions[0] }], ...extra }));
  const calls = () => ({ onRecord: onRecord.seen.length, named: named.seen.length });
  const held = (loader) => ({ outbound: loader.getSecrets().peerTokens[SUBJECT], inbound: loader.getConfig().tokens.filter(t => t.peerInstanceId === SUBJECT).map(t => t.id) });
  const networkOf = (loader, id = NET) => loader.getConfig().networks.find(n => n.id === id);
  const listed = (loader, id = NET) => networkOf(loader, id).members.find(m => m.instanceId === SUBJECT);
  const reasonOf = (loader) => networkOf(loader).introductions[0].lastError ?? '';
  const UNTOUCHED = { outbound: HELD, inbound: ['token-of-the-member'] };

  for (const type of ['club', 'closed', 'democratic']) {
    it(`${type}: opened here, a known member introduced at another address is not called, and the introduction says why`, async () => {
      const loader = await boot(type, true);
      await pairing.pairIntroduced(NET);
      assert.deepEqual(calls(), { onRecord: 0, named: 0 });
      assert.match(reasonOf(loader), /not on record .* enter it there\. .* join it again/);
      assert.deepEqual(held(loader), UNTOUCHED);
      assert.equal(listed(loader), undefined);
    });

    it(`${type}: answered here, a known member introduced at another address is not called, and the introduction says why`, async () => {
      const loader = await boot(type, true);
      const answer = await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED });
      assert.equal(answer.status, 403);
      networkOf(loader).introductions[0].needsApproval = true;
      assert.deepEqual(answer, await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED }), 'the caller has no credential, so the answer is the one of any introduction that waits');
      assert.deepEqual(calls(), { onRecord: 0, named: 0 });
      assert.match(reasonOf(loader), /not on record .* enter it there\. .* join it again/);
      assert.deepEqual(held(loader), UNTOUCHED);
      assert.equal(listed(loader), undefined);
    });
  }

  it('a known member without an address on record is not called either', async () => {
    const loader = await boot('club', true);
    networkOf(loader, 'net-2').members[0].url = '';
    await pairing.pairIntroduced(NET);
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 403);
    assert.deepEqual(calls(), { onRecord: 0, named: 0 });
    assert.deepEqual(held(loader), UNTOUCHED);
  });

  it('a refusal by a member called at the address on record changes no token', async () => {
    const loader = await boot('club', true, { url: onRecord.url });
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 502);
    assert.deepEqual(calls(), { onRecord: 1, named: 0 });
    assert.deepEqual(held(loader), UNTOUCHED);
    assert.equal(listed(loader), undefined);
  });

  it('stores a known member that confirmed at the address on record', async () => {
    const loader = await boot('club', true, { url: onRecord.url });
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

  it('calls the introduced address when it is on record in one network and another one in a second', async () => {
    const loader = await boot('club', true);
    loader.getConfig().networks.push(network('closed', [member(SUBJECT, { url: named.url })], { id: 'net-3', label: 'Third' }));
    status = 200;
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.deepEqual(calls(), { onRecord: 0, named: 1 });
  });

  for (const [name, recorded] of [['another address', () => onRecord.url], ['no address', () => '']]) {
    it(`a member with ${name} on record pairs as soon as the administrator has entered the introduced one`, async () => {
      const loader = await boot('club', true);
      networkOf(loader, 'net-2').members[0].url = recorded();
      assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 403);
      const { syncMembersRouter } = await import('../../server/dist/api/sync/members.js');
      const entered = await callRoute(syncMembersRouter, 'post', '/networks/:networkId/members', {
        params: { networkId: 'net-2' }, body: { instanceId: SUBJECT, label: 'Subject', url: named.url }, authToken: { rights: { instanceAdmin: true } },
      });
      assert.equal(entered.code, 200);
      status = 200;
      assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
      assert.deepEqual(calls(), { onRecord: 0, named: 1 });
      assert.equal(listed(loader)?.url, named.url);
      assert.equal(held(loader).outbound, HANDED);
    });
  }

  it('a slash at the end makes no other address', async () => {
    const loader = await boot('club', true, { url: onRecord.url });
    networkOf(loader, 'net-2').members[0].url = `${onRecord.url}/`;
    status = 200;
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.deepEqual(onRecord.seen.map(s => s.url), [`/api/sync/networks/${NET}/pair/confirm`]);
    assert.equal(listed(loader)?.url, onRecord.url);
  });

  it('finishes a pairing confirmed at the address on record, also when the member announces a new one meanwhile', async () => {
    const loader = await boot('club', true, { url: onRecord.url });
    status = 200;
    meanwhile = () => { networkOf(loader, 'net-2').members[0].url = 'https://moved.example'; };
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.equal(listed(loader)?.url, onRecord.url);
    assert.equal(held(loader).outbound, HANDED);
  });

  for (const [name, recorded, answered] of [
    ['is not paired when another address is on record by then', () => onRecord.url, 409],
    ['is paired when the same address is on record by then', () => named.url, 200],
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
      const net = networkOf(loader);
      const again = { instanceId: SUBJECT, label: 'Subject', url: onRecord.url, admittedAt: '2026-03-01T00:00:00.000Z' };
      pairing.mergePeerRoster(net, SELF, P1, [again], [{ instanceId: SUBJECT, removedAt: '2026-02-01T00:00:00.000Z' }]);
      assert.equal(net.introductions[0].url, onRecord.url, 'the introduction was not replaced, so this case asks nothing');
    };
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.deepEqual(calls(), { onRecord: 0, named: 1 });
    assert.equal(listed(loader)?.url, named.url);
  });

  it('answers one pairing at a time in a network, and does not keep another network waiting', async () => {
    const loader = await boot('club', false);
    alsoIntroducedIn(loader.getConfig(), 'net-4');
    status = 200;
    let sameNetwork, otherNetwork;
    meanwhile = async () => {
      meanwhile = () => {};
      sameNetwork = await pairing.answerPairing(NET, { instanceId: SUBJECT, token: 'ythril_of-the-second' });
      otherNetwork = await pairing.answerPairing('net-4', { instanceId: SUBJECT, token: 'ythril_of-the-other-network' });
    };
    assert.equal((await pairing.answerPairing(NET, { instanceId: SUBJECT, token: HANDED })).status, 200);
    assert.equal(sameNetwork.status, 409);
    assert.equal(otherNetwork.status, 200);
    assert.ok(listed(loader) && listed(loader, 'net-4'));
  });

  describe('confirmed to the opener', () => {
    /** Confirms the pairing this instance has open in a network, as the instance it called does. */
    const confirm = (loader, id = NET) => {
      const { pairingTokenId } = networkOf(loader, id).introductions[0];
      return pairing.confirmPairing(id, { id: pairingTokenId, peerInstanceId: SUBJECT }, { instanceId: SUBJECT, token: HANDED });
    };

    it('stores a known member at the address that was called, also when it announces a new one meanwhile', async () => {
      const loader = await boot('club', true, { url: onRecord.url });
      status = 200;
      let confirmed;
      meanwhile = async () => {
        networkOf(loader, 'net-2').members[0].url = 'https://moved.example';
        confirmed = await confirm(loader);
      };
      await pairing.pairIntroduced(NET);
      assert.equal(confirmed.status, 200);
      assert.equal(listed(loader)?.url, onRecord.url);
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
      const loader = await boot('club', true, { url: onRecord.url, pairingTokenId: 'token-of-the-pairing', attempts: 1, lastAttemptAt: '2026-01-01T00:00:00.000Z' });
      assert.equal((await confirm(loader)).status, 409);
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

    it('stores nothing when the pairing ends before the confirmation is worked through', async (t) => {
      const loader = await boot('club', true, { url: onRecord.url });
      const hash = bcrypt.hash;
      const ended = gate();
      let confirming;
      let hashed = 0;
      meanwhile = () => {
        // From here on the only hash is the one of the confirmation: it is finished once the pairing has ended.
        t.mock.method(bcrypt, 'hash', async (...args) => { hashed++; await ended.opened; return hash.apply(bcrypt, args); });
        confirming = confirm(loader);
      };
      await pairing.pairIntroduced(NET);
      ended.open();
      assert.equal((await confirming).status, 409);
      assert.equal(hashed, 1, 'the confirmation was not held, so this case asks nothing');
      assert.equal(listed(loader), undefined);
      assert.deepEqual(held(loader), UNTOUCHED);
    });

    it('a pairing that hangs keeps no other network waiting, ends at its deadline, and leaves the tokens in use alone', async (t) => {
      const { findMatchingToken } = await import('../../server/dist/auth/tokens.js');
      const loader = await boot('club', true, { url: onRecord.url });
      networkOf(loader, 'net-2').spaces = ['general'];
      alsoIntroducedIn(loader.getConfig(), 'net-4', { spaces: ['notes'] });

      const deadline = new AbortController();
      const mocked = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
      const entered = gate();
      const release = gate();
      meanwhile = async () => { entered.open(); await release.opened; };
      const hanging = pairing.pairIntroduced(NET);
      await entered.opened;
      mocked.mock.restore();

      status = 200;
      let confirmed;
      meanwhile = async () => { confirmed = await confirm(loader, 'net-4'); };
      await pairing.pairIntroduced('net-4');
      assert.equal(confirmed?.status, 200, 'the pairing in the other network waited for the one that hangs');

      deadline.abort(new Error('the deadline'));
      await hanging;
      release.open();
      assert.equal((await confirm(loader)).status, 409, 'the pairing that ended can still be confirmed');
      assert.equal(listed(loader), undefined);
      const live = await findMatchingToken(JSON.parse(onRecord.seen.at(-1).body).token);
      assert.deepEqual(held(loader), { outbound: HANDED, inbound: [live?.id] });
      assert.equal(live.expiresAt, null);
      assert.deepEqual(Object.keys(live.rights.perSpace).sort(), ['general', 'notes'], 'the token the two share reaches the spaces of both networks');
    });
  });
});
