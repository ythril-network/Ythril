/**
 * A switch of RDF that this instance's own edit makes is never said as the networks' doing, and a door says a switch only when the space's run
 * moves (`Q-1069`; bundle-276 final review, SU2).
 *
 * ## What it prevents
 *
 * - A space that holds a network's layer keeps its own definitions apart (`ownMeta`), and a door's edit of them is written by `commitOwnMetaEdit`,
 *   which rebuilds the effective meta. The line "what the networks send switched RDF on here" was said by that rebuild whoever moved the switch, so
 *   a local edit was logged as a network's.
 * - A network's layer sets the switch at once and outranks the own definitions. A door that sent `enabled: false` where the layer says `true` answered
 *   `rdf_switched_off`, though the space runs RDF still: its `after` was what the edit says, not what the space runs after it.
 *
 * ## What holds
 *
 * - A door's PATCH that switches RDF on, on a space that holds a layer sending no setting, logs no line that blames the networks, and the space runs on.
 * - A door's PATCH of `enabled: false` where the layer says `true` answers no `rdf_switched_off` row, and the space still runs RDF.
 * - The networks' own switches are still said as theirs (`a-network-layer-switches-rdf-at-once-db`,
 *   `a-network-switch-of-rdf-is-said-once-wherever-it-lands-db`); those specs hold the control.
 *
 * Run: node --test testing/standalone/a-local-edit-that-moves-rdf-is-not-blamed-on-the-networks-db.test.js   (after the schema and server builds,
 * with the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openTestMongo, closeTestMongo, mongoSkipReason } from './_mongo-harness.mjs';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-rdf-local-edit-');
const skip = await mongoSkipReason();
const BASE = Object.freeze({ base: 'https://old.example.org/ld/notes/', vocab: 'https://old.example.org/ld/notes/vocab/', baseEpoch: 0 });
const ON = Object.freeze({ enabled: true, ...BASE });
const OFF = Object.freeze({ enabled: false, ...BASE });
// A base is one space's: another space of the instance holding the same one with RDF on refuses the switch-on (`rdf_base_shared`).
const OTHER_OFF = Object.freeze({ enabled: false, base: 'https://other.example.org/ld/notes/', vocab: 'https://other.example.org/ld/notes/vocab/', baseEpoch: 0 });
const RELATED = Object.freeze({ entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } });
const LAYERED = Object.freeze({ entity: { Layered: {} } });
// Own definitions, set apart as the first layer arrives; the effective meta is rebuilt from them and the layers.
const SPACES = {
  'local-on': { ownMeta: { rdf: OTHER_OFF, typeSchemas: RELATED }, layer: { typeSchemas: LAYERED } },
  'layer-wins': { ownMeta: { rdf: ON, typeSchemas: RELATED }, layer: { rdf: ON, typeSchemas: LAYERED } },
};

describe('a local edit that moves RDF is not blamed on the networks', { skip }, () => {
  let inst, effective;
  before(async () => {
    await openTestMongo('rdf_local_edit');
    inst = await bootSchemaInstance(dir, {
      spaces: Object.entries(SPACES).map(([id, s]) => ({ id, label: id, folders: [], meta: structuredClone(s.ownMeta) })),
      networks: [{
        id: 'net-sub', label: 'net-sub', type: 'pubsub', origin: 'joined', syncSchedule: '', spaces: Object.keys(SPACES), votingDeadlineHours: 24,
        createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
        members: [{ instanceId: P1, label: 'publisher', url: 'https://publisher.example', tokenHash: 'h', direction: 'pull' }],
        schemaLayers: Object.fromEntries(Object.entries(SPACES).map(([id, s]) => [id, structuredClone(s.layer)])),
      }],
    });
    effective = await import('../../server/dist/spaces/effective-meta.js');
    // The own definitions are set apart and the layers read once, so each space runs what its network says before a case moves any of it.
    for (const [id, s] of Object.entries(SPACES)) inst.loader.getConfig().spaces.find(x => x.id === id).ownMeta = structuredClone(s.ownMeta);
    await logLinesDuring(() => { for (const id of Object.keys(SPACES)) effective.recomputeEffectiveMeta(id, true); });
  });
  after(async () => {
    inst?.close();
    await closeTestMongo();
  });

  const on = (id) => inst.loader.getConfig().spaces.find(s => s.id === id).meta.rdf?.enabled === true;
  const blamed = (lines, id) => lines.filter(l => l.includes(`'${id}'`) && /what the networks send switched RDF/.test(l));

  it('a door\'s switch-on of a space that holds a layer sending no setting logs no line that blames the networks', async () => {
    assert.equal(on('local-on'), false);
    const { lines, result } = await logLinesDuring(() => inst.doors['space-patch']('local-on', { rdf: { enabled: true } }));
    assert.equal(result.status, 200, result.text);
    assert.equal(on('local-on'), true, 'the edit did not switch RDF on');
    assert.deepEqual(blamed(lines, 'local-on'), [], `a local edit was logged as the networks': ${JSON.stringify(blamed(lines, 'local-on'))}`);
  });

  it('a door\'s enabled: false where the layer says true answers no rdf_switched_off: the space still runs RDF', async () => {
    assert.equal(on('layer-wins'), true);
    const { lines, result } = await logLinesDuring(() => inst.doors['space-patch']('layer-wins', { rdf: { enabled: false } }));
    assert.equal(result.status, 200, result.text);
    assert.equal(on('layer-wins'), true, 'the layer no longer outranks the own definitions: the premise of this case is gone');
    assert.deepEqual((result.body?.warnings ?? []).filter(w => w?.code === 'rdf_switched_off'), [], `the door said a switch the space did not make: ${result.text.slice(0, 500)}`);
    assert.deepEqual(blamed(lines, 'layer-wins'), [], 'nothing moved, and a line said so');
  });
});
