/**
 * Every function that can make a space bigger runs inside the question for room, or is reached only from functions that do (Q-982).
 *
 * ## What the rule prevents
 *
 * A storage limit used to be asked by the few doors that remembered it: a fact, a batch, an upload. An entity, an edge, every update, SPARQL and an
 * ingest filled the disk past the limit, and a space's own limit was enforced by nobody. A list of doors is what somebody forgets to extend, so the
 * rule is about the WRITERS: whoever stores a record or bytes calls `withRoom` (or holds the room itself with `holdRoom`) before its first write, or
 * every road to it passes a function that does.
 *
 * ## How it is derived
 *
 * The writers come from `_space-writers.mjs`, which resolves the receiver of every mutator to the collection it names. A site that only removes is no
 * growth and is left out by its method. From each writer the walk goes up through the callers, the handlers of mounted routes included, and a road ends
 * well at a function that asks or at one that {@link PASSES} names. A road that ends anywhere else names the writer and the road.
 *
 * ## The reasons, each failing when it is no longer needed
 *
 * A row of `PASSES` stands for one function, not for its file, so a second writer beside it is asked. A row that no road ends at is stale and fails: it
 * would stay as a free pass for whatever takes its name.
 *
 * ## What it does not see
 *
 * Whether the size a writer names is right, and that a refusal is answered as one: both are asked of the running doors in
 * `a-write-past-a-storage-limit-answers-507-on-every-door-db.test.js`.
 *
 * Run: node --test testing/standalone/every-write-that-makes-a-space-bigger-asks-for-room.test.js (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { moduleIndex, indexSources, callSitesIn, routeHandlerRoots } from './_call-graph.mjs';
import { mountedRoutes } from './_routes.mjs';
import { spaceWriters } from './_space-writers.mjs';
import { SERVER_CODE_ROOTS } from './_sources.mjs';
import { unplacedRoutes, WRITES } from './_storage-limit-writes.mjs';
import { SPACE_COLLECTIONS } from '../../server/dist/db/space-collection.js';

/** The call that asks: around an operation, for one that is not one call, or around its last step, which hands in the room that was held for it. */
const ASKS = /\b(?:withRoom|holdRoom|withHeldRoom|saveWithConnections|schemaRoomRefusal)\s*(?:<[^>(]*>)?\s*\(/;
/** Those of them that are not the question itself: one asks for a record with what its request connects it with, one for a schema with its backup. */
const ASK_FOR_OTHERS = ['brain/write-connections.ts:saveWithConnections', 'spaces/schema-room.ts:schemaRoomRefusal'];
/** The methods that store nothing: they remove, or change a mode or a time. A directory holds no bytes. */
const STORES_NOTHING = /^(?:delete|findOneAndDelete|drop|rm|unlink|chmod|utimes|truncate|mkdir|mkdtemp|harden)/;

/** The per-space collections whose growth is asked for. */
const ASKED = new Set(['facts', 'entities', 'edges', 'chrono', 'links', 'files']);
/** Every other per-space collection, with why no question stands before its writers. */
const NOT_ASKED = new Map(Object.entries({
  'a deletion has to pass at the limit, and this is its mark': ['tombstones', 'file_tombstones'],
  'the schema was asked for when it was saved, or a member sent it to explain records that are stored': ['schema_snapshots'],
  'derived from the records and files that were let in, and counted for them': [
    'file_hashes', 'rdf_terms', 'rdf_quads', 'rdf_records', 'dupe_candidates', 'contradiction_candidates', 'link_violations', 'conflicts'],
  'a working list or a state of this instance: small, and the work it names has to end on a full space too': [
    'embed_jobs', 'reindex_run', 'media_jobs', 'schema_convert_run', 'schema_convert_items', 'rdf_state', 'rdf_dirty'],
}).flatMap(([why, names]) => names.map(name => [name, why])));

/** A writer the server itself never calls: a caller of it would need the question, so having one takes the row away. */
const ONLY_TESTS_CALL = 'files/stored-bytes.ts:pipeToStored';

/** The functions where a road may end without a question, by their reason. Paths are below `server/src/`. */
const PASSES = new Map(Object.entries({
  'moves what is stored already: the space holds as much after it as before': [
    'brain/edge-rekey.ts:rekeyEdges', 'brain/forks.ts:remintForks', 'brain/relink-references.ts:relinkEdgesOfRecord',
    'brain/relink-references.ts:relinkLinksOfRecord', 'files/stored-bytes.ts:moveStored', 'files/stored-bytes.ts:REAL_MOVE_STEPS.link',
    'files/stored-bytes.ts:REAL_MOVE_STEPS.rename', 'files/remove-tree.ts:moveTree', 'files/move-links.ts:carryLinksToKey', 'files/move-links.ts:convergeLinks',
    'files/move-links.ts:removeConvergedLinks', 'spaces/lay-working-lists.ts:layWorkingList',
  ],
  'the small record of a file whose bytes the space holds already: a conflict has to end on a full space too': [
    'files/chosen-version.ts:takeChosenVersion', 'files/chosen-version.ts:recordTheFileThatStays', 'files/store-file.ts:recordKeptWhereItLies',
  ],
  'two stored records or versions become one: the space holds less after it': [
    'brain/fork-keep.ts:writeKeptBody', 'brain/forks.ts:resolveOrphan',
  ],
  'a deletion is how somebody makes room': ['brain/links.ts:removeLink', 'brain/links.ts:removeLinksFromMany', 'files/file-meta.ts:retireLivePage'],
  'derived from a record or a file that was let in, and counted for it': [
    'files/derived-fields.ts:replaceDerivedFileRows', 'files/derived-fields.ts:setDerivedDescriptionIfUnset', 'files/derived-fields.ts:setFileProcessingState',
    'files/derived-fields.ts:stripFlaggedRowsOnce', 'files/derived-fields.ts:updateDerivedFileRow', 'files/derived-fields.ts:upsertDerivedFileRow',
    'files/derived-fields.ts:writeDerivedFields', 'files/media/face-embedder.ts:propagateFaceLabel',
  ],
  'stands beside a stored file only while that is read, or written in its other form': [
    'files/plaintext-file.ts:openPlaintextFile', 'files/at-rest-migration.ts:runAtRestMigration',
  ],
  'only tests call it': [ONLY_TESTS_CALL],
  'gives a stored row a small field of this instance, or takes one away': [
    'brain/chrono-redaction.ts:backfillTypedExpiry', 'brain/chrono-redaction.ts:redactLapsedChronoContent', 'brain/converted-sweep.ts:restampReadRows',
    'brain/entities.ts:unlabelFacesWhere', 'brain/links-conversion.ts:stampFileMetaSeqs', 'brain/retention-stamp-heal.ts:healStoredStamps',
    'brain/retyped-entity-edges.ts:unstampEdgesOfRetypedEntity', 'brain/schema-convert-record.ts:stampQuietly',
    'brain/suppression-sweep.ts:dropFileVectors', 'brain/suppression-sweep.ts:sweepFiles', 'brain/suppression-sweep.ts:sweepSuppressedVectors',
    'brain/write-plan/commit.ts:clearStaleWriteGuard', 'files/absent-bytes-sweep.ts:removeDue', 'files/absent-bytes-sweep.ts:restartAbsentBytesSweeps',
    'files/absent-bytes-sweep.ts:sweepAbsentBytes', 'files/unpositioned-file-rows.ts:positionUnpositionedFileRows',
    'sync/file-agreement.ts:recordSyncBase', 'sync/arrivals.ts:convergeFileStamps', 'sync/delivered-by-backfill.ts:stampCollection',
    'sync/fill-file-meta.ts:fillFileMetaFromStray', 'sync/fill-file-meta.ts:fillReceiverMadeRow', 'sync/positions-owed.ts:carryRows',
    'sync/positions-owed.ts:repairRows', 'sync/positions-rollback.ts:rollBackForks', 'sync/positions-rollback.ts:rollBackPositions',
    'sync/resolved-elsewhere.ts:writeResolvedElsewhere', 'sync/stray-filemeta-drain.ts:drainSpace',
  ],
  'gives stored records another form: refused half way, the space would hold two': [
    'brain/links-conversion.ts:convertDocument', 'db/drop-link-arrays.ts:dropLinkArrays', 'sync/stored-dates.ts:turnRows',
  ],
  'a restore or an import by the administrator, who also sets the limit': ['sync/space-import.ts:importPage'],
}).flatMap(([why, names]) => names.map(name => [`server/src/${name}`, why])));

/** The operations that run what asks and are let through all the same (`withoutAskingForRoom`), each with why a refusal would do harm. */
const LET_THROUGH = {
  'brain/schema-convert-record.ts:rewrite': 'a conversion that stops half way leaves the space with records in two forms',
  'files/media/face-embedder.ts:linkMatchedFace': 'nobody waits for the link a recognised face gets by itself, so its refusal would be seen in the log alone; it is a few bytes',
  'spaces/rdf-import-act.ts:planAndCommit': 'an import that goes on after a restart asked before its first record: stopped now it would stay half and hold the space',
};

/** Does this site store into something whose growth is asked for? A collection named by a computed part counts: the commit names its own. */
const growsASpace = (site) => !STORES_NOTHING.test(site.op)
  && (site.kind === 'files' || (site.kind === 'space' && !/ythril_counters/.test(site.why ?? '') && (!site.collection || ASKED.has(site.collection))));

/** `key -> keys of the functions that call it`, over every body in the index. */
function callersOf(index) {
  const callers = new Map();
  for (const [key, entry] of index.bodies) {
    if (entry.alias) continue;
    for (const call of new Set(callSitesIn(entry.body, { closures: true }).map(c => c.name))) {
      const target = index.resolve(entry.file, call);
      if (!target || target === key) continue;
      if (!callers.has(target)) callers.set(target, new Set());
      callers.get(target).add(key);
    }
  }
  return callers;
}

/**
 * The writers of `index` with a road to them on which nobody asks, each with one such road, and the rows of `passes` some road ended at.
 * @returns {{ writers: string[], unasked: string[], used: Set<string> }}
 */
function judge(index, passes, floors) {
  const callers = callersOf(index);
  const sites = new Map();
  for (const site of spaceWriters(index, { floors }).sites) {
    if (!growsASpace(site)) continue;
    if (!sites.has(site.key)) sites.set(site.key, new Set());
    sites.get(site.key).add(site.op);
  }
  const used = new Set();
  /** Does this body ask, and before its first write where it writes itself? */
  const asks = (key) => {
    const body = index.bodies.get(key)?.body ?? '';
    const at = body.search(ASKS);
    if (at < 0) return false;
    const writes = [...(sites.get(key) ?? [])].map(op => body.search(new RegExp(`(?:\\.|\\b)${op}\\s*[<(]`))).filter(i => i >= 0);
    return writes.every(i => at < i);
  };
  /** A road up from `writer` on which nobody asks, to the function that nobody calls; null when every road is asked or has its reason. */
  const openRoad = (writer) => {
    const below = new Map([[writer, null]]);
    let open = null;
    // The keys added on the way are visited too. Every road is walked, also after an open one, or the rows it ends at would look stale.
    for (const key of below.keys()) {
      if (passes.has(key)) { used.add(key); continue; }
      if (asks(key)) continue;
      const via = callers.get(key) ?? new Set();
      if (via.size === 0) open ??= key;
      for (const k of via) if (!below.has(k)) below.set(k, key);
    }
    const road = [];
    for (let key = open; key; key = below.get(key)) road.unshift(key.replace('server/src/', ''));
    return open && road.join(' <- ');
  };
  const unasked = [...sites.keys()].map(openRoad).filter(Boolean).sort();
  return { writers: [...sites.keys()], unasked, used, callers };
}

describe('every write that makes a space bigger asks for room', () => {
  const index = moduleIndex(SERVER_CODE_ROOTS);
  // A route's inline handler is a function too: without it, a writer that only a handler calls would look like one that nobody calls.
  for (const route of mountedRoutes()) routeHandlerRoots(index, route);
  const { writers, unasked, used, callers } = judge(index, PASSES, { space: 150, alias: 65, files: 39 });

  it('the derivation finds the writers', () => {
    assert.ok(writers.length >= 45, `only ${writers.length} writer(s) found: the derivation is broken`);
    for (const key of ['brain/write-plan/commit.ts:writeStage', 'brain/write-plan/commit.ts:reconcileLinkRows', 'brain/fact.ts:updateFact',
      'files/file-meta.ts:upsertFileMeta', 'files/file-meta.ts:updateFileMeta', 'files/stored-bytes.ts:stageStored']) {
      assert.ok(writers.includes(`server/src/${key}`), `the derivation no longer finds ${key} among the writers`);
    }
  });

  it('no road leads to a writer without the question', () => {
    assert.deepEqual(unasked, [], `${unasked.length} writer(s) can make a space bigger and nobody asked whether there is room. Run the operation inside withRoom( `
      + 'at the function that knows its size, or add a row to PASSES with the reason why it never needs room.');
  });

  it('every reason is still needed', () => {
    assert.deepEqual([...PASSES.keys()].filter(key => !used.has(key)).map(key => key.replace('server/src/', '')).sort(), [],
      'no road to a writer ends at these functions: remove the rows, or whatever takes the name later passes unasked');
    assert.deepEqual([...(callers.get(`server/src/${ONLY_TESTS_CALL}`) ?? [])], [], `the server calls ${ONLY_TESTS_CALL} now: its caller has to ask`);
  });

  it('a door that asks through another function asks through one that asks', () => {
    for (const name of ASK_FOR_OTHERS) {
      assert.match(index.bodies.get(`server/src/${name}`)?.body ?? '', /\b(?:withRoom|holdRoom)\s*\(/, `${name} asks for nothing any more, and every door that uses it counts as asked`);
    }
  });

  it('nobody is let through without asking but those named here', () => {
    const through = [...(callers.get('server/src/quota/space-room.ts:withoutAskingForRoom') ?? [])].map(key => key.replace('server/src/', ''));
    assert.deepEqual(through.sort(), Object.keys(LET_THROUGH).sort());
  });

  it('every per-space collection is asked for or has its reason', () => {
    const names = Object.values(SPACE_COLLECTIONS);
    assert.ok(names.length >= 17, `only ${names.length} per-space collections in SPACE_COLLECTIONS: the registry moved`);
    assert.deepEqual(names.filter(n => ASKED.has(n) === NOT_ASKED.has(n)), [], 'a per-space collection is in both lists or in neither: whoever writes it is judged by nothing');
    assert.deepEqual([...ASKED, ...NOT_ASKED.keys()].filter(n => !names.includes(n)), [], 'a list names a collection the registry does not have');
  });

  it('every route that writes a record is sent to a full space, or has its reason', () => {
    assert.ok(WRITES.length >= 19, `only ${WRITES.length} rows: some were dropped`);
    assert.deepEqual(unplacedRoutes(), { missing: [], both: [], stale: [] });
  });
});

describe('the rule names a writer that does not ask', () => {
  const file = 'server/src/spaces/planted.ts';
  // Each statement stands at the start of its line, as the index expects of a module: an indented one is no function to it.
  const imports = [
    "import { col } from '../db/mongo.js';",
    "import { spaceCollection } from '../db/space-collection.js';",
    "import { withRoom } from '../quota/space-room.js';",
  ].join('\n');
  const planted = (body) => {
    const { writers, unasked } = judge(indexSources(new Map([[file, `${imports}\n${body}\n`]]), { functionFloor: 1 }),
      new Map([['server/src/spaces/planted.ts:sweep', 'a reason']]), {});
    assert.equal(writers.length, 1, 'the planted writer is not seen, so a case without a finding would say nothing');
    return unasked;
  };
  const writer = "async function store(spaceId, doc) { await col(spaceCollection(spaceId, 'facts')).insertOne(doc); }";

  it('one that nobody asks for, by its road', () => {
    assert.deepEqual(planted(`${writer}\nexport async function save(spaceId, doc) { await store(spaceId, doc); }`), ['spaces/planted.ts:store <- spaces/planted.ts:save']);
  });

  it('one that asks after it has written', () => {
    assert.deepEqual(planted("export async function save(spaceId, doc) { await col(spaceCollection(spaceId, 'facts')).insertOne(doc); await withRoom(spaceId, { brain: 1 }, async () => {}); }"),
      ['spaces/planted.ts:save']);
  });

  it('one of whose two callers one does not ask', () => {
    assert.deepEqual(planted(`${writer}\nexport async function save(spaceId, doc) { await withRoom(spaceId, { brain: 1 }, () => store(spaceId, doc)); }\n`
      + 'export async function quietly(spaceId, doc) { await store(spaceId, doc); }'), ['spaces/planted.ts:store <- spaces/planted.ts:quietly']);
  });

  it('and none that is asked for on every road, that has a reason, or that only removes', () => {
    assert.deepEqual(planted(`${writer}\nexport async function save(spaceId, doc) { await withRoom(spaceId, { brain: 1 }, () => store(spaceId, doc)); }\n`
      + 'export async function sweep(spaceId, doc) { await store(spaceId, doc); }\n'
      + "export async function remove(spaceId) { await col(spaceCollection(spaceId, 'facts')).deleteMany({}); }"), []);
  });
});
