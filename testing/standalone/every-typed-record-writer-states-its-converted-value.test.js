/**
 * Every function that writes a typed record collection (entities, facts, chrono, edges) states the record's converted quantities
 * (`_converted`, Q-992) — it reaches `convertedOp` or `convertedOf` — or is named below with the reason it need not.
 *
 * ## What it prevents
 *
 * The converted value is what filters, sorts and min/max rules compare. It stays right only because every writer that changes a
 * record's properties or type computes it from the meta its schema check used and sets it in the same write. A writer that forgets
 * leaves a record that filters wrongly with no error: no test of filtering would name the writer, so this one does.
 *
 * ## What is derived
 *
 *  - **The collections** from `PLAN_KINDS` (`brain/write-plan/types.ts`), the table the commit itself reads: the four kinds' own collections.
 *  - **The sites** from `_record-writes.mjs` over every server source; a site whose collection is computed is held too.
 *  - **Reach** by the call graph (`walkFrom`) from each writer, so a writer that states the value through a helper is credited.
 *  - **The planners**: the commit writes what a plan carries, so it is exempt, and each planner must call `convertedOp` in its OWN body
 *    (its converge), beside `finishInsert` (every insert); a reach through `finishInsert` alone would credit a converge that forgot.
 *
 * ## Seen red
 *
 * Red on 2ae64541e: `convertedOp` and `convertedOf` do not exist, and every writer below is unclaimed. Proved inside the test: with the
 * converted module cut out of the index a writer is unclaimed (`updateFact` among them), and an exemption planted for a function that
 * writes nothing is reported stale.
 *
 * Run: node --test testing/standalone/every-typed-record-writer-states-its-converted-value.test.js (after `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { moduleIndex, walkFrom, callsIn } from './_call-graph.mjs';
import { recordWrites } from './_record-writes.mjs';
import { SERVER_CODE_ROOTS } from './_sources.mjs';

const { PLAN_KINDS } = await import('../../server/dist/brain/write-plan/types.js');

const MODULE = 'server/src/brain/converted-values.ts';
const STATES = [`${MODULE}:convertedOp`, `${MODULE}:convertedOf`];
const COMMIT = 'server/src/brain/write-plan/commit.ts';

/** Each planner, whose own body holds its converge, and the insert step every planner ends in. */
const PLANNERS = [
  'server/src/brain/write-plan/plan-entity.ts:planEntity',
  'server/src/brain/write-plan/plan-fact.ts:planFact',
  'server/src/brain/write-plan/plan-chrono.ts:planChrono',
  'server/src/brain/write-plan/plan-edge.ts:planEdge',
  'server/src/brain/write-plan/plan-steps.ts:finishInsert',
];

/**
 * Every typed-collection writer that need not state the value, with why. Keyed `path:function`; an entry that no longer writes a typed
 * collection, or that now states the value itself, is stale and fails.
 */
