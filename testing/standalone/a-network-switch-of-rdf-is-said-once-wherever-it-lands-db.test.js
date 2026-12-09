/**
 * A switch of a space's RDF that comes from a network is said once, wherever the recompute that applies it is reached (Q-1069 review, L4).
 *
 * ## What it prevents
 *
 * The line that says "the network switched RDF off here" was written by the pull that took a layer (`takeNetworkLayer`), which compared the
 * switch before and after its own call. A switch that lands any other way was never said: a passed `meta_change` round (a member's layer, and
 * the proposer's own edit), an operator's reorder of the networks' precedence (a different layer wins the switch), and a space leaving the
 * network that held it on (its layer goes, the own definitions are read again). The comparison now sits in the one place every one of them
 * reaches, the recompute of the effective meta, so a door added later cannot forget the line.
 *
 * ## What holds
 *
 * - Each of the three says the switch once, with the direction and, for off, that nothing is deleted; for on, the dry run.
 * - A recompute that leaves the switch where it is says nothing.
 * - A layer taken by a pull says it once, as before (`a-network-layer-switches-rdf-at-once-db.test.js`).
 *
 * Run: node --test testing/standalone/a-network-switch-of-rdf-is-said-once-wherever-it-lands-db.test.js   (after the schema and server
 * builds, with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { SELF, P1 } from './_vote-round-sites.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-said-');
const skip = await mongoSkipReason();
const BASE = Object.freeze({ base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const ON = Object.freeze({ enabled: true, ...BASE });
const OFF = Object.freeze({ enabled: false, ...BASE });
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
const member = (instanceId) => ({ instanceId, label: 'member', url: 'https://member.example', tokenHash: 'h', direction: 'both' });
const club = (id, spaces, extra = {}) => ({
  id, label: id, type: 'club', origin: 'created', syncSchedule: '', spaces, votingDeadlineHours: 24,
  createdAt: '2026-01-01T00:00:00.000Z', members: [member(P1)], pendingRounds: [], roundOutcomes: [], ...extra,
});

/** A passed-on-the-first-yes `meta_change` round (a club: the first yes decides) that switches RDF off, proposed here or by a member. */
function roundOf(space, here) {
  const now = Date.now();
  const who = here ? SELF : P1;
  return {
    roundId: `round-${space}`, type: 'meta_change', subjectInstanceId: who, subjectLabel: 'proposer', subjectUrl: '',
    openedAt: new Date(now - 3_600_000).toISOString(), deadline: new Date(now + 82_800_000).toISOString(),
    votes: [{ instanceId: who, vote: 'yes', castAt: new Date(now - 3_000_000).toISOString() }],
    spaceId: space, networkSpaceId: space, pendingMeta: { rdf: OFF }, metaChangedFields: ['rdf'], baseMetaVersion: 0,
    ...(here ? { proposedHere: true } : {}),
  };
}

const SPACES = {
  'round-member': { rdf: ON, typeSchemas: RELATED },
  'round-own': { rdf: ON, typeSchemas: RELATED },
  reorder: { rdf: ON, typeSchemas: RELATED },
  leave: { rdf: ON, typeSchemas: RELATED },
};

