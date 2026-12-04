/**
 * An RDF switch a network's layer asks and this instance refuses is SHOWN in the space's meta answer on both doors, and its owner decides it
 * (Q-769, slice 1 review H2).
 *
 * ## What it prevents
 *
 * The refused ask is recorded beside the network as an offer carrying `enabled` (`rdfBaseConflicts`). Recorded and shown nowhere, it is a
 * peer's choice stored out of sight: a choice this instance cannot apply must become something its user decides, not something kept silently
 * (convention-ythril-my-instance-is-my-data). The meta answer (`space_meta`, `GET /api/spaces/:id/meta`: one function, `spaceMetaAnswer`)
 * carries the space's recorded conflict as `rdfBaseConflict`, in the shape `GET /api/networks` gives it (`{ held, offered }`, a switch offer
 * carrying `enabled`) and to the callers who may read the network (`networks: read` on every space it carries), and says by one sentence
 * why this instance did not take each switch offer, from the same causes the refusal names.
 *
 * ## What holds
 *
 * - Both doors answer the offer, alike, with the cause (`entity:Cat.subTypeOf`); a caller without `networks` read is told nothing of it.
 * - Accepting it is writing the switch: refused 422 `rdf_switch_off_refused` with the same causes while they hold, applied when they no
 *   longer do, and the offer then leaves the answer.
 *
 * Run: node --test testing/standalone/a-refused-rdf-switch-from-a-peer-is-shown-and-decided-here-db.test.js   (requires a prior server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir, callRoute } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-rdf-switch-shown-');
const skip = await mongoSkipReason();
const OLD = Object.freeze({ enabled: true, base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const SPACE = 'zoo';
const ADMIN = { instanceAdmin: true, perSpace: {} };
const READER = { instanceAdmin: false, createSpaces: false, floor: null, perSpace: { [SPACE]: { knowledge: 'read' } } };

describe('a refused RDF switch from a peer is shown, and decided here', { skip }, () => {
  let inst, pull, spacesRouter, spacesTools, effective;
  before(async () => {
    await openTestMongo('rdf_switch_shown');
    inst = await bootSchemaInstance(dir, {
      spaces: [
        { id: 'general', label: 'General', builtIn: true, folders: [] },
        { id: SPACE, label: 'Zoo', folders: [], meta: { rdf: OLD, typeSchemas: { entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } } } },
      ],
      networks: [{
        // A subscriber of a pub/sub network: its own edit lands in its own definitions and is not a vote, so the owner's accept writes the switch here.
        id: 'net', label: 'Net', type: 'pubsub', origin: 'joined', syncSchedule: '', spaces: [SPACE], votingDeadlineHours: 24,
        createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
        members: [{ instanceId: P1, label: 'Peer', url: 'https://a1.example', tokenHash: 'h', direction: 'pull' }],
      }],
    });
    pull = await import('../../server/dist/sync/space-meta-pull.js');
    spacesRouter = (await import('../../server/dist/api/spaces.js')).spacesRouter;
    spacesTools = await import('../../server/dist/mcp/tools/spaces.js');
    effective = await import('../../server/dist/spaces/effective-meta.js');
    const { edgeChecksSettled } = await import('../../server/dist/spaces/rdf-layer-switch.js');
    pull.takeNetworkLayer('net', SPACE, { rdf: { enabled: false, base: OLD.base, vocab: OLD.vocab, baseEpoch: 0 }, typeSchemas: { entity: { FromPeer: {} } } }, 'test');
    await edgeChecksSettled();
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const space = () => inst.loader.getConfig().spaces.find(s => s.id === SPACE);
  const rest = async (rights) => (await callRoute(spacesRouter, 'get', '/:id/meta', { params: { id: SPACE }, query: {}, authToken: { rights, id: 'reader' } })).body;
  const mcp = async (rights) => (await spacesTools.space_metaTool.handle({
    callSpace: SPACE, callSpaces: [SPACE], accessibleSpaceIds: [SPACE], viewReads: new Map(), args: { space: SPACE }, rights,
  })).structuredContent;
  const switchOffers = (answer) => (answer.rdfBaseConflict?.offered ?? []).filter(o => o.enabled !== undefined);

  it('the premise: the layer\'s ask for RDF off was refused and recorded, and RDF is on', () => {
    assert.equal(space().meta.rdf.enabled, true);
    assert.deepEqual(inst.loader.getConfig().networks[0].rdfBaseConflicts?.[SPACE]?.offered.map(o => o.enabled), [false]);
  });

  it('both doors answer the offer, in the shape the networks answer gives, with why it was not taken', async () => {
    for (const [door, answer] of [['REST', await rest(ADMIN)], ['MCP', await mcp(ADMIN)]]) {
      const offers = switchOffers(answer);
      assert.equal(offers.length, 1, `${door}: the meta answer shows no switch offer: ${JSON.stringify(answer.rdfBaseConflict)}`);
      assert.equal(offers[0].networkId, 'net');
      assert.equal(offers[0].enabled, false);
      assert.deepEqual(answer.rdfBaseConflict.held, { base: OLD.base, vocab: OLD.vocab, epoch: 0 });
      assert.match(offers[0].refusedBecause, /entity:Cat\.subTypeOf/, `${door}: the answer does not say why`);
    }
  });

  it('a caller who may not read the network is told nothing of it', async () => {
    assert.equal(switchOffers(await rest(READER)).length, 0, 'REST showed a network\'s offer to a token without networks read');
    assert.equal(switchOffers(await mcp(READER)).length, 0, 'MCP showed a network\'s offer to a token without networks read');
  });

  it('accepting it while the causes hold is refused with them, and the offer stays', async () => {
    const out = await inst.doors['space-patch'](SPACE, { rdf: { enabled: false } });
    assert.equal(out.status, 422, `${out.status}: ${out.text}`);
    assert.equal(out.body?.code, 'rdf_switch_off_refused', out.text);
    assert.deepEqual(out.body?.causes?.declarations, ['entity:Cat.subTypeOf']);
    assert.equal(space().meta.rdf.enabled, true);
    assert.equal(switchOffers(await rest(ADMIN)).length, 1);
  });

  it('accepting it once the causes are cleared applies the switch, and the offer leaves both answers', async () => {
    delete space().ownMeta.typeSchemas.entity.Cat.subTypeOf;
    // Only the accept may apply it here: the recount a recompute starts cannot answer (the store does not), and a recompute that applied the
    // switch would leave the accept nothing to do, so the spec could not fail on the accept.
    const layerSwitch = await import('../../server/dist/spaces/rdf-layer-switch.js');
    const counter = (await import('../../server/dist/spaces/rdf-switch-off.js')).fixedEdgesStored;
    layerSwitch.useFixedEdgeCounter(() => { throw new Error('the store did not answer'); });
    try {
      effective.recomputeEffectiveMeta(SPACE, true);
      await layerSwitch.edgeChecksSettled();
    } finally {
      layerSwitch.useFixedEdgeCounter(counter);
    }
    assert.equal(space().meta.rdf.enabled, true, 'a recompute applied the switch before the accept ran');
    assert.equal(switchOffers(await rest(ADMIN)).length, 1, 'the offer left before the accept ran');
    const out = await inst.doors['space-patch'](SPACE, { rdf: { enabled: false } });
    assert.equal(out.refused, false, `${out.status}: ${out.text}`);
    assert.equal(space().meta.rdf.enabled, false);
    assert.equal(switchOffers(await rest(ADMIN)).length, 0, 'REST still shows an offer that was accepted');
    assert.equal(switchOffers(await mcp(ADMIN)).length, 0, 'MCP still shows an offer that was accepted');
  });
});