const EXEMPT = {
  // The commit and the group commit write what a plan carries; the planners state the value (the planner case below).
  [`${COMMIT}:writeStage`]: 'writes the plans; each planner stated the value in the plan (`plan.set` / the insert document)',
  [`${COMMIT}:clearStaleWriteGuard`]: 'removes a stale write guard (`_functionalGuard`) alone; no property or type changes',
  // Deletes: no row is left to hold a value.
  'server/src/brain/tombstones.ts:removeWithTombstones': 'delete: rows deleted by id, each with its tombstone',
  'server/src/sync/tombstone-apply.ts:applyPeerTombstones': 'delete: a peer\'s tombstones remove their records',
  'server/src/sync/tombstone-apply.ts:cascadeToForks': 'delete: an applied tombstone removes its subject\'s forks',
  'server/src/sync/repeated-versions.ts:dropRepeatedVersions': 'delete: open versions of a chrono entry that say what stands beside them',
  'server/src/brain/candidate-prune.ts:pruneCandidateCollection': 'delete: prunes candidate rows (a computed collection name)',
  'server/src/spaces/lifecycle.ts:wipeSpaceUnqueued': 'delete: the space wipe',
  // In place, with neither properties nor type changed.
  'server/src/brain/relink-references.ts:relinkEdgesOfRecord': 'moves an edge\'s ends in place; its label and properties, all the value reads, are unchanged',
  'server/src/brain/edge-rekey.ts:rekeyEdges': 'carries the caller\'s value: the relabel states its new one in `alsoSet` (updateEdgeById) from the pair its check used, and the re-key restates it from the meta in force when it lands (`convertedFrom`); a move of the ends keeps the stored one under an unchanged label; `rekeyedRow` drops any other',
  'server/src/brain/forks.ts:remintForks': 'a fork row under a new id, its body unchanged; a fork is an unchosen version with no value of its own: the sweep leaves fork rows out of both passes (CHOSEN_VERSION_ROWS) and Review\'s keep-writer states the value of a body when it is chosen',
  'server/src/brain/schema-convert-record.ts:stampQuietly': 'the schema stamp alone on a conforming record; a meta change restamps through the sweep',
  'server/src/brain/retyped-entity-edges.ts:unstampEdgesOfRetypedEntity': 'removes the schema stamp of edges whose end was re-typed; an edge\'s value reads its own label and properties only',
  'server/src/brain/chrono-redaction.ts:redactLapsedChronoContent': 'clears content text of a lapsed window; properties and type stay',
  'server/src/sync/stored-dates.ts:turnRows': 'the dates of a stored chrono entry in the standard form; properties and type stay',
  // Local-only fields of rows already held.
  'server/src/brain/chrono-redaction.ts:backfillTypedExpiry': 'a retention stamp (local-only)',
  'server/src/brain/retention-stamp-heal.ts:healStoredStamps': 'a retention stamp (local-only)',
  'server/src/brain/suppression-sweep.ts:sweepSuppressedVectors': 'removes vectors (derived)',
  'server/src/files/derived-fields.ts:writeDerivedFields': 'a vector and its text (derived)',
  'server/src/sync/delivered-by-backfill.ts:stampCollection': 'the delivery stamp (local-only)',
  'server/src/sync/positions-owed.ts:carryRows': 'positions (local-only)',
  'server/src/sync/positions-owed.ts:repairRows': 'positions and the written-here bit (local-only)',
  'server/src/sync/offered-again.ts:offerAgain': 'positions (local-only)',
  'server/src/sync/positions-rollback.ts:rollBackPositions': 'the rollback tool removes local fields; no instance is up',
  'server/src/sync/positions-rollback.ts:rollBackForks': 'the rollback tool discards forks 5.6 cannot read; no instance is up',
  'server/src/sync/resolved-elsewhere.ts:writeResolvedElsewhere': 'the decision mark on a fork row (local-only)',
  // Restore and boot migrations.
  'server/src/db/restore.ts:backupLoader': 'raw restore lands rows without `_converted`; the restore act clears the space\'s marker, so the sweep restamps',
  'server/src/db/rekey-memory-kind-to-fact.ts:rekeyMemoryKindToFact': 'boot migration before the sweep\'s boot pass',
  'server/src/db/drop-link-arrays.ts:dropLinkArrays': 'boot migration before the sweep\'s boot pass',
  // Writers whose collection is computed and is never a typed record collection.
  'server/src/spaces/_shared.ts:repairStaleSpaceIdsReporting': 'rewrites a stale spaceId field; properties and type stay',
  'server/src/db/keyed-move-undo.ts:snapshotKeyedMove': 'the undo of a refused rename puts back documents it read (counters, floors, cursors), never a record',
  'server/src/spaces/lay-working-lists.ts:layWorkingList': 'lays a working list together; it throws for any name outside WORKING_COLLECTIONS, which holds no record collection',
  'server/src/rdf/triple-index/store.ts:applyRecordChanges': 'the triple index\'s own collections',
  'server/src/rdf/triple-index/terms.ts:termIds': 'the triple index\'s dictionary',
  'server/src/files/rekey-rows.ts:rekeyRows': 'file rows of a file move; no typed record',
};

const TYPED = new Set(Object.values(PLAN_KINDS).map(k => k.collection));
const INDEX = moduleIndex(SERVER_CODE_ROOTS);
const RECORDS = recordWrites(INDEX, { collections: TYPED, floors: { space: 150 }, recordFloor: 40 });
const WRITERS = [...new Set(RECORDS.sites.map(s => s.key))].sort();

/** The index with `cut` unreachable: nothing resolves to any of them. */
function without(index, cut) {
  const keep = (key) => (cut.includes(key) ? undefined : key);
  return {
    ...index,
    resolve: (file, name) => keep(index.resolve(file, name)),
    resolveMember: (file, obj, prop) => keep(index.resolveMember(file, obj, prop)),
    sameFileMethods: (file, prop) => index.sameFileMethods(file, prop).filter(key => !cut.includes(key)),
  };
}

