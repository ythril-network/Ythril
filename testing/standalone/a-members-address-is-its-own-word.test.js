/**
 * The address and the label this instance holds for a member are that member's own word, or this instance's operator's, never another member's.
 *
 * - Another member's roster changes neither the address nor the label, on every kind of network; the difference is said once in the log, naming who
 *   named it and which member it is about.
 * - A member that moved is found again by its own announcement, by its own answer to a call, or by what the operator enters.
 *
 * Run: node --test testing/standalone/a-members-address-is-its-own-word.test.js  (requires a prior server build)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir, removeInstanceDir, bootInstance, callRoute, allowEngineToDialPrivatePeers } from './_vote-round-instance.mjs';
import { SELF, P1, P2, NET_TYPES } from './_vote-round-sites.mjs';
import { NET, member, network, serving, startGovernancePeer, cycleWith } from './_governance-cycle.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { logLinesDuring } from './_log-lines.mjs';

const dir = tempInstanceDir('ythril-own-address-');
const ON_RECORD = 'https://a2.example';
const NAMED = 'https://elsewhere.example';

describe('the address on record of a member', { skip: privateAddressSkipReason() }, () => {
  let peer;
  before(async () => { allowEngineToDialPrivatePeers(); peer = await startGovernancePeer(); });
  after(async () => { await peer?.close(); removeInstanceDir(dir); });

  /** This instance, the member the cycle runs with, and a third one. */
  const three = (type) => network(type, [
    serving(peer, { parentInstanceId: SELF, direction: type === 'pubsub' ? 'push' : 'both' }),
    member(P2, { url: ON_RECORD, label: 'third', parentInstanceId: SELF, direction: type === 'pubsub' ? 'push' : 'both' }),
  ]);
  const roster = [{ instanceId: P2, label: 'renamed', url: NAMED }];

  for (const type of NET_TYPES) {
    it(`${type}: another member's roster changes neither address nor label`, async () => {
      const got = await cycleWith(dir, peer, three(type), { members: roster });
      assert.equal(got.urls[P2], ON_RECORD);
      assert.equal(got.labels[P2], 'third');
    });
  }

  it('says once that another member names another address: who named it, and for which member', async () => {
    const elsewhere = [{ instanceId: P2, label: 'third', url: `${NAMED}/said-once` }];
    const { lines } = await logLinesDuring(async () => {
      await cycleWith(dir, peer, three('closed'), { members: elsewhere });
      await cycleWith(dir, peer, three('closed'), { members: elsewhere });
    });
    const said = lines.filter(l => l.includes('said-once'));
    assert.equal(said.length, 1, `said ${said.length} time(s): ${said.join('\n')}`);
    assert.ok(said[0].includes(P1), `does not name who named it: ${said[0]}`);
    assert.ok(said[0].includes(P2), `does not name the member: ${said[0]}`);
  });

  it('follows the member\'s own answer to a call', async () => {
    const got = await cycleWith(dir, peer, three('closed'), { self: { instanceId: P1, label: 'moved', url: `${peer.url}/moved` } });
    assert.equal(got.urls[P1], `${peer.url}/moved`);
    assert.equal(got.labels[P1], 'moved');
  });

  for (const [who, authToken] of [
    ['the member\'s own announcement', { peerInstanceId: P2, rights: { instanceAdmin: false } }],
    ['this instance\'s administrator', { rights: { instanceAdmin: true } }],
  ]) {
    it(`follows ${who}, and refuses another member's`, async () => {
      const loader = await bootInstance(dir, { instanceId: SELF, networks: [three('closed')] });
      const { syncMembersRouter } = await import('../../server/dist/api/sync/members.js');
      const announce = (as) => callRoute(syncMembersRouter, 'post', '/networks/:networkId/members', {
        params: { networkId: NET }, body: { instanceId: P2, label: 'moved', url: NAMED }, authToken: as,
      });
      const held = () => loader.getConfig().networks[0].members.find(m => m.instanceId === P2);
      assert.equal((await announce({ peerInstanceId: P1, rights: { instanceAdmin: false } })).code, 403);
      assert.equal(held().url, ON_RECORD);
      assert.equal((await announce(authToken)).code, 200);
      assert.equal(held().url, NAMED);
    });
  }

  it('keeps what the operator entered while other members still name the old address', async () => {
    const net = three('closed');
    net.members[1].url = 'https://entered.example';
    const got = await cycleWith(dir, peer, net, { members: [{ instanceId: P2, label: 'third', url: ON_RECORD }] });
    assert.equal(got.urls[P2], 'https://entered.example');
  });
});
