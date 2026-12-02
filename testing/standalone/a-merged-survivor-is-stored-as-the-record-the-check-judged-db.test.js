/**
 * A merge stores the survivor as the record its schema check judged: the value each resolution built, in the unit it is in (Q-1002, bundle-392
 * review of E1, F1; design-rev Q3, Q5; amendment A4).
 *
 * ## What it prevents
 *
 * `relinkAndAbsorb` asked `owedUnitSet` once more over the merged properties, with no property named. A survivor still on its kg-era stamp then had
 * `weight@unit: kg` written beside a value the resolution had already built in the usual unit now (g): `fn:sum` of 2 kg and 3 kg was judged as
 * 5000 g and stored as 5000 kg, `absorbed` turned an absorbed 500 g into 500 kg, `custom` a custom 7 g into 7 kg. The merged properties are built from
 * both sides as they MEAN (`meantSidesOf`), so a quantity the resolutions leave alone already carries its era unit and one they set is in the usual
 * unit now: the second ask only ever wrote a unit onto a value that was in another one.
 *
 * ## What is held (survivor on its kg-era stamp after kg became g; absorbed in kg-era or written in g)
 *
 * - `fn:sum` of a kg-era 2 and a kg-era 3 stores 5000, unit-less (5 kg, in g), and its converted value is 5000.
 * - `absorbed` of a g-written 500 stores 500 unit-less; `custom` 7 stores 7 unit-less.
 * - A merge that resolves no quantity keeps the survivor's kg-era 2 as 2 kg (its unit is written beside it): 2000 g.
 *
 * Seen red on 5b01b4517, first red line: the `fn:sum` survivor holds `weight@unit: kg` beside 5000.
 *
 * Run: node --test testing/standalone/a-merged-survivor-is-stored-as-the-record-the-check-judged-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const S = 'mergedunit';
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const metaIn = (unit) => ({ validationMode: 'strict', typeSchemas: { entity: { Product: { propertySchemas: { weight: qty(unit), nick: { type: 'string' } } } } } });

describe('a merge stores the survivor as the record its check judged (real MongoDB)', { skip }, () => {
  let door, entities, merge;
  const ids = {};
  const waitForSnapshot = () => waitForValue(() => door.mongo.col(door.spaceCollection(S, 'schemaSnapshots')).findOne({ _id: door.fp(S) }), 10_000, 50, undefined,
    { what: 'the snapshot row of the current variation' });
  before(async () => {
    door = await openConvertDoor({ name: 'b392merged', spaces: [S], metaOf: () => metaIn('kg') });
    await waitForSnapshot();
    entities = await import('../../server/dist/brain/entities.js');
    merge = await import('../../server/dist/brain/merge.js');
    const written = async (label, properties) => (await entities.upsertEntity(S, label, 'Product', [], properties)).entity._id;
    for (const k of ['sum', 'absorbed', 'custom', 'plain']) ids[`s-${k}`] = await written(`Survivor ${k}`, { weight: 2 });
    ids['a-sum'] = await written('Absorbed sum kg', { weight: 3 });
    ids['a-plain'] = await written('Absorbed plain', { nick: 'brought' });
    door.setMeta(S, metaIn('g'));
    await waitForSnapshot();
    ids['a-absorbed'] = await written('Absorbed g', { weight: 500 });
    ids['a-custom'] = await written('Custom g', { weight: 800 });
  });
  after(async () => { await door?.close(); });

  const row = (id) => door.coll(S, 'entities').findOne({ _id: id });
  const mergeBy = async (key, resolution, customValue) => {
    const resolutions = resolution ? [{ key: 'weight', resolution, ...(customValue !== undefined ? { customValue } : {}) }] : [];
    const outcome = await merge.mergeEntities(S, ids[`s-${key}`], ids[`a-${key}`], resolutions);
    assert.equal(outcome.kind, 'merged', JSON.stringify(outcome));
    return row(ids[`s-${key}`]);
  };

  it('fn:sum of a kg-era 2 and a kg-era 3 stores 5000, in the usual unit now (g), judged and stored alike', async () => {
    const survivor = await mergeBy('sum', 'fn:sum');
    assert.deepEqual(survivor.properties, { weight: 5000 }, `the survivor holds a unit beside the summed value: ${JSON.stringify(survivor.properties)}`);
    assert.deepEqual(survivor._converted, { weight: 5000 });
  });

  it('absorbed: an absorbed 500 written in g stays 500 g', async () => {
    const survivor = await mergeBy('absorbed', 'absorbed');
    assert.deepEqual(survivor.properties, { weight: 500 }, `the survivor holds a unit beside the absorbed value: ${JSON.stringify(survivor.properties)}`);
    assert.deepEqual(survivor._converted, { weight: 500 });
  });

  it('custom: a custom 7 is 7 g', async () => {
    const survivor = await mergeBy('custom', 'custom', 7);
    assert.deepEqual(survivor.properties, { weight: 7 }, `the survivor holds a unit beside the custom value: ${JSON.stringify(survivor.properties)}`);
    assert.deepEqual(survivor._converted, { weight: 7 });
  });

  it('a merge that resolves no quantity keeps the survivor as 2 kg (2000 g)', async () => {
    const survivor = await mergeBy('plain', undefined);
    assert.deepEqual(survivor.properties, { weight: 2, 'weight@unit': 'kg', nick: 'brought' });
    assert.deepEqual(survivor._converted, { weight: 2000 });
  });
});
