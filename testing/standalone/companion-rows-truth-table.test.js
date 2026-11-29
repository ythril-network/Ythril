/**
 * A companion key of a marked property is judged by the validator, and refused by the one verdict in every mode (Q-993, plan D-92).
 *
 * ## The rule
 *
 * A property marked `carries: { kind: 'languages' }` takes companions `label@<tag>`; one marked `carries: { kind: 'quantity', unit }`
 * takes `weight@unit`. Until Q-993 the validator read them as undeclared keys: a strict space refused `label@de` (so the feature could not
 * be used there) and an `off` space stored `label@english` (so the drawer and the server disagreed). Now:
 *
 * - a valid companion is never a row, in any mode (`label@de`, `weight@unit: 'g'`);
 * - a bad tag (`language_tag_invalid`), a companion of the wrong kind (`companion_kind_mismatch`), two spellings of one language
 *   (`language_repeated`), an unknown unit (`unit_unknown`) and a unit that does not compare with the usual one (`unit_not_convertible`)
 *   are rows, worded by the schema package's own sentence, and `applyValidation` blocks on any of them whatever the mode;
 * - an unmarked `note@de` stays an undeclared key (warn and strict judge it, `off` does not), and a declared `a@b` is the property `a@b`;
 * - `minimum` of a quantity compares its value in the usual unit; `required` stays on the plain key.
 *
 * The verdict table holds strict byte-identical to before: a value row blocks there and only there.
 *
 * P-6 holds for these rows too: a stored `label@english` does not freeze a record, an edit of that key is refused.
 *
 * Run: node --test testing/standalone/companion-rows-truth-table.test.js   (needs `npm run build` in schema/ and server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as schema from '../../schema/dist/index.js';

const { violationsOfRecord, applyValidation } = await import('../../server/dist/spaces/schema-validation.js');
const { classifyUpdateViolations, deltaBetween } = await import('../../server/dist/brain/write-validation.js');
const { recordViewOf } = await import('../../server/dist/brain/record-view.js');

const MODES = ['strict', 'warn', 'off', undefined];

/** One entity type marking `label` (languages) and `weight` (quantity in kg), an ordinary `note`, and a declared `a@b`. */
const product = (extra = {}) => ({
  propertySchemas: {
    label: { type: 'string', carries: { kind: 'languages' } },
    weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
    note: { type: 'string' },
    'a@b': { type: 'string' },
    ...extra,
  },
});
const metaOf = (mode, type = product(), more = {}) => ({ ...(mode ? { validationMode: mode } : {}), typeSchemas: { entity: { product: type } }, ...more });
const rowsOf = (meta, properties) => violationsOfRecord(meta, 'entity', { name: 'n', type: 'product', properties });
const brief = (rows) => rows.map(r => `${r.code}@${r.field}`).sort();

describe('the validator: one row per companion that breaks the rule, worded by the package', () => {
  for (const mode of MODES) {
    it(`${mode ?? 'absent'}: valid companions are no row`, () => {
      assert.deepEqual(rowsOf(metaOf(mode), { label: 'Chair', 'label@de': 'Stuhl', 'label@ar--rtl': 'كرسي', weight: 300, 'weight@unit': 'g', 'a@b': 'x' }), []);
    });

    it(`${mode ?? 'absent'}: a bad tag is language_tag_invalid in the tag reader's sentence`, () => {
      const rows = rowsOf(metaOf(mode), { 'label@english': 'Chair' });
      assert.deepEqual(brief(rows), ['language_tag_invalid@properties.label@english']);
      assert.equal(rows[0].reason, schema.readLanguageTag('english').sentence);
      assert.deepEqual(rows[0].params, { key: 'label@english', tag: 'english' });
    });

    it(`${mode ?? 'absent'}: a companion of the wrong kind is companion_kind_mismatch`, () => {
      const type = { propertySchemas: product().propertySchemas };
      for (const key of ['label@unit', 'weight@g']) {
        const rows = rowsOf(metaOf(mode), { [key]: key === 'label@unit' ? 'kg' : 1 });
        assert.deepEqual(brief(rows), [`companion_kind_mismatch@properties.${key}`], key);
        const refused = schema.companionOf(key, type);
        assert.equal(rows[0].reason, refused.sentence, key);
      }
    });

    it(`${mode ?? 'absent'}: a unit that is no text, or no UCUM code, is unit_unknown with suggestions`, () => {
      const notText = rowsOf(metaOf(mode), { weight: 1, 'weight@unit': 5 });
      assert.deepEqual(brief(notText), ['unit_unknown@properties.weight@unit']);
      const kilo = rowsOf(metaOf(mode), { weight: 1, 'weight@unit': 'kilo' });
      assert.deepEqual(brief(kilo), ['unit_unknown@properties.weight@unit']);
      assert.ok(kilo[0].params.suggestions.includes('kg'), JSON.stringify(kilo[0].params));
      assert.equal(kilo[0].reason, schema.ucumRefusalSentence({ code: 'unit_unknown', reason: 'unknown', from: 'kilo', suggestions: schema.suggestUcum('kilo') }));
    });

    it(`${mode ?? 'absent'}: a unit of another kind is unit_not_convertible in the converter's sentence`, () => {
      const rows = rowsOf(metaOf(mode), { weight: 1, 'weight@unit': 'm' });
      assert.deepEqual(brief(rows), ['unit_not_convertible@properties.weight@unit']);
      assert.equal(rows[0].reason, schema.ucumComparable('m', 'kg').sentence);
    });

    it(`${mode ?? 'absent'}: two spellings of one language are language_repeated at the key not kept`, () => {
      const rows = rowsOf(metaOf(mode), { 'label@de': 'Stuhl', 'label@DE': 'Stuhl' });
      assert.deepEqual(brief(rows), ['language_repeated@properties.label@de']);
      const issue = schema.companionsOf({ 'label@de': 'Stuhl', 'label@DE': 'Stuhl' }, product()).issues[0];
      assert.equal(rows[0].reason, issue.sentence);
    });

    it(`${mode ?? 'absent'}: an unmarked note@de is an undeclared key only where keys are judged`, () => {
      const rows = rowsOf(metaOf(mode), { 'note@de': 'x' });
      const judged = mode === 'warn' || mode === 'strict';
      assert.deepEqual(brief(rows), judged ? ['additional_properties@properties.note@de'] : []);
    });
  }

  it('a companion value is judged by the plain property\'s type, not by its enum or pattern', () => {
    const type = product({ label: { type: 'string', carries: { kind: 'languages' }, enum: ['Chair'], pattern: '^C' } });
    assert.deepEqual(rowsOf(metaOf('strict', type), { label: 'Chair', 'label@de': 'Stuhl' }), []);
    assert.deepEqual(brief(rowsOf(metaOf('strict', type), { 'label@de': 5 })), ['type@properties.label@de']);
  });
});

