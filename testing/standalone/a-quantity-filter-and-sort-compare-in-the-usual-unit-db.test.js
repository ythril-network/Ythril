/**
 * A numeric filter on a marked quantity, and a sort by one, compare the value in its type's usual unit on every door and in both filter
 * grammars, against the real store (Q-996, Q-997).
 *
 * ## The defect
 *
 * `{"properties.weight": {"$gte": 0.5}}` over parcels whose type's usual unit is kg compared the stored number, so 600 g (stored `600`,
 * `weight@unit: g`) was missed and nothing told the caller. A `$unit` reached the store as an unknown operator; the operator form refused
 * `unit`. A list could not be ordered by weight; and an ascending store sort put the records lacking the key first while the merge across a
 * view's members put them last.
 *
 * ## What this pins
 *
 *  - `filter` on both doors (MCP and `POST /api/filter`, both `callTool`), and `recall` on both doors with the same bodies: `>= 0.5`,
 *    `>= 500 g` and the operator form `{gte: 0.5, unit: 'kg'}` find 600 g and 0.5 kg and not 400 g; a type of another usual unit beside it
 *    makes the unit-less ask a refusal naming both units; an unmarked type compares raw; `total` equals the rows; a unit of another
 *    dimension, a mistyped unit, a caller's own `_converted` predicate and `$expr` over the quantity are refused; a `$unit` on a property no
 *    member marks is refused.
 *  - A recall naming a quantity reports `filterPath: 'exhaustive'`.
 *  - `sort: "properties.weight"` ascending and descending, records without weight last both ways, `_converted` never answered, one member
 *    and a view of two answering the same order; `sort: "properties.label"` refused.
 *  - An ascending `endsAt` sort over chrono puts an entry without it last on one space as through a view.
 *  - A space whose converted values are stale and whose sweep cannot finish answers `503 converted_values_building` `retryable: true` on
 *    both doors, and a filter naming no quantity on it answers 200.
 *
 * Fixture spaces validate in `warn`: a strict space refuses companion keys until the write doors take them (bundle-389).
 *
 * Run: a Mongo the harness accepts (atlas-local), npm run build:server, then
 *      node --test testing/standalone/a-quantity-filter-and-sort-compare-in-the-usual-unit-db.test.js
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openToolDoor } from './_tool-door.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import * as schema from '../../schema/dist/index.js';
import { setDefaultUcumTableLoader, UcumTableRefused } from '../../schema/dist/ucum.js';

const skip = await mongoSkipReason();
const DIMS = 32;
process.env['EMBEDDING_DIMENSIONS'] = String(DIMS);
for (const k of ['SKIP_GLOBAL_RATE_LIMIT', 'SKIP_AUTH_RATE_LIMIT']) process.env[k] = 'true';

const A = 'q996a';
const B = 'q996b';
const kg = { type: 'number', carries: { kind: 'quantity', unit: 'kg' } };
const g = { type: 'number', carries: { kind: 'quantity', unit: 'g' } };
const META_A = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } }, Note: { propertySchemas: {} } } } };
const C = 'q996c';
const META_C = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } } } } };
/** A caller that reaches only `spaces`: a read with no `space` then has exactly those members. */
const rightsOver = (...spaces) => ({
  instanceAdmin: false, createSpaces: false, floor: null,
  perSpace: Object.fromEntries(spaces.map(s => [s, { knowledge: 'read', files: 'none', schema: 'none', dataQuality: 'none', networks: 'none' }])),
});
const META_B = { validationMode: 'warn', typeSchemas: { entity: { Parcel: { propertySchemas: { weight: kg } }, Bead: { propertySchemas: { weight: g } } } } };

/** A constant vector: every record and query is equally near, so a recall's answer is decided by its filter alone. */
async function startEmbedder() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const input = JSON.parse(body || '{}').input;
      const texts = Array.isArray(input) ? input : [input];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: texts.map((_, index) => ({ index, embedding: Array.from({ length: DIMS }, (__, i) => (i === 0 ? 1 : 0)) })) }));
    });
  });
  const { url, close } = await listenOnLoopback(server);
  process.env['EMBEDDING_URL'] = url;
  return { close };
}

let door, embedder, getConfig;
const ids = {};

