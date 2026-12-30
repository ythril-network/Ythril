/**
 * Every create/converge write to a brain record collection happens in `brain/write-plan/commit.ts` (Q-99 part 3).
 *
 * ## The rule
 *
 * The create/converge writers (`saveFact`, `upsertEntity`, `createChrono`, `upsertEdge`, and the connections
 * they apply) are split into a PLAN — every rule, decided against a read set — and one COMMIT that writes the
 * plans. A single-record write is a commit of one plan and a bulk is a commit of many, so the rules exist once
 * and the round trips are paid per batch, not per item.
 *
 * The split is only real while nothing on that path writes a record collection anywhere else. A writer that
 * keeps one direct `insertOne` has a second write path the batch does not see: its seq, its links and its
 * embed job land outside the commit's ordering, and the bulk and single doors stop meaning the same thing.
 *
 * ## The group commit writes through the same stage writer (`Q-760`)
 *
 * `write-plan/write-group.ts` (`commitWriteGroup`, a group that lands whole in one transaction) holds no write of its own: it calls the
 * commit's `writeStage` and `reconcileLinkRows` with its session, so the commit stays the one file a create or converge reaches a record
 * collection from, and a write the group adds outside it is an unclaimed site below like any other.
 *
 * ## Scope, stated rather than implied
 *
 * This is about the CREATE/CONVERGE writers only. `update*`, `delete*`, merge, re-key, redaction, sync ingest,
 * migrations and file metadata keep their own paths by design (Design v3 item 1), and each is a NAMED
 * exemption below with its reason. The title says "create/converge" for that reason and nothing here says
 * "every write".
 *
 * ## What is derived
 *
 *  - **The write methods** are every method `db/record-write-observer.ts` classifies as a write or a delete,
 *    and each must be one the site scanner can see — a method it cannot see is a door this gate is blind to.
 *  - **The record collections** are `BRAIN_COLLECTIONS` minus `files`: the knowledge collections and `links`.
 *    `files` is file metadata, which has its own writer (`files/file-meta.ts`) and is not a create/converge
 *    record. A site whose collection name is COMPUTED (a parameter, a `${id}_${suffix}` with a variable
 *    suffix) may be a record collection, so it is held to the same rule rather than guessed away.
 *  - **The sites** come from `_space-writers.mjs`, which resolves aliases and helpers back to the collection
 *    they open, and its ORPHANS (writes inside an inline route handler no function owns) are held too.
 *  - **Reach**: from the create/converge writers, every record-collection write the call graph reaches. This
 *    is the part an exemption cannot hide: `reconcileLinks` stays a legitimate writer for the update path, and
 *    the reach case is what says the create path no longer goes through it.
 *
 * ## Seen red
 *
 * Red on 1d88828e: the commit does not exist, and `saveFact`/`upsertEntity`/`createChrono`/`upsertEdge` and
 * `reconcileLinks` write directly. Mutations, each restored by hand: an exemption entry deleted (red: an
 * unclaimed site); a dummy exemption for a function that writes nothing (red: stale).
 *
 * Re-anchored for `Q-107` part 1 and red on 797dbb2e for it: the sync-ingest rows collapse to the arrival writer
 * `sync/arrivals.ts:writeArrivals`, which does not exist yet (stale), while `ingestBrainDoc`, `batchUpsertBySeq`
 * and the `$setOnInsert` inline in `POST /api/sync/entities` (an orphan) still write directly.
 *
 * Run: node --test testing/standalone/a-create-converge-write-lives-in-the-commit.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { moduleIndex, walkFrom, pathTo } from './_call-graph.mjs';
import { MUTATORS } from './_space-writers.mjs';
import { recordWrites, WRITE_METHODS } from './_record-writes.mjs';
import { readTrackedSources, SERVER_CODE_ROOTS } from './_sources.mjs';
import { stripComments } from './_strip-comments.mjs';

const { BRAIN_COLLECTIONS } = await import('../../server/dist/config/types.js');

const COMMIT = 'server/src/brain/write-plan/commit.ts';
/** The one runner of what follows a landed write (take-backs, embed jobs, duplicate rules), shared by both commits (Q-760). */
const AFTER_COMMIT = `${COMMIT}:runAfterCommit`;

