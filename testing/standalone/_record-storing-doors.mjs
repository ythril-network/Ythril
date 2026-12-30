/**
 * The doors that store a typed record, derived from the code: every mounted route (`_routes.mjs`), every tool object of the index with
 * the dispatch it is reached through, the tool calls and space acts a door's walk follows, and every storing write on a record
 * collection (`_record-writes.mjs`). Extracted at its second site (Q-995): `every-door-that-stores-a-record-reaches-a-validator` asks
 * whether each door reaches a validator of its kind, `every-properties-writer-validates-companions` whether it reaches the companion check
 * and the one verdict and is tested.
 *
 * ## What it prevents
 *
 * A hand list of doors: a door added next year is absent from it and passes every gate that reads it. Here the doors come from the route
 * table and the tool registry, so a new door is judged without anyone editing a list.
 *
 * Pure over an index: the same function judges the real tree and an index with a synthetic door added (each gate's seen-red cases).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { toolHandlerRoot, routeHandlerRoots, walkFrom, pathTo, spaceActBodies, spaceActBodyEdges } from './_call-graph.mjs';
import { recordWrites } from './_record-writes.mjs';
import { validationEntryPoints, callsOf } from './_validation-entry-points.mjs';
import { DISPATCH_SOURCES } from './_tool-dispatch.mjs';
import { trackedSources, REPO_ROOT, SERVER_CODE_ROOTS } from './_sources.mjs';

const { BRAIN_COLLECTIONS } = await import('../../server/dist/config/types.js');
const { COLLECTION_METHOD_EFFECT } = await import('../../server/dist/db/record-write-observer.js');
export const ENTRY_POINTS = await validationEntryPoints();

/** The methods that store content: the observer's writes, less the ones that only delete. */
export const STORING = Object.entries(COLLECTION_METHOD_EFFECT)
  .filter(([, e]) => typeof e === 'object' && e.write && !e.initializes)
  .map(([m]) => m)
  .filter(m => !/^initialize/.test(m));

/**
 * kind word (`Entity`) -> the collection it is validated for (`entities`), derived: the validator `validate<Kind>` governs
 * the BRAIN collection whose name begins with the kind's first four letters, lowercased. Thrown on none or on two, so a
 * rename that breaks the correspondence is a failure here and not a door that silently stopped being governed.
 */
function kindCollections() {
  const out = new Map();
  for (const v of ENTRY_POINTS.validators) {
    const kind = v.replace(/^validate/, '');
    const stem = kind.slice(0, 4).toLowerCase();
    const hits = BRAIN_COLLECTIONS.filter(c => c.startsWith(stem));
    assert.equal(hits.length, 1, `validator ${v}: expected exactly one BRAIN collection starting '${stem}', found ${hits.length} (${hits})`);
    out.set(kind, hits[0]);
  }
  return out;
}
export const KIND_COLLECTION = kindCollections();
export const GOVERNED = new Set(KIND_COLLECTION.values());

/** The sources, as `moduleIndex` reads them (tracked and untracked), keyed by repo path — so a test can add a file in memory. */
export function readSources() {
  const files = trackedSources(SERVER_CODE_ROOTS, { untracked: true });
  return new Map(files.map(f => [f, readFileSync(join(REPO_ROOT, f), 'utf8')]));
}

/**
 * Every door, with its walk and the storing writes on a governed (or computed) collection it reaches.
 *
 * @param {{ index: object, routes: object[] }} o
 * @returns {{ doors: Array<{ label, kind, roots, seen: Set<string>, parent, validatedKinds: Set<string>, writes: Array<{ site, path }> }>, records, acts }}
 */
