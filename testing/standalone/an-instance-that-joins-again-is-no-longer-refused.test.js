/**
 * An instance that was removed from a network by vote refuses every sync call for it. When its own operator puts the network on the list again,
 * by a join or by creating it under its id, that refusal ends, or the instance would be a member nobody can sync with.
 *
 * Every network enters the config through `addNetwork` (`networks/add-network.ts`), so no door can leave the refusal behind. A join into a network
 * that is on the list already ends it too. An upgrade does not: only the operator's own act does.
 *
 * Run: node --test testing/standalone/an-instance-that-joins-again-is-no-longer-refused.test.js  (requires a prior server build)
 */
import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { constants, generateKeyPairSync, publicEncrypt } from 'node:crypto';
import dns from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { trackedSources, REPO_ROOT } from './_sources.mjs';
import { tempInstanceDir, removeInstanceDir, bootInstance, startFakePeer, allowEngineToDialPrivatePeers } from './_vote-round-instance.mjs';
import { SELF, P1 } from './_vote-round-sites.mjs';
import { network } from './_governance-cycle.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';

const dir = tempInstanceDir('ythril-joins-again-');
const OWNER = 'server/src/networks/add-network.ts';
const AGAIN = 'cccccccc-0000-4000-8000-000000000001';
const ELSEWHERE = 'cccccccc-0000-4000-8000-000000000002';

describe('a join by this instance\'s own operator', { skip: privateAddressSkipReason() }, () => {
  let inviter, named;
  const { publicKey: rsaPublicKeyPem } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  before(async () => {
    allowEngineToDialPrivatePeers();
    inviter = await startFakePeer((method, url, raw) => {
      if (url.endsWith('/finalize')) return { status: 200, body: { status: 'joined', members: [] } };
      const key = { key: JSON.parse(raw).rsaPublicKeyPem, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' };
      return { status: 200, body: {
        encryptedTokenForB: publicEncrypt(key, Buffer.from('ythril_of-the-inviter')).toString('base64'), rsaPublicKeyPem,
        instanceId: P1, instanceLabel: 'Inviter', networkId: AGAIN, networkLabel: 'Net', networkType: 'club', spaces: ['general'], networkSpaces: ['general'],
      } };
    });
    // A join takes no private address written as a number, so the inviter has a name, and the name leads to the fake peer.
    const { hostname, port } = new URL(inviter.url);
    named = `http://inviter.example:${port}`;
    mock.method(dns, 'lookup', async () => [{ address: hostname, family: 4 }]);
  });
  after(async () => { mock.restoreAll(); await inviter?.close(); removeInstanceDir(dir); });

  for (const [name, networks] of [
    ['a network that is gone here', []],
    ['a network that is on the list already', [network('club', [], { id: AGAIN, spaces: ['general'] })]],
  ]) {
    it(`ends the refusal for ${name}, and other removals stay`, async () => {
      const loader = await bootInstance(dir, { instanceId: SELF, networks, extra: { ejectedFromNetworks: [ELSEWHERE, AGAIN] } });
      const { joinRemoteAct } = await import('../../server/dist/networks/join-remote-act.js');
      const joined = await joinRemoteAct({ id: 'operator', rights: { instanceAdmin: true } }, {
        handshakeId: ELSEWHERE, inviteUrl: `${named}/api/invite/apply`, rsaPublicKeyPem, networkId: AGAIN, myUrl: 'http://joiner.example',
        syncSchedule: '',   // manual: an armed schedule would hold this process
      });
      assert.equal(joined.status, 200, JSON.stringify(joined));
      assert.deepEqual(loader.getConfig().ejectedFromNetworks, [ELSEWHERE]);
      assert.deepEqual(loader.getConfig().networks.map(n => [n.id, n.members.map(m => m.instanceId)]), [[AGAIN, [P1]]]);
    });
  }
});

describe('a network that is on the list again', () => {
  it('is no longer one this instance was removed from, and other removals stay', async () => {
    const { addNetwork } = await import('../../server/dist/networks/add-network.js');
    const cfg = { networks: [], ejectedFromNetworks: ['other', 'again'] };
    addNetwork(cfg, { id: 'again' });
    assert.deepEqual(cfg, { networks: [{ id: 'again' }], ejectedFromNetworks: ['other'] });
  });

  it('is added without a list of removals where there is none', async () => {
    const { addNetwork } = await import('../../server/dist/networks/add-network.js');
    const cfg = { networks: [] };
    addNetwork(cfg, { id: 'first' });
    assert.deepEqual(cfg, { networks: [{ id: 'first' }] });
  });

  it('is added in one place', () => {
    const adds = trackedSources(['server/src'], { untracked: true }).filter(f => /\.networks\.push\(/.test(readFileSync(`${REPO_ROOT}/${f}`, 'utf8')));
    assert.deepEqual(adds, [OWNER], 'a network is put on the list past addNetwork');
  });
});
