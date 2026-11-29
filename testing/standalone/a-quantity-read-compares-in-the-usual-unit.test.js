/**
 * A numeric filter on a marked quantity compares the value in its type's usual unit, and a list sorts by it (Q-996, Q-997): the pure half.
 *
 * ## The defect
 *
 * A property marked `carries: { kind: 'quantity', unit: 'kg' }` stores the number in the unit its writer used (`weight 600`, `weight@unit g`)
 * and its value in the usual unit as `_converted.weight` (Q-992). A filter `{"properties.weight": {"$gte": 0.5}}` compared the stored
 * number, so 600 g read as 600 and 400 g as 400; a `$unit` passed the sanitizer and reached the store as an unknown operator; the
 * operator-object grammar refused `unit` as a mixed filter and its translation dropped any operator it did not know. A list could not be
 * ordered by a quantity at all, the merge comparator read a dotted sort key as a flat one, and the merge read withheld a dotted
 * order-only key.
 *
 * ## What this pins
 *
 *  - `quantityPredicate` (`brain/quantity-filter.ts`): identity for a filter naming no marked quantity; the branch shape (one converted branch
 *    per usual unit, one raw branch for every other record); `$unit` converts per marking type and leaves the raw branch out; two usual units
 *    without `$unit` are refused naming both; `$not`, `$nor`, `$in`/`$nin`, a bare number, an edge keyed by `label`; a non-numeric comparison
 *    is left raw; `$unit` with no marking type matches nothing; `$expr` over a marked quantity is refused. Semantics are checked by a matcher
 *    over records stamped as `convertedOf` stamps them.
 *  - `readQuantityOperands`: a bad code, a code of no unit, `$unit` beside no numeric comparison, and `$unit` out of place are refused.
 *  - The operator form: `unit` is admitted by `resolveRecallFilter` and carried by `buildMongoFilter` as `$unit`.
 *  - The sort: `parseSortParam` admits `properties.<q>` for a quantity the call can sort by and refuses every other property;
 *    `compareBySort` orders by a dotted key with missing last; `projectionForOrderedMerge` admits `_converted.weight` with and without a
 *    projection and strips it.
 *
 * Run: npm run build:server && node --test testing/standalone/a-quantity-read-compares-in-the-usual-unit.test.js
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';

const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const g = { type: 'number', carries: { kind: 'quantity', unit: 'g' } };
const META = { typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } }, Note: { propertySchemas: { weight: { type: 'number' } } } } } };
const TWO_UNITS = { typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } }, Bead: { propertySchemas: { weight: g } } } } };
const EDGES = { typeSchemas: { edge: { ships: { propertySchemas: { weight: kg } } } } };

/** Records as the writers stamp them: the stored number and unit, and `_converted` in the usual unit (`convertedOf`). */
const ROWS = [
  { _id: 'p600g', type: 'Parcel', properties: { weight: 600, 'weight@unit': 'g' }, _converted: { weight: 0.6 } },
  { _id: 'p400g', type: 'Parcel', properties: { weight: 400, 'weight@unit': 'g' }, _converted: { weight: 0.4 } },
  { _id: 'p05kg', type: 'Parcel', properties: { weight: 0.5 }, _converted: { weight: 0.5 } },
  { _id: 'note600', type: 'Note', properties: { weight: 600 } },
  { _id: 'untyped07', properties: { weight: 0.7 } },
];
const BEAD = { _id: 'b600', type: 'Bead', properties: { weight: 600 }, _converted: { weight: 600 } };

/** The value at a dotted path, or undefined. */
const at = (doc, path) => path.split('.').reduce((v, k) => (v !== null && typeof v === 'object' ? v[k] : undefined), doc);