/** The create/converge writers — the scope Design v3 item 1 sets, and the roots of the reach walk. */
const CREATE_CONVERGE_WRITERS = [
  'server/src/brain/fact.ts:saveFact',
  'server/src/brain/entities.ts:upsertEntity',
  'server/src/brain/chrono.ts:createChrono',
  'server/src/brain/edges.ts:upsertEdge',
  'server/src/brain/bulk.ts:bulkWrite',
];

/**
 * Every function that may write a record collection OUTSIDE the commit, and why it may.
 *
 * Keyed `path:function`. A stale entry (a function that no longer writes a record collection) fails, so this
 * list cannot quietly outlive what it excuses.
 */
const EXEMPT = {
  // update / delete paths keep their own write (Design v3 item 1)
  'server/src/brain/fact.ts:updateFact': 'update path: a partial edit of one existing fact, not a create/converge',
  'server/src/brain/entities.ts:updateEntityById': 'update path',
  'server/src/brain/chrono.ts:updateChrono': 'update path',
  'server/src/brain/edges.ts:updateEdgeById': 'update path',
  // The three per-kind deleters, `deleteEdge` and the entity cascade all remove through the one remover, `removeRecords` (Q-313; the edge's
  // since bundle-30, Q-107 part 3b), so none of them writes a record collection itself.
  // Re-anchored (bundle-30 I6, C11): the delete moved into the one remover, which the edge removal's chunk, the merge's
  // duplicate edges and moved links, and the re-key's old rows all call.
  'server/src/brain/tombstones.ts:removeWithTombstones': 'delete path: rows deleted by id, each with its tombstone',
  // whole-record operations that are not a create
  // Re-keyed (bundle-30, Q-107 part 3a): the merge's writes moved into its transaction's callback, and the re-key's
  // into the one batched implementation `rekeyEdge` now calls.
  'server/src/brain/merge.ts:relinkAndAbsorb': 'merge: rewrites a survivor and retires the merged records',
  // The edge and link halves of the merge's relink, moved out so Review's fork resolve calls the same code (`brain/relink-references.ts`).
  'server/src/brain/relink-references.ts:relinkEdgesOfRecord': 'relink: moves the edges of a record that is deleted in favour of another onto it, in place where the re-key declines; never a create or a converge',
  'server/src/brain/relink-references.ts:relinkLinksOfRecord': 're-key of the links of a record that is deleted in favour of another: delete + insert under the new id, never a create or a converge',
  'server/src/brain/links.ts:removeFileLinkRowsLocally': 'the re-key of a legacy file row (Q-413): removes link rows this instance kept under an id no door reads, with no tombstone; a local removal, never a create or a converge',
  'server/src/brain/edge-rekey.ts:rekeyEdges': 're-key: moves an edge to a new identity, delete + insert',
  'server/src/files/rekey-rows.ts:rekeyRows': 're-key of the rows of a file move (file rows, derived rows, jobs): delete + insert in the caller transaction, never a create or a converge',
  'server/src/brain/chrono-redaction.ts:redactLapsedChronoContent': 'redaction: a retention schedule clears content',
  'server/src/brain/retyped-entity-edges.ts:unstampEdgesOfRetypedEntity': 'an entity re-type removes the schema stamp of the edges that name it; it creates and converges nothing',
  'server/src/brain/schema-convert-record.ts:stampQuietly': 'a schema conversion run sets the schema stamp alone on stored records that conform, filtered by the version and stamp read; it creates and converges nothing',
  'server/src/brain/chrono-redaction.ts:backfillTypedExpiry': 'retention: stamps a computed expiry on stored entries',
  'server/src/brain/retention-stamp-heal.ts:healStoredStamps': 'retention: rewrites a stored expiry that is not a Date, guarded on the value read; a local-only field, no record body',
  // The embed worker's four writes moved into the one writer of a derived field (bundle-89, Q-418), which is what asks
  // whether the file a row belongs to is still live — a flag stamps no seq, so the job's own precondition cannot see a
  // delete. It writes what the bytes made onto a record somebody else already created; it creates nothing.
  'server/src/files/derived-fields.ts:writeDerivedFields': 'stores what this instance derived from a record already written — a vector, the text it was made from, a processing mark — never a record',
  'server/src/brain/suppression-sweep.ts:sweepSuppressedVectors': 'suppression: removes vectors from stored records',
  'server/src/sync/tombstone-apply.ts:applyPeerTombstones': 'sync: a peer\'s tombstones delete their records',
  'server/src/brain/candidate-prune.ts:pruneCandidateCollection': 'prunes candidate rows; the collection name is computed',
  'server/src/spaces/lifecycle.ts:wipeSpaceUnqueued': 'the space wipe (its body, run by the space-act runner)',
  'server/src/spaces/lay-working-lists.ts:layWorkingList': 'the repeat of a rename lays a working list together; it throws for any name outside WORKING_COLLECTIONS, which holds no record collection',
  'server/src/spaces/_shared.ts:repairStaleSpaceIdsReporting': 'repair: rewrites a stale spaceId field in every collection',
  'server/src/db/keyed-move-undo.ts:snapshotKeyedMove': 'the undo of a refused rename: puts back documents it read before the move (a counter, a floor, scan cursors, usage buckets), never a record',
  // sync ingest and import: the receiver stores what a peer or a restore sent, through ONE writer (`Q-107` part 1;
  // y-flows convention `convention-ythril-an-arrival-is-stored-by-one-writer`). It replaced `ingestBrainDoc` (push, import) and the pull's
  // `batchUpsertBySeq`, and the routes' inline `$setOnInsert`, which is why the docs.ts orphan exemption is gone.
  'server/src/sync/arrivals.ts:writeArrivals': 'sync push, pull and admin import: the arrival writer',
  'server/src/sync/positions-owed.ts:carryRows': 'the first carry into position space (bundle-81): local-only position fields on rows already held, once per space; never a create or a converge',
  'server/src/sync/positions-owed.ts:repairRows': 'the repair after a 5.6 build (bundle-81): a fresh position and `writtenHere` on rows already held, under the landing hold; never a create or a converge',
  'server/src/sync/stored-dates.ts:turnRows': 'the pass over the stored dates (Q-631): the dates of entries already held in the standard form, each where it still reads as it was read; never a create or a converge',
  'server/src/sync/offered-again.ts:offerAgain': 'a new position for a chrono entry already held that stays the entry when another copy is set aside (Q-631); never a create or a converge',
  'server/src/sync/repeated-versions.ts:dropRepeatedVersions': 'an open version of a chrono entry that says what stands beside it is removed (Q-631); a delete',
  'server/src/sync/positions-rollback.ts:rollBackPositions': 'the rollback tool (bundle-81): removes the 6.0 local fields from rows already held and raises the counter; runs with no instance up',
  // Q-624 slice I3: the fork module's writers, the decline mark and the rollback's fork steps. None creates or converges a record a caller wrote.
  'server/src/sync/positions-rollback.ts:rollBackForks': 'the rollback tool\'s fork steps (Q-624): discards unresolved forks 5.6 cannot read and unsets their marks; runs with no instance up',
  'server/src/brain/forks.ts:remintForks': 'a fork follows its re-keyed subject (Q-624 §7): an existing fork row re-inserted under the id its new subject derives, in the re-key\'s transaction; never a caller\'s create',
  'server/src/brain/forks.ts:resolveOrphan': 'Review keeps an orphaned fork (Q-624 §9): the stored row is unmarked, or an edge re-keyed onto its identity; a resolve, never a caller\'s create',
  'server/src/brain/fork-keep.ts:writeKeptBody': 'Review\'s keep-writer (Q-624 §9): writes a stored version\'s body onto the parent through the local-edit loop (writeAtReadVersion); an edit, never a create',
  'server/src/sync/tombstone-apply.ts:cascadeToForks': 'an applied peer tombstone removes its subject\'s forks here (Q-624 §7); a delete',
  'server/src/sync/resolved-elsewhere.ts:writeResolvedElsewhere': 'the local decision mark on a fork row a peer resolved elsewhere (Q-624 §9a): a local-only field, never body',
  'server/src/brain/converted-sweep.ts:restampReadRows': 'the converted-value sweep (Q-992): `_converted` alone, a local-only field of rows already held; never a create or a converge',
  'server/src/sync/delivered-by-backfill.ts:stampCollection':
    'the one-time stamp of who delivered the rows stored before `deliveredBy` existed (bundle-51): a migration of LOCAL state (a '
    + 'local-only field of rows already held) run once per space by the sync cycle, never a create or a converge',
  // The SPARQL triple index (bundle-273, Q-764 S4): its writers take the collections they write as a parameter, so a rebuild can fill its own.
  'server/src/rdf/triple-index/store.ts:applyRecordChanges': 'the triple index\'s own write (Q-764): statements, counts and record rows into the collections the caller names (`IndexCollections`: the live ones, or a rebuild\'s own before its swap); never a record collection',
  'server/src/rdf/triple-index/terms.ts:termIds': 'the triple index\'s dictionary (Q-764): term rows and their counter in the collection the caller names (the live one, or a rebuild\'s own before its swap); never a record collection',
  // migrations and restore
  'server/src/db/rekey-memory-kind-to-fact.ts:rekeyMemoryKindToFact': 'boot migration over local state',
  'server/src/db/drop-link-arrays.ts:dropLinkArrays': 'boot migration: drops the 4.x link arrays',
  'server/src/db/restore.ts:backupLoader': 'backup restore loads what the backup holds into a collection it emptied (the whole-database copy and each restore act alike)',
  // The sequence counter is not here: `_record-writes.mjs` excludes it by what it is, so the three rows that
  // excused it one caller at a time (`withAllocatedSeqs`, `raiseVersionTo`, `moveSpaceData`) went with the extraction.
};

