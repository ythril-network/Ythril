/**
 * A language companion is stored in canonical case, one language is one key, and a merge combines quantities in one unit, on every write
 * door (Q-994, plan D-92).
 *
 * ## The rule
 *
 * - Every door that stores a typed record's properties (REST create and update, the MCP save and update tools, REST bulk and `save_bulk`,
 *   for each kind) stores `label@zh-hant` as `label@zh-Hant` (RFC 5646 canonical case), in every mode.
 * - A write naming one language twice (`label@de` and `label@DE`) is refused with the package's `language_repeated` sentence, every mode.
 * - A write of `label@de` onto a record holding `label@DE` (a peer's spelling) replaces it: one key per language is left.
 * - `deleteFields: ['properties.label@de']` removes every spelling of German and nothing else; `properties.weight@unit` removes the unit only.
 * - An update that writes one spelling of a language and removes another renames the key: the text it writes stays, in the store and in the
 *   answer (Q-1195).
 * - A quantity's default fills the plain value only when neither the value nor its unit is given, and never writes a unit.
 * - A merge of `300 g` and `1 kg` with `fn:avg` stores `0.65` in kg and no unit; `300 g` and `0.3 kg` are no conflict; `absorbed` takes the
 *   value and its unit together; a resolution naming `weight@unit` is refused.
 * - A peer's push is stored as sent: the arrival never rewrites a key.
 *
 * Seen red on the base: companions were stored as typed, merged per raw key, and a default wrote a kg number under a gram unit.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-companion-key-is-stored-in-canonical-case-on-every-door-db.test.js   (needs a build of schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import * as schema from '../../schema/dist/index.js';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build } from './_push-door.mjs';
import { MODES, spaceOf, BUILDERS, MARKED, MARKED_TYPE, DEFAULTED, IDS, openCompanionKeyDoors } from './_companion-key-doors.mjs';

const skip = await mongoSkipReason();
const UPDATES = Object.entries(BUILDERS).filter(([, b]) => b.verb === 'update');

/** What the seeded record of each kind holds: a peer's spelling of German, a French label, and a quantity in grams. */
const SEED = { note: 'n', 'label@DE': 'alt', 'label@fr': 'chaise', weight: 2, 'weight@unit': 'g' };

// The fixture is built once per mode: a refused write stores nothing, and a merge makes its own pair. A case that WRITES a record of a kind
// starts from `reset(mode, kind, SEED)`, so none reads what an earlier case left, also where a kind's create doors write the same edge.
// Only that kind's records are put back: `fresh` empties the whole space, and before each of these cases it took more time than the writes.
let d;
before(async () => { if (!skip) { d = await openCompanionKeyDoors({ suite: 'cmpkeycanon' }); for (const mode of MODES) await d.fresh(mode, SEED); } });
after(async () => { await d?.close(); });