/** A small matcher for the operators the rewrite emits, with MongoDB's semantics for a missing field (`$ne`, `$nin`, `$not` match it). */
function matches(doc, filter) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$and') return cond.every(c => matches(doc, c));
    if (key === '$or') return cond.some(c => matches(doc, c));
    if (key === '$nor') return !cond.some(c => matches(doc, c));
    return fieldMatches(at(doc, key), cond);
  });
}
function fieldMatches(v, cond) {
  if (cond === null || typeof cond !== 'object' || Array.isArray(cond)) return v === cond;
  return Object.entries(cond).every(([op, x]) => {
    switch (op) {
      case '$eq': return v === x;
      case '$ne': return v !== x;
      case '$gt': return typeof v === typeof x && v > x;
      case '$gte': return typeof v === typeof x && v >= x;
      case '$lt': return typeof v === typeof x && v < x;
      case '$lte': return typeof v === typeof x && v <= x;
      case '$in': return x.includes(v);
      case '$nin': return !x.includes(v);
      case '$exists': return (v !== undefined) === x;
      case '$not': return !fieldMatches(v, x);
      default: throw new Error(`the matcher does not know ${op}: the rewrite emitted an operator no store-side test checks`);
    }
  });
}

let q, filterMod, recallFilter, listSort, query, projection;
/** A module this change adds, or a stand-in whose every export fails naming the missing module, so the other cases still run. */
const added = (path) => import(path).catch(err => new Proxy({}, { get: (_, k) => k === 'then' ? undefined : () => assert.fail(`${path} has no ${String(k)}: ${err.message}`) }));
before(async () => {
  q = await added('../../server/dist/brain/quantity-filter.js');
  filterMod = await import('../../server/dist/brain/filter.js');
  recallFilter = await import('../../server/dist/brain/recall-filter.js');
  listSort = await import('../../server/dist/brain/list-sort.js');
  query = await import('../../server/dist/brain/query.js');
  projection = await import('../../server/dist/brain/projection.js');
});

/** The ids of `rows` the rewritten predicate matches, or the refusal. */
function idsMatching(meta, predicate, rows = ROWS, kind = 'entity') {
  const r = q.quantityPredicate(meta, kind, predicate);
  if ('error' in r) return { error: r.error };
  return rows.filter(d => matches(d, r.predicate)).map(d => d._id);
}

