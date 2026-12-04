/**
 * The RDF switch is held to its refusals wherever `enabled` changes, whatever path set it (Q-769, slice 1 review F2 and F3).
 *
 * ## What it prevents
 *
 * The switch-off is refused while the space declares type relations or stores `sameAs`/`differentFrom` edges, and the switch-on while the
 * space has an own `sameAs` or `differentFrom` definition. Those refusals were asked where the settings write carries a `meta`. Two paths
 * moved `enabled` past them:
 *
 * - **An accepted offer** (a networked `rdf.rebase` to a base a peer offers) takes `meta` out of the write, so the declarations check, and
 *   the own-definition check, were never asked, and the space switched with them standing (F2).
 * - **A network's layer** carries `rdf.enabled`, and an arriving `enabled` was kept at every recompute: a peer switched RDF off at a member
 *   holding relations or fixed edges, or on at a member with an own `sameAs` (F3). "My instance is my data": a choice this instance cannot
 *   apply is not applied; it is kept beside the network as a named conflict (the way the base conflict is, `rdfBaseConflicts`), RDF stays as
 *   it was here, and it applies the day what blocks it is cleared and the layer is read again.
 *
 * ## What holds
 *
 * - An accepted offer that switches off is refused 422 `rdf_switch_off_refused` naming the declarations (and the edges, counted), one that
 *   switches on beside an own `sameAs` is refused 422 naming it, and the space, its base and its recorded offer stay as they were.
 * - A layer asking RDF off at a member with declarations, or with fixed edges stored, leaves RDF on and records the offer with its `enabled`;
 *   a layer asking RDF on at a member with an own `sameAs` leaves it off the same way. A member with nothing to clear takes both.
 * - A switch-only offer contests no base: the RDF doors are not blocked by it (`rdfBaseConflictOf` does not report it).
 *
 * Run: node --test testing/standalone/a-switch-of-rdf-is-asked-wherever-enabled-changes-db.test.js   (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-paths-');
const skip = await mongoSkipReason();
const OLD = Object.freeze({ enabled: true, base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const OFF = Object.freeze({ ...OLD, enabled: false });
const NEW = 'https://new.example.org/ld/notes/';
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
const PLAIN = Object.freeze({ entity: { Animal: {} } });
const OWN_SAME_AS = Object.freeze({ edge: { sameAs: { description: 'own' } } });
const conflict = (held) => ({ held: { base: held.base, vocab: held.vocab, epoch: 0 },
  offered: [{ networkId: 'net', memberId: P1, base: NEW, vocab: `${NEW}vocab/`, epoch: 1 }] });
const SPACES = {
  // accepted offers
  'accept-off-relations': { rdf: OLD, typeSchemas: RELATED },
  'accept-off-edges': { rdf: OLD, typeSchemas: PLAIN },
  'accept-on-own-same-as': { rdf: OFF, typeSchemas: OWN_SAME_AS },
  // layers
  'layer-off-relations': { rdf: OLD, typeSchemas: RELATED },
  'layer-off-edges': { rdf: OLD, typeSchemas: PLAIN },
  'layer-off-free': { rdf: OLD, typeSchemas: PLAIN },
  'layer-on-own-same-as': { rdf: OFF, typeSchemas: OWN_SAME_AS },
  'layer-on-free': { rdf: OFF, typeSchemas: PLAIN },
};

describe('the RDF switch is held to its refusals on every path', { skip }, () => {
  let inst, pull, settle, edgesOf, edgeChecks;
  before(async () => {
    await openTestMongo('rdf_switch_paths');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, meta]) => ({ id, label: id, folders: [], meta: structuredClone(meta) })),
      networks: [{
        id: 'net', label: 'Net', type: 'closed', origin: 'created', syncSchedule: '', spaces: Object.keys(SPACES), votingDeadlineHours: 24,
        createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
        members: [{ instanceId: P1, label: 'Peer', url: 'https://a1.example', tokenHash: 'h', direction: 'both' }],
        rdfBaseConflicts: Object.fromEntries(['accept-off-relations', 'accept-off-edges', 'accept-on-own-same-as'].map(id => [id, conflict(SPACES[id].rdf)])),
      }],
    });
    pull = await import('../../server/dist/sync/space-meta-pull.js');
    settle = await import('../../server/dist/spaces/rdf-settle.js');
    ({ edgeChecksSettled: edgeChecks } = await import('../../server/dist/spaces/rdf-layer-switch.js').catch(() => ({})));
    const { col } = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    edgesOf = (id) => col(spaceCollection(id, 'edges'));
    await edgesOf('accept-off-edges').insertMany([{ _id: 'e1', from: 'a', to: 'b', label: 'sameAs' }, { _id: 'e2', from: 'a', to: 'c', label: 'differentFrom' }]);
    await edgesOf('layer-off-edges').insertMany([{ _id: 'e1', from: 'a', to: 'b', label: 'sameAs' }]);
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const cfg = () => inst.loader.getConfig();
  const space = (id) => cfg().spaces.find(s => s.id === id);
  const net = () => cfg().networks.find(n => n.id === 'net');
  const accept = (id, enabled) => inst.doors['space-patch'](id, { rdf: { enabled, base: NEW, rebase: true } });
  /** A layer of the network for `id` that asks `enabled`, at the base the space holds. */
  const layerAsking = (id, enabled) => ({ rdf: { enabled, base: OLD.base, vocab: OLD.vocab, baseEpoch: 0 }, typeSchemas: { entity: { FromPeer: {} } } });
  const take = async (id, enabled) => {
    assert.equal(pull.takeNetworkLayer('net', id, layerAsking(id, enabled), 'test').refused, false);
    // The stored-edge count of a layer that asks RDF off runs detached; the run of THIS layer's check is waited for, never "none running".
    if (typeof edgeChecks === 'function') await edgeChecks();
  };
  const offered = (id) => net().rdfBaseConflicts?.[id]?.offered ?? [];

  describe('an accepted offer (F2)', () => {
    it('switching off beside relation declarations is refused 422, naming them, and nothing moves', async () => {
      const out = await accept('accept-off-relations', false);
      assert.equal(out.status, 422, `the accept answered ${out.status}: ${out.text}`);
      assert.equal(out.body?.code, 'rdf_switch_off_refused', out.text);
      assert.deepEqual(out.body?.causes?.declarations, ['entity:Cat.subTypeOf']);
      assert.deepEqual(space('accept-off-relations').meta.rdf, OLD, 'the accept switched RDF off');
      assert.ok(offered('accept-off-relations').length > 0, 'a refused accept cleared the recorded offer');
    });

    it('switching off beside stored fixed edges is refused 422, naming the count per label', async () => {
      const out = await accept('accept-off-edges', false);
      assert.equal(out.status, 422, `the accept answered ${out.status}: ${out.text}`);
      assert.deepEqual(out.body?.causes?.storedEdges, { sameAs: 1, differentFrom: 1 });
      assert.deepEqual(space('accept-off-edges').meta.rdf, OLD);
    });

    it('switching on beside an own sameAs is refused 422, naming it, and nothing moves', async () => {
      const out = await accept('accept-on-own-same-as', true);
      assert.equal(out.status, 422, `the accept answered ${out.status}: ${out.text}`);
      assert.match(out.text, /sameAs/);
      assert.match(out.text, /fixed definition/);
      assert.deepEqual(space('accept-on-own-same-as').meta.rdf, OFF, 'the accept switched RDF on');
      assert.ok(offered('accept-on-own-same-as').length > 0);
    });
  });

  describe('a network\'s layer (F3)', () => {
    it('the count of stored fixed edges a layer\'s ask for RDF off waits on is awaitable', () => {
      assert.equal(typeof edgeChecks, 'function', 'edgeChecksSettled is not exported by spaces/rdf-layer-switch.ts');
    });

    it('asking RDF off at a member that declares relations: RDF stays on, and the ask is recorded as an offer with its enabled', async () => {
      await take('layer-off-relations', false);
      assert.deepEqual(space('layer-off-relations').meta.rdf, OLD, 'the layer switched RDF off');
      assert.deepEqual(offered('layer-off-relations').map(o => ({ networkId: o.networkId, enabled: o.enabled, base: o.base })),
        [{ networkId: 'net', enabled: false, base: OLD.base }]);
      assert.equal(settle.rdfBaseConflictOf(cfg(), 'layer-off-relations'), undefined, 'a switch-only offer blocks the RDF doors');
    });

    it('asking RDF off at a member that stores fixed edges: RDF stays on, and the ask is recorded', async () => {
      await take('layer-off-edges', false);
      assert.deepEqual(space('layer-off-edges').meta.rdf, OLD, 'the layer switched RDF off over stored edges');
      assert.equal(offered('layer-off-edges').length, 1);
      assert.equal(offered('layer-off-edges')[0].enabled, false);
    });

    it('asking RDF off at a member with nothing to clear: taken, and nothing is recorded', async () => {
      await take('layer-off-free', false);
      assert.equal(space('layer-off-free').meta.rdf.enabled, false);
      assert.equal(offered('layer-off-free').length, 0);
    });

    it('asking RDF on at a member with an own sameAs: RDF stays off, and the ask is recorded', async () => {
      await take('layer-on-own-same-as', true);
      assert.deepEqual(space('layer-on-own-same-as').meta.rdf, OFF, 'the layer switched RDF on beside an own sameAs');
      assert.equal(offered('layer-on-own-same-as').length, 1);
      assert.equal(offered('layer-on-own-same-as')[0].enabled, true);
    });

    it('asking RDF on at a member with nothing to clear: taken', async () => {
      await take('layer-on-free', true);
      assert.equal(space('layer-on-free').meta.rdf.enabled, true);
      assert.equal(offered('layer-on-free').length, 0);
    });

    it('S5: an own switch-off that a layer outranks is shown as an own value the space does not run on (hidden), never silent', async () => {
      const { ownAgainstEffective } = await import('../../server/dist/sync/replicated-meta.js');
      const row = ownAgainstEffective({ rdf: OFF }, [{ networkId: 'net', meta: { rdf: OLD } }]).find(r => r.field === 'rdf');
      assert.ok(row, 'the rdf place is not listed');
      assert.equal(row.hidden, true);
      assert.equal(row.winner, 'net');
      assert.equal(row.effective.enabled, true);
    });

    it('what blocked it is cleared and the layer is read again: it applies, and the offer is gone', async () => {
      // The space is in a network, where a schema edit is a vote: the declaration is taken out of its own definitions as a passed round would.
      const own = space('layer-off-relations');
      delete own.ownMeta.typeSchemas.entity.Cat.subTypeOf;
      // Only the recount a pull starts may apply it: the store does not answer for the recompute below, which would otherwise apply the switch
      // itself and leave the pull nothing to do.
      const layerSwitch = await import('../../server/dist/spaces/rdf-layer-switch.js');
      const counter = (await import('../../server/dist/spaces/rdf-switch-off.js')).fixedEdgesStored;
      layerSwitch.useFixedEdgeCounter(() => { throw new Error('the store did not answer'); });
      try {
        (await import('../../server/dist/spaces/effective-meta.js')).recomputeEffectiveMeta('layer-off-relations', true);
        await layerSwitch.edgeChecksSettled();
      } finally {
        layerSwitch.useFixedEdgeCounter(counter);
      }
      assert.equal(space('layer-off-relations').meta.rdf.enabled, true, 'a recompute applied the switch before the pull ran');
      assert.equal(offered('layer-off-relations').length, 1, 'the offer left before the pull ran');
      await take('layer-off-relations', false);
      assert.equal(space('layer-off-relations').meta.rdf.enabled, false);
      assert.equal(offered('layer-off-relations').length, 0);
    });
  });
});
