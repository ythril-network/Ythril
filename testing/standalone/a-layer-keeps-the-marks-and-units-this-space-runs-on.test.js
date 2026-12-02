/**
 * A network layer cannot take the marks (`carries`, Q-991) a space runs on, whether it arrives from a member that cannot read them (S1) or is
 * proposed over an own definition that holds another unit (S2). Bundle-388 review, the two suspicions the review left open.
 *
 * ## S1: a layer that arrives without the mark
 *
 * A member on the newest published release (`v6.5.7`) reads a layer with its tolerant reader, which strips `carries`, and serves and proposes
 * from what it kept. The layer is taken by sync (`takeNetworkLayer`), where no door refuses, and stored whole, so the member that held `weight` in
 * kg ran it unmarked. The receiver here is that release's own reader, loaded as it shipped, so the layer is what it really sends. A property the
 * layer states without a mark keeps the mark the stored layer or the own definitions hold; a layer that states a mark is stored as stated.
 *
 * ## S2: an own definition and a layer with another unit
 *
 * A layer outranks the own definitions property by property, so no own layer overrides a network type: an own `g` under a layer that says `kg`
 * runs as kg. It is still refused, since it is what the space runs on the day it leaves the network. The other way was the hazard: a proposal TO a network whose layer holds no `weight`, over own
 * definitions that mark it kg, was read against the layer alone as a first mark, and once passed the layer's g outranked the own kg. The refusal now
 * reads the effective schema before and after, so that proposal is refused.
 *
 * Run: node --test testing/standalone/a-layer-keeps-the-marks-and-units-this-space-runs-on.test.js   (requires a prior build of schema/ and server/, and the tag v6.5.7)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { loadReleaseClosure, releaseSkipReason } from './_previous-release.mjs';
import { P1 } from './_vote-round-sites.mjs';

const PUBLISHED = 'v6.5.7';
const SPACE_META = 'schema/src/space-meta.ts';
const dir = tempInstanceDir('ythril-layer-marks-');
const SPACE = 'products';
const NET = '88888888-8888-4888-8888-888888888888';
const quantity = (unit) => ({ kind: 'quantity', unit });
const product = (weight, extra = {}) => ({ typeSchemas: { entity: { Product: { propertySchemas: { weight, ...extra } } } } });
const KG = { type: 'number', carries: quantity('kg') };
const G = { type: 'number', carries: quantity('g') };

describe('a layer keeps the marks and units this space runs on', { skip: releaseSkipReason(PUBLISHED) }, () => {
  let inst, meta, pull, replicated, loaded, old;
  before(async () => {
    inst = await bootSchemaInstance(dir, { spaces: [{ id: SPACE, label: 'Products', folders: [], meta: product(KG) }, { id: 'general', label: 'General', builtIn: true, folders: [] }] });
    meta = await import('../../server/dist/spaces/meta-update.js');
    pull = await import('../../server/dist/sync/space-meta-pull.js');
    replicated = await import('../../server/dist/sync/replicated-meta.js');
    loaded = await loadReleaseClosure([SPACE_META], { tag: PUBLISHED });
    old = loaded.modules[SPACE_META];
  });
  after(() => { inst?.close(); loaded?.cleanup(); });

  /** The space in one voted network: its own definitions `own`, the network's layer `layer` (none when undefined), the effective meta laid as the resolver lays it. */
  function networked(own, layer) {
    inst.reset();
    const cfg = inst.loader.getConfig();
    cfg.networks.splice(0, cfg.networks.length, {
      id: NET, label: 'Net', type: 'closed', origin: 'joined', syncSchedule: '', spaces: [SPACE], votingDeadlineHours: 24,
      createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
      members: [{ instanceId: P1, label: 'peer', url: 'https://peer.example', tokenHash: 'h', direction: 'both' }],
      ...(layer ? { schemaLayers: { [SPACE]: layer } } : {}),
    });
    const space = cfg.spaces.find(s => s.id === SPACE);
    space.ownMeta = structuredClone(own);
    space.meta = replicated.effectiveMeta(structuredClone(own), layer ? [{ networkId: NET, meta: layer }] : []);
  }
  const space = () => inst.loader.getConfig().spaces.find(s => s.id === SPACE);
  const effectiveWeight = () => space().meta.typeSchemas.entity.Product.propertySchemas.weight;
  const layerWeight = () => inst.loader.getConfig().networks[0].schemaLayers?.[SPACE]?.typeSchemas?.entity?.Product?.propertySchemas?.weight;
  const plan = (body) => meta.planSpaceMetaUpdate({ spaceId: SPACE, space: space(), body, ifMatch: undefined });
  /** What the member on the published release serves for a layer a newer member sent it. */
  const servedByOldMember = (sent) => structuredClone(old.readPeerMeta(structuredClone(sent)).meta);

  describe('S1: a layer from a member that cannot read the mark', () => {
    it('the premise: the published reader serves the layer without the mark', () => {
      assert.equal(servedByOldMember(product(KG)).typeSchemas.entity.Product.propertySchemas.weight.carries, undefined);
    });

    it('a layer taken from it keeps the mark the stored layer holds', () => {
      networked({}, product(KG));
      const taken = pull.takeNetworkLayer(NET, SPACE, servedByOldMember(product(KG, { sku: { type: 'string' } })), 'old member');
      assert.equal(taken.refused, false);
      assert.deepEqual(layerWeight(), KG, 'the layer lost the mark of weight');
      assert.deepEqual(effectiveWeight(), KG, 'the space ran weight unmarked');
    });

    it('a layer taken from it keeps the mark the own definitions hold when no layer was stored yet', () => {
      networked(product(KG), undefined);
      pull.takeNetworkLayer(NET, SPACE, servedByOldMember(product(KG)), 'old member');
      assert.deepEqual(effectiveWeight(), KG, 'the layer, stated without the mark, outranked the own definitions and unmarked weight');
    });

    it('a layer that states a mark is stored as it states it, and a property with no mark anywhere stays unmarked', () => {
      networked({}, product(KG));
      pull.takeNetworkLayer(NET, SPACE, product(G, { sku: { type: 'string' } }), 'new member');
      assert.deepEqual(layerWeight(), G);
      assert.equal(inst.loader.getConfig().networks[0].schemaLayers[SPACE].typeSchemas.entity.Product.propertySchemas.sku.carries, undefined);
    });
  });

  describe('S2: an own definition against a layer in another unit', () => {
    it('an own edit to g under a layer that says kg changes nothing the space runs: accepted with no step (Q-1002); leaving the network converts then', () => {
      networked(product(KG), product(KG));
      assert.deepEqual(replicated.effectiveMeta(product(G), [{ networkId: NET, meta: product(KG) }]).typeSchemas.entity.Product.propertySchemas.weight, KG,
        'the layer outranks the own definition, so no own layer overrides a network type');
      const d = plan({ meta: product(G) });
      assert.equal(d.ok, true, `an own unit under a layer that fixes it was refused: ${JSON.stringify(d.refusal)}`);
      assert.deepEqual((d.plan.convertRecords?.steps ?? []).filter(s => s.op === 'stampUnit'), [], 'the effective unit did not change, yet a stamp was added');
    });

    it('a proposal to the network that gives weight g over own definitions that mark it kg is accepted, carrying the step that keeps kg (Q-1002)', () => {
      networked(product(KG), undefined);
      const d = plan({ meta: product(G), targetNetwork: NET });
      assert.equal(d.ok, true, `a proposal that changes the effective unit was refused: ${JSON.stringify(d.refusal)}`);
      assert.deepEqual((d.plan.convertRecords?.steps ?? []).filter(s => s.op === 'stampUnit'),
        [{ op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' }]);
    });

    it('a proposal to the network that marks a property nothing marked is a first mark, accepted', () => {
      networked(product({ type: 'number' }), undefined);
      const d = plan({ meta: product(G), targetNetwork: NET });
      assert.equal(d.ok, true, JSON.stringify(d.refusal));
    });
  });
});
