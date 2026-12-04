/**
 * `buildSchemaSummary` reaches a door an agent reads: the meta route and `space_meta` (Q-775, B-775-3).
 *
 * ## What it prevents
 *
 * The summary of a space's declarations for agents had no production caller since fcba3ed7b. Its tests went on pinning its output
 * (`label-readings-are-computed-once-per-schema-version.test.js`), so a text nobody could read stayed green. A function written for a reader
 * is only alive while a door reaches it: this gate derives that by call graph, from every mounted route and every registered MCP tool.
 *
 * ## What holds
 *
 * - `GET /api/spaces/:id/meta` and MCP `space_meta` reach `buildSchemaSummary` (`_call-graph.mjs`, closures followed).
 * - Every function that calls it hands it the hierarchy from `hierarchyOf`, the direct parents `typeHierarchy` answers, so the summary never
 *   walks the meta a second time; and the summary prints the parents of the hierarchy it is handed (a planted hierarchy shows).
 * - Mutation: the call renamed in a copy of the sources is found unreached, so the walk reads the call it reports.
 *
 * Run: node --test testing/standalone/buildSchemaSummary-reaches-a-door.test.js   (reads server/src; the planted case needs the server build)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempInstanceDir, removeInstanceDir } from './_vote-round-instance.mjs';
import { indexSources, toolHandlerRoot, routeHandlerRoots, walkFrom, callsIn } from './_call-graph.mjs';
import { mountedRoutes } from './_routes.mjs';
import { trackedSources, REPO_ROOT, SERVER_CODE_ROOTS } from './_sources.mjs';

const TARGET = 'server/src/spaces/schema-validation.ts:buildSchemaSummary';
const WANTED = ['GET /api/spaces/:id/meta', 'MCP space_meta'];

const SOURCES = new Map(trackedSources(SERVER_CODE_ROOTS, { untracked: true }).map(f => [f, readFileSync(join(REPO_ROOT, f), 'utf8')]));

/** The doors (route and tool labels) whose handler reaches the summary, over `sources`. */
function doorsReaching(sources) {
  const index = indexSources(sources);
  assert.ok(index.bodies.has(TARGET), `${TARGET} is not in the index: the summary moved; re-anchor this gate`);
  const toolObjects = [...index.objects.values()].filter(o => o.strings.get('name') && index.bodies.has(`${o.file}:${o.name}.handle`));
  const doors = [
    ...mountedRoutes().map(r => ({ label: `${r.method} ${r.path}`, roots: routeHandlerRoots(index, r) })),
    ...toolObjects.map(t => ({ label: `MCP ${t.strings.get('name')}`, roots: [`${t.file}:${t.name}.handle`] })),
  ];
  return { index, doors: doors.filter(d => walkFrom(index, d.roots, { closures: true }).seen.has(TARGET)).map(d => d.label) };
}

const { index, doors: DOORS } = doorsReaching(SOURCES);
/** Every indexed body outside the summary's own module that calls it by name. */
const CALLERS = [...index.bodies.entries()].filter(([key, e]) => key !== TARGET && callsIn(e.body).has('buildSchemaSummary')).map(([key, e]) => ({ key, ...e }));

describe('buildSchemaSummary reaches a door', () => {
  it('the meta route and space_meta reach it', () => {
    assert.deepEqual(WANTED.filter(w => !DOORS.includes(w)), [], `buildSchemaSummary is reached by ${DOORS.join(', ') || 'no door'}`);
  });

  it('every caller hands it the hierarchy hierarchyOf answers, never a walk of its own', () => {
    assert.ok(CALLERS.length > 0, 'no body calls buildSchemaSummary');
    for (const c of CALLERS) {
      // The hierarchy is handed in as `hierarchyOf(...)` itself, or as a name this body bound from `hierarchyOf(...)` (built once, handed to the
      // summary and to the answer beside it: Q-775 review F4).
      const second = c.body.match(/buildSchemaSummary\(\s*[\w.]+\s*,\s*(hierarchyOf\(|(\w+)\s*\))/);
      assert.ok(second, `${c.key} calls buildSchemaSummary without the hierarchy hierarchyOf answers`);
      if (second[2] !== undefined) {
        assert.match(c.body, new RegExp(`\\bconst\\s+${second[2]}\\s*=\\s*hierarchyOf\\(`), `${c.key} hands buildSchemaSummary '${second[2]}', which is not bound from hierarchyOf`);
      }
    }
  });

  it('the call renamed in a copy is found unreached (seen red)', () => {
    const copy = new Map(SOURCES);
    for (const c of CALLERS) copy.set(c.file, copy.get(c.file).replace(/\bbuildSchemaSummary\(/g, 'buildSchemaSummaryGone('));
    assert.deepEqual(WANTED.filter(w => doorsReaching(copy).doors.includes(w)), [], 'a door still reaches the summary with its call gone');
  });
});

describe('the summary prints the parents of the hierarchy it is handed', () => {
  let validation, dir;
  after(() => removeInstanceDir(dir));
  before(async () => {
    // The root the server modules read when they load: a folder of this run's own, never a path of the machine the test was written on.
    dir = tempInstanceDir('ythril-summary-gate-');
    validation = await import('../../server/dist/spaces/schema-validation.js');
  });

  it('a planted parent shows, the meta\'s own relation does not', () => {
    const meta = validation.resolveMetaRefs({ rdf: { enabled: true }, typeSchemas: { entity: { Animal: {}, Cat: { subTypeOf: ['Animal'] } } } });
    const planted = { entity: { Cat: { parents: ['Planted'], children: [], equivalents: [], disjointWith: [] } } };
    const summary = validation.buildSchemaSummary(meta, planted);
    assert.match(summary, /Cat \(subTypeOf Planted\)/, summary);
    assert.doesNotMatch(summary, /subTypeOf Animal/, `the summary walked the meta instead of reading the hierarchy: ${summary}`);
  });

  // Q-775 review S2: the summary is part of `space_meta`'s own answer, so a closing line sending the reader to `space_meta` for more sent it to
  // the call it had just made.
  it('it does not send the reader to space_meta, whose answer it is part of', () => {
    const meta = validation.resolveMetaRefs({ typeSchemas: { entity: { Person: {} }, edge: { owns: { inverseOf: 'ownedBy' } } } });
    const summary = validation.buildSchemaSummary(meta, undefined);
    assert.match(summary, /Entity types: Person/, summary);
    assert.doesNotMatch(summary, /space_meta/, `the summary names the call that answers with it: ${summary}`);
  });
});
