/**
 * What each quantity of a typed record is worth in its type's usual unit, here (`convertedOf`, Q-992), and the op a write spreads
 * (`convertedOp`, `foldConvertedOp`).
 *
 * ## The rule
 *
 * A property marked `carries: { kind: 'quantity', unit }` holds a number; its companion `<property>@unit` names the UCUM unit it is in,
 * and no companion means it is in the usual unit already. The converted value is the number in the usual unit. A unit that does not
 * convert, or a value that is not a finite number, gives no entry; a record with no entry gives no field. An edge's type is its label.
 * The op takes only the pair `readMetaForWrite` answered, so the value is computed from the meta the schema check judged with, and one
 * write never both sets and unsets the field (MongoDB refuses that).
 *
 * Seen red on 2ae64541e: `server/dist/brain/converted-values.js` does not exist.
 *
 * Run: node --test testing/standalone/converted-of-reads-each-quantity-in-its-usual-unit.test.js (after `npm run build` in schema/ and server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

const quantity = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const META = Object.freeze({
  typeSchemas: {
    entity: {
      Box: { propertySchemas: { weight: quantity('kg'), label: { type: 'string' } } },
      Plain: { propertySchemas: { weight: { type: 'number' } } },
    },
    edge: { lifts: { propertySchemas: { load: quantity('kg') } } },
    chrono: { Reading: { propertySchemas: { temp: quantity('K') } } },
  },
});
const PAIR = Object.freeze({ meta: META, stamp: Object.freeze({ fp: 'a'.repeat(64), text: '{}' }) });

let mod;
before(async () => { mod = await loadDistModule('../../server/dist/brain/converted-values.js', import.meta.url); });
const api = () => needModule(mod, ['convertedOf', 'convertedOp', 'foldConvertedOp'], 'the converted value');

const box = (properties) => ({ type: 'Box', properties });

describe('convertedOf: each quantity in its usual unit', () => {
  it('a value with no unit is already in the usual unit', () => {
    assert.deepEqual(api().convertedOf(META, 'entity', box({ weight: 300 }), api().ERA_OF_PAIR), { weight: 300 });
  });

  it('a value in another unit of the same kind is converted', () => {
    assert.deepEqual(api().convertedOf(META, 'entity', box({ weight: 300, 'weight@unit': 'g' }), api().ERA_OF_PAIR), { weight: 0.3 });
  });

  it('an affine unit converts too (Celsius to kelvin)', () => {
    const out = api().convertedOf(META, 'chrono', { type: 'Reading', properties: { temp: 20, 'temp@unit': 'Cel' } }, api().ERA_OF_PAIR);
    assert.ok(Math.abs(out.temp - 293.15) < 1e-9, `20 Cel came back as ${out.temp} K`);
  });

  it('a unit that does not convert gives no entry, and no field when nothing else converts', () => {
    assert.equal(api().convertedOf(META, 'entity', box({ weight: 300, 'weight@unit': 'm' }), api().ERA_OF_PAIR), undefined);
    assert.equal(api().convertedOf(META, 'entity', box({ weight: 300, 'weight@unit': 'not-a-unit' }), api().ERA_OF_PAIR), undefined);
  });

  it('a value that is not a finite number gives no entry', () => {
    assert.equal(api().convertedOf(META, 'entity', box({ weight: '300' }), api().ERA_OF_PAIR), undefined);
    assert.equal(api().convertedOf(META, 'entity', box({ weight: true, 'weight@unit': 'g' }), api().ERA_OF_PAIR), undefined);
  });

  it('an unmarked type, an undeclared type and no meta give no field', () => {
    assert.equal(api().convertedOf(META, 'entity', { type: 'Plain', properties: { weight: 300 } }, api().ERA_OF_PAIR), undefined);
    assert.equal(api().convertedOf(META, 'entity', { type: 'Nobody', properties: { weight: 300 } }, api().ERA_OF_PAIR), undefined);
    assert.equal(api().convertedOf(undefined, 'entity', box({ weight: 300 }), api().ERA_OF_PAIR), undefined);
  });

  it('an edge is typed by its label', () => {
    assert.deepEqual(api().convertedOf(META, 'edge', { label: 'lifts', type: 'Box', properties: { load: 2, 'load@unit': 't' } }, api().ERA_OF_PAIR), { load: 2000 });
    assert.equal(api().convertedOf(META, 'edge', { label: 'carries', properties: { load: 2 } }, api().ERA_OF_PAIR), undefined);
  });

  it('an unmarked property beside a marked one is not read', () => {
    assert.deepEqual(api().convertedOf(META, 'entity', box({ weight: 1, 'weight@unit': 'kg', label: 7 }), api().ERA_OF_PAIR), { weight: 1 });
  });
});

describe('convertedOp and foldConvertedOp: the op a write spreads', () => {
  it('sets the map when a quantity converts, unsets the field when none does', () => {
    const { convertedOp } = api();
    assert.deepEqual(convertedOp(PAIR, 'entity', box({ weight: 300, 'weight@unit': 'g' }), api().ERA_OF_PAIR), { $set: { _converted: { weight: 0.3 } } });
    assert.deepEqual(convertedOp(PAIR, 'entity', box({ weight: 'heavy' }), api().ERA_OF_PAIR), { $unset: { _converted: '' } });
  });

  it('throws on a pair that carries no stamp: a meta read again is not the meta the check judged with', () => {
    assert.throws(() => api().convertedOp({ meta: META }, 'entity', box({ weight: 1 }), api().ERA_OF_PAIR), /stamp/);
  });

  it('one write never sets and unsets the field', () => {
    const { convertedOp, foldConvertedOp } = api();
    const $set = { _converted: { weight: 9 } }, $unset = {};
    foldConvertedOp(convertedOp(PAIR, 'entity', box({ weight: 'x' }), api().ERA_OF_PAIR), $set, $unset);
    assert.deepEqual([$set, $unset], [{}, { _converted: '' }]);
    foldConvertedOp(convertedOp(PAIR, 'entity', box({ weight: 2 }), api().ERA_OF_PAIR), $set, $unset);
    assert.deepEqual([$set, $unset], [{ _converted: { weight: 2 } }, {}]);
  });
});