/** One call on one door: `{ status, failed, error, body }` with `body` the structured answer. */
async function ask(transport, tool, args, rights) {
  const r = await door.call(tool, args, { transport, ...(rights ? { rights } : {}) });
  const failed = r.result.isError === true;
  return { status: r.status, failed, error: failed ? r.text : '', body: r.structured ?? (failed ? {} : JSON.parse(r.text)) };
}
const DOORS = ['mcp', 'rest'];
const filterIds = (r) => (r.body?.results ?? []).map(x => String(x._id));
const recallIds = (r) => (r.body?.results ?? []).map(x => String(x.record?._id));

async function save(space, name, type, properties) {
  const r = await door.call('save_entity', { space, name, type, properties });
  assert.ok(!r.result.isError, `save_entity refused: ${r.text.slice(0, 300)}`);
  const doc = await door.coll(space, 'entities').findOne({ name });
  assert.ok(doc, `${name} is stored`);
  ids[name] = String(doc._id);
  return doc;
}
const named = (...names) => names.map(n => ids[n]).sort();

describe('a quantity filter and sort compare in the usual unit (Q-996, Q-997)', { skip }, () => {
  before(async () => {
    embedder = await startEmbedder();
    door = await openToolDoor({ suite: 'q996qty', spaces: [
      { id: A, label: A, folders: [], meta: META_A },
      { id: B, label: B, folders: [], meta: META_B },
      { id: C, label: C, folders: [], meta: META_C },
    ] });
    ({ getConfig } = await import('../../server/dist/config/loader.js'));
    const sweep = await import('../../server/dist/brain/converted-sweep.js');
    const presence = await import('../../server/dist/spaces/search-index-presence.js');
    for (const s of [A, B, C]) await presence.reconcileSpaceSearchIndexes(s, { waitForReady: true });
    await (await import('../../server/dist/db/mongo.js')).checkVectorSearchAvailability();
    await save(A, 'p600g', 'Parcel', { weight: 600, 'weight@unit': 'g' });
    await save(A, 'p400g', 'Parcel', { weight: 400, 'weight@unit': 'g' });
    await save(A, 'p05kg', 'Parcel', { weight: 0.5 });
    await save(A, 'pnone', 'Parcel', { colour: 'red' });
    await save(A, 'note600', 'Note', { weight: 600 });
    await save(B, 'b600', 'Bead', { weight: 600 });
    await save(B, 'bp07kg', 'Parcel', { weight: 0.7 });
    await save(C, 'c450g', 'Parcel', { weight: 450, 'weight@unit': 'g' });
    // The boot makes a configured space current in production (a created one is born current: a-space-owed-a-restamp-always-has-one-running-or-scheduled);
    // a read never starts the restamp (a-read-never-starts-the-converted-restamp). The fixture goes through the boot door, not a pass per space.
    await sweep.restampConvertedAtBoot();
    for (const s of [A, B, C]) assert.ok(getConfig().spaces.find(e => e.id === s).convertedKey, `fixture check: the boot left ${s} current`);
    const stored = await door.coll(A, 'entities').findOne({ name: 'p600g' });
    assert.deepEqual(stored._converted, { weight: 0.6 }, 'fixture check: the writer stamps the converted value');
  });

  afterEach(() => { setDefaultUcumTableLoader(schema.defaultUcumTable); });

  after(async () => {
    await door?.close();
    await embedder?.close();
  });

  for (const transport of DOORS) {
    it(`filter compares in the usual unit in both grammars, total equals the rows (${transport})`, async () => {
      for (const f of [{ 'properties.weight': { $gte: 0.5 } }, { 'properties.weight': { $gte: 500, $unit: 'g' } }]) {
        const r = await ask(transport, 'filter', { space: A, collection: 'entities', filter: { type: 'Parcel', ...f } });
        assert.equal(r.failed, false, r.error);
        assert.deepEqual(filterIds(r).sort(), named('p600g', 'p05kg'), JSON.stringify(f));
        assert.equal(r.body.total, 2, 'total counts what the rows were read with');
      }
      const unitLess = await ask(transport, 'filter', { space: A, collection: 'entities', filter: { 'properties.weight': { $gte: 0.5 } } });
      assert.deepEqual(filterIds(unitLess).sort(), named('p600g', 'p05kg', 'note600'), 'the unmarked Note compares its raw number');
      const withUnit = await ask(transport, 'filter', { space: A, collection: 'entities', filter: { 'properties.weight': { $gte: 500, $unit: 'g' } } });
      assert.deepEqual(filterIds(withUnit).sort(), named('p600g', 'p05kg'), 'an unmarked number has no unit to compare with');
    });

    it(`filter refuses an ambiguous number, a foreign or mistyped unit, a caller's _converted and $expr over the quantity (${transport})`, async () => {
      const ambiguous = await ask(transport, 'filter', { space: B, collection: 'entities', filter: { 'properties.weight': { $gte: 0.5 } } });
      assert.equal(ambiguous.failed, true, 'two usual units compared one number');
      assert.match(ambiguous.error, /kg \(Parcel\)/);
      assert.match(ambiguous.error, /g \(Bead\)/);
      const grams = await ask(transport, 'filter', { space: B, collection: 'entities', filter: { 'properties.weight': { $gte: 500, $unit: 'g' } } });
      assert.deepEqual(filterIds(grams).sort(), named('b600', 'bp07kg'));
      const cases = [
        [{ 'properties.weight': { $gte: 1, $unit: 'm' } }, /cannot be compared with kg/],
        [{ 'properties.weight': { $gte: 1, $unit: 'kgg' } }, /is not a UCUM unit/],
        [{ '_converted.weight': { $gt: 0 } }, /_converted/],
        [{ $expr: { $gt: ['$properties.weight', 0.5] } }, /\$expr/],
        [{ 'properties.colour': { $gte: 1, $unit: 'g' } }, /not a quantity in any space/],
      ];
      for (const [filter, re] of cases) {
        const r = await ask(transport, 'filter', { space: A, collection: 'entities', filter });
        assert.equal(r.failed, true, `${JSON.stringify(filter)} was answered`);
        assert.match(r.error, re);
      }
    });

    it(`recall filters in the usual unit in both grammars, and says it scanned (${transport})`, async () => {
      for (const filter of [
        { type: 'Parcel', 'properties.weight': { $gte: 0.5 } },
        { type: 'Parcel', 'properties.weight': { $gte: 500, $unit: 'g' } },
        { type: { eq: 'Parcel' }, 'properties.weight': { gte: 0.5, unit: 'kg' } },
      ]) {
        const r = await ask(transport, 'recall', { space: A, query: 'parcel', topK: 20, types: ['entity'], filter });
        assert.equal(r.failed, false, r.error);
        assert.deepEqual(recallIds(r).sort(), named('p600g', 'p05kg'), JSON.stringify(filter));
        assert.equal(r.body.filterPath, 'exhaustive');
      }
      const ambiguous = await ask(transport, 'recall', { space: B, query: 'x', topK: 5, filter: { 'properties.weight': { $gte: 0.5 } } });
      assert.equal(ambiguous.failed, true);
      assert.match(ambiguous.error, /kg \(Parcel\)/);
    });

    it(`sort by a quantity: asc and desc in the usual unit, missing last, no _converted answered, a view agrees (${transport})`, async () => {
      const order = async (dir, space, rights) => {
        const r = await ask(transport, 'filter', { ...(space ? { space } : {}), collection: 'entities', filter: { type: 'Parcel', name: { $in: ['p600g', 'p400g', 'p05kg', 'pnone', 'c450g'] } }, sort: 'properties.weight', dir }, rights);
        assert.equal(r.failed, false, r.error);
        for (const row of r.body.results) assert.equal('_converted' in row, false, 'the answer carried _converted');
        return r.body.results.map(x => x.name);
      };
      assert.deepEqual(await order('asc', A), ['p400g', 'p05kg', 'p600g', 'pnone']);
      assert.deepEqual(await order('desc', A), ['p600g', 'p05kg', 'p400g', 'pnone']);
      assert.deepEqual(await order('asc', undefined, rightsOver(A, C)), ['p400g', 'c450g', 'p05kg', 'p600g', 'pnone'], 'the merge across members that agree orders as one member does');
      assert.deepEqual(await order('desc', undefined, rightsOver(A, C)), ['p600g', 'p05kg', 'c450g', 'p400g', 'pnone']);
      const label = await ask(transport, 'filter', { space: A, collection: 'entities', sort: 'properties.label' });
      assert.equal(label.failed, true);
      assert.match(label.error, /Cannot sort by 'properties\.label'/);
    });

    it(`a sort by a quantity is refused where the marks disagree on the usual unit: one space, a view's members, every space (${transport})`, async () => {
      const sorted = { collection: 'entities', sort: 'properties.weight', dir: 'asc' };
      for (const [label, args, rights] of [
        ['one space whose types mark kg and g', { ...sorted, space: B }],
        ['members that disagree', sorted, rightsOver(A, B)],
        ['every space', sorted],
      ]) {
        const r = await ask(transport, 'filter', args, rights);
        assert.equal(r.failed, true, `${label}: 0.7 kg was ordered with 600 g: ${JSON.stringify(r.body).slice(0, 200)}`);
        assert.match(r.error, /kg \(Parcel\)/, label);
        assert.match(r.error, /g \(Bead\)/, label);
      }
      const agree = await ask(transport, 'filter', { ...sorted, filter: { type: 'Parcel' } }, rightsOver(A, C));
      assert.equal(agree.failed, false, agree.error);
    });

    it(`a comparison beside a null test converts the comparison and keeps the test (${transport})`, async () => {
      const f = async (filter, space = A) => filterIds(await ask(transport, 'filter', { space, collection: 'entities', filter: { type: 'Parcel', ...filter } }));
      assert.deepEqual((await f({ 'properties.weight': { $gte: 0.5, $ne: null } })).sort(), named('p600g', 'p05kg'), '400 g was found for >= 0.5 kg');
      assert.deepEqual((await f({ 'properties.weight': { $in: [0.5, null] } })).sort(), named('p05kg', 'pnone'));
      const refused = await ask(transport, 'filter', { space: A, collection: 'entities', filter: { type: 'Parcel', 'properties.weight': { $gte: 0.5, $regex: '^1' } } });
      assert.equal(refused.failed, true, 'a comparison beside a sibling it cannot convert compared stored numbers');
    });

    it(`an ascending endsAt sort puts the entry without it last, on one space as across members (${transport})`, async () => {
      const r1 = await door.call('save_chrono', { space: A, title: 'q997-late', type: 'event', startsAt: '2026-01-01T00:00:00Z', endsAt: '2026-03-01T00:00:00Z' });
      assert.ok(!r1.result.isError, r1.text);
      const r2 = await door.call('save_chrono', { space: A, title: 'q997-open', type: 'event', startsAt: '2026-01-01T00:00:00Z' });
      assert.ok(!r2.result.isError, r2.text);
      const r3 = await door.call('save_chrono', { space: B, title: 'q997-early', type: 'event', startsAt: '2026-01-01T00:00:00Z', endsAt: '2026-02-01T00:00:00Z' });
      assert.ok(!r3.result.isError, r3.text);
      const one = await ask(transport, 'filter', { space: A, collection: 'chrono', filter: { title: { $regex: '^q997-' } }, sort: 'endsAt', dir: 'asc' });
      assert.deepEqual(one.body.results.map(x => x.title), ['q997-late', 'q997-open']);
      const all = await ask(transport, 'filter', { collection: 'chrono', filter: { title: { $regex: '^q997-' } }, sort: 'endsAt', dir: 'asc' });
      assert.deepEqual(all.body.results.map(x => x.title), ['q997-early', 'q997-late', 'q997-open']);
      for (const s of [A, B]) await door.coll(s, 'chrono').deleteMany({ title: { $regex: '^q997-' } });
    });
  }

  it('a stale space whose sweep cannot finish answers 503 converted_values_building on both doors; a filter naming no quantity answers', async () => {
    const entry = getConfig().spaces.find(s => s.id === A);
    const kept = entry.convertedKey;
    entry.convertedKey = 'stale';
    setDefaultUcumTableLoader(() => { throw new UcumTableRefused('The UCUM table is gone.'); });
    try {
      for (const transport of DOORS) {
        const r = await door.call('filter', { space: A, collection: 'entities', filter: { type: 'Parcel', 'properties.weight': { $gte: 0.5 } } }, { transport });
        assert.equal(r.status, 503, r.text);
        assert.equal(r.structured?.code, 'converted_values_building');
        assert.equal(r.structured?.retryable, true);
        const sorted = await door.call('filter', { space: A, collection: 'entities', sort: 'properties.weight' }, { transport });
        assert.equal(sorted.status, 503, sorted.text);
        const plain = await door.call('filter', { space: A, collection: 'entities', filter: { type: 'Parcel' } }, { transport });
        assert.equal(plain.status, 200, plain.text);
      }
    } finally {
      setDefaultUcumTableLoader(schema.defaultUcumTable);
      entry.convertedKey = kept;
    }
  });
});

