/**
 * Which companion row goes on which key is one rule, written once in the schema package (`companionViolations`), and the server's validator
 * answers exactly its rows (Q-1004, design Q5).
 *
 * ## The defect this prevents
 *
 * The record drawer must say before Save what the server will refuse about a companion key (`label@english`, `weight@unit: 'm'`), in the
 * server's own words. Until Q-1004 the placement lived inside the server's validator (`companionRows` in `spaces/schema-validation.ts`): a
 * client that wanted the same rows had to copy it, and a later change to one copy would leave the drawer saying what the server does not.
 * Now the package answers the rows and the server calls it.
 *
 * ## What is held
 *
 * - The truth table of B1 (`companion-rows-truth-table.test.js`) row for row, against the package function: a valid companion is no row; a bad
 *   tag, a companion of the wrong kind, two keys of one language, a unit that is no text or no code, a unit of another kind each give the
 *   code at the key, with the package's sentence as `reason`.
 * - The browser entry (`./companions`) exports the same function as the main entry.
 * - The server's validator answers, for every case, the package's rows with the same field, code, params and reason, so the drawer's local
 *   row and the server's refusal cannot differ.
 *
 * Run: node --test testing/standalone/companion-violations-truth-table.test.js   (needs `npm run build` in schema/ and server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as schema from '../../schema/dist/index.js';
import * as companions from '../../schema/dist/companions.js';

const { violationsOfRecord } = await import('../../server/dist/spaces/schema-validation.js');

const COMPANION_CODES = new Set(['language_tag_invalid', 'companion_kind_mismatch', 'language_repeated', 'unit_unknown', 'unit_not_convertible']);

const product = () => ({
  propertySchemas: {
    label: { type: 'string', carries: { kind: 'languages' } },
    weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } },
    note: { type: 'string' },
    'a@b': { type: 'string' },
  },
});

/** Each case: the record's properties and the rows the rule gives, as `code@field`. */
const CASES = [
  { name: 'valid companions', props: { label: 'Chair', 'label@de': 'Stuhl', 'label@ar--rtl': 'كرسي', weight: 300, 'weight@unit': 'g', 'a@b': 'x' }, rows: [] },
  { name: 'a bad tag', props: { 'label@english': 'Chair' }, rows: ['language_tag_invalid@properties.label@english'] },
  { name: 'a quantity companion on text', props: { 'label@unit': 'kg' }, rows: ['companion_kind_mismatch@properties.label@unit'] },
  { name: 'a language companion on a quantity', props: { 'weight@g': 1 }, rows: ['companion_kind_mismatch@properties.weight@g'] },
  { name: 'a unit that is no text', props: { weight: 1, 'weight@unit': 5 }, rows: ['unit_unknown@properties.weight@unit'] },
  { name: 'a unit that is no code', props: { weight: 1, 'weight@unit': 'kilo' }, rows: ['unit_unknown@properties.weight@unit'] },
  { name: 'a unit of another kind', props: { weight: 1, 'weight@unit': 'm' }, rows: ['unit_not_convertible@properties.weight@unit'] },
  { name: 'two spellings of one language', props: { 'label@de': 'Stuhl', 'label@DE': 'Stuhl' }, rows: ['language_repeated@properties.label@de'] },
  { name: 'an unmarked note@de', props: { 'note@de': 'x' }, rows: [] },
];

const brief = (rows) => rows.map(r => `${r.code}@${r.field}`).sort();
const shape = (rows) => rows.map(({ field, code, params, reason }) => ({ field, code, params, reason }))
  .sort((a, b) => `${a.code}@${a.field}`.localeCompare(`${b.code}@${b.field}`));

describe('companionViolations: the companion rows of a record, written once', () => {
  it('the browser entry and the main entry export the one function', () => {
    assert.equal(typeof companions.companionViolations, 'function', 'the ./companions entry exports no companionViolations');
    assert.equal(schema.companionViolations, companions.companionViolations, 'the main entry exports another function, or none');
  });

  for (const c of CASES) {
    it(`${c.name}: ${c.rows.join(', ') || 'no row'}`, () => {
      assert.deepEqual(brief(companions.companionViolations(c.props, product())), c.rows);
    });
  }

  it('each row says the package\'s own sentence', () => {
    const [tag] = companions.companionViolations({ 'label@english': 'Chair' }, product());
    assert.equal(tag.reason, schema.readLanguageTag('english').sentence);
    assert.deepEqual(tag.params, { key: 'label@english', tag: 'english' });
    const [unit] = companions.companionViolations({ weight: 1, 'weight@unit': 'm' }, product());
    assert.equal(unit.reason, schema.ucumComparable('m', 'kg').sentence);
    assert.deepEqual(unit.params, { property: 'weight', unit: 'm', usualUnit: 'kg' });
    const [kilo] = companions.companionViolations({ weight: 1, 'weight@unit': 'kilo' }, product());
    assert.deepEqual(kilo.params, { unit: 'kilo', reason: 'unknown', suggestions: schema.suggestUcum('kilo') });
  });

  it('the server keeps the order of the rows: the naming rule\'s issues first, then each property in the record\'s order (not sorted, not grouped by kind)', () => {
    const fieldsOf = (props) => violationsOfRecord({ validationMode: 'strict', typeSchemas: { entity: { product: product() } } }, 'entity',
      { name: 'n', type: 'product', properties: props }).map(r => r.field);
    // `label@de` holds a number where its plain property is text, and `weight@unit` is a unit of another kind: one row each, in the record's order.
    assert.deepEqual(fieldsOf({ 'label@de': 5, weight: 1, 'weight@unit': 'm' }), ['properties.label@de', 'properties.weight@unit']);
    assert.deepEqual(fieldsOf({ weight: 1, 'weight@unit': 'm', 'label@de': 5 }), ['properties.weight@unit', 'properties.label@de']);
    assert.deepEqual(fieldsOf({ 'label@de': 5, weight: 1, 'weight@unit': 'm', 'label@english': 'x', 'label@fr': 5 }),
      ['properties.label@english', 'properties.label@de', 'properties.label@fr', 'properties.weight@unit']);
  });

  it('the server validator answers the package\'s rows, field, code, params and reason alike', () => {
    for (const c of CASES) {
      const server = violationsOfRecord({ validationMode: 'strict', typeSchemas: { entity: { product: product() } } }, 'entity',
        { name: 'n', type: 'product', properties: c.props }).filter(r => COMPANION_CODES.has(r.code));
      assert.deepEqual(shape(server), shape(companions.companionViolations(c.props, product())), c.name);
    }
  });
});
