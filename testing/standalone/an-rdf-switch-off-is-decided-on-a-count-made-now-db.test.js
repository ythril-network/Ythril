/**
 * A network's layer asks RDF off of a space: the decision reads a count of the stored `sameAs`/`differentFrom` edges made now, never a held one
 * (Q-769, final review P1, P2, R1, R2; sweeps A and B: SA3, SA4, SB1, SB2).
 *
 * ## What it prevents
 *
 * The layer's ask was held to a count kept in memory, set once and never cleared. Three ways it let two members end in different states for good:
 * - off applied with no edges, then on, then a `sameAs` stored, then off asked again: the old `false` was read, and RDF went off over the edge (P1);
 *   a count that FAILED left the older `false` in place and the switch applied anyway;
 * - the memory is empty after a restart, so the first own edit (or a reorder of the layers) rebuilt the effective meta from the own definitions
 *   alone, read "not counted" as a cause, and turned an applied switch-off back on (P2);
 * - the switch was judged against the schema merged so far, layer by layer, while the conflict was recorded against the whole effective schema:
 *   a lower network's off was applied beside a higher network's relation declarations (R1).
 *
 * ## What holds
 *
 * - While the asked `enabled` differs from what the space runs now, the space keeps what it runs; the ask applies only when a count made then
 *   finds no edge. A failed count keeps the state and the offer, and says so once.
 * - A restart followed by an own edit, or a reorder of the layers, keeps an applied switch-off.
 * - `refusedBecause` is read from the store as it is now (edges deleted: gone at once), and names the stored-edge cause only to a caller who may
 *   read records; any other caller is told the switch was refused, without the cause.
 * - The count a layer waits on is an existence probe on the `{label, pos, _id}` index (no document is read), asked only while the asked
 *   switch differs from the space's.
 *
 * Run: node --test testing/standalone/an-rdf-switch-off-is-decided-on-a-count-made-now-db.test.js   (after the schema and server builds, test MongoDB up)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-count-');
const skip = await mongoSkipReason();
const OLD = Object.freeze({ enabled: true, base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const OFF = Object.freeze({ ...OLD, enabled: false });
const PLAIN = Object.freeze({ entity: { Animal: {} } });
const ADMIN = { instanceAdmin: true, perSpace: {} };
/** May read the networks of the space and nothing it holds. */
const SPACE_IDS = ['seq', 'failed', 'cleared', 'quiet', 'priv', 'two', 'three', 'restart'];
const NETWORK_ONLY = { instanceAdmin: false, createSpaces: false, floor: null,
  perSpace: Object.fromEntries(SPACE_IDS.map(id => [id, { knowledge: 'none', files: 'none', schema: 'none', dataQuality: 'none', networks: 'read' }])) };
const SPACES = {
  seq: { rdf: OLD, typeSchemas: PLAIN },
  failed: { rdf: OLD, typeSchemas: PLAIN },
  cleared: { rdf: OLD, typeSchemas: PLAIN },
  quiet: { rdf: OLD, typeSchemas: PLAIN },
  priv: { rdf: OLD, typeSchemas: PLAIN },
  two: { rdf: OLD, typeSchemas: PLAIN },
  three: { rdf: OLD, typeSchemas: PLAIN },
  // The state a restart finds after the switch-off was applied: the own definitions still say on, the layer says off, the space runs off.
  restart: { rdf: OFF, typeSchemas: { entity: { Animal: {}, FromPeer: {} } } },
};
const layerAsking = (enabled, extra = {}) => ({ rdf: { enabled, base: OLD.base, vocab: OLD.vocab, baseEpoch: 0 }, typeSchemas: { entity: { FromPeer: {} } }, ...extra });

