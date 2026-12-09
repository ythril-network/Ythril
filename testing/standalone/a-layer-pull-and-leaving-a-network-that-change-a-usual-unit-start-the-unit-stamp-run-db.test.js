/**
 * A usual unit that changes through a network layer starts the unit-stamp run, on the two doors no caller is on: a layer taken from a peer, and the
 * space leaving the network whose layer fixed the unit (Q-1002, design-rev Q1; bundle-392 lens sweep B S-B10).
 *
 * ## What it prevents
 *
 * The change follower (`unit-stamp-start.ts`) is the one place a unit change with no caller converts: with it gone, wired to the wrong writer, or
 * reading the wrong pair of metas, every value stored without a unit would silently be read in the new unit, and no test stood on either door. Both
 * end in `recomputeEffectiveMeta` -> `updateSpace`, which announces the effective meta before and after; the follower stamps from that pair.
 *
 * ## What is held (a space in one network, a record of Product with a unit-less weight)
 *
 * - A layer that says weight is g, taken while the effective unit is kg: the run holds `stampUnit kg` of `entity` `Product`.`weight`.
 * - Own definitions in g under a layer that says kg (the effective unit is kg), the space leaving: the effective unit becomes g and the run holds
 *   the same step.
 *
 * These pin behaviour that already held at b8de31675 (seen green there, so no red line exists for them): they are the cover the funnel lacked, and fail
 * when the follower is not registered or reads another pair of metas. `only-the-two-meta-writers-announce-a-meta-change` holds the announcers.
 *
 * Run: node --test testing/standalone/a-layer-pull-and-leaving-a-network-that-change-a-usual-unit-start-the-unit-stamp-run-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { backgroundSettled } from '../_shared/background-settled.mjs';

const dir = tempInstanceDir('ythril-funnel-layers-');
const skip = await mongoSkipReason();
const NET = '11111111-1111-4111-8111-111111111111';
const PEER = '22222222-2222-4222-8222-222222222222';
const KG = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const G = { type: 'number', carries: { kind: 'quantity', unit: 'g' } };
const product = (weight) => ({ typeSchemas: { entity: { Product: { propertySchemas: { weight } } } } });
const STAMP_KG = { op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' };

describe('a layer pull and leaving a network start the unit-stamp run (real MongoDB)', { skip }, () => {
  let inst, pull, replicated, effective, col, spaceCollection;
  before(async () => {
    await openTestMongo('funnel_layers');
    inst = await bootSchemaInstance(dir, {
      spaces: [{ id: 'general', label: 'General', builtIn: true, folders: [] }, { id: 'pulled', label: 'Pulled', folders: [], meta: {} }, { id: 'left', label: 'Left', folders: [], meta: {} }],
    });
    pull = await import('../../server/dist/sync/space-meta-pull.js');
    replicated = await import('../../server/dist/sync/replicated-meta.js');
    effective = await import('../../server/dist/spaces/effective-meta.js');
    ({ col } = await import('../../server/dist/db/mongo.js'));
    ({ spaceCollection } = await import('../../server/dist/db/space-collection.js'));
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  /** The space in one network: its own definitions `own`, the network's layer `layer`, the effective meta laid as the resolver lays it. */
  function networked(spaceId, own, layer) {
    const cfg = inst.loader.getConfig();
    cfg.networks.splice(0, cfg.networks.length, {
      id: NET, label: 'Net', type: 'closed', origin: 'joined', syncSchedule: '', spaces: [spaceId], votingDeadlineHours: 24,
      createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
      members: [{ instanceId: PEER, label: 'peer', url: 'https://peer.example', tokenHash: 'h', direction: 'both' }],
      schemaLayers: { [spaceId]: layer },
    });
    const space = cfg.spaces.find(s => s.id === spaceId);
    space.ownMeta = structuredClone(own);
    space.meta = replicated.effectiveMeta(structuredClone(own), [{ networkId: NET, meta: layer }]);
  }
  /** The unit-stamp run of `spaceId`, read once its background work settled: a run not there yet was started untracked. */
  const runOf = async (spaceId) => {
    const run = await col(spaceCollection(spaceId, 'schemaConvertRun')).findOne({ _id: 'run' });
    assert.ok(run && run.steps.some(s => s.op === 'stampUnit'), `no unit-stamp run of ${spaceId} once its background work settled: ${JSON.stringify(run)}`);
    return run;
  };

  it('a layer taken from a peer that changes the effective unit from kg to g starts a run that keeps kg', async () => {
    networked('pulled', {}, product(KG));
    const taken = pull.takeNetworkLayer(NET, 'pulled', product(G), 'a peer');
    assert.equal(taken.refused, false, JSON.stringify(taken));
    await backgroundSettled({ space: 'pulled' }, { what: 'the unit-stamp run of pulled', timeout: 10_000 });
    const run = await runOf('pulled');
    assert.deepEqual(run.steps.filter(s => s.op === 'stampUnit'), [STAMP_KG]);
  });

  it('the space leaving the network whose layer fixed kg, its own definition being g, starts a run that keeps kg', async () => {
    networked('left', product(G), product(KG));
    assert.equal(await col(spaceCollection('left', 'schemaConvertRun')).countDocuments({}), 0, 'a run exists before the space left');
    inst.loader.getConfig().networks.splice(0);
    assert.equal(effective.recomputeEffectiveMeta('left', true), true, 'leaving changed no effective meta: the premise (own g under layer kg) is gone');
    await backgroundSettled({ space: 'left' }, { what: 'the unit-stamp run of left', timeout: 10_000 });
    const run = await runOf('left');
    assert.deepEqual(run.steps.filter(s => s.op === 'stampUnit'), [STAMP_KG]);
  });
});
