/**
 * Every door that stores a typed record's properties reaches the companion check and the one verdict, and is covered by a companion-key
 * test (Q-995, plan D-92).
 *
 * ## The rule
 *
 * The doors are derived, never listed: every mounted route and every registered tool, with the tool calls and space acts their walks
 * follow, and every storing write on a record collection (`recordStoringDoors`, `_record-storing-doors.mjs`). A door that reaches a write
 * storing properties (a write not in `PROPERTYLESS_WRITES`) must
 * 1. reach `validatePropertiesAgainstSchema`, where the companion rows are raised (Q-993);
 * 2. reach `applyValidation`, the one verdict, which refuses a companion row in every mode (a door that decided the mode itself would store
 *    in `off` what every other door refuses);
 * 3. be a row of `DOORS` (a test drives it) or of `RIDES` (it rides a covered door's writer), in `_companion-key-door-table.mjs`.
 * A table row that matches no derived door is stale and fails. Floors keep a broken derivation from passing everything.
 *
 * ## Seen red
 *
 * In memory, over the real sources plus one synthetic file: a tool that stores an entity, calls `validateEntity` and tests
 * `validationMode` itself is found ("reaches no verdict"); a route that validates through the classifier and is in neither table is found
 * ("not covered"); a `DOORS` row for a route that does not exist is found stale.
 *
 * ## Its time alone
 *
 * Alone it takes 21 s (measured 2026-12-04). That is the slower of two runs, 17 s and 20 s. The three judgements (the real tree and the two seen-red indexes)
 * each walk every door (`recordStoringDoors`), and the walks were the cost: 11 of the 12 s of a judgement, 47 and 52 s for the file on
 * the same machine before the call graph kept each body's call scan (`scansOf`, `_call-graph.mjs`).
 *
 * Run: node --test testing/standalone/every-properties-writer-validates-companions.test.js   (needs `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { indexSources } from './_call-graph.mjs';
import { mountedRoutes } from './_routes.mjs';
import { SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';
import { recordStoringDoors, readSources, PROPERTYLESS_WRITES } from './_record-storing-doors.mjs';
import { DOORS, RIDES } from './_companion-key-door-table.mjs';

const CARRIER = ':validatePropertiesAgainstSchema';
const VERDICT = ':applyValidation';

/** The judgement over any index and tables: what each properties-writing door lacks, and which table rows are stale. */
function judgeDoors({ index, routes, doors = DOORS, rides = RIDES }) {
  const all = recordStoringDoors({ index, routes }).doors;
  const writers = all.filter(d => d.writes.some(w => !(w.site.key in PROPERTYLESS_WRITES)));
  const reachesKey = (d, suffix) => [...d.seen].some(k => k.endsWith(suffix));
  const findings = [];
  for (const d of writers) {
    if (!reachesKey(d, CARRIER)) findings.push(`${d.label}: reaches no companion check (validatePropertiesAgainstSchema)`);
    else if (!reachesKey(d, VERDICT)) findings.push(`${d.label}: reaches no verdict (applyValidation)`);
    if (!Object.hasOwn(doors, d.label) && !Object.hasOwn(rides, d.label)) findings.push(`${d.label}: not covered (in neither DOORS nor RIDES)`);
  }
  const labels = new Set(writers.map(d => d.label));
  const stale = [...Object.keys(doors), ...Object.keys(rides)].filter(l => !labels.has(l));
  const badRides = Object.entries(rides).filter(([, r]) => !Object.hasOwn(doors, r.rides) || typeof r.why !== 'string' || r.why.trim().length < 20)
    .map(([l, r]) => `${l} rides ${r.rides}`);
  return { writers, findings, stale, badRides };
}

const ROUTES = mountedRoutes();
const INDEX = indexSources(readSources(), { functionFloor: 500, label: SERVER_CODE_ROOTS.join(', ') });
const RESULT = judgeDoors({ index: INDEX, routes: ROUTES });

describe('the derivation works', () => {
  it('found the doors (floors)', () => {
    assert.ok(RESULT.writers.length >= 70, `only ${RESULT.writers.length} door(s) store properties — the derivation broke`);
    assert.ok(Object.keys(DOORS).length >= 20, 'the covered doors shrank below the floor');
  });
});