describe('a switch of RDF from a network is said once, wherever it lands', { skip }, () => {
  let inst, effective, settle, acts, networkSpaces;
  before(async () => {
    await openTestMongo('rdf_switch_said');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, meta]) => ({
        id, label: id, folders: [], meta: structuredClone(meta),
        ...(id === 'reorder' ? { networkPrecedence: ['net-a', 'net-b'] } : {}),
      })),
      networks: [
        club('net-rm', ['round-member'], { pendingRounds: [roundOf('round-member', false)] }),
        club('net-ro', ['round-own'], { pendingRounds: [roundOf('round-own', true)] }),
        club('net-a', ['reorder'], { schemaLayers: { reorder: { rdf: ON } } }),
        club('net-b', ['reorder'], { schemaLayers: { reorder: { rdf: OFF } } }),
        club('net-l', ['leave'], { schemaLayers: { leave: { rdf: ON } } }),
      ],
    });
    effective = await import('../../server/dist/spaces/effective-meta.js');
    settle = await import('../../server/dist/networks/round-conclusion.js');
    acts = await import('../../server/dist/spaces/schema-layers-acts.js');
    networkSpaces = await import('../../server/dist/networks/network-spaces.js');
    // The layers are read once, so the spaces run what their networks decide before a case moves any of it.
    await logLinesDuring(() => { effective.recomputeEffectiveMeta('reorder', true); effective.recomputeEffectiveMeta('leave', true); });
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const cfg = () => inst.loader.getConfig();
  const on = (id) => cfg().spaces.find(s => s.id === id).meta.rdf?.enabled === true;
  const net = (id) => cfg().networks.find(n => n.id === id);
  const said = (lines, id, direction) => lines.filter(l => l.includes(`'${id}'`) && new RegExp(`switched RDF ${direction}`).test(l));

  it('a passed round of a member: the layer switches RDF off, and the line is said once', async () => {
    const { lines } = await logLinesDuring(() => settle.settleRounds(net('net-rm'), cfg(), net('net-rm').pendingRounds, 'gossip', Date.now()));
    assert.equal(on('round-member'), false, 'the passed round did not switch RDF off');
    assert.equal(said(lines, 'round-member', 'off').length, 1, `the switch was not said once: ${JSON.stringify(lines)}`);
    assert.match(said(lines, 'round-member', 'off')[0], /nothing is deleted/);
  });

  it('a passed round the proposer made: its own edit switches RDF off, and the line is said once', async () => {
    const { lines } = await logLinesDuring(() => settle.settleRounds(net('net-ro'), cfg(), net('net-ro').pendingRounds, 'proposer', Date.now()));
    assert.equal(on('round-own'), false, 'the proposer\'s own edit did not switch RDF off');
    assert.equal(said(lines, 'round-own', 'off').length, 1, `the switch was not said once: ${JSON.stringify(lines)}`);
  });

  it('a precedence reorder: the layer that wins the switch changes, and the line is said once', async () => {
    assert.equal(on('reorder'), true, 'the first network in the order does not win the switch');
    const { lines } = await logLinesDuring(() => { acts.setNetworkPrecedenceAct('reorder', { networks: ['net-b', 'net-a'] }); });
    assert.equal(on('reorder'), false, 'the reorder did not move the switch');
    assert.equal(said(lines, 'reorder', 'off').length, 1, `the switch was not said once: ${JSON.stringify(lines)}`);
    const back = await logLinesDuring(() => { acts.setNetworkPrecedenceAct('reorder', { networks: ['net-a', 'net-b'] }); });
    assert.equal(on('reorder'), true);
    assert.equal(said(back.lines, 'reorder', 'on').length, 1, `the switch back on was not said once: ${JSON.stringify(back.lines)}`);
    assert.match(said(back.lines, 'reorder', 'on')[0], /validate-schema/, 'the switch-on line does not name the dry run');
    const same = await logLinesDuring(() => { acts.setNetworkPrecedenceAct('reorder', { networks: ['net-a', 'net-b'] }); });
    assert.deepEqual(said(same.lines, 'reorder', 'on').concat(said(same.lines, 'reorder', 'off')), [], 'a reorder that moves nothing said a switch');
  });

  it('leaving the network: the layer goes, the own definitions are read again, and the line is said once', async () => {
    // The own definitions of 'leave' hold RDF off: its network's layer is what switched it on.
    cfg().spaces.find(s => s.id === 'leave').ownMeta = { rdf: OFF, typeSchemas: RELATED };
    await inst.loader.flushConfig();
    effective.recomputeEffectiveMeta('leave', true);
    assert.equal(on('leave'), true, 'the layer does not win the switch over the own definitions');
    const { lines } = await logLinesDuring(async () => {
      networkSpaces.removeSpaceFromNetwork('net-l', 'leave', 'test');
      await backgroundSettled({ space: 'leave' }, { what: 'the schema rebuild the leave started' });
    });
    assert.equal(on('leave'), false, 'the space kept the switch of the network it left');
    assert.equal(said(lines, 'leave', 'off').length, 1, `the switch was not said once: ${JSON.stringify(lines)}`);
  });
});