/** Orphan sites (no function owns them) are exempted by FILE, with the same obligation to be real. */
const EXEMPT_ORPHAN_FILES = {};

const RECORD_COLLECTIONS = new Set(BRAIN_COLLECTIONS.filter(c => c !== 'files'));

const INDEX = moduleIndex(SERVER_CODE_ROOTS);

/** The index as a walk sees it with `cut` unreachable: nothing resolves to it, so no call, member call or reference enters it. */
function withoutNode(index, cut) {
  const keep = (key) => (key === cut ? undefined : key);
  return {
    ...index,
    resolve: (file, name) => keep(index.resolve(file, name)),
    resolveMember: (file, obj, prop) => keep(index.resolveMember(file, obj, prop)),
    sameFileMethods: (file, prop) => index.sameFileMethods(file, prop).filter(key => key !== cut),
  };
}
// Lowered from 170 when the plan/commit split folded the create/converge writers' direct writes into one
// commit (`Q-99` part 3): the sites went because the copies did, not because the scan broke.
// The record floor is 40, from 50: the counter sites (five on 797dbb2e) stopped counting as records when the
// predicate moved into `_record-writes.mjs`, which excludes the counter by what it is.
const RECORDS = recordWrites(INDEX, { collections: RECORD_COLLECTIONS, floors: { space: 150 }, recordFloor: 40 });
const WRITERS = RECORDS.writers;
const writesRecord = RECORDS.isRecordWrite;

