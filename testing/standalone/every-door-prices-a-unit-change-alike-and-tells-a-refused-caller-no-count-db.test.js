/**
 * Every door a caller changes a usual unit through answers alike, and a caller refused for missing rights is told no count of records
 * (Q-1002, bundle-392 review of E1, F5, F6 and suspicion 5; design D4, amendment A3).
 *
 * ## What it prevents
 *
 * - **F5.** `unitStampPrice` worded every refusal with the count of records the change would rewrite (`changing the usual unit rewrites 412 Product
 *   records: ...`), the 403 of a caller without the knowledge admin rung too, whose route needs only the schema right: a count of records it may not
 *   read. The count is said only to a caller the rights admitted (the 429 of the heavy-call allowance); the 403 names the types, which the caller sent.
 * - **F6.** `POST /api/schema-library/groups/:group/apply` replaced a type with a library `$ref` and asked neither the usual-unit refusal nor the
 *   price: a group entry in m over an inline kg type was accepted (the stamp-only run then met `unit_not_convertible` rows and every value read as m),
 *   and a g entry converted with no price and no count in the answer. It asks what `PUT /schema` asks, in the same order, and answers `convert.unitStamps`.
 * - **Suspicion 5.** The count is of the whole space: a token holds a rung per space and no rung is limited to some records (a personal view names
 *   spaces, and no write route takes a view), so the count of a caller the rights admitted is not wider than what it may read. Held here by the
 *   count of a caller admitted on one space naming only that space's records.
 *
 * ## What is held (kg inline in each space, 37 Product records with a unit-less weight in `rights`)
 *
 * - `PUT /schema` kg to g by a token with the schema right and no knowledge right: 403, the answer carries no count; by a token over the allowance: 429, the
 *   answer carries no count either (bundle-392 final review, N8: the count was one `countDocuments` of up to two seconds per stamp on every refused retry).
 * - The group apply of an entry in m answers the refusal `PUT /schema` answers (400 `usual_unit_not_comparable`), and stores nothing.
 * - The group apply of an entry in g answers `convert.unitStamps` (kg to g), and past the allowance 429 `schema_convert_rate_limited` with nothing stored.
 *
 * Seen red on 5b01b4517, first red lines: the 403 says `rewrites 37 Product records`; the apply of the m entry answers 200.
 *
 * Run: node --test testing/standalone/every-door-prices-a-unit-change-alike-and-tells-a-refused-caller-no-count-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { callRoute } from './_vote-round-instance.mjs';

const skip = await mongoSkipReason();
const SPACES = ['rights', 'other', 'gm', 'gg', 'gr'];
const RECORDS = 37;
const AT = '2026-11-01T00:00:00.000Z';
const qty = (unit) => ({ type: 'number', carries: { kind: 'quantity', unit } });
const productIn = (unit) => ({ propertySchemas: { weight: qty(unit) } });
const metaIn = (unit) => ({ typeSchemas: { entity: { Product: productIn(unit) } } });
const entry = (name, group, unit) => ({ name, knowledgeType: 'entity', typeName: 'Product', schema: productIn(unit), schemaGroup: group, createdAt: AT, updatedAt: AT });

describe('every door prices a unit change alike, and a refused caller is told no count (real MongoDB)', { skip }, () => {
  let door, spacesRouter, libraryRouter, heavy, loader, AREAS;
  let tokens = 0;
  const token = (what) => `b392-door-${what}-${++tokens}-${Date.now()}`;
  before(async () => {
    door = await openConvertDoor({ name: 'b392price', spaces: SPACES, metaOf: () => metaIn('kg') });
    ({ spacesRouter } = await import('../../server/dist/api/spaces.js'));
    ({ schemaLibraryRouter: libraryRouter } = await import('../../server/dist/api/schema-library.js'));
    heavy = await import('../../server/dist/rate-limit/heavy-tool.js');
    loader = await import('../../server/dist/config/loader.js');
    ({ SPACE_AREAS: AREAS } = await import('../../server/dist/config/rights-shape.js'));
    loader.saveSchemaLibrary([entry('m-product', 'to-m', 'm'), entry('g-product', 'to-g', 'g')]);
    const records = (prefix) => Array.from({ length: RECORDS }, (_, i) => ({ _id: `${prefix}${i}`, name: `${prefix}${i}`, type: 'Product', properties: { weight: 300 } }));
    await door.seed('rights', 'entities', records('p'));
    await door.seed('other', 'entities', records('o').concat(records('q')));
  });
  after(async () => { await door?.close(); });

  const none = () => Object.fromEntries(AREAS.map(a => [a, 'none']));
  /** The schema right and nothing else, on `rights`: what `PUT /schema` needs. */
  const schemaWriter = () => ({ instanceAdmin: false, createSpaces: false, floor: null, perSpace: { rights: { ...none(), schema: 'write' } } });
  /** Every area at admin, and the space's admin right: a caller the price admits, bound by the allowance only. */
  const adminOf = () => ({ instanceAdmin: false, createSpaces: false, perSpace: {}, floor: Object.fromEntries(AREAS.map(a => [a, 'admin'])), spaceAdmin: { floor: true, spaces: [] } });
  const spend = (key) => { for (let i = 0; i < heavy.HEAVY_CALLS_PER_WINDOW; i++) assert.equal(heavy.consumeHeavyToolCall(key), true, 'the allowance was spent already'); };

  const put = (space, unit, rights, id) => callRoute(spacesRouter, 'put', '/:id/schema', { params: { id: space }, body: { typeSchemas: metaIn(unit).typeSchemas }, authToken: { rights, id } });
  const apply = (space, group, id) => callRoute(libraryRouter, 'post', '/groups/:group/apply', { params: { group }, body: { spaceId: space }, authToken: { rights: { instanceAdmin: true, perSpace: {} }, id } });
  const heldUnit = (space) => loader.getConfig().spaces.find(s => s.id === space)?.meta?.typeSchemas?.entity?.Product;

  it('F5: a caller with the schema right and no knowledge right is refused 403 and told no count', async () => {
    const r = await put('rights', 'g', schemaWriter(), token('schema-only'));
    assert.equal(r.code, 403, JSON.stringify(r.body));
    assert.doesNotMatch(r.body.error, new RegExp(`\\b${RECORDS}\\b`), `the 403 counts records the caller may not read: ${r.body.error}`);
    assert.doesNotMatch(r.body.error, /at least/);
    assert.match(r.body.error, /Product/, 'the refusal names the type the caller sent');
  });

  it('N8: a caller the rights admit but the allowance refuses (429) is told the types, no count: a refused retry costs the store nothing', async () => {
    const id = token('over-the-allowance');
    spend(id);
    const r = await put('rights', 'g', adminOf(), id);
    assert.equal(r.code, 429, JSON.stringify(r.body));
    assert.match(r.body.error, /rewrites Product records/, 'the 429 names the type the change would rewrite');
    assert.doesNotMatch(r.body.error, /\d+ Product records/, `the 429 counted records (a countDocuments per stamp on every refused retry): ${r.body.error}`);
    assert.deepEqual(heldUnit('rights'), productIn('kg'), 'a refused save stored something');
  });

  it('F6: the apply of a group whose entry is in m is refused as PUT /schema refuses it, and stores nothing', async () => {
    const viaPut = await put('gr', 'm', adminOf(), token('put-m'));
    assert.equal(viaPut.code, 400, JSON.stringify(viaPut.body));
    const r = await apply('gm', 'to-m', token('apply-m'));
    assert.equal(r.code, 400, `the group apply accepted a usual unit that does not compare: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.code, viaPut.body.code);
    assert.deepEqual(heldUnit('gm'), productIn('kg'), 'the refused apply stored the reference');
  });

  it('F6: the apply of a group whose entry is in g answers the unit stamp and its count, as PUT /schema does', async () => {
    const r = await apply('gg', 'to-g', token('apply-g'));
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.convert?.unitStamps?.map(u => [u.from, u.to]), [['kg', 'g']], `the apply says nothing of the stamp: ${JSON.stringify(r.body)}`);
  });

  it('F6: past the allowance the apply of that group is 429 schema_convert_rate_limited, as PUT /schema is, and stores nothing', async () => {
    const id = token('apply-over');
    spend(id);
    const viaPut = await put('gr', 'g', adminOf(), id);
    assert.equal(viaPut.code, 429, JSON.stringify(viaPut.body));
    const r = await apply('gr', 'to-g', id);
    assert.equal(r.code, 429, `the group apply converts with no price: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.code, viaPut.body.code);
    assert.deepEqual(heldUnit('gr'), productIn('kg'), 'the refused apply stored the reference');
  });
});
