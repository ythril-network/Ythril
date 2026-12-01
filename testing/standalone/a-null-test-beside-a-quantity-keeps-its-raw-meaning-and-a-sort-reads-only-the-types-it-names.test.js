/**
 * Two defects of the quantity rewrite (`brain/quantity-filter.ts`, Q-996, Q-997), each a pure case of the rewritten predicate.
 *
 * ## The defects
 *
 *  - **A null test beside a number moved onto the converted value.** `{"properties.weight": {"$in": [0.5, null]}}` was rewritten to
 *    `_converted.weight: {$in: [0.5, null]}`. A record whose unit does not convert (`weight: 5`, `weight@unit: [ft_i]` under a kg mark) holds a
 *    value and NO converted value, so it matched the null (`$in` returned it) and `$nin: [0.5, null]` left it out. The null part is a statement
 *    about the STORED property, so it stays on the raw key: `$in` is the converted numbers OR the raw null; `$nin` and `$ne` are the converted
 *    comparison AND the raw "holds a value".
 *  - **A sort refused where the filter had already chosen the type.** A space whose types mark one quantity in two usual units refused a sort by
 *    it, even when the filter named a single type (or types that agree), whose values order together. Only the marks of the types the filter
 *    names decide; a filter that names none, or a mixed set, is still refused.
 *
 * Seen red on 449c268b0: `$in: [0.5, null]` returned the ft record and `$nin: [0.5, null]` left it out; `typesNamedBy` and the third argument of
 * `sortableQuantitiesOf` did not exist, so a one-type filter was refused.
 *
 * Run: npm run build:server && node --test testing/standalone/a-null-test-beside-a-quantity-keeps-its-raw-meaning-and-a-sort-reads-only-the-types-it-names.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import { matchesFilter } from '../_shared/filter-matcher.mjs';

const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const g = { type: 'number', carries: { kind: 'quantity', unit: 'g' } };
const META = { typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } } } } };
const TWO_UNITS = { typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } }, Crate: { propertySchemas: { weight: kg } }, Bead: { propertySchemas: { weight: g } } } } };

/** Records as the writers stamp them; the ft record is stored (only the dry run lists `unit_not_convertible`) and has no converted value. */
const ROWS = [
  { _id: 'ft', type: 'Parcel', properties: { weight: 5, 'weight@unit': '[ft_i]' } },
  { _id: 'p600g', type: 'Parcel', properties: { weight: 600, 'weight@unit': 'g' }, _converted: { weight: 0.6 } },
  { _id: 'p05kg', type: 'Parcel', properties: { weight: 0.5 }, _converted: { weight: 0.5 } },
  { _id: 'pnone', type: 'Parcel', properties: { colour: 'red' } },
];

let q;
before(async () => { q = await import('../../server/dist/brain/quantity-filter.js'); });

const idsMatching = (predicate) => {
  const r = q.quantityPredicate(META, 'entity', predicate);
  assert.ok(!('error' in r), `refused: ${r.error}`);
  return ROWS.filter(d => matchesFilter(d, r.predicate)).map(d => d._id);
};

describe('a null test beside a number on a marked quantity keeps its meaning on the stored property', () => {
  it('$in with a null member: the converted numbers, or no value at all; a record with an unconvertible value is neither', () => {
    assert.deepEqual(idsMatching({ type: 'Parcel', 'properties.weight': { $in: [0.5, null] } }), ['p05kg', 'pnone']);
    assert.deepEqual(idsMatching({ type: 'Parcel', 'properties.weight': { $in: [500, null], $unit: 'g' } }), ['p05kg', 'pnone']);
  });
  it('$nin with a null member: a record holding a value that is not one of the numbers, the unconvertible one included', () => {
    assert.deepEqual(idsMatching({ type: 'Parcel', 'properties.weight': { $nin: [0.5, null] } }), ['ft', 'p600g']);
    assert.deepEqual(idsMatching({ type: 'Parcel', 'properties.weight': { $nin: [500, null], $unit: 'g' } }), ['ft', 'p600g']);
  });
  it('$ne null and $eq null beside a comparison: "holds a value" and "holds none" read the stored property', () => {
    assert.deepEqual(idsMatching({ type: 'Parcel', 'properties.weight': { $gte: 0.5, $ne: null } }), ['p600g', 'p05kg']);
    assert.deepEqual(idsMatching({ type: 'Parcel', 'properties.weight': { $nin: [0.5], $ne: null } }), ['ft', 'p600g']);
    assert.deepEqual(idsMatching({ type: 'Parcel', 'properties.weight': { $in: [0.5], $eq: null } }), []);
  });
});

describe('a sort by a quantity reads only the marks of the types the filter names', () => {
  it('typesNamedBy: a type given as a string, $eq or $in, alone or inside $and; none when the filter does not choose', () => {
    assert.deepEqual([...q.typesNamedBy({ type: 'Parcel' }, 'entity')], ['Parcel']);
    assert.deepEqual([...q.typesNamedBy({ type: { $eq: 'Parcel' } }, 'entity')], ['Parcel']);
    assert.deepEqual([...q.typesNamedBy({ type: { $in: ['Parcel', 'Crate'] } }, 'entity')].sort(), ['Crate', 'Parcel']);
    assert.deepEqual([...q.typesNamedBy({ $and: [{ name: 'x' }, { type: 'Parcel' }] }, 'entity')], ['Parcel']);
    assert.deepEqual([...q.typesNamedBy({ label: 'ships' }, 'edge')], ['ships']);
    for (const f of [{}, { name: 'x' }, { type: { $ne: 'Bead' } }, { $or: [{ type: 'Parcel' }, { name: 'x' }] }, { type: { $regex: 'P' } }]) {
      assert.equal(q.typesNamedBy(f, 'entity'), undefined, JSON.stringify(f));
    }
  });
  it('one type named, or types that agree on the usual unit: the sort is admitted; a mixed set or no choice is refused', () => {
    assert.equal(q.sortableQuantitiesOf([TWO_UNITS], 'entity', new Set(['Parcel'])).get('weight'), null, 'a one-type filter was refused');
    assert.equal(q.sortableQuantitiesOf([TWO_UNITS], 'entity', new Set(['Parcel', 'Crate'])).get('weight'), null, 'types that agree were refused');
    assert.match(q.sortableQuantitiesOf([TWO_UNITS], 'entity', new Set(['Parcel', 'Bead'])).get('weight') ?? '', /kg \(Parcel\)/);
    assert.match(q.sortableQuantitiesOf([TWO_UNITS], 'entity').get('weight') ?? '', /g \(Bead\)/);
    assert.equal(q.sortableQuantitiesOf([TWO_UNITS], 'entity', new Set(['Note'])).has('weight'), false, 'a type that marks nothing offered a quantity to sort by');
  });
});