describe('every write door stores a tag in canonical case and one key per language', { skip }, () => {
  const repeated = schema.companionsOf({ 'label@DE': 'a', 'label@de': 'b' }, MARKED_TYPE).issues[0];
  for (const [name, door] of Object.entries(BUILDERS)) {
    for (const mode of MODES) {
      it(`${name} ${mode}: label@zh-hant is stored as label@zh-Hant`, async () => {
        await d.reset(mode, door.kind, SEED);
        const marker = `${name}-${mode}-zh`;
        const a = await door.send(d, mode, { 'label@zh-hant': '椅子' }, marker);
        assert.equal(a.refused, false, a.text.slice(0, 300));
        const rec = await door.landed(d, mode, marker);
        assert.ok(rec, 'not written');
        assert.equal(rec.properties['label@zh-Hant'], '椅子', JSON.stringify(rec.properties));
        assert.equal(Object.hasOwn(rec.properties, 'label@zh-hant'), false, JSON.stringify(rec.properties));
      });

      it(`${name} ${mode}: two spellings of one language in one write are refused`, async () => {
        const marker = `${name}-${mode}-twice`;
        const a = await door.send(d, mode, { 'label@de': 'Stuhl', 'label@DE': 'Sessel' }, marker);
        assert.equal(a.refused, true, a.text.slice(0, 300));
        const row = a.rows.find(r => r.code === 'language_repeated');
        assert.ok(row, JSON.stringify(a.rows).slice(0, 300));
        assert.equal(row.reason, repeated.sentence);
        assert.equal(await door.landed(d, mode, marker), null);
      });
    }
  }
  for (const [name, door] of UPDATES) {
    for (const mode of MODES) {
      it(`${name} ${mode}: a write of label@de replaces a stored label@DE`, async () => {
        await d.reset(mode, door.kind, SEED);
        const marker = `${name}-${mode}-replace`;
        const a = await door.send(d, mode, { 'label@de': 'Stuhl' }, marker);
        assert.equal(a.refused, false, a.text.slice(0, 300));
        const rec = await door.landed(d, mode, marker);
        assert.equal(rec.properties['label@de'], 'Stuhl');
        assert.equal(Object.hasOwn(rec.properties, 'label@DE'), false, JSON.stringify(rec.properties));
        assert.equal(rec.properties['label@fr'], 'chaise');
      });
    }
  }
});

// What an editor sends when somebody corrects the case of a tag: the new key, and the removal of the one that is no longer there (Q-1195).
describe('an update that writes a language and removes another spelling of it keeps the text it writes', { skip }, () => {
  const mode = 'strict', space = spaceOf(mode);
  const COLLECTION = { entity: 'entities', fact: 'facts', chrono: 'chrono', edge: 'edges' };
  const { 'label@DE': _peer, ...others } = SEED;
  const RENAMES = [['label@DE', 'label@de'], ['label@de', 'label@DE']];
  let WITHHELD_FROM_ANSWERS;
  before(async () => { ({ WITHHELD_FROM_ANSWERS } = await import('../../server/dist/brain/recall-shape.js')); });
  for (const [kind, collection] of Object.entries(COLLECTION)) for (const [was, now] of RENAMES) {
    const change = { properties: { [now]: 'Stuhl' }, deleteFields: [`properties.${was}`] };
    const DOORS = {
      REST: () => d.rest('PATCH', `/api/brain/spaces/${space}/${collection}/${IDS[kind]}`, change).then(a => ({ ok: a.status < 400, text: a.text })),
      MCP: () => d.mcp(`update_${kind}`, { space, id: IDS[kind], ...change }).then(a => ({ ok: !a.isError, text: a.text })),
    };
    for (const [door, send] of Object.entries(DOORS)) {
      it(`${kind} over ${door}: ${was} becomes ${now}`, async () => {
        await d.reset(mode, kind, { ...others, [was]: 'alt' });
        const a = await send();
        assert.equal(a.ok, true, a.text.slice(0, 300));
        const { properties } = await d.stored(mode, kind);
        assert.deepEqual(properties, { ...others, 'label@de': 'Stuhl' });
        if (door !== 'REST') return;
        assert.deepEqual(JSON.parse(a.text).properties, properties, 'the answer holds what is stored');
        // The record has a quantity, so this instance keeps an order-only value beside it, which no read answers either.
        assert.deepEqual(WITHHELD_FROM_ANSWERS.filter(f => f in JSON.parse(a.text)), [], 'the answer holds a withheld field');
      });
    }
  }

  // Two spellings in one write are stored as sent or refused, so the removal of a third one may take neither of them, nor leave itself out.
  const { 'label@fr': _french, ...plain } = others;
  for (const [kind, collection] of Object.entries(COLLECTION)) {
    const send = change => d.rest('PATCH', `/api/brain/spaces/${space}/${collection}/${IDS[kind]}`, change);
    it(`${kind}: of three stored spellings the removed one goes, and the two that are written stay`, async () => {
      const two = { 'label@zh-hant': 'b', 'label@zh-HANT': 'c' };
      await d.reset(mode, kind, { ...plain, 'label@zh-Hant': 'a', ...two });
      const a = await send({ properties: two, deleteFields: ['properties.label@zh-Hant'] });
      assert.ok(a.status < 400, a.text.slice(0, 300));
      assert.deepEqual((await d.stored(mode, kind)).properties, { ...plain, ...two });
    });
    it(`${kind}: two new spellings in the place of a removed one are refused, and nothing changes`, async () => {
      await d.reset(mode, kind, SEED);
      const a = await send({ properties: { 'label@De': 'x', 'label@de--rtl': 'y' }, deleteFields: ['properties.label@DE'] });
      assert.ok(a.status >= 400, a.text.slice(0, 300));
      assert.match(a.text, /language_repeated/);
      assert.deepEqual((await d.stored(mode, kind)).properties, SEED);
    });
  }
});