export function recordStoringDoors({ index, routes }) {
  // The route roots FIRST: resolving a route's inline handler indexes its closure, and the writes are attributed over the index as it then
  // stands (computed the other way round, a synthetic route's inline handler held writes no door reached).
  const routeRoots = routes.map(r => routeHandlerRoots(index, r));
  const records = recordWrites(index, { collections: BRAIN_COLLECTIONS, floors: { space: 150 }, recordFloor: 50 });
  const dispatchRoots = [...index.bodies.keys()].filter(k => DISPATCH_SOURCES.some(f => k === `${f}:callTool`));
  assert.ok(dispatchRoots.length > 0, 'the tool dispatch (callTool) is not in the index — re-anchor');
  const toolObjects = [...index.objects.values()].filter(o => o.strings.get('name') && index.bodies.has(`${o.file}:${o.name}.handle`));
  const dispatchedTools = entry => [...entry.body.matchAll(/\bcallTool\s*\(\s*\{\s*name:\s*['"]([a-z_]+)['"]/g)]
    .map(m => { try { return toolHandlerRoot(index, m[1]); } catch { return null; } }).filter(Boolean);
  // A door that registers a space act reaches the runner, and the runner calls the body its entry's kind names: the walk follows
  // the dispatch into every body (`spaceActBodies`), or the writes a body does would be read as no door's.
  const acts = spaceActBodies(index);
  const actEdges = spaceActBodyEdges(acts);
  const edges = entry => [...dispatchedTools(entry), ...actEdges(entry)];

  const doors = [
    ...routes.map((r, i) => ({ label: `${r.method} ${r.path}`, kind: 'route', roots: routeRoots[i] })),
    ...toolObjects.map(t => ({ label: `MCP ${t.strings.get('name')}`, kind: 'tool', roots: [`${t.file}:${t.name}.handle`, ...dispatchRoots] })),
  ];
  for (const door of doors) {
    const { seen, parent } = walkFrom(index, door.roots, { closures: true, edges });
    // The kinds of validator this door reaches, by name: `Entity` for `validateEntity(` or `classifyEntityUpsertAgainst(`.
    const validatedKinds = new Set();
    for (const key of seen) {
      for (const call of callsOf(ENTRY_POINTS.all, index.bodies.get(key).body)) {
        for (const kind of KIND_COLLECTION.keys()) if (call.includes(kind)) validatedKinds.add(kind);
      }
    }
    const writes = [];
    for (const key of seen) {
      for (const s of records.byKey.get(key) ?? []) {
        if (!STORING.includes(s.op)) continue;
        if (s.collection != null && !GOVERNED.has(s.collection)) continue;
        writes.push({ site: s, path: pathTo(parent, key) });
      }
    }
    Object.assign(door, { seen, parent, validatedKinds, writes });
  }
  return { doors, records, acts };
}

/**
 * Writes to a governed (or computed) collection that store nobody's caller-chosen properties, and why. Keyed `path:function`. Read by both
 * gates: a door whose every write is one of these stores no properties. A row no door reaches fails the validator gate (stale).
 */
export const PROPERTYLESS_WRITES = {
  'server/src/files/derived-fields.ts:writeDerivedFields':
    'the one writer of a derived field. A door reaches it through `embedArrivedFiles`, which gives a file this instance suppresses its own '
    + '`matchedText` after the arrival writer stored the row (Q-262): a local derived field of a row already held; no property is written',
  'server/src/brain/forks.ts:resolveOrphan':
    'Review keeps an orphaned fork: the stored row is unmarked (`forkOf` removed) or an edge re-keyed onto its own identity, its properties untouched',
  'server/src/sync/resolved-elsewhere.ts:writeResolvedElsewhere':
    'the decision mark on a fork row (Q-624 §9a): a local-only field (`_resolvedElsewhere`) on a row already held; no property is written',
  'server/src/brain/suppression-sweep.ts:sweepSuppressedVectors':
    'a network\'s meta change that turns suppression on removes the stored VECTORS of what it now suppresses: derived, local '
    + 'fields (`embedding`, `embeddingModel`) of records already held; no property is written',
  'server/src/brain/write-plan/commit.ts:clearStaleWriteGuard':
    'builds the edges\' write-guard index and `$unset`s `_functionalGuard`, a local-only field (`WRITE_GUARD_FIELDS`), on edges '
    + 'already held; no property is written',
  'server/src/spaces/_shared.ts:repairStaleSpaceIdsReporting':
    'space creation reached from membership gossip repairs a stale `spaceId` on records already stored: one field, no property',
  'server/src/sync/positions-owed.ts:carryRows':
    'the first carry: the carry and the repair of a space\'s positions (bundle-81): `pos`, `posAtSeq` and `writtenHere` on rows already held, local-only fields no peer overwrites; no property is written and no row is created',
  'server/src/sync/positions-owed.ts:repairRows':
    'the repair: the carry and the repair of a space\'s positions (bundle-81): `pos`, `posAtSeq` and `writtenHere` on rows already held, local-only fields no peer overwrites; no property is written and no row is created',
  'server/src/sync/delivered-by-backfill.ts:stampCollection':
    'the one-time stamp of who delivered rows stored before `deliveredBy` existed: a local-only field on rows already held',
  'server/src/db/restore.ts:backupLoader':
    'the restore act\'s body loads a backup into a space it has just emptied: what it stores is the backup\'s records as they were, '
    + 'which the space held and validated when they were written; the operator who restores chose the whole of it (a restore, like '
    + 'an import, keeps what it was given). Reached through the runner\'s dispatch, by every door that can start a space act',
  'server/src/brain/chrono-redaction.ts:redactLapsedChronoContent':
    'the retention sweep REMOVES the content of a chrono entry whose window passed and stamps the redaction marks: no caller-chosen '
    + 'property is written (it is reached from the boot walk, which a setup route starts)',
  // Review's fork resolve (bundle-81 slice I4) points the edges of a fork at its parent: the stored edge, carried across under the id its new
  // endpoints derive. The parent it writes is a fact edit through `updateFact`, which validates (the door's validator of its own kind).
  'server/src/brain/relink-references.ts:relinkEdgesOfRecord':
    'moves the stored edges of a record that is deleted in favour of another onto it, in place where the re-key declines: only `from`/`to` change, '
    + 'no caller-chosen property is written, and an edge keeps the properties it was validated with',
  'server/src/brain/edge-rekey.ts:rekeyEdges':
    'moves a stored edge to the id its endpoints derive: the document is carried across, so no caller-chosen property is written; the doors that '
    + 'change an edge\'s label or endpoints validate it themselves before they reach this',
  'server/src/brain/forks.ts:remintForks':
    'stores a fork again under the id its subject\'s new id derives: the stored row is carried across, and what a caller may change in it is typed '
    + 'as an edge\'s identity fields (`EdgeIdentityPatch`, which refuses `properties`), so no caller-chosen property is written',
  'server/src/rdf/triple-index/store.ts:applyRecordChanges':
    'the triple index (Q-764) states records already stored as statements, counts and record rows, in the collections the caller names '
    + '(the live ones, or a rebuild\'s own before its swap): it derives an index, and stores no record and no property',
  'server/src/rdf/triple-index/terms.ts:termIds':
    'the triple index dictionary (Q-764): term rows in the collection the caller names; it stores no record and no property',
  'server/src/files/rekey-rows.ts:rekeyRows':
    'moves the derived rows of a FILE to a new path (a file move): a re-key of rows no door authors, whatever collection the '
    + 'caller names; it writes no entity, edge, fact or chrono property',
};