describe('an RDF switch-off is decided on a count made now', { skip }, () => {
  let inst, pull, effective, layerSwitch, off, edgesOf, spacesRouter, log, bodySchemas, layerActs;
  before(async () => {
    await openTestMongo('rdf_switch_count');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, meta]) => ({
        id, label: id, folders: [], meta: structuredClone(meta),
        ...(id === 'restart' ? { ownMeta: { rdf: OLD, typeSchemas: { entity: { Animal: {} } } } } : {}),
      })),
      networks: ['net', 'net2'].map(id => ({
        id, label: id, type: 'closed', origin: 'created', syncSchedule: '', spaces: id === 'net' ? Object.keys(SPACES) : ['two', 'three'], votingDeadlineHours: 24,
        createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
        members: [{ instanceId: P1, label: 'Peer', url: 'https://a1.example', tokenHash: 'h', direction: 'both' }],
        ...(id === 'net' ? { schemaLayers: { restart: layerAsking(false) } } : {}),
      })),
    });
    pull = await import('../../server/dist/sync/space-meta-pull.js');
    effective = await import('../../server/dist/spaces/effective-meta.js');
    layerSwitch = await import('../../server/dist/spaces/rdf-layer-switch.js');
    off = await import('../../server/dist/spaces/rdf-switch-off.js');
    spacesRouter = (await import('../../server/dist/api/spaces.js')).spacesRouter;
    layerActs = await import('../../server/dist/spaces/schema-layers-acts.js');
    bodySchemas = await import('../../server/dist/spaces/body-schemas.js');
    ({ log } = await import('../../server/dist/util/log.js'));
    const { col } = await import('../../server/dist/db/mongo.js');
    const { spaceCollection } = await import('../../server/dist/db/space-collection.js');
    edgesOf = (id) => col(spaceCollection(id, 'edges'));
    await edgesOf('priv').insertOne({ _id: 'e1', from: 'a', to: 'b', label: 'sameAs', forkOf: null, pos: 1 });
    await edgesOf('cleared').insertOne({ _id: 'e1', from: 'a', to: 'b', label: 'sameAs', forkOf: null, pos: 1 });
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const cfg = () => inst.loader.getConfig();
  const space = (id) => cfg().spaces.find(s => s.id === id);
  const net = (id = 'net') => cfg().networks.find(n => n.id === id);
  const offered = (id, netId = 'net') => net(netId).rdfBaseConflicts?.[id]?.offered ?? [];
  const take = async (id, enabled, netId = 'net', layer = layerAsking(enabled)) => {
    assert.equal(pull.takeNetworkLayer(netId, id, layer, 'test').refused, false);
    // The run of THIS layer's count is waited for, never "none running".
    await layerSwitch.edgeChecksSettled();
  };
  const answer = async (id, rights) => (await callRoute(spacesRouter, 'get', '/:id/meta', { params: { id }, query: {}, authToken: { rights, id: 'reader' } })).body;
  const switchOffers = (a) => (a.rdfBaseConflict?.offered ?? []).filter(o => o.enabled !== undefined);

  it('P1: off, on, a sameAs stored, off again: RDF stays on over the edge, and the ask stands as an offer', async () => {
    await take('seq', false);
    assert.equal(space('seq').meta.rdf.enabled, false, 'the premise: the first off applies, nothing is stored');
    await take('seq', true);
    assert.equal(space('seq').meta.rdf.enabled, true, 'the premise: on applies');
    await edgesOf('seq').insertOne({ _id: 'e1', from: 'a', to: 'b', label: 'sameAs', forkOf: null, pos: 1 });
    await take('seq', false);
    assert.equal(space('seq').meta.rdf.enabled, true, 'RDF went off over a stored sameAs: the count of the first off was read again');
    assert.deepEqual(offered('seq').map(o => o.enabled), [false]);
  });

  it('P1: a count that fails keeps the state and the offer, applies nothing, and says so once', async () => {
    await take('failed', false);
    await take('failed', true);
    assert.equal(space('failed').meta.rdf.enabled, true, 'the premise: a clean off and on were counted');
    const lines = [];
    const warn = log.warn;
    log.warn = (...args) => { lines.push(args.map(String).join(' ')); };
    const counter = off.fixedEdgesStored;
    layerSwitch.useFixedEdgeCounter(() => { throw new Error('the store did not answer'); });
    try {
      await take('failed', false, 'net', layerAsking(false, { purpose: 'one' }));
      await take('failed', false, 'net', layerAsking(false, { purpose: 'two' }));
    } finally {
      layerSwitch.useFixedEdgeCounter(counter);
      log.warn = warn;
    }
    assert.equal(space('failed').meta.rdf.enabled, true, 'a failed count applied the switch on an older answer');
    assert.equal(offered('failed').length, 1, 'a failed count dropped the offer');
    assert.equal(lines.filter(l => /could not count/.test(l)).length, 1, `a count that threw twice said so ${lines.length} times: ${lines.join(' | ')}`);
  });

  it('P2: a restart followed by an own edit keeps the applied switch-off, and so does a reorder of the layers', async () => {
    assert.equal(space('restart').meta.rdf.enabled, false, 'the premise: the space runs off');
    effective.applyDecidedOwnMetaEdit('restart', base => bodySchemas.derivedFromStored({ ...base, purpose: 'edited after the restart' }));
    await layerSwitch.edgeChecksSettled();
    assert.equal(space('restart').meta.purpose, 'edited after the restart');
    assert.equal(space('restart').meta.rdf.enabled, false, 'the first own edit after a restart turned an applied switch-off back on');
    assert.equal(space('restart').ownMeta.rdf.enabled, true, 'the own definitions are not rewritten by the network\'s ask');
    layerActs.setNetworkPrecedenceAct('restart', { networks: ['net'] });
    await layerSwitch.edgeChecksSettled();
    assert.equal(space('restart').meta.rdf.enabled, false, 'a reorder of the layers turned an applied switch-off back on');
  });

  it('R2: edges deleted: the answer stops naming them at once, and the next pull applies the switch', async () => {
    await take('cleared', false);
    assert.equal(space('cleared').meta.rdf.enabled, true, 'the premise: a stored edge refuses it');
    const before = switchOffers(await answer('cleared', ADMIN));
    assert.match(before[0]?.refusedBecause ?? '', /sameAs/, `the premise: the answer names the edge: ${JSON.stringify(before)}`);
    await edgesOf('cleared').deleteMany({});
    const after = switchOffers(await answer('cleared', ADMIN));
    assert.doesNotMatch(after[0]?.refusedBecause ?? '', /sameAs|edges/, `the answer still names edges that are deleted: ${JSON.stringify(after)}`);
    await take('cleared', false);
    assert.equal(space('cleared').meta.rdf.enabled, false, 'the next pull did not apply the switch');
    assert.equal(offered('cleared').length, 0);
  });

  it('privacy: a caller who may read the networks but not the records is told the switch was refused, without the stored-edge cause', async () => {
    await take('priv', false);
    const admin = switchOffers(await answer('priv', ADMIN));
    assert.match(admin[0]?.refusedBecause ?? '', /sameAs/, 'an administrator is told the cause');
    const reader = switchOffers(await answer('priv', NETWORK_ONLY));
    assert.equal(reader.length, 1, 'the caller who may read the network is shown the offer');
    assert.equal(typeof reader[0].refusedBecause, 'string', 'the caller is not told the switch was refused');
    assert.doesNotMatch(reader[0].refusedBecause, /sameAs|differentFrom|edge/, `a caller who may not read records was told of stored edges: ${reader[0].refusedBecause}`);
  });

  it('R1: a lower network\'s off is judged against the whole effective schema: a higher network\'s relation declaration refuses it', async () => {
    // `net` joined first and wins a clash; its layer brings a relation, `net2` asks RDF off.
    // Both ways round, so the spec does not hang on which of the two the precedence applies first.
    for (const [id, brings, asks] of [['two', 'net', 'net2'], ['three', 'net2', 'net']]) {
      await take(id, true, brings, { typeSchemas: { entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } } });
      await take(id, false, asks);
      assert.equal(space(id).meta.rdf.enabled, true, `${id}: the off of ${asks} was applied beside a relation ${brings} brings to the effective schema`);
      assert.deepEqual(offered(id, asks).map(o => o.enabled), [false], `${id}: the refused off was not recorded against the network that asked`);
    }
  });

  it('a layer that asks what the space already runs is never counted', async () => {
    let counted = 0;
    const counter = off.fixedEdgesStored;
    layerSwitch.useFixedEdgeCounter(async (...args) => { counted++; return counter(...args); });
    try {
      await take('quiet', true);
      await take('quiet', true);
      await take('quiet', true, 'net', layerAsking(true, { purpose: 'changed' }));
    } finally {
      layerSwitch.useFixedEdgeCounter(counter);
    }
    assert.equal(counted, 0, `${counted} count(s) made for a layer that asks the switch the space runs`);
  });

  it('SB1: the probe a layer waits on is an existence probe on the {label, pos, _id} index: no collection scan, no document read', async () => {
    // The index the space declares for the edges' label (`SPACE_INDEXES`), built here as the space's own build does.
    const indexes = await import('../../server/dist/spaces/space-indexes.js');
    const declared = indexes.SPACE_INDEXES.find(ix => ix.part === 'edges' && Object.keys(ix.keys).join() === 'label,pos,_id');
    assert.ok(declared, 'the edges declare no {label, pos, _id} index');
    await indexes.buildDeclaredIndexOn('priv', declared);
    const { labels, projection } = off.FIXED_EDGE_PROBE;
    const { CHOSEN_VERSION_ROWS } = await import('../../server/dist/brain/chosen-versions.js');
    const plan = await edgesOf('priv').find({ label: { $in: [...labels] }, ...CHOSEN_VERSION_ROWS }, { projection }).limit(1).explain('executionStats');
    const stages = [...JSON.stringify(plan.queryPlanner.winningPlan).matchAll(/"stage":"([A-Z_]+)"/g)].map(m => m[1]);
    assert.ok(!stages.includes('COLLSCAN'), `the probe scans the collection: ${stages.join('>')}`);
    assert.ok(stages.includes('IXSCAN'), `the probe reads no index: ${stages.join('>')}`);
    assert.ok(plan.executionStats.totalDocsExamined <= 1, `${plan.executionStats.totalDocsExamined} documents read to learn whether one edge exists`);
    // A fork row of a fixed label is no relationship: stored alone, it is not an edge the space holds.
    await edgesOf('quiet').insertOne({ _id: 'fork1', from: 'a', to: 'b', label: 'sameAs', forkOf: 'e1', pos: 1 });
    assert.equal(await off.fixedEdgesStored('quiet'), false, 'a fork row was counted as a stored sameAs');
    await edgesOf('quiet').deleteMany({});
    assert.equal(await off.fixedEdgesStored('priv'), true);
    assert.equal(await off.fixedEdgesStored('quiet'), false, 'a space with no edge answered that one exists');
  });
});