describe('deleteFields removes a language whole, and a unit alone', { skip }, () => {
  const mode = 'strict';
  const space = spaceOf(mode);
  const DOORS = {
    'REST update': (paths) => d.rest('PATCH', `/api/brain/spaces/${space}/entities/${IDS.entity}`, { deleteFields: paths }).then(a => ({ ok: a.status < 400, text: a.text })),
    'MCP update_entity': (paths) => d.mcp('update_entity', { space, id: IDS.entity, deleteFields: paths }).then(a => ({ ok: !a.isError, text: a.text })),
    // No bulk case: a bulk item takes no `deleteFields` (it answers `unknown_field`); the planners' removal path is reached by RDF Update.
  };
  for (const [name, del] of Object.entries(DOORS)) {
    it(`${name}: properties.label@de removes label@DE and keeps label@fr`, async () => {
      await d.reset(mode, 'entity', SEED);
      const a = await del(['properties.label@de']);
      assert.equal(a.ok, true, a.text.slice(0, 300));
      const rec = await d.stored(mode, 'entity');
      assert.equal(Object.hasOwn(rec.properties, 'label@DE'), false, JSON.stringify(rec.properties));
      assert.equal(rec.properties['label@fr'], 'chaise');
    });
    it(`${name}: properties.weight@unit removes the unit only`, async () => {
      await d.reset(mode, 'entity', SEED);
      const a = await del(['properties.weight@unit']);
      assert.equal(a.ok, true, a.text.slice(0, 300));
      const rec = await d.stored(mode, 'entity');
      assert.equal(Object.hasOwn(rec.properties, 'weight@unit'), false);
      assert.equal(rec.properties.weight, 2);
    });
  }
});

describe('a quantity\'s default never writes a number under another unit', { skip }, () => {
  for (const mode of MODES) {
    it(`${mode}: a unit alone fills no value; nothing fills the value in the usual unit, with no unit`, async () => {
      const space = spaceOf(mode);
      const withUnit = await d.rest('POST', `/api/brain/spaces/${space}/entities`, { name: `crate-g-${mode}`, type: DEFAULTED, description: `crate-g-${mode}`, properties: { 'weight@unit': 'g' } });
      assert.ok(withUnit.status < 400, withUnit.text);
      const g = await d.door.coll(space, 'entities').findOne({ description: `crate-g-${mode}` });
      assert.equal(Object.hasOwn(g.properties, 'weight'), false, JSON.stringify(g.properties));
      const none = await d.rest('POST', `/api/brain/spaces/${space}/entities`, { name: `crate-0-${mode}`, type: DEFAULTED, description: `crate-0-${mode}`, properties: {} });
      assert.ok(none.status < 400, none.text);
      const z = await d.door.coll(space, 'entities').findOne({ description: `crate-0-${mode}` });
      assert.deepEqual(z.properties, { weight: 1 });
    });
  }
});