describe('applyValidation: a companion row blocks in every mode, every other row as before', () => {
  const value = { field: 'properties.note', value: 1, reason: "expected type 'string', got 'number'", code: 'type', params: { type: 'string', got: 'number' } };
  const companion = rowsOf(metaOf('off'), { 'label@english': 'x' })[0];
  for (const mode of MODES) {
    const meta = metaOf(mode);
    it(`${mode ?? 'absent'}: no rows, a value row, a companion row, both`, () => {
      assert.deepEqual(applyValidation(meta, []), { blocked: false, warnings: [] });
      assert.deepEqual(applyValidation(meta, [value]), mode === 'strict' ? { blocked: true, warnings: [value] }
        : mode === 'warn' ? { blocked: false, warnings: [value] } : { blocked: false, warnings: [] });
      assert.deepEqual(applyValidation(meta, [companion]), { blocked: true, warnings: [companion] });
      assert.deepEqual(applyValidation(meta, [value, companion]),
        mode === 'strict' || mode === 'warn' ? { blocked: true, warnings: [value, companion] } : { blocked: true, warnings: [companion] });
    });
  }
});

describe('P-6: a stored companion row does not freeze the record', () => {
  for (const mode of ['off', 'strict']) {
    it(`${mode}: a description-only edit passes and lists it as pre-existing; an edit of the bad key is refused, listing only what refuses`, () => {
      const meta = metaOf(mode);
      const stored = { name: 'n', type: 'product', properties: { 'label@english': 'Chair', note: 5 } };
      const before = violationsOfRecord(meta, 'entity', stored);
      const untouched = { ...stored, description: 'new' };
      const v1 = classifyUpdateViolations(meta, before, violationsOfRecord(meta, 'entity', untouched),
        deltaBetween(recordViewOf('entity', stored), recordViewOf('entity', untouched)));
      assert.equal(v1.blocked, false);
      assert.ok(v1.preExisting.some(r => r.code === 'language_tag_invalid'));
      const edited = { ...stored, properties: { 'label@english': 'Stool', note: 6 } };
      const v2 = classifyUpdateViolations(meta, before, violationsOfRecord(meta, 'entity', edited),
        deltaBetween(recordViewOf('entity', stored), recordViewOf('entity', edited)));
      assert.equal(v2.blocked, true);
      assert.deepEqual(v2.refusing.map(r => r.code).sort(), mode === 'strict' ? ['language_tag_invalid', 'type'] : ['language_tag_invalid']);
    });
  }
});

describe('a quantity is compared in its usual unit; required stays on the plain key', () => {
  const type = product({ weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' }, minimum: 0.5 } });
  it('minimum 0.5 kg: 300 g refused, 600 g and 0.6 accepted; the row keeps the stored number', () => {
    const light = rowsOf(metaOf('strict', type), { weight: 300, 'weight@unit': 'g' });
    assert.deepEqual(brief(light), ['minimum@properties.weight']);
    assert.equal(light[0].value, 300);
    assert.deepEqual(rowsOf(metaOf('strict', type), { weight: 600, 'weight@unit': 'g' }), []);
    assert.deepEqual(rowsOf(metaOf('strict', type), { weight: 0.6 }), []);
  });

  it('a CEL rule reads the quantity in its usual unit', () => {
    const ruled = { ...product(), rules: { heavy: { rule: 'self.properties.weight >= 0.5', message: 'too light' } } };
    const light = rowsOf(metaOf('strict', ruled), { weight: 300, 'weight@unit': 'g' });
    assert.deepEqual(brief(light), ['rule@rules.heavy']);
    assert.deepEqual(rowsOf(metaOf('strict', ruled), { weight: 600, 'weight@unit': 'g' }), []);
  });

  it('required on label refuses a record holding only label@de', () => {
    const req = product({ label: { type: 'string', carries: { kind: 'languages' }, required: true } });
    assert.deepEqual(brief(rowsOf(metaOf('strict', req), { 'label@de': 'Stuhl' })), ['required@properties.label']);
  });
});