const statesIn = (index, key) => { const { seen } = walkFrom(index, [key]); return STATES.some(s => seen.has(s)); };
/** The writers that neither state the value nor are exempt. */
const unclaimed = (index, exempt) => WRITERS.filter(k => !(k in exempt) && !statesIn(index, k));
/** The exemptions that excuse nothing: the function writes no typed collection, or states the value itself. */
const stale = (index, exempt) => Object.keys(exempt).filter(k => !WRITERS.includes(k) || statesIn(index, k));

describe('an exemption that leans on the sweep or on a fork says what the code does', () => {
  const sweepSource = readFileSync('server/src/brain/converted-sweep.ts', 'utf8');
  const forksSource = readFileSync('server/src/brain/forks.ts', 'utf8');

  it('the sweep leaves fork rows out of both its passes', () => {
    assert.match(sweepSource, /const rows = \{ \.\.\.CHOSEN_VERSION_ROWS,/, 'the sweep no longer builds its row filter from CHOSEN_VERSION_ROWS');
    assert.match(sweepSource, /eachIdPage<Row>\(\{ collection: spaceCollection\(spaceId, part\), filter: rows,/, 'the first pass does not read by that filter');
    assert.match(sweepSource, /readAfterPosition<Row>\(spaceId, part, after, \{ limit: PAGE, extra: rows,/, 'the second pass does not read by that filter');
  });

  it('Review\'s keep-writer states the value of the body it chooses', () => {
    // Q-1002: with the era of the kept body, read by its own stamp.
    assert.match(forksSource, /convertedOpNow\(spaceId, kind, fork, /, 'the orphan keep no longer states the converted value');
  });

  it('no exemption claims the sweep walks fork rows', () => {
    for (const [k, why] of Object.entries(EXEMPT)) {
      assert.doesNotMatch(why, /(sweep|walk)[^;]*\b(includes|walks|reads|restamps)\b[^;]*\bfork/i, `${k}: says the sweep reaches fork rows, which it leaves out`);
    }
    assert.match(EXEMPT['server/src/brain/forks.ts:remintForks'], /leaves fork rows out of both passes/);
  });
});

describe('the derivation works', () => {
  it('found the four typed collections and enough sites', () => {
    assert.deepEqual([...TYPED].sort(), ['chrono', 'edges', 'entities', 'facts']);
    assert.ok(RECORDS.sites.length >= 40, `only ${RECORDS.sites.length} typed-collection write sites found: the scan is broken`);
  });

  it('the module the writers must reach exists', () => {
    for (const s of STATES) assert.ok(INDEX.bodies.has(s), `${s} does not exist`);
  });
});

describe('every typed record writer states its converted value', () => {
  it('each writer reaches convertedOp or convertedOf, or is exempt with a reason', () => {
    const missing = unclaimed(INDEX, EXEMPT);
    assert.deepEqual(missing, [], 'these write a typed record collection and never compute its converted value: stamp it beside the schema stamp, '
      + 'from the pair readMetaForWrite answered, or name the function in EXEMPT with why its write changes no property or type');
  });

  it('each planner states it in its own body (its converge), and the insert step states it', () => {
    for (const p of PLANNERS) {
      const entry = INDEX.bodies.get(p);
      assert.ok(entry, `${p} is gone: re-anchor the planners`);
      assert.ok(callsIn(entry.body).has('convertedOp'), `${p} does not call convertedOp itself`);
    }
  });

  it('each planner names the pair its value came from in both its plans, so the commit can restate a plan whose meta moved', () => {
    for (const p of PLANNERS.filter(name => !name.endsWith(':finishInsert'))) {
      const named = INDEX.bodies.get(p).body.match(/\bconvertedFrom: write\b/g)?.length ?? 0;
      assert.equal(named, 2, `${p} names \`convertedFrom: write\` in ${named} of its 2 plans (converge and insert): a plan without it keeps the meta it was planned under past a sweep`);
    }
  });

  it('every exemption still excuses something', () => {
    assert.deepEqual(stale(INDEX, EXEMPT), [], 'exemptions for functions that no longer write a typed collection, or that now state the value: delete them');
    for (const [k, why] of Object.entries(EXEMPT)) assert.ok(typeof why === 'string' && why.length > 10, `${k} has no reason`);
  });

  it('the gate fails on a removed call and on a stale exemption (proved here, against the real index)', () => {
    const cut = unclaimed(without(INDEX, STATES), EXEMPT);
    assert.ok(cut.includes('server/src/brain/fact.ts:updateFact'), `with the converted module cut out, updateFact was not reported: ${cut.join(', ')}`);
    const planted = { ...EXEMPT, [`${MODULE}:convertedOf`]: 'a function that writes nothing, planted to see the stale check fire' };
    assert.ok(stale(INDEX, planted).includes(`${MODULE}:convertedOf`), 'a planted exemption for a function that writes nothing was not reported stale');
  });

  it('reports its counts', (t) => {
    t.diagnostic(`${WRITERS.length} typed-collection writers, ${RECORDS.sites.length} sites, ${Object.keys(EXEMPT).length} exemptions`);
    assert.ok(WRITERS.length > Object.keys(EXEMPT).length, 'more exemptions than writers: the list excuses more than it guards');
  });
});

// ── Q-1002: every writer that rewrites a stored record also writes the unit its unit-less values were stored in ───────────────────────

const UNIT_MODULE = 'server/src/brain/unit-stamp-on-touch.ts';
const OWES = [`${UNIT_MODULE}:owedUnitSet`];

/**
 * Writers that need not ask `owedUnitSet` beyond those EXEMPT above, with why: a create writes a new record in the new meaning; an arrival is a
 * peer's version, landed as sent (its hash is its content) and converted by the run.
 */
const UNIT_EXEMPT = {
  ...EXEMPT,
  'server/src/brain/converted-sweep.ts:restampReadRows': 'writes `_converted` alone, never a property; it reads each row\'s era itself (`eraResolverFor`), so a unit-less value of an older era is compared in its own unit',
  'server/src/sync/arrivals.ts:writeArrivals': 'an arrival is a peer\'s version, landed as sent (its hash is its content); the run (here or on the peer) converts it, and its `_converted` reads its era (`convertedOfArrivals`)',
};

const owesIn = (index, key) => { const { seen } = walkFrom(index, [key]); return OWES.some(s => seen.has(s)); };

describe('every typed record writer that rewrites a stored record writes the unit its unit-less values were stored in (Q-1002)', () => {
  it('the module the writers must reach exists', () => {
    for (const s of OWES) assert.ok(INDEX.bodies.has(s), `${s} does not exist: a write after a usual unit changed reads 300 kg as 300 g`);
  });

  it('each writer reaches owedUnitSet, or is exempt with a reason', (t) => {
    const missing = WRITERS.filter(k => !(k in UNIT_EXEMPT) && !owesIn(INDEX, k));
    t.diagnostic(`writers: ${WRITERS.join(', ')}`);
    assert.deepEqual(missing, [], 'these rewrite a typed record and never ask owedUnitSet: a record whose stamp is older than the usual unit loses what its '
      + 'unit-less values meant. Ask it before recordAfterPatch, or name the function in UNIT_EXEMPT with why');
  });

  it('each planner asks it in its own body (its converge); the insert step is a create', () => {
    for (const p of PLANNERS.filter(name => !name.endsWith(':finishInsert'))) {
      const entry = INDEX.bodies.get(p);
      assert.ok(entry, `${p} is gone: re-anchor the planners`);
      // Q5: a planner asks it before its check, through `owedUnitsOfConverge` (which folds the units into its converge and answers the record as it means).
      const calls = callsIn(entry.body);
      assert.ok(calls.has('owedUnitSet') || calls.has('owedUnitsOfConverge'), `${p} does not call owedUnitSet (or owedUnitsOfConverge) itself`);
    }
  });

  it('every unit exemption still excuses something, and the gate fails on a removed call', () => {
    const own = Object.keys(UNIT_EXEMPT).filter(k => !(k in EXEMPT));
    assert.deepEqual(own.filter(k => !WRITERS.includes(k) || owesIn(INDEX, k)), [], 'unit exemptions that excuse nothing: delete them');
    const cut = without(INDEX, OWES);
    assert.ok(WRITERS.filter(k => !(k in UNIT_EXEMPT) && !owesIn(cut, k)).includes('server/src/brain/fact.ts:updateFact'),
      'with owedUnitSet cut out, updateFact was not reported');
  });
});