describe('every properties writer reaches the companion check and the verdict, and is covered', () => {
  it('on the real tree', () => {
    assert.deepEqual(RESULT.findings, [], RESULT.findings.join('\n'));
  });
  it('no table row is stale, and every ride names a covered door and a reason', () => {
    assert.deepEqual(RESULT.stale, [], 'rows matching no derived properties-writing door');
    assert.deepEqual(RESULT.badRides, []);
  });
});

describe('seen red: the same judgement over an index with a door added', () => {
  const NEW_TOOL = 'server/src/mcp/tools/zz-companion-door.ts';
  const NEW_ROUTE = 'server/src/api/zz-companion-door.ts';
  function judge({ file, text, route, doors, rides }) {
    const sources = readSources();
    sources.set(file, text);
    const index = indexSources(sources, { functionFloor: 500, label: 'server/src plus a synthetic door' });
    const routes = [...ROUTES];
    if (route) {
      const at = stripComments(text).indexOf(route.registration);
      assert.ok(at > -1, 'the synthetic route registration was not found in its own source');
      routes.push({ method: route.method, path: route.path, file, at });
    }
    return judgeDoors({ index, routes, doors, rides });
  }
  // Flush left: the index finds a top-level `const x = {` only at the start of a line.
  const STORE_ENTITY = `await col(spaceCollection(ctx.args.space, 'entities')).updateOne({ _id: ctx.args.id }, { $set: { properties: ctx.args.properties } });`;

  it('a tool that validates and decides the mode itself is found: it reaches no verdict', () => {
    const text = [
      `import { col } from '../../db/mongo.js';`,
      `import { spaceCollection } from '../../db/space-collection.js';`,
      `import { validateEntity, getSpaceMeta } from '../../spaces/schema-validation.js';`,
      'export const zzCompanionTool = {',
      `  name: 'zz_companion_door',`,
      '  async handle(ctx) {',
      '    const meta = getSpaceMeta(ctx.args.space);',
      `    const rows = validateEntity(meta, { name: 'n', type: 't', properties: ctx.args.properties });`,
      `    if (meta.validationMode === 'strict' && rows.length > 0) throw new Error('refused');`,
      `    ${STORE_ENTITY}`,
      '  },',
      '};',
      '',
    ].join('\n');
    const r = judge({ file: NEW_TOOL, text, rides: { ...RIDES, 'MCP zz_companion_door': { rides: 'MCP save_entity', why: 'a planted door that decides the mode itself' } } });
    assert.ok(r.findings.includes('MCP zz_companion_door: reaches no verdict (applyValidation)'), r.findings.join('\n'));
  });

  it('a route that validates through the classifier and is in neither table is found: not covered', () => {
    const text = `
      import { Router } from 'express';
      import { col } from '../db/mongo.js';
      import { spaceCollection } from '../db/space-collection.js';
      import { classifyFactUpsertAgainst } from '../brain/write-validation.js';
      export const zzRouter = Router();
      zzRouter.post('/api/zz-companion-door', async (req, res) => {
        const check = classifyFactUpsertAgainst(undefined, null, { type: 't', properties: req.body.properties });
        if (check.blocked) { res.status(400).json({}); return; }
        await col(spaceCollection(req.body.space, 'facts')).insertOne({ properties: req.body.properties });
        res.json({});
      });
    `;
    const r = judge({ file: NEW_ROUTE, text, route: { method: 'POST', path: '/api/zz-companion-door', registration: 'zzRouter.post(' } });
    assert.ok(r.findings.includes('POST /api/zz-companion-door: not covered (in neither DOORS nor RIDES)'), r.findings.join('\n'));
    assert.ok(!r.findings.some(f => f.startsWith('POST /api/zz-companion-door: reaches no')), 'the classifier reaches the check and the verdict');
  });

  it('a DOORS row for a route that does not exist is stale', () => {
    const r = judgeDoors({ index: INDEX, routes: ROUTES, doors: { ...DOORS, 'POST /api/zz-gone': 'rest-create-entity' } });
    assert.deepEqual(r.stale, ['POST /api/zz-gone']);
  });
});