describe('a merge combines a quantity in its usual unit', { skip }, () => {
  // `warn`: the merge rule is the subject, and a warn space stores what it judges, so a base that merged per raw key is red for that reason.
  const mode = 'warn';
  const space = spaceOf(mode);
  async function pair(survivorWeight, absorbedWeight) {
    const s = randomUUID(), a = randomUUID();
    await d.door.coll(space, 'entities').insertMany([
      build.entity(space, s, 3, { name: `S ${s}`, type: MARKED.entity, properties: survivorWeight }),
      build.entity(space, a, 3, { name: `A ${a}`, type: MARKED.entity, properties: absorbedWeight }),
    ]);
    return { s, a };
  }
  const DOORS = {
    'REST merge': async ({ s, a }, resolutions) => {
      const r = await d.rest('POST', `/api/brain/spaces/${space}/entities/${s}/merge/${a}`, { resolutions });
      return { merged: r.status === 200, plan: r.body?.plan ?? r.body, text: r.text };
    },
    graph_merge: async ({ s, a }, resolutions) => {
      const r = await d.mcp('graph_merge', { space, survivorId: s, absorbedId: a, resolutions });
      return { merged: !r.isError, plan: r.body?.plan ?? r.body, text: r.text };
    },
  };
  for (const [name, merge] of Object.entries(DOORS)) {
    it(`${name}: fn:avg of 300 g and 1 kg stores 0.65 and no unit`, async () => {
      const ids = await pair({ weight: 300, 'weight@unit': 'g' }, { weight: 1 });
      const r = await merge(ids, [{ key: 'weight', resolution: 'fn:avg' }]);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      const rec = await d.door.coll(space, 'entities').findOne({ _id: ids.s });
      assert.equal(rec.properties.weight, 0.65);
      assert.equal(Object.hasOwn(rec.properties, 'weight@unit'), false, JSON.stringify(rec.properties));
    });
    it(`${name}: 300 g and 0.3 kg are no conflict`, async () => {
      const ids = await pair({ weight: 300, 'weight@unit': 'g' }, { weight: 0.3, 'weight@unit': 'kg' });
      const r = await merge(ids, []);
      assert.equal(r.merged, true, r.text.slice(0, 400));
    });
    it(`${name}: absorbed takes the value and its unit together`, async () => {
      const ids = await pair({ weight: 300, 'weight@unit': 'g' }, { weight: 1, 'weight@unit': 'kg' });
      const r = await merge(ids, [{ key: 'weight', resolution: 'absorbed' }]);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      const rec = await d.door.coll(space, 'entities').findOne({ _id: ids.s });
      assert.equal(rec.properties.weight, 1);
      assert.equal(rec.properties['weight@unit'], 'kg');
    });
    it(`${name}: a resolution naming weight@unit is refused`, async () => {
      const ids = await pair({ weight: 300, 'weight@unit': 'g' }, { weight: 1, 'weight@unit': 'kg' });
      const r = await merge(ids, [{ key: 'weight', resolution: 'survivor' }, { key: 'weight@unit', resolution: 'absorbed' }]);
      assert.equal(r.merged, false, r.text.slice(0, 400));
      assert.match(r.text, /a unit is resolved with its quantity/);
    });
  }
});

describe('the arrival never rewrites a key', { skip }, () => {
  for (const mode of MODES) {
    it(`push ${mode}: label@zh-hant is stored as sent`, async () => {
      const space = spaceOf(mode);
      const id = `push-zh-${mode}`;
      const r = await d.door.push('/entities', build.entity(space, id, 5, { type: MARKED.entity, properties: { 'label@zh-hant': '椅子' } }), { spaceId: space });
      assert.equal(r.code, 200, JSON.stringify(r.body));
      const rec = await d.door.coll(space, 'entities').findOne({ _id: id });
      assert.deepEqual(rec.properties, { 'label@zh-hant': '椅子' });
    });
  }
});
