/**
 * Changing a quantity's usual unit keeps what every stored value says (Q-1002, design test 3, amendment A1): `300` stored with no unit under
 * `kg` stays 300 kg after the usual unit becomes `g`, on every door that changes it.
 *
 * ## What it prevents
 *
 * A unit-less value means the usual unit of the schema it was written under. Today the change is refused; lifted with no conversion, every
 * stored unit-less weight would silently read in grams. The door adds the step `stampUnit` itself (the caller does not have to know), the
 * answer counts the records it keeps, and the run writes the old unit onto each value stored without one, in the same rewrite as its
 * converted value. A door that writes the schema without the planner (the solo PUT routes) converts through the change follower that
 * `updateSpace` announces to.
 *
 * ## What is held, through the real app
 *
 * - PATCH kg to g: 200, `convert.unitStamps` names Product.weight kg to g with `1` record counted `all`; the run writes
 *   `weight@unit: kg`, keeps `300`, and the converted value is 300000 g.
 * - MCP `schema_update`: says `1 Product records keep what they say: their weight is written as kg before the usual unit becomes g`.
 * - PUT `/schema` (the solo named route): the follower's run stamps the record.
 * - A rename and a unit change in one save (A1): `weight` to `mass`, kg to g: the record holds `mass: 300, mass@unit: kg`.
 * - Strict, kg to g with `maximum: 1000` (Q5, owner ruling P-6: tighten, accept, report): 200, the stamp counts `outOfBounds: { records: 1 }`
 *   (300 kg is 300000 g), a `unit_stamp_leaves_bounds` warning names it, and the run still writes `weight@unit: kg` (the bound it breaks is
 *   pre-existing, never introduced by the stamp). Seen red on bfdc08949: the answer carries no `outOfBounds`.
 *
 * Seen red on b8f864e95: the save is refused `carries_fixed_until_conversion`.
 *
 * Run: node --test testing/standalone/a-unit-change-keeps-what-every-value-says-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { conversionSettled } from './_conversion-settled.mjs';

const skip = await mongoSkipReason();
const SPACES = ['by-patch', 'by-mcp', 'by-put', 'by-rename', 'by-bounds'];
const qty = (unit, extra = {}) => ({ type: 'number', carries: { kind: 'quantity', unit }, ...extra });
const typesIn = (unit, name = 'weight', extra = {}) => ({ entity: { Product: { propertySchemas: { [name]: qty(unit, extra), sku: { type: 'string' } } } } });

describe('a unit change keeps what every value says (real MongoDB, through the app)', { skip }, () => {
  let door;
  before(async () => {
    door = await openConvertDoor({ name: 'b392unit', spaces: SPACES, app: true,
      metaOf: (s) => ({ ...(s === 'by-bounds' ? { validationMode: 'strict' } : {}), typeSchemas: typesIn('kg') }) });
    for (const s of SPACES) await door.seed(s, 'entities', [{ _id: `${s}-p`, name: 'Chair', type: 'Product', properties: { weight: 300 } }]);
  });
  after(async () => {
    (await door?.runModule().catch(() => null))?.stopSchemaConvertWatcher();
    await door?.close();
  });

  const stampedRecord = async (space, key = 'weight') => {
    const id = `${space}-p`;
    try {
      await conversionSettled(space, { what: `${id} to be stamped` });
      const r = await door.coll(space, 'entities').findOne({ _id: id });
      assert.ok(r?.properties?.[`${key}@unit`] !== undefined, `${id} is not stamped once the conversion work of ${space} settled`);
      return r;
    } catch (err) {
      // What the record and the run hold, so a miss says which half failed.
      const held = await door.coll(space, 'entities').findOne({ _id: id });
      const run = await door.runDoc(space);
      throw new Error(`${err.message}; record ${JSON.stringify(held?.properties)}; run ${JSON.stringify({ state: run?.state, steps: run?.steps, refused: run?.stepsRefused, counts: run?.counts, error: run?.error })}`);
    }
  };

  it('PATCH kg to g: the answer counts the record, and the run writes kg onto it with its converted value', async () => {
    const r = await door.rest('PATCH', '/api/spaces/by-patch', { meta: { typeSchemas: typesIn('g') } });
    assert.equal(r.status, 200, r.text.slice(0, 400));
    assert.deepEqual(r.body.convert?.unitStamps, [{ kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', records: 1, counted: 'all' }]);
    const held = await stampedRecord('by-patch');
    assert.deepEqual(held.properties, { weight: 300, 'weight@unit': 'kg' });
    assert.deepEqual(held._converted, { weight: 300000 });
  });

  it('MCP schema_update says how many records keep what they say', async () => {
    const r = await door.mcp('schema_update', { space: 'by-mcp', typeSchemas: typesIn('g') });
    assert.equal(r.isError, false, r.text.slice(0, 400));
    assert.match(r.text, /1 Product records keep what they say: their weight is written as kg before the usual unit becomes g/);
    assert.deepEqual((await stampedRecord('by-mcp')).properties, { weight: 300, 'weight@unit': 'kg' });
  });

  it('PUT /schema (the solo named route) converts through the change follower', async () => {
    const r = await door.rest('PUT', '/api/spaces/by-put/schema', { typeSchemas: typesIn('g') });
    assert.ok(r.status < 300, r.text.slice(0, 400));
    assert.deepEqual((await stampedRecord('by-put')).properties, { weight: 300, 'weight@unit': 'kg' });
  });

  it('a rename and a unit change in one save land the stamp on the new name (A1)', async () => {
    const r = await door.rest('PATCH', '/api/spaces/by-rename', {
      meta: { typeSchemas: typesIn('g', 'mass') }, typeSchemasMode: 'replace',
      convertRecords: { steps: [{ op: 'renameProperty', kind: 'entity', type: 'Product', from: 'weight', to: 'mass' }] },
    });
    assert.equal(r.status, 200, r.text.slice(0, 400));
    const held = await stampedRecord('by-rename', 'mass');
    assert.deepEqual(held.properties, { mass: 300, 'mass@unit': 'kg' });
    assert.deepEqual(held._converted, { mass: 300000 });
  });

  it('strict, kg to g with maximum 1000: the answer counts the record out of bounds and warns, and the run still stamps it (Q5)', async () => {
    const r = await door.rest('PATCH', '/api/spaces/by-bounds', { meta: { typeSchemas: typesIn('g', 'weight', { maximum: 1000 }) } });
    assert.equal(r.status, 200, r.text.slice(0, 400));
    assert.deepEqual(r.body.convert?.unitStamps?.[0]?.outOfBounds, { records: 1, counted: 'all' }, JSON.stringify(r.body.convert));
    const warning = (r.body.warnings ?? []).find(w => w.code === 'unit_stamp_leaves_bounds');
    assert.ok(warning, `no unit_stamp_leaves_bounds warning: ${JSON.stringify(r.body.warnings)}`);
    assert.equal(warning.records, 1);
    assert.deepEqual((await stampedRecord('by-bounds')).properties, { weight: 300, 'weight@unit': 'kg' });
  });
});