const SITES = RECORDS.sites;
const ORPHANS = RECORDS.orphans;

describe('the derivation works', () => {
  it('found the write methods, the record collections and the sites (floors)', () => {
    assert.ok(WRITE_METHODS.length >= 10, `only ${WRITE_METHODS.length} write methods derived from COLLECTION_METHOD_EFFECT`);
    assert.ok(RECORD_COLLECTIONS.size >= 5 && RECORD_COLLECTIONS.has('facts') && RECORD_COLLECTIONS.has('links'),
      `the record collections derived as ${[...RECORD_COLLECTIONS].join(', ')}`);
    assert.ok(SITES.length >= 40, `only ${SITES.length} record-collection write sites found — the scan is broken`);
  });

  it('every write method the observer knows is one the site scanner can see, or is never called', () => {
    // The scanner has its own method list. A write method it does not list is a site this gate never sees, so
    // either it lists it or nothing under server/src calls it.
    const unseen = WRITE_METHODS.filter(m => !MUTATORS.includes(m));
    const sources = readTrackedSources(SERVER_CODE_ROOTS, { untracked: true });
    const called = unseen.filter(m => sources.some(({ text }) => new RegExp(`\\.\\s*${m}\\s*\\(`).test(stripComments(text))));
    assert.deepEqual(called, [], `server/src calls write method(s) the site scanner cannot see: ${called.join(', ')}`);
  });
});

