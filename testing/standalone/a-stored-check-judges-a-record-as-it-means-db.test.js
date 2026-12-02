/**
 * The stored-data schema check (`POST /api/spaces/:id/validate-schema`, the `schema_validate` tool) judges a stored record as it MEANS (Q-1002,
 * bundle-392 final review, N7; design-rev Q5, amendment A4).
 *
 * ## What it prevents
 *
 * `walkStored` judged each stored record's bare number against the schema it checks (`against: 'current'`, the default). A kg-era `weight: 2` under a
 * declaration in g with `minimum: 10` was listed as a violation although it means 2000 g, and a real break of `maximum: 1000` (2000 g) was missed. Every
 * other reader of a stored record's bounds reads it through its era (`meantRecord` over `eraResolverUnder`, the one reader); the check reads the page's
 * records the same way, under the meta it checks (the stored one, or the proposed one: a proposed unit change reads the era against the proposal).
 *
 * ## What is held (strict space, weight kg then g, a stored row on the kg variation's stamp)
 *
 * - `minimum: 10` g: the check lists nothing for the row (2000 g).
 * - `maximum: 1000` g: the check lists the maximum (2000 g).
 *
 * Seen red on b8de31675, first red line: the check lists `minimum` for a record that means 2000 g.
 *
 * Run: node --test testing/standalone/a-stored-check-judges-a-record-as-it-means-db.test.js (test Mongo, after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openConvertDoor } from './_schema-convert.mjs';
import { callRoute } from './_vote-round-instance.mjs';
import { waitForValue } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const SPACES = ['vmin', 'vmax'];
const BOUND = { vmin: { minimum: 10 }, vmax: { maximum: 1000 } };
const typesIn = (unit, extra = {}) => ({ validationMode: 'warn', typeSchemas: { entity: { Product: { propertySchemas: { weight: { type: 'number', carries: { kind: 'quantity', unit }, ...extra } } } } } });

describe('the stored-data check judges a record as it means (real MongoDB)', { skip }, () => {
  let door, spacesRouter, AREAS;
  before(async () => {
    door = await openConvertDoor({ name: 'b392validate', spaces: SPACES, metaOf: () => typesIn('kg') });
    ({ spacesRouter } = await import('../../server/dist/api/spaces.js'));
    ({ SPACE_AREAS: AREAS } = await import('../../server/dist/config/rights-shape.js'));
    for (const s of SPACES) {
      const fpKg = door.fp(s);
      await waitForValue(() => door.mongo.col(door.spaceCollection(s, 'schemaSnapshots')).findOne({ _id: fpKg }), 10_000, 50, undefined, { what: `the kg snapshot of ${s}` });
      await door.seed(s, 'entities', [{ _id: 'r', name: 'R', type: 'Product', properties: { weight: 2 }, schemaFingerprint: fpKg }]);
      door.setMeta(s, typesIn('g', BOUND[s]));
    }
  });
  after(async () => { await door?.close(); });

  const check = async (space) => {
    // Every area at admin on every space: the rights that reach the space (`readSpacesOfRequest`) and may read its values.
    const rights = { instanceAdmin: false, createSpaces: false, perSpace: {}, floor: Object.fromEntries(AREAS.map(a => [a, 'admin'])), spaceAdmin: { floor: true, spaces: [] } };
    const r = await callRoute(spacesRouter, 'post', '/:id/validate-schema', {
      params: { id: space }, body: {}, authToken: { rights, id: `b392-validate-${space}-${Date.now()}` },
    });
    assert.equal(r.code, 200, JSON.stringify(r.body));
    assert.equal(r.body.checked?.entities?.checked, 1, `the check read no stored record: the premise is gone (${JSON.stringify(r.body).slice(0, 300)})`);
    return (r.body.violations ?? []).flatMap(v => v.violations.map(x => x.code));
  };

  it('minimum 10 g: a kg-era 2 is 2000 g and is listed as nothing', async () => {
    assert.deepEqual(await check('vmin'), [], 'the check listed a record that means 2000 g as under the minimum: it was judged as 2 g');
  });

  it('maximum 1000 g: a kg-era 2 is 2000 g and is listed as over the maximum', async () => {
    assert.deepEqual(await check('vmax'), ['maximum'], 'the check missed a record that means 2000 g: it was judged as 2 g');
  });
});
