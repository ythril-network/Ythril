/**
 * A typed record's converted quantities (`_converted`, Q-992) are THIS instance's: in its usual unit, by its UCUM table. So the field is
 * local-only in a class of its own, order-only, out of the record hash, never carried across an arrival or a backup, and dropped by a re-key.
 *
 * ## What it prevents
 *
 * Named only in `LOCAL_ONLY_FIELDS`, the field falls into the derived class by the module's formula (what is in no other class is
 * derived): the embed worker's write for a textless record would clear it (`UNSET_DERIVED`), the embed decision would read it
 * (`holdsDerived`), and an ordinary arrival would keep the stored copy's value across a replace that changed the weight
 * (`carriedFields`). A peer's value would be in the peer's usual unit and table; a value in an answer or a predicate would hand a
 * caller a number another member computes differently, and a hashed one would part two members that agree on every authored byte.
 *
 * Seen red on 2ae64541e: the module exports no `CONVERTED_FIELDS`, and every case below that reads it fails.
 *
 * Run: node --test testing/standalone/the-converted-value-is-local-order-only-and-unhashed.test.js (after `npm run build` in server/)
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { loadDistModule, needModule } from './_load-dist-module.mjs';

const FIELD = '_converted';
let local, shape, projection, sanitizer, merkle, holds;
before(async () => {
  local = await loadDistModule('../../server/dist/sync/local-only-fields.js', import.meta.url);
  shape = await loadDistModule('../../server/dist/brain/recall-shape.js', import.meta.url);
  projection = await loadDistModule('../../server/dist/brain/read-projection.js', import.meta.url);
  sanitizer = await loadDistModule('../../server/dist/brain/filter-sanitizer.js', import.meta.url);
  merkle = await loadDistModule('../../server/dist/brain/merkle.js', import.meta.url);
  holds = await loadDistModule('../../server/dist/brain/holds-derived.js', import.meta.url);
});

const classes = () => needModule(local, [
  'CONVERTED', 'CONVERTED_FIELDS', 'LOCAL_ONLY_FIELDS', 'DERIVED_LOCAL_FIELDS', 'RESTORED_LOCAL_FIELDS', 'WRITE_GUARD_FIELDS', 'POSITION_FIELDS',
  'NOT_CARRIED_BY_BACKUP', 'UNSET_DERIVED', 'LOCAL_ONLY_EXCLUSION', 'carriedFields', 'stripLocalOnly', 'rekeyedRow',
], 'the converted class');

describe('the converted class: local, its own class, carried by nothing', () => {
  it('is spelled once and is local-only', () => {
    const c = classes();
    assert.equal(c.CONVERTED, FIELD);
    assert.ok(c.CONVERTED_FIELDS.has(FIELD), 'CONVERTED_FIELDS does not name _converted');
    assert.ok(c.LOCAL_ONLY_FIELDS.has(FIELD), '_converted is not local-only: it would be hashed and served to peers');
  });

  it('is neither derived nor restored nor a guard nor a position', () => {
    const c = classes();
    assert.equal(c.DERIVED_LOCAL_FIELDS.has(FIELD), false, 'derived: the embed worker would clear it and the embed decision would read it');
    assert.equal(c.RESTORED_LOCAL_FIELDS.has(FIELD), false, 'restored: a backup\'s value, in its writer\'s unit and table, would be kept');
    assert.equal(c.WRITE_GUARD_FIELDS.has(FIELD), false);
    assert.equal(c.POSITION_FIELDS.has(FIELD), false);
  });

  it('an embed never clears it and the embed decision never reads it', () => {
    const c = classes();
    assert.equal(FIELD in c.UNSET_DERIVED, false, 'UNSET_DERIVED names it: the embed worker\'s write for a textless record would remove it');
    const { holdsDerived } = needModule(holds, ['holdsDerived'], 'the embed decision');
    assert.equal(holdsDerived({ _id: 'x', [FIELD]: { weight: 1 } }), false, 'holdsDerived reads it: a record with only a converted value would be owed an embed');
  });

  it('no backup carries it and no arrival keeps the stored copy\'s', () => {
    const c = classes();
    assert.ok(c.NOT_CARRIED_BY_BACKUP.has(FIELD), 'the admin export would write it and an import would take it from the document');
    for (const how of [{ restore: false, suppressed: false }, { restore: false, suppressed: true }, { restore: true, suppressed: false }]) {
      assert.equal(c.carriedFields(how).has(FIELD), false, `an arrival ${JSON.stringify(how)} keeps the stored copy's converted value across a replace`);
    }
  });

  it('is left out of what is sent and stripped from a document', () => {
    const c = classes();
    assert.equal(c.LOCAL_ONLY_EXCLUSION[FIELD], 0);
    assert.deepEqual(c.stripLocalOnly({ _id: 'x', [FIELD]: { weight: 0.3 }, fact: 'f' }), { _id: 'x', fact: 'f' });
  });

  it('a re-key drops the old value unless its patch names one', () => {
    const { rekeyedRow } = classes();
    const old = { _id: 'old', label: 'carries', [FIELD]: { load: 3 } };
    assert.equal(FIELD in rekeyedRow(old, { _id: 'new', label: 'lifts' }), false, 'a re-key that changed the label kept the old type\'s value');
    assert.deepEqual(rekeyedRow(old, { _id: 'new', [FIELD]: { load: 5 } })[FIELD], { load: 5 });
  });
});

describe('order-only: no answer carries it, no predicate names it', () => {
  it('is in ORDER_ONLY_FIELDS and so withheld from every answer', () => {
    const { ORDER_ONLY_FIELDS, WITHHELD_FROM_ANSWERS } = needModule(shape, ['ORDER_ONLY_FIELDS', 'WITHHELD_FROM_ANSWERS'], 'the order-only class');
    assert.ok(ORDER_ONLY_FIELDS.includes(FIELD), 'not order-only: a read could not order by it, or an answer would carry it');
    assert.ok(WITHHELD_FROM_ANSWERS.includes(FIELD));
    const { withoutVector } = needModule(projection, ['withoutVector'], 'the answer strip');
    assert.equal(FIELD in withoutVector({ _id: 'x', [FIELD]: { weight: 0.3 } }), false, 'a write answer would carry it');
  });

  it('a predicate on it is refused by its first segment', () => {
    const { checkCallerFilter } = needModule(sanitizer, ['checkCallerFilter'], 'the filter sanitizer');
    const r = checkCallerFilter({ [`${FIELD}.weight`]: { $gt: 0 } });
    assert.ok('error' in r, `a predicate on ${FIELD}.weight was accepted: ${JSON.stringify(r)}`);
    assert.match(r.error, /_converted\.weight/);
    assert.ok('error' in checkCallerFilter({ $expr: { $gt: [`$${FIELD}.weight`, 1] } }), 'an $expr path on it was accepted');
  });
});

describe('the record hash leaves it out', () => {
  it('a leaf is equal with and without it, and with two members\' different values', () => {
    const { docLeaf } = needModule(merkle, ['docLeaf'], 'the record hash');
    const doc = { _id: 'e1', seq: 4, name: 'Crate', type: 'Box', properties: { weight: 300, 'weight@unit': 'g' } };
    const here = docLeaf('entity', { ...doc, [FIELD]: { weight: 0.3 } });
    assert.equal(here, docLeaf('entity', doc));
    assert.equal(here, docLeaf('entity', { ...doc, [FIELD]: { weight: 300 } }));
    assert.notEqual(here, docLeaf('entity', { ...doc, properties: { weight: 301, 'weight@unit': 'g' } }), 'the leaf reads no property at all');
  });
});
