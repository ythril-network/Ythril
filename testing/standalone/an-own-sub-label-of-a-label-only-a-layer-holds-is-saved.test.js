/**
 * An own definition may be a sub-label or an equivalent of a label only a network layer declares: the own-definition save doors judge
 * `sub-label-missing` against the labels the space runs (its own and its layers'), not its own alone (Q-778 plan A7, final review R4).
 *
 * ## What it prevents
 *
 * A layer is read as a layer, so the label it declares is a label of the space; an own `owns` under it joins two declared labels. The doors that
 * judge the own map alone (the settings dialog's PATCH and `PUT .../schema`) refused it with `sub-label-missing`, and the editor, which now reads the
 * layers' labels too, would have offered it.
 *
 * ## The rows
 *
 * - PATCH and PUT of an own `owns` with `subLabelOf: ['relatedTo']`, `relatedTo` held by a layer only: accepted (a space in a network answers a
 *   proposal for its own definitions; what counts is that the declaration is not refused).
 * - The same with a name no layer and no own definition holds: refused `sub-label-missing`, nothing stored (the control).
 *
 * Run: node --test testing/standalone/an-own-sub-label-of-a-label-only-a-layer-holds-is-saved.test.js   (after the schema and server builds)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { tempInstanceDir } from './_vote-round-instance.mjs';
import { bootSchemaInstance } from './_schema-doors.mjs';
import { P1 } from './_vote-round-sites.mjs';

const dir = tempInstanceDir('ythril-own-sub-label-layer-');
const SPACE = 'pets';
const NET = '88888888-8888-4888-8888-888888888888';
const LAYER = { typeSchemas: { edge: { relatedTo: {} } } };

describe('an own sub-label of a label only a layer holds', () => {
  let inst, replicated;
  before(async () => {
    inst = await bootSchemaInstance(dir, { spaces: [{ id: SPACE, label: 'Pets', folders: [], meta: {} }, { id: 'general', label: 'General', builtIn: true, folders: [] }] });
    replicated = await import('../../server/dist/sync/replicated-meta.js');
  });
  after(() => inst?.close());
  beforeEach(() => {
    inst.reset();
    const cfg = inst.loader.getConfig();
    cfg.networks.splice(0, cfg.networks.length, {
      id: NET, label: 'Net', type: 'closed', origin: 'joined', syncSchedule: '', spaces: [SPACE], votingDeadlineHours: 24,
      createdAt: '2026-01-01T00:00:00.000Z', pendingRounds: [],
      members: [{ instanceId: P1, label: 'peer', url: 'https://peer.example', tokenHash: 'h', direction: 'both' }],
      schemaLayers: { [SPACE]: structuredClone(LAYER) },
    });
    const space = cfg.spaces.find(s => s.id === SPACE);
    space.ownMeta = {};
    space.meta = replicated.effectiveMeta({}, [{ networkId: NET, meta: LAYER }]);
  });

  const ownEdges = () => inst.loader.getConfig().spaces.find(s => s.id === SPACE).ownMeta?.typeSchemas?.edge ?? {};
  for (const door of ['space-patch', 'put-schema']) {
    it(`${door}: an own sub-label of the layer's label is accepted`, async () => {
      const out = await inst.doors[door](SPACE, { typeSchemas: { edge: { owns: { subLabelOf: ['relatedTo'] } } } });
      assert.equal(out.refused, false, `${door} refused it (${out.status}): ${out.text.slice(0, 300)}`);
      assert.ok(out.status < 300, `${door}: ${out.status} ${out.text.slice(0, 300)}`);
      assert.notEqual(out.body?.code, 'label_declaration_refused', out.text.slice(0, 300));
    });
    it(`${door}: an own equivalent of the layer's label is accepted`, async () => {
      const out = await inst.doors[door](SPACE, { typeSchemas: { edge: { associatedWith: { equivalentLabel: ['relatedTo'] } } } });
      assert.equal(out.refused, false, `${door} refused it (${out.status}): ${out.text.slice(0, 300)}`);
      assert.ok(out.status < 300, `${door}: ${out.status} ${out.text.slice(0, 300)}`);
      assert.notEqual(out.body?.code, 'label_declaration_refused', out.text.slice(0, 300));
    });
    it(`${door}: a name no layer and no own definition holds is still refused`, async () => {
      const out = await inst.doors[door](SPACE, { typeSchemas: { edge: { owns: { subLabelOf: ['nowhere'] } } } });
      assert.equal(out.refused, true, `${door} accepted it`);
      assert.equal(out.status, 422, out.text.slice(0, 300));
      assert.ok((out.body?.causes?.labels ?? []).some(c => c.label === 'owns' && c.reason === 'sub-label-missing'), out.text.slice(0, 300));
      assert.deepEqual(ownEdges(), {}, `${door} stored something`);
    });
  }
});
