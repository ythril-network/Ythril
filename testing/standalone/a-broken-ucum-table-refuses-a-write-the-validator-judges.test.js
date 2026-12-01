/**
 * The validator never reads a UCUM table that cannot load as "this record is sound" or "this unit is unknown" (Q-993, bundle-389 sweep:
 * no test pinned `companionRows` under a table that cannot load).
 *
 * ## What it prevents
 *
 * `companionRows` judges every unit companion of a marked quantity with the converter. A table that was missing, swapped or cut short
 * (`UcumTableRefused`) is the instance's fault, not a verdict on the record: caught as "no value" it would store a record unjudged (a
 * wrong unit passed in `off`, where nothing else refuses), caught as `unit_unknown` it would blame the caller for the instance's fault.
 * Only the CODE's refusal is a row; the table failing throws, and the write is refused as any fault is. The same holds when a bound
 * (`minimum`) needs the value in the usual unit. A record with no unit companion needs no table, and reads without it.
 *
 * Run: node --test testing/standalone/a-broken-ucum-table-refuses-a-write-the-validator-judges.test.js   (after `npm run build` in schema/ and server/)
 */
import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as schema from '../../schema/dist/index.js';
import { setDefaultUcumTableLoader, UcumTableRefused } from '../../schema/dist/ucum.js';
import { evaluation, recordViewOf } from './_cel-rules.mjs';

const quantity = (extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit: 'kg' }, ...extra });
const metaWith = (mode, weight) => ({ validationMode: mode, typeSchemas: { entity: { Box: { propertySchemas: { weight, note: { type: 'string' } } } } } });
const box = async (properties) => recordViewOf('entity', { name: 'b', type: 'Box', properties });
const broken = () => { throw new UcumTableRefused('The UCUM table is gone.'); };

afterEach(() => { setDefaultUcumTableLoader(schema.defaultUcumTable); });

describe('a table that cannot be read refuses the write, in every mode', () => {
  for (const mode of ['strict', 'warn', 'off']) {
    it(`${mode}: a unit companion is judged by the table, so the validator throws its refusal`, async () => {
      const { validation } = await evaluation();
      const view = await box({ weight: 300, 'weight@unit': 'g' });
      setDefaultUcumTableLoader(broken);
      assert.throws(() => validation.validateEntity(metaWith(mode, quantity()), view), UcumTableRefused);
    });
    it(`${mode}: a bound that compares the usual-unit value throws too`, async () => {
      const { validation } = await evaluation();
      const view = await box({ weight: 300, 'weight@unit': 'g' });
      setDefaultUcumTableLoader(broken);
      assert.throws(() => validation.validateEntity(metaWith(mode, quantity({ minimum: 0.1 })), view), UcumTableRefused);
    });
  }

  it('control: with the table loaded, the same records are sound, and a record naming no unit needs no table', async () => {
    const { validation } = await evaluation();
    assert.deepEqual(validation.validateEntity(metaWith('strict', quantity({ minimum: 0.1 })), await box({ weight: 300, 'weight@unit': 'g' })), []);
    setDefaultUcumTableLoader(broken);
    assert.deepEqual(validation.validateEntity(metaWith('strict', quantity()), await box({ weight: 3, note: 'n' })), []);
  });
});
