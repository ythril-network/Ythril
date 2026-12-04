/**
 * A network's layer switches RDF at once, in both directions, in the recompute that takes it (Q-1069, design Q2 A).
 *
 * ## What it prevents
 *
 * Bundle-275 held a layer's switch to this member's state: an ask for off waited on a detached count of the stored fixed edges and was
 * kept as an offer carrying `enabled` while relations or edges stood; an ask for on waited while an own `sameAs` stood. Two members then
 * disagreed about whether RDF was on, the thing Q-1069 ends: switching off keeps the data as plain data, so nothing is left to hold it for.
 *
 * ## What holds
 *
 * - Off at a member that declares relations and stores fixed edges: applied in the same synchronous call, declarations and edges kept.
 * - On at a member with an own `sameAs`: applied, the own definition kept as the space's own (the rule a layer's own `sameAs` already follows).
 * - No offer carrying `enabled` is recorded.
 * - The pull says the switch once per space and switch, never on a later layer that leaves the switch where it is.
 *
 * Run: node --test testing/standalone/a-network-layer-switches-rdf-at-once-db.test.js   (after the schema and server builds, with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-rdf-layer-switch-');
const skip = await mongoSkipReason();
const OLD = Object.freeze({ enabled: true, base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const OFF = Object.freeze({ ...OLD, enabled: false });
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
const OWN_SAME_AS = Object.freeze({ edge: { sameAs: { description: 'own' } } });
const SPACES = { 'layer-off': { rdf: OLD, typeSchemas: RELATED }, 'layer-on': { rdf: OFF, typeSchemas: OWN_SAME_AS } };

describe('a network layer switches RDF at once', { skip }, () => {
  let inst, pull, edgesOf;
  before(async () => {
    await openTestMongo('rdf_layer_switch');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, meta]) => ({ id, label: id, folders: [], meta: structuredClone(meta) })),
      networks: [{
        id: 'net', label: 'Net', type: 'closed', origin: 'created', syncSchedule: '', spaces: Object.keys(SPACES), votingDeadlineHours: 24,
        createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
        members: [{ instanceId: P1, label: 'Peer', url: 'https://a1.example', tokenHash: 'h', direction: 'both' }],
      }],
    });
    pull = await import('../../server/dist/sync/space-meta-pull.js');
    const { col } = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    edgesOf = (id) => col(spaceCollection(id, 'edges'));
    await edgesOf('layer-off').insertMany([{ _id: 'e1', from: 'a', to: 'b', label: 'sameAs' }]);
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const cfg = () => inst.loader.getConfig();
  const space = (id) => cfg().spaces.find(s => s.id === id);
  const offers = (id) => cfg().networks.find(n => n.id === 'net').rdfBaseConflicts?.[id]?.offered ?? [];
  const layer = (enabled, types = { FromPeer: {} }) => ({ rdf: { enabled, base: OLD.base, vocab: OLD.vocab, baseEpoch: 0 }, typeSchemas: { entity: types } });
  const take = (id, enabled, types) => assert.equal(pull.takeNetworkLayer('net', id, layer(enabled, types), 'test').refused, false);

  it('off at a member that declares relations and stores a fixed edge: applied in the same call, the data kept', async () => {
    const { lines } = await logLinesDuring(async () => {
      take('layer-off', false);
      assert.equal(space('layer-off').meta.rdf.enabled, false, 'the layer\'s off was not applied in the recompute that took it');
      // A later layer that leaves the switch where it is says nothing more.
      take('layer-off', false, { FromPeer: {}, Another: {} });
    });
    assert.deepEqual(space('layer-off').meta.typeSchemas.entity.Cat, RELATED.entity.Cat, 'the kept declaration changed');
    assert.equal(await edgesOf('layer-off').countDocuments({}), 1);
    assert.deepEqual(offers('layer-off').filter(o => o.enabled !== undefined), [], 'an offer carrying enabled was recorded');
    const said = lines.filter(l => /layer-off/.test(l) && /switched RDF off/.test(l));
    assert.equal(said.length, 1, `the pull did not say the switch once: ${JSON.stringify(lines)}`);
    assert.match(said[0], /1 type relation/);
  });

  it('on at a member with an own sameAs: applied, the own definition kept as the space\'s own', async () => {
    const { lines } = await logLinesDuring(async () => { take('layer-on', true); });
    assert.equal(space('layer-on').meta.rdf.enabled, true, 'the layer\'s on was held beside the own sameAs');
    assert.deepEqual(space('layer-on').meta.typeSchemas.edge.sameAs, OWN_SAME_AS.edge.sameAs, 'the own sameAs was dropped or replaced');
    assert.deepEqual(offers('layer-on').filter(o => o.enabled !== undefined), [], 'an offer carrying enabled was recorded');
    const said = lines.filter(l => /layer-on/.test(l) && /switched RDF on/.test(l));
    assert.equal(said.length, 1, `the pull did not say the switch once: ${JSON.stringify(lines)}`);
    assert.match(said[0], /validate-schema/, 'the switch-on line does not name the dry run');
  });
});
