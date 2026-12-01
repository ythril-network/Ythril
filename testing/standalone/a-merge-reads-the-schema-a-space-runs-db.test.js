/**
 * A merge reads the type schema a space RUNS (`$ref` resolved), keys a language by its canonical companion key, and never stores a number
 * beside a unit it was not measured in (Q-994, plan D-92; bundle-389 review F1, F3, F5).
 *
 * ## What it prevents
 *
 * - F1: the merge plan and its application read the meta with `getConfig()`, which leaves a library `$ref` unresolved, so a type defined in
 *   the library marked no quantity: `{weight: 300, weight@unit: 'g'}` with `absorbed` of `{weight: 1}` stored `1 g`, and `fn:avg` stored
 *   `150.5 g`. The merge reads the resolved type (`readMetaForWrite`), as every write does.
 * - F3: a survivor's `label@de` against an absorbed `label@DE` was a key only one side had, so no conflict was planned and the execution
 *   refused `language_repeated` in every mode, equal values included. One language is one conflict, by its canonical key, and equal
 *   values are none.
 * - F5: a survivor holding only `weight@unit: 'g'` and an absorbed `weight: 2` stored `2 g`: the value came from the absorbed side, and
 *   the unit was measured on neither.
 *
 * Each case runs through the REST merge route and `graph_merge`, in `warn` (a warn space stores what it judges, so a base that merged by the
 * wrong rule is red for that reason).
 *
 * Run: node --test testing/standalone/a-merge-reads-the-schema-a-space-runs-db.test.js   (needs a harness database and a build of schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build } from './_push-door.mjs';
import { openUndeclaredKeyDoors } from './_undeclared-key-doors.mjs';

const skip = await mongoSkipReason();
const SPACE = 'mrgschema';
const AT = '2026-11-01T00:00:00.000Z';
const PROPS = {
  label: { type: 'string', carries: { kind: 'languages' } },
  weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
};
/** A type defined in the instance's schema library: the space holds only its `$ref`. */
const LIBRARY = 'LibProduct';
const INLINE = 'InlineProduct';

let d;
before(async () => {
  if (skip) return;
  d = await openUndeclaredKeyDoors({
    suite: 'mrgschema',
    extraSpaces: [{
      id: SPACE, label: SPACE, folders: [], completeLinkage: true,
      meta: { validationMode: 'warn', suppressEmbeddings: true, typeSchemas: { entity: { [LIBRARY]: { $ref: 'library:lib-product' }, [INLINE]: { propertySchemas: structuredClone(PROPS) } } } },
    }],
  });
  const { saveSchemaLibrary } = await import('../../server/dist/config/loader.js');
  saveSchemaLibrary([{ name: 'lib-product', knowledgeType: 'entity', typeName: LIBRARY, schema: { propertySchemas: structuredClone(PROPS) }, createdAt: AT, updatedAt: AT }]);
});
after(async () => { await d?.close(); });

