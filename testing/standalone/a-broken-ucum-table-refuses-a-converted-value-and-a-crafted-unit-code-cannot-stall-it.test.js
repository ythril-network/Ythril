/**
 * The converted value (`convertedOf`, Q-992) never reads a broken UCUM table as "this record has no value", and no unit code a
 * caller sends can make the converter work for seconds (Q-990).
 *
 * ## What it prevents
 *
 * **A table that did not load, read as no value.** `convertedOf` caught every error of the converter, so a UCUM table that was missing,
 * swapped or cut short (`UcumTableRefused`, "No UCUM table is loaded") gave every record "no converted value": the write stored none, and
 * the sweep UNSET the right values of the whole space and then set the marker, so nothing healed it. Only a refusal of the CODE
 * (`UcumRefused`: a unit that does not convert) is "no entry"; the table failing is the instance's fault and throws.
 *
 * **A code that stalls a write.** The converter bounded a code's length, exponent, depth and components but not the size of its
 * magnitude: `[pi]24` nine times is 62 characters and took 0.8 s to parse and 1 s to convert, 200 distinct variants 17 s past the memo,
 * on the thread of every write, arrival and sweep. A magnitude beyond `MAGNITUDE_BITS_MAX` bits is refused before the arithmetic runs.
 * A unit worth nothing (`0.g`, `g/0.g`) is refused as no unit: it used to throw a RangeError out of the converter, which the swallowing
 * catch hid.
 *
 * Seen red on 322e081b4: `convertedOf` answered undefined with the table refusing to load, and the 62-character code took 800 ms to read.
 *
 * Run: node --test testing/standalone/a-broken-ucum-table-refuses-a-converted-value-and-a-crafted-unit-code-cannot-stall-it.test.js
 * (after `npm run build` in schema/ and server/)
 */
import { describe, it, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { loadDistModule, needModule } from './_load-dist-module.mjs';
import { withinBound } from '../_shared/within-bound.mjs';
import * as schema from '../../schema/dist/index.js';
import { setDefaultUcumTableLoader, UcumTableRefused } from '../../schema/dist/ucum.js';

const quantity = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const META = Object.freeze({ typeSchemas: { entity: { Box: { propertySchemas: { weight: quantity('kg'), odd: quantity('0.g') } } } } });
const PAIR = Object.freeze({ meta: META, stamp: Object.freeze({ fp: 'a'.repeat(64), text: '{}' }) });
const box = (properties) => ({ type: 'Box', properties });

let mod;
before(async () => { mod = await loadDistModule('../../server/dist/brain/converted-values.js', import.meta.url); });
afterEach(() => { setDefaultUcumTableLoader(schema.defaultUcumTable); });
const api = () => needModule(mod, ['convertedOf', 'convertedOp'], 'the converted value');

const WORST = Array(9).fill('[pi]24').join('.');
const brokenTable = (message) => () => { throw new UcumTableRefused(message); };

describe('a table that cannot be read refuses, it is never "no value"', () => {
  it('convertedOf throws the table\'s refusal for a quantity with a unit', () => {
    setDefaultUcumTableLoader(brokenTable('The UCUM table is gone.'));
    assert.throws(() => api().convertedOf(META, 'entity', box({ weight: 300, 'weight@unit': 'g' }), api().ERA_OF_PAIR), UcumTableRefused);
  });

  it('convertedOp throws too, so a write is refused and stores no wrong value', () => {
    setDefaultUcumTableLoader(brokenTable('The UCUM table is gone.'));
    assert.throws(() => api().convertedOp(PAIR, 'entity', box({ weight: 300, 'weight@unit': 'g' }), api().ERA_OF_PAIR), UcumTableRefused);
  });

  it('no table loader at all is a throw as well', () => {
    setDefaultUcumTableLoader(() => undefined);
    assert.throws(() => api().convertedOf(META, 'entity', box({ weight: 300, 'weight@unit': 'g' }), api().ERA_OF_PAIR), /No UCUM table is loaded/);
  });

  it('a code that does not convert stays "no entry" (the control: only the code is refused)', () => {
    assert.equal(api().convertedOf(META, 'entity', box({ weight: 300, 'weight@unit': 'm' }), api().ERA_OF_PAIR), undefined);
    assert.equal(api().convertedOf(META, 'entity', box({ weight: 300, 'weight@unit': 'not-a-unit' }), api().ERA_OF_PAIR), undefined);
    assert.deepEqual(api().convertedOf(META, 'entity', box({ weight: 300, 'weight@unit': 'g' }), api().ERA_OF_PAIR), { weight: 0.3 });
  });
});

describe('a crafted unit code cannot stall the converter', () => {
  it('the 62-character product of nine [pi]24 is refused in under 10 ms, by its size', () => {
    schema.readUcum('kg');   // the table's one-time work is not this code's
    // The bound is held by `withinBound`: a run that misses it (a loaded machine: 13.3 ms once in a preflight) is run once more and the retry
    // is printed; a second miss fails.
    let read;
    withinBound(() => { read = schema.readUcum(WORST); }, 10, { label: 'the refusal of nine [pi]24' });
    assert.equal(read.refused, true, 'the code was read');
    assert.equal(read.reason, 'magnitude', `refused as ${read.reason}`);
  });

  it('converting from or to a code of that size is a refusal, fast (a variant the memo has not seen)', () => {
    schema.readUcum('kg');
    const variant = Array(9).fill('[pi]23').join('.');
    withinBound(() => {
      assert.throws(() => schema.ucumConvert(1, variant, 'g'), schema.UcumRefused);
      assert.throws(() => schema.ucumConvert(1, 'g', variant), schema.UcumRefused);
    }, 10, { label: 'a refused conversion of nine [pi]23' });
  });

  it('200 distinct heavy variants, past the memo, take well under a second together', () => {
    schema.readUcum('kg');
    const t = performance.now();
    for (let i = 0; i < 200; i++) schema.readUcum(Array(9).fill('[pi]' + (24 - (i % 20))).join('.') + (i >= 20 ? '/m' + (i % 9 + 1) : ''));
    const ms = performance.now() - t;
    assert.ok(ms < 1000, `200 heavy codes took ${ms.toFixed(0)} ms`);
  });

  it('a product of large factors is sized before it is multiplied, and each real unit still reads', () => {
    const wide = Array(5).fill('10*308').join('.');
    assert.equal(schema.readUcum(wide).reason, 'magnitude');
    for (const ok of ['10*308', 'kg', 'mm3', '[ft_i]2', '10*-308', 'mol/L', '[degF]', 'Cel']) assert.equal(schema.readUcum(ok).refused, undefined, `${ok} no longer reads`);
  });

  it('a unit worth nothing is no unit, and a conversion into it is a refusal, not a RangeError', () => {
    for (const code of ['0.g', 'g/0.g', '0']) assert.equal(schema.readUcum(code).refused, true, `${code} was read as a unit`);
    assert.throws(() => schema.ucumConvert(1, 'g', '0.g'), schema.UcumRefused);
    assert.equal(api().convertedOf(META, 'entity', box({ odd: 3, 'odd@unit': 'g' }), api().ERA_OF_PAIR), undefined, 'a mark whose usual unit is worth nothing gave a value');
  });
});