describe('a create/converge write to a record collection lives in the commit', () => {
  it('the commit exists and writes', () => {
    assert.ok(INDEX.files.includes(COMMIT), `${COMMIT} does not exist — the create/converge writers still write themselves`);
    const own = [...SITES, ...ORPHANS].filter(s => s.file === COMMIT);
    assert.ok(own.length >= 1, `${COMMIT} holds no record-collection write`);
  });

  it('every record-collection write site is in the commit or a named exemption', () => {
    const unclaimed = SITES
      .filter(s => s.file !== COMMIT && !(s.key in EXEMPT))
      .map(s => `${s.key}:${s.line} ${s.op} (${s.collection ?? s.why})`);
    assert.deepEqual([...new Set(unclaimed)], [],
      'these write a record collection outside the commit. A create/converge write belongs in the commit; any '
      + 'other path needs an EXEMPT entry saying why it is not a create/converge write');
  });

  it('every orphan record-collection write is in the commit or an exempted file', () => {
    const unclaimed = ORPHANS
      .filter(o => o.file !== COMMIT && !(o.file in EXEMPT_ORPHAN_FILES))
      .map(o => `${o.file}:${o.line} ${o.op} (${o.collection ?? o.why})`);
    assert.deepEqual(unclaimed, [], 'record-collection writes no function owns, outside the commit');
  });

  it('every exemption still excuses something', () => {
    const live = new Set(SITES.map(s => s.key));
    const liveOrphanFiles = new Set(ORPHANS.map(o => o.file));
    const stale = [
      ...Object.keys(EXEMPT).filter(k => !live.has(k)),
      ...Object.keys(EXEMPT_ORPHAN_FILES).filter(f => !liveOrphanFiles.has(f)),
    ];
    assert.deepEqual(stale, [], 'exemptions for code that no longer writes a record collection — delete them');
  });

  it('nothing reached from a create/converge writer writes a record collection outside the commit', () => {
    // The exemption list says which functions MAY write; this says the create path does not reach them. It is
    // what keeps `reconcileLinks` (exempt for the update path) from being the create path's link writer too.
    // The sequence counter is excluded by what it is (`_record-writes.mjs`): allocating a seq is not a record write.
    const { seen } = walkFrom(INDEX, CREATE_CONVERGE_WRITERS);
    for (const root of CREATE_CONVERGE_WRITERS) assert.ok(seen.has(root), `${root} is gone — re-anchor the scope`);
    assert.ok(seen.has(AFTER_COMMIT), `${AFTER_COMMIT} is not reached from the create path — re-anchor the take-back exclusion`);
    // A take-back removes, through the one remover, a row the commit LANDED against an entity removed meanwhile: a delete after the write,
    // never a create or a converge (`runAfterCommit`, Q-760). What it reaches is excused, and ONLY what it alone reaches: the walk is made
    // again from the same roots with that node cut out, and every site THAT walk reaches is a finding. The excuse never reads the first path
    // a walk happened to find to a site, which may run through the node while another path to the same site does not.
    const { seen: without, parent } = walkFrom(withoutNode(INDEX, AFTER_COMMIT), CREATE_CONVERGE_WRITERS);
    assert.ok(!without.has(AFTER_COMMIT), `${AFTER_COMMIT} is still reached with it cut out: the second walk does not exclude it`);
    const reached = [];
    for (const key of without) {
      for (const s of WRITERS.byKey.get(key) ?? []) {
        if (!writesRecord(s) || s.file === COMMIT) continue;
        reached.push(`${s.key}:${s.line} ${s.op} (${s.collection ?? s.why}) via ${pathTo(parent, key).map(k => k.split(':')[1]).join(' > ')}`);
      }
    }
    assert.deepEqual([...new Set(reached)], [],
      'the create/converge path writes a record collection outside the commit');
    const excused = [...seen].filter(key => !without.has(key) && (WRITERS.byKey.get(key) ?? []).some(s => writesRecord(s) && s.file !== COMMIT));
    assert.ok(excused.length > 0, 'the take-back excuses no site: its exclusion is dead — delete it');  });
});