async function pair(type, survivorProps, absorbedProps) {
  const s = randomUUID(), a = randomUUID();
  await d.door.coll(SPACE, 'entities').insertMany([
    build.entity(SPACE, s, 3, { name: `S ${s}`, type, properties: survivorProps }),
    build.entity(SPACE, a, 3, { name: `A ${a}`, type, properties: absorbedProps }),
  ]);
  return { s, a };
}
const DOORS = {
  'REST merge': async ({ s, a }, resolutions) => {
    const r = await d.rest('POST', `/api/brain/spaces/${SPACE}/entities/${s}/merge/${a}`, { resolutions });
    return { merged: r.status === 200, plan: r.body?.plan ?? r.body, text: r.text };
  },
  graph_merge: async ({ s, a }, resolutions) => {
    const r = await d.mcp('graph_merge', { space: SPACE, survivorId: s, absorbedId: a, resolutions });
    // An unresolved plan is answered in prose: one line per conflict, `✗ <key> (<type>): ...`.
    const propertyConflicts = [...r.text.matchAll(/^\s+[✓✗] (\S+) \(/gm)].map(m => ({ key: m[1] }));
    return { merged: !r.isError && !/unresolved conflicts remain/.test(r.text), plan: { propertyConflicts }, text: r.text };
  },
};
const stored = (id) => d.door.coll(SPACE, 'entities').findOne({ _id: id });
const conflictKeys = (r) => (r.plan?.propertyConflicts ?? []).map(c => c.key);

describe('a type defined in the library is merged as the quantity it marks (F1)', { skip }, () => {
  for (const [name, merge] of Object.entries(DOORS)) {
    it(`${name}: absorbed takes 1 and no unit beside the survivor's g`, async () => {
      const ids = await pair(LIBRARY, { weight: 300, 'weight@unit': 'g' }, { weight: 1 });
      const r = await merge(ids, [{ key: 'weight', resolution: 'absorbed' }]);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      const rec = await stored(ids.s);
      assert.equal(rec.properties.weight, 1);
      assert.equal(Object.hasOwn(rec.properties, 'weight@unit'), false, `1 stored beside the unit g: ${JSON.stringify(rec.properties)}`);
    });
    it(`${name}: fn:avg of 300 g and 1 kg stores 0.65 in the usual unit`, async () => {
      const ids = await pair(LIBRARY, { weight: 300, 'weight@unit': 'g' }, { weight: 1 });
      const r = await merge(ids, [{ key: 'weight', resolution: 'fn:avg' }]);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      const rec = await stored(ids.s);
      assert.equal(rec.properties.weight, 0.65, JSON.stringify(rec.properties));
      assert.equal(Object.hasOwn(rec.properties, 'weight@unit'), false);
    });
  }
});

describe('one language is one conflict, by its canonical key (F3)', { skip }, () => {
  for (const [name, merge] of Object.entries(DOORS)) {
    it(`${name}: label@de against label@DE with equal values merges and keeps one key`, async () => {
      const ids = await pair(INLINE, { 'label@de': 'Stuhl' }, { 'label@DE': 'Stuhl' });
      const r = await merge(ids, []);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      assert.deepEqual((await stored(ids.s)).properties, { 'label@de': 'Stuhl' });
    });
    it(`${name}: label@de against label@DE with different values is one conflict, resolved by its canonical key`, async () => {
      const ids = await pair(INLINE, { 'label@de': 'Stuhl' }, { 'label@DE': 'Sessel' });
      const open = await merge(ids, []);
      assert.equal(open.merged, false, open.text.slice(0, 400));
      assert.deepEqual(conflictKeys(open), ['label@de'], open.text.slice(0, 400));
      const done = await merge(ids, [{ key: 'label@de', resolution: 'absorbed' }]);
      assert.equal(done.merged, true, done.text.slice(0, 400));
      assert.deepEqual((await stored(ids.s)).properties, { 'label@de': 'Sessel' });
    });
    it(`${name}: label@ar against label@ar--rtl is one language too: equal values merge into the survivor's key`, async () => {
      const ids = await pair(INLINE, { 'label@ar': 'kursi' }, { 'label@ar--rtl': 'kursi' });
      const r = await merge(ids, []);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      assert.deepEqual((await stored(ids.s)).properties, { 'label@ar': 'kursi' });
    });
    it(`${name}: a legacy label@DE on the survivor against label@de is stored in canonical case, once`, async () => {
      const ids = await pair(INLINE, { 'label@DE': 'Stuhl' }, { 'label@de': 'Stuhl' });
      const r = await merge(ids, []);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      assert.deepEqual((await stored(ids.s)).properties, { 'label@de': 'Stuhl' });
    });
  }
});

describe('fn: on a quantity a side holds no number for is refused in words, never quoting "undefined" (review)', { skip }, () => {
  for (const [name, merge] of Object.entries(DOORS)) {
    it(`${name}: a survivor weight that is text`, async () => {
      const ids = await pair(INLINE, { weight: 'heavy' }, { weight: 1 });
      const r = await merge(ids, [{ key: 'weight', resolution: 'fn:avg' }]);
      assert.equal(r.merged, false, r.text.slice(0, 300));
      assert.match(r.text, /Invalid resolution for property 'weight'/);
      assert.match(r.text, /not a number/);
      assert.doesNotMatch(r.text, /undefined/);
      assert.deepEqual((await stored(ids.s)).properties, { weight: 'heavy' });
    });
  }
});

describe('a unit with no value of its own never travels with the other side\'s number (F5)', { skip }, () => {
  for (const [name, merge] of Object.entries(DOORS)) {
    it(`${name}: a survivor's lone g and an absorbed 2 store 2 and no unit`, async () => {
      const ids = await pair(INLINE, { 'weight@unit': 'g' }, { weight: 2 });
      const r = await merge(ids, []);
      assert.equal(r.merged, true, r.text.slice(0, 400));
      assert.deepEqual((await stored(ids.s)).properties, { weight: 2 });
    });
  }
});