describe('a filter on a marked quantity compares the value in the usual unit (Q-996)', () => {
  it('a filter naming no marked quantity is returned as it came, the same object', () => {
    const f = { type: 'Parcel', 'properties.colour': 'red', $or: [{ name: 'a' }] };
    assert.equal(q.quantityPredicate(META, 'entity', f).predicate, f);
    assert.equal(q.quantityPredicate(undefined, 'entity', f).predicate, f);
  });

  it('the branch shape: one converted branch for the marking types, one raw branch for every other record', () => {
    const r = q.quantityPredicate(META, 'entity', { 'properties.weight': { $gte: 0.5 } });
    assert.deepEqual(r.predicate, { $or: [
      { type: { $in: ['Parcel'] }, '_converted.weight': { $gte: 0.5 } },
      { type: { $nin: ['Parcel'] }, 'properties.weight': { $gte: 0.5 } },
    ] });
  });

  it('>= 0.5 without a unit finds 600 g and 0.5 kg, not 400 g; the unmarked and untyped records compare raw', () => {
    assert.deepEqual(idsMatching(META, { 'properties.weight': { $gte: 0.5 } }), ['p600g', 'p05kg', 'note600', 'untyped07']);
  });

  it('>= 500 g finds 600 g and 0.5 kg, and no record of a type that does not mark the property', () => {
    assert.deepEqual(idsMatching(META, { 'properties.weight': { $gte: 500, $unit: 'g' } }), ['p600g', 'p05kg']);
  });

  it('two usual units without $unit are refused naming both; with $unit each type converts to its own', () => {
    const r = q.quantityPredicate(TWO_UNITS, 'entity', { 'properties.weight': { $gte: 0.5 } });
    assert.ok('error' in r, 'an ambiguous number was compared');
    assert.match(r.error, /kg \(Parcel\)/);
    assert.match(r.error, /g \(Bead\)/);
    assert.match(r.error, /\$unit/);
    assert.deepEqual(idsMatching(TWO_UNITS, { 'properties.weight': { $gte: 500, $unit: 'g' } }, [...ROWS, BEAD]), ['p600g', 'p05kg', 'b600']);
  });

  it('inside $or and $and, with $in, $nin, $not and $nor, and as a bare number', () => {
    assert.deepEqual(idsMatching(META, { $or: [{ 'properties.weight': { $lt: 0.45 } }, { _id: 'note600' }] }), ['p400g', 'note600']);
    assert.deepEqual(idsMatching(META, { $and: [{ type: 'Parcel' }, { 'properties.weight': { $gt: 0.45 } }] }), ['p600g', 'p05kg']);
    assert.deepEqual(idsMatching(META, { 'properties.weight': { $in: [500], $unit: 'g' } }), ['p05kg']);
    assert.deepEqual(idsMatching(META, { type: 'Parcel', 'properties.weight': { $nin: [0.5, 0.6] } }), ['p400g']);
    assert.deepEqual(idsMatching(META, { type: 'Parcel', 'properties.weight': { $not: { $gt: 0.45 } } }), ['p400g']);
    assert.deepEqual(idsMatching(META, { type: 'Parcel', $nor: [{ 'properties.weight': { $gt: 0.45 } }] }), ['p400g']);
    assert.deepEqual(idsMatching(META, { 'properties.weight': 0.5 }), ['p05kg']);
  });

  it('an edge is keyed by its label', () => {
    const r = q.quantityPredicate(EDGES, 'edge', { 'properties.weight': { $gte: 0.5 } });
    assert.deepEqual(r.predicate.$or[0], { label: { $in: ['ships'] }, '_converted.weight': { $gte: 0.5 } });
    assert.deepEqual(r.predicate.$or[1], { label: { $nin: ['ships'] }, 'properties.weight': { $gte: 0.5 } });
  });

  it('a non-numeric comparison stays raw, whole', () => {
    for (const f of [{ 'properties.weight': 'heavy' }, { 'properties.weight': { $regex: '^1' } }, { 'properties.weight': null },
      { 'properties.weight': { $exists: true } }, { 'properties.weight': '0.5' }]) {
      assert.equal(q.quantityPredicate(META, 'entity', f).predicate, f, JSON.stringify(f));
    }
  });

  it('$exists beside a comparison stays on the stored property in each branch', () => {
    assert.deepEqual(idsMatching(META, { 'properties.weight': { $exists: true, $gte: 0.5 } }), ['p600g', 'p05kg', 'note600', 'untyped07']);
  });

  it('$unit on a property no type of the kind marks matches nothing, and names the property as unmarked', () => {
    const r = q.quantityPredicate(META, 'fact', { 'properties.weight': { $gte: 500, $unit: 'g' } });
    assert.deepEqual(r.predicate, { _id: { $in: [] } });
    assert.deepEqual(r.unmarked, ['weight']);
  });

  it('a unit of another dimension is refused with the converter\'s sentence', () => {
    const r = q.quantityPredicate(META, 'entity', { 'properties.weight': { $gte: 1, $unit: 'm' } });
    assert.ok('error' in r);
    assert.match(r.error, /cannot be compared with kg/);
  });

  it('$expr over a marked quantity is refused, naming the field form; over an unmarked property it passes', () => {
    const r = q.quantityPredicate(META, 'entity', { $expr: { $gt: ['$properties.weight', 1] } });
    assert.ok('error' in r);
    assert.match(r.error, /\$expr/);
    assert.match(r.error, /properties\.weight/);
    const f = { $expr: { $gt: ['$properties.height', 1] } };
    assert.equal(q.quantityPredicate(META, 'entity', f).predicate, f);
  });
});

