/**
 * A change of a quantity's usual unit is converted by one step, `stampUnit {kind, type, property, unit}` (Q-1002): it writes the unit the
 * stored values were in onto every value stored without one, so `300` stored under `kg` stays 300 kg after the usual unit becomes `g`.
 *
 * ## What it prevents
 *
 * A unit-less value means the usual unit of the schema it was written under. Changing that unit with no step would silently read every
 * stored unit-less weight in the new unit: 300 kg read as 300 g. The step is derived, never left to the caller to remember
 * (`unitStampsOf`), held to the schema before and after the change (`conversionStepIssues`), and applied by the one converter every
 * member runs (`convertedRecord`), FIRST, so a split's condition and a rename see the stamped record.
 *
 * ## What is held
 *
 * - `unitStampsOf(before, after, steps)`: kg to g is one step on the BEFORE type and property in kg; kg to kg, a removed mark, a first
 *   mark and a mark changed in kind are none; a renamed type (Product kg to Item g) is a step on Product; a renamed property (weight kg
 *   to mass g, A1) is a step on weight; kg to m is still derived and the check refuses it (`usual_unit_not_comparable`).
 * - The check's four codes: `stamp_unit_not_before`, `property_not_quantity_after`, `usual_unit_not_comparable`, `duplicate_unit_stamp`.
 * - `convertedRecord`: `{weight: 300}` gets `weight@unit: kg`; a record with a unit, a string weight, a record of another type are left
 *   alone; the split's judge is handed the stamped record; a rename moves the unit companion and a language companion with the value
 *   (D7), and the stamp lands on the after-name (`mass@unit`); `unitOf` overrides the step's unit, and `null` stamps nothing (Q6).
 * - `sameStepSource`: two stamps of one property are one source (the run keeps the earlier, `earlier_unit_kept`).
 *
 * Seen red on b8f864e95: `unitStampsOf` is not exported and the step union refuses `stampUnit`.
 *
 * Run: node --test testing/standalone/a-unit-stamp-step-keeps-what-a-value-says.test.js (after `npm --prefix schema run build`)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as pkg from '../../schema/dist/internal.js';

const { convertedRecord, conversionStepIssues, ConversionStepZ, sameStepSource } = pkg;
const unitStampsOf = (...args) => {
  assert.equal(typeof pkg.unitStampsOf, 'function', 'schema/src/conversion-steps.ts exports no unitStampsOf: a changed usual unit has no step');
  return pkg.unitStampsOf(...args);
};

const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const LABEL = { type: 'string', carries: { kind: 'languages' } };
const metaOf = (types) => ({ typeSchemas: { entity: types } });
const product = (weight, extra = {}) => metaOf({ Product: { propertySchemas: { weight, label: LABEL, sku: { type: 'string' }, ...extra } } });
const STAMP = Object.freeze({ op: 'stampUnit', kind: 'entity', type: 'Product', property: 'weight', unit: 'kg' });
const NEVER = () => { throw new Error('no condition is judged here'); };
const entity = (type, properties) => ({ _id: 'e1', type, name: 'n', properties });

describe('unitStampsOf: the step a changed usual unit owes', () => {
  it('kg to g is one stampUnit on the before type and property, in kg', () => {
    assert.deepEqual(unitStampsOf(product(qty('kg')), product(qty('g'))), [STAMP]);
  });
  it('the same unit, a removed mark, a first mark and a mark changed in kind owe none', () => {
    assert.deepEqual(unitStampsOf(product(qty('kg')), product(qty('kg'))), []);
    assert.deepEqual(unitStampsOf(product(qty('kg')), product({ type: 'number' })), []);
    assert.deepEqual(unitStampsOf(product({ type: 'number' }), product(qty('g'))), []);
    assert.deepEqual(unitStampsOf(product(qty('kg')), product(LABEL)), []);
    assert.deepEqual(unitStampsOf(product(qty('kg')), metaOf({})), []);
  });
  it('a renamed type in another unit owes a step on the type the records come from', () => {
    const after = metaOf({ Item: { propertySchemas: { weight: qty('g') } } });
    assert.deepEqual(unitStampsOf(product(qty('kg')), after, [{ op: 'renameType', kind: 'entity', from: 'Product', to: 'Item' }]), [STAMP]);
  });
  it('a renamed property in another unit owes a step on its before-name (A1): a rename plus a unit change is no removal plus a first mark', () => {
    const after = metaOf({ Product: { propertySchemas: { mass: qty('g'), label: LABEL, sku: { type: 'string' } } } });
    const rename = { op: 'renameProperty', kind: 'entity', type: 'Product', from: 'weight', to: 'mass' };
    assert.deepEqual(unitStampsOf(product(qty('kg')), after, [rename]), [STAMP]);
  });
  it('kg to m is derived, and the check refuses it as usual_unit_not_comparable', () => {
    const before = product(qty('kg'));
    const after = product(qty('m'));
    const steps = unitStampsOf(before, after);
    assert.deepEqual(steps, [STAMP]);
    assert.deepEqual(conversionStepIssues(steps, before, after).map(i => i.code), ['usual_unit_not_comparable']);
  });
});

describe('conversionStepIssues holds a stampUnit to the schema before and after', () => {
  const before = product(qty('kg'));
  const after = product(qty('g'));
  const codes = (steps, b = before, a = after) => conversionStepIssues(steps, b, a).map(i => i.code);
  it('the step parses and holds', () => {
    assert.equal(ConversionStepZ.safeParse(STAMP).success, true, 'the step union refuses stampUnit');
    assert.deepEqual(codes([STAMP]), []);
  });
  it('a unit the before type does not mark is stamp_unit_not_before', () => {
    assert.deepEqual(codes([{ ...STAMP, unit: 'g' }]), ['stamp_unit_not_before']);
    assert.deepEqual(codes([{ ...STAMP, property: 'sku' }]), ['stamp_unit_not_before']);
  });
  it('a property that is no quantity after the change is property_not_quantity_after', () => {
    assert.deepEqual(codes([STAMP], before, product({ type: 'number' })), ['property_not_quantity_after']);
  });
  it('two stamps of one property are duplicate_unit_stamp', () => {
    assert.deepEqual(codes([STAMP, { ...STAMP }]), ['duplicate_unit_stamp']);
  });
});

describe('convertedRecord applies a stampUnit first', () => {
  it('a unit-less number gets the unit it was stored in', () => {
    assert.deepEqual(convertedRecord([STAMP], 'entity', entity('Product', { weight: 300 }), NEVER), { set: { 'weight@unit': 'kg' }, unset: [] });
  });
  it('a value with its unit, a string, an absent value and another type are left alone', () => {
    const nothing = { set: {}, unset: [] };
    assert.deepEqual(convertedRecord([STAMP], 'entity', entity('Product', { weight: 3, 'weight@unit': 't' }), NEVER), nothing);
    assert.deepEqual(convertedRecord([STAMP], 'entity', entity('Product', { weight: '300' }), NEVER), nothing);
    assert.deepEqual(convertedRecord([STAMP], 'entity', entity('Product', { sku: 'a' }), NEVER), nothing);
    assert.deepEqual(convertedRecord([STAMP], 'entity', entity('Other', { weight: 300 }), NEVER), nothing);
  });
  it('a split is judged on the stamped record', () => {
    const seen = [];
    const judge = (kind, from, text, record) => { seen.push(record.properties); return true; };
    const split = { op: 'splitType', kind: 'entity', from: 'Product', cases: [{ when: 'self.properties.weight > 1000', to: 'Heavy' }], otherwise: 'Light' };
    const change = convertedRecord([split, STAMP], 'entity', entity('Product', { weight: 2 }), judge);
    assert.deepEqual(seen, [{ weight: 2, 'weight@unit': 'kg' }], 'the judge read the record before its stamp');
    assert.deepEqual(change, { type: 'Heavy', set: { 'weight@unit': 'kg' }, unset: [] });
  });
  it('a rename moves the unit and the language companions with the value, and the stamp lands on the after-name (D7, A1)', () => {
    const rename = { op: 'renameProperty', kind: 'entity', type: 'Product', from: 'weight', to: 'mass' };
    assert.deepEqual(convertedRecord([rename, STAMP], 'entity', entity('Product', { weight: 300 }), NEVER),
      { set: { mass: 300, 'mass@unit': 'kg' }, unset: ['weight'] });
    const companionsBefore = { 'entity:Product': { weight: 'quantity', label: 'languages' } };
    assert.deepEqual(convertedRecord([rename], 'entity', entity('Product', { weight: 3, 'weight@unit': 't' }), NEVER, { companionsBefore }),
      { set: { mass: 3, 'mass@unit': 't' }, unset: ['weight', 'weight@unit'] });
    const relabel = { op: 'renameProperty', kind: 'entity', type: 'Product', from: 'label', to: 'name' };
    assert.deepEqual(convertedRecord([relabel], 'entity', entity('Product', { label: 'chair', 'label@de': 'Stuhl' }), NEVER, { companionsBefore }),
      { set: { name: 'chair', 'name@de': 'Stuhl' }, unset: ['label', 'label@de'] });
  });
  it('two renames each move the languages of their own property, and no key that only looks like one', () => {
    const renames = [['label', 'name'], ['note', 'remark']].map(([from, to]) => ({ op: 'renameProperty', kind: 'entity', type: 'Product', from, to }));
    const properties = { label: 'chair', 'note@fr': 'vieux', 'label@DE': 'Stuhl', 'label@english': 'x', 'label@de@fr': 'y', note: 'old', 'sku@de': 'z' };
    assert.deepEqual(convertedRecord(renames, 'entity', entity('Product', properties), NEVER, { companionsBefore: { 'entity:Product': { label: 'languages', note: 'languages' } } }),
      { set: { name: 'chair', 'name@DE': 'Stuhl', remark: 'old', 'remark@fr': 'vieux' }, unset: ['label', 'label@DE', 'note', 'note@fr'] });
  });
  it('lists the keys of a record as often for many renames as for one', () => {
    /** How often the record's keys are listed when `count` renames each move a property and its German text. What is done with the list is not seen. */
    const listsWith = (count) => {
      const names = Array.from({ length: count }, (_, i) => `a${i}`);
      let lists = 0;
      const properties = new Proxy(Object.fromEntries(names.flatMap(n => [[n, 'v'], [`${n}@de`, 'w']])), { ownKeys: held => { lists += 1; return Reflect.ownKeys(held); } });
      const change = convertedRecord(names.map(n => ({ op: 'renameProperty', kind: 'entity', type: 'Product', from: n, to: `${n}x` })), 'entity',
        entity('Product', properties), NEVER, { companionsBefore: { 'entity:Product': Object.fromEntries(names.map(n => [n, 'languages'])) } });
      assert.equal(change.unset.length, 2 * count, 'a rename left a companion behind');
      assert.ok(lists > 0, 'the keys were not listed through the record, so this case proves nothing');
      return lists;
    };
    assert.equal(listsWith(20), listsWith(1));
  });
  it('a target companion already set is both_set', () => {
    const rename = { op: 'renameProperty', kind: 'entity', type: 'Product', from: 'weight', to: 'mass' };
    const companionsBefore = { 'entity:Product': { weight: 'quantity' } };
    assert.deepEqual(convertedRecord([rename], 'entity', entity('Product', { weight: 3, 'weight@unit': 't', 'mass@unit': 'g' }), NEVER, { companionsBefore }),
      { notConvertible: 'both_set' });
  });
  it('unitOf overrides the step unit, and null stamps nothing (the value is in the new unit already)', () => {
    assert.deepEqual(convertedRecord([STAMP], 'entity', entity('Product', { weight: 300 }), NEVER, { unitOf: () => 't' }),
      { set: { 'weight@unit': 't' }, unset: [] });
    assert.deepEqual(convertedRecord([STAMP], 'entity', entity('Product', { weight: 300 }), NEVER, { unitOf: () => null }), { set: {}, unset: [] });
    assert.deepEqual(convertedRecord([STAMP], 'entity', entity('Product', { weight: 300 }), NEVER, { unitOf: () => undefined }),
      { set: { 'weight@unit': 'kg' }, unset: [] });
  });
});

describe('two stamps of one property are one source', () => {
  it('sameStepSource answers true for one property and false for another', () => {
    assert.equal(sameStepSource(STAMP, { ...STAMP, unit: 't' }), true);
    assert.equal(sameStepSource(STAMP, { ...STAMP, property: 'height' }), false);
    assert.equal(sameStepSource(STAMP, { op: 'mapEnum', kind: 'entity', type: 'Product', property: 'weight', values: { a: 'b' } }), false);
  });
});