describe('a malformed unit ask is refused before any read', () => {
  it('a code that is no UCUM unit is refused with the suggestion sentence', () => {
    const r = q.readQuantityOperands({ 'properties.weight': { $gte: 1, $unit: 'kgg' } });
    assert.ok('error' in r);
    assert.match(r.error, /is not a UCUM unit/);
  });
  it('a $unit that is not a string, beside no numeric comparison, or out of place is refused', () => {
    for (const f of [
      { 'properties.weight': { $gte: 1, $unit: 5 } },
      { 'properties.weight': { $regex: 'x', $unit: 'g' } },
      { 'properties.weight': { $unit: 'g' } },
      { 'properties.weight': { $not: { $gt: 1, $unit: 'g' } } },
      { name: { $gte: 1, $unit: 'g' } },
      { $expr: { $gt: ['$properties.weight', { $unit: 'g' }] } },
    ]) assert.ok('error' in q.readQuantityOperands(f), JSON.stringify(f));
  });
  it('a well-formed ask passes', () => {
    assert.deepEqual(q.readQuantityOperands({ $or: [{ 'properties.weight': { $gte: 500, $unit: 'g' } }, { 'properties.weight': { $not: { $lt: 1 } } }] }), { ok: true });
  });
});

describe('the operator form takes `unit` and lowers it to the same `$unit`', () => {
  it('resolveRecallFilter admits {gte, unit} as the operator form, and buildMongoFilter carries the unit', () => {
    const r = recallFilter.resolveRecallFilter({ 'properties.weight': { gte: 0.5, unit: 'kg' } });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.kind, 'expression');
    assert.deepEqual(filterMod.buildMongoFilter(r.expression), { 'properties.weight': { $gte: 0.5, $unit: 'kg' } });
  });
});

describe('a list sorts by a quantity in its usual unit, missing last (Q-997)', () => {
  it('parseSortParam admits properties.<q> for a sortable quantity and keeps refusing every other property, naming the quantities', () => {
    const allowed = listSort.SORTABLE_FIELDS.entities;
    const ok = listSort.parseSortParam('properties.weight', 'asc', allowed, new Set(['weight']));
    assert.deepEqual(ok, { sort: { field: '_converted.weight', dir: 1, quantity: 'weight' } });
    const no = listSort.parseSortParam('properties.label', 'asc', allowed, new Set(['weight']));
    assert.ok('error' in no);
    assert.match(no.error, /properties\.weight/);
    assert.ok('error' in listSort.parseSortParam('properties.weight', 'asc', allowed), 'a property no member marks was sortable');
  });

  it('compareBySort orders by a dotted key, missing last in both directions', () => {
    const rows = [{ _id: 'a', _converted: { weight: 0.5 } }, { _id: 'b' }, { _id: 'c', _converted: { weight: 0.4 } }, { _id: 'd', _converted: { weight: 0.6 } }];
    const asc = [...rows].sort(query.compareBySort({ '_converted.weight': 1, _id: 1 })).map(r => r._id);
    const desc = [...rows].sort(query.compareBySort({ '_converted.weight': -1, _id: -1 })).map(r => r._id);
    assert.deepEqual(asc, ['c', 'a', 'd', 'b']);
    assert.deepEqual(desc, ['d', 'a', 'c', 'b']);
  });

  it('projectionForOrderedMerge admits _converted.weight with and without a projection, and its finish strips _converted', () => {
    const bare = projection.projectionForOrderedMerge(undefined, ['_converted.weight', '_id']);
    assert.ok(bare.read, 'the merge read withheld the order key it sorts by');
    assert.notEqual(query.mergeEmbeddingExclusion(bare.read)['_converted'], 0, 'the store read still excludes _converted');
    const incl = projection.projectionForOrderedMerge({ name: 1 }, ['_converted.weight', '_id']);
    assert.equal(query.mergeEmbeddingExclusion(incl.read)['_converted.weight'], 1);
    for (const p of [bare, incl]) assert.deepEqual(p.finish({ _id: 'x', name: 'n', _converted: { weight: 1 } }), p === bare ? { _id: 'x', name: 'n' } : { _id: 'x', name: 'n' });
  });
});
