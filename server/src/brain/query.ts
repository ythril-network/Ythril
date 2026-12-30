/**
 * Structured read-only query (`queryBrain`) — the operator-whitelisted Mongo query surface.
 *
 * Split out of brain/fact.ts (A17.4). This is the raw-Mongo query path behind REST /query and the
 * MCP `query` tool; distinct from the recall filter DSL in filter.ts. Holds the query builder, the paging
 * rules and the projection guard that never lets `embedding` out — the operator refusals and the ReDoS
 * guard moved to `brain/filter-sanitizer.ts`, which both filter grammars now share.
 */
import { col } from '../db/mongo.js';
import { BUDGET_REQUEST_FIELDS } from './result-budget.js';
import { BRAIN_COLLECTIONS, type BrainCollection } from '../config/types.js';
import { normaliseProjection, toMongoProjection } from './projection.js';
import { sanitizeFilter, type CallerCheckedFilter } from './filter-sanitizer.js';
import { CONVENIENCE_KEYS, EXACT_TYPE_SCHEMA } from './list-conveniences.js';
import { SCHEMA_VERSION_FILTER_KEYS } from './schema-version-args.js';
import { LITERAL_VALIDITY_SCHEMAS, WALK_VALIDITY_SCHEMAS } from './edge-validity.js';
import { UNSUPPORTED_PAGE_PARAMS } from '../util/pagination.js';
import { skipRefusal } from '../util/strict-limit.js';
import { LANDING_ORDER } from './list-sort.js';
import { peerList, peerText, NAME_QUOTED } from '../util/log.js';
import { withoutFeedMarkersIfFiles } from '../files/live-file-row.js';

/*
 * Re-exported, not re-implemented. Several callers and gates import `sanitizeFilter` from here because this
 * is where it lived; repointing all of them in the same change would bury the move in unrelated diff. The
 * module is the definition, this is an alias, and there is one implementation either way.
 */
export { sanitizeFilter };

/*
 * THE SANITIZER MOVED to `brain/filter-sanitizer.ts`, and this note is here because it was the reason to
 * open this file.
 *
 * It was the operator refusals, the ReDoS guard and the depth cap, living beside the query builder that
 * happened to be their first caller — while the key-shape guard for the OTHER filter grammar lived in
 * `brain/filter.ts`. One rule, two files, and each grammar protected by a different subset of it.
 *
 * Owner, 2026-09-17: *"add the sanitizer and make it a real module."* It is also where value coercion
 * will go — casting a string `_id` to an `ObjectId`, for one — because the walk is the only place that
 * sees every value in context.
 */

const ALLOWED_COLLECTIONS = new Set<string>(BRAIN_COLLECTIONS);

/**
 * The body keys `POST /api/brain/spaces/:id/query` accepts, as a VALUE so the route can refuse everything else.
 *
 * The fleet integrator sent `skip`, got a 200, and got page one back — *"it cost us a fabricated number"*. A permissive body is the
 * defect; `skip` was only how they found it. This set lives beside `queryBrain` rather than in the router so that adding
 * a parameter to the query and forgetting to allow it in the body is one edit rather than two.
 */
export const QUERY_BODY_FIELDS: ReadonlySet<string> = new Set([
  // `space` is a BODY field since 5.0, and omitting it reads across every space the token may read.
  // The fan-out is not new — this route already paged across the members of a personal view.
  'space',
  'collection', 'filter', 'projection', 'limit', 'skip', 'sort', 'dir', 'maxTimeMS',
  /*
   * The NAME conveniences, which are a JOIN rather than part of the predicate: the caller gives a name
   * and the server resolves it to ids, per member space, before filtering. A client cannot express
   * them in `filter` — ids belong to the space that owns them — which is why they are arguments.
   *
   * Added here and to the tool in one change, because a parameter on one door and not the other is the
   * defect this repo pays most for.
   */
  'entityName', 'fromName', 'toName',
  // An edge's period asked (Q-878), from the module that reads it, so the tool and this body take the same names.
  ...Object.keys(LITERAL_VALIDITY_SCHEMAS),
  /*
   * The schema-version arguments (Q-741), spread from the module that resolves them per member, for the same reason as the
   * conveniences below: one list, so the tool and this body cannot take different names.
   */
  ...SCHEMA_VERSION_FILTER_KEYS,
  /*
   * The five list CONVENIENCES, spread from the module rather than spelled here — one list, so a
   * sixth name cannot reach the tool and miss this set. The nine per-collection list routes have
   * always taken them and `filter` did not, which is a capability the browser had and an agent did
   * not. See `brain/list-conveniences.ts` for what each means and what it refuses.
   */
  ...CONVENIENCE_KEYS,
  // How `type` reads (Q-771), from the same module.
  ...Object.keys(EXACT_TYPE_SCHEMA),
  /*
   * The diagnostics projection the four per-collection list routes honour. It was missing here, so a
   * caller asking this door for diagnostics got a 400 for a parameter its twin accepts — and adding it
   * without wiring the projection would have been the worse half: a 200 with the flag doing nothing.
   */
  'includeDiagnostics',
  // `lang` (Q-998): one language per marked property in each row, as on `recall` and `graph_traverse` (`LANG_SCHEMA`, `brain/language-read.ts`).
  'lang',
  /*
   * Present a chrono entry's DERIVED status rather than the stored one. Opt-in and default OFF, so this
   * door answers exactly as it did — the list route derives unconditionally, and that difference used to
   * be settled by WHICH DOOR a caller picked rather than by anything they could ask for.
   */
  'deriveStatus',
  // Only the chrono entries that hold a date with no clear meaning (Q-631), declared beside `deriveStatus` in `brain/list-decorations.ts`.
  'unclearDates',
  /*
   * ONE file, by its stored path — and the reason it is an argument rather than `filter: { path }` is that
   * the argument is NORMALISED. See `brain/file-path-arg.ts`: a caller holding a Windows-style spelling
   * finds the record, and through a bare equality finds nothing while getting a 200.
   */
  'path',
  /*
   * The size budget, which this route had none of: `limit` caps ROWS and says nothing about how big one is,
   * so a page of file records had no ceiling on the one read route a fleet actually pages through.
   *
   * `remainderDump` is deliberately NOT here. On `recall` it keeps the tail as a read spill because a ranked
   * answer is recomputed on every call; `/query` pages for real — `skip` is a database skip over a total order —
   * so `nextSkip` is the whole answer and a spill would be a copy nobody needs. Accepting the flag
   * and ignoring it would be the silent-drop defect this body was made strict to prevent.
   */
  ...BUDGET_REQUEST_FIELDS,
]);

/**
 * The other three brain READ routes that take a body, and had the same permissive-body defect `/query` was reported
 * for. The fleet integrator found it on `/query` because that is the one they were paging; `traverse`, `recall` and `find-similar`
 * dropped unknown keys just as silently, and a mistyped `topK` or `minScore` there produces a wrong answer with a 200
 * exactly the same way.
 *
 * Listed as data so `brain-read-bodies-are-strict.test.js` can assert BY SHAPE that every read route on the search
 * router refuses unknown keys, rather than checking the one key that was reported.
 */
export const TRAVERSE_BODY_FIELDS: ReadonlySet<string> = new Set([
  'startId', 'direction', 'edgeLabels', 'maxDepth', 'limit',
  'includeChrono', 'includeMemories', 'includeFiles', 'includeEdges',
  // The moment the walk reads at (Q-878), as on the tool (`WALK_VALIDITY_SCHEMAS`, `brain/edge-validity.ts`).
  ...Object.keys(WALK_VALIDITY_SCHEMAS),
  // `F-32`: the bodies of what the walk reached, projected — the same parameters the MCP tool takes.
  'projection', 'includeDiagnostics',
  // `lang` (Q-998): one language per marked property in each body, as on the tool (`LANG_SCHEMA`, `brain/language-read.ts`).
  'lang',
  // `Q-132`: the answer paged under the byte budget, as every result path is.
  'skip', 'maxChars', 'maxBytes', 'maxTokens', 'remainderDump',
]);

/*
 * `RECALL_BODY_FIELDS` WAS HERE, AND IT WAS DELETED RATHER THAN LEFT UNUSED.
 *
 * `POST /api/brain/recall` keeps no key list any more: it hands its whole body to `callTool`, which
 * validates against the `recall` tool's published `inputSchema` and its `additionalProperties: false`.
 * That is stricter than this set ever was, and it cannot fall behind a parameter added to the tool,
 * because it IS the tool's parameters.
 *
 * The note is here because the list looked harmless once it stopped being read. It gated no request and
 * still read like the contract: `client-bodies-match-server.test.js` was comparing the Angular client
 * against it, so the client could have drifted from what the server enforces while a green gate said the
 * two agreed. A list nothing consults is not dead weight, it is a second answer nobody is checking.
 */
export const FIND_SIMILAR_BODY_FIELDS: ReadonlySet<string> = new Set([
  // `space` is a BODY field since 5.0. It has a NARROWER job here than on recall: it says where the SEED
  // ENTRY lives, not where to search. Omit it and the entry is located across every readable space;
  // `crossSpace` is the separate axis that widens the SEARCH, which is why both exist.
  'space',
  'entryId', 'entryType', 'topK', 'minScore', 'targetTypes', 'crossSpace',
  // `traverse` and `includeFileContent` were on the MCP tool's schema and read by its handler while this route read
  // neither. Found by the gate that compares every declared surface against these sets, not by a report — the
  // strict body turned a silently-ignored parameter into a 400, which is how it surfaced at all.
  'traverse', 'includeFileContent', 'includeDiagnostics', 'projection',
  // `lang` (Q-998): as on `recall`, `filter` and `graph_traverse` (`LANG_SCHEMA`, `brain/language-read.ts`).
  'lang',
  // As on `recall` (Q-90): the record-meta rule at every depth, same name and default on both doors.
  'includeRecordMeta',
  ...BUDGET_REQUEST_FIELDS,
  'skip', 'remainderDump',
]);

/**
 * The refusal itself, in one place so all four routes phrase it identically.
 *
 * Returns the offending keys, or `null` when the body is clean. The keys are NAMED: `{"error":"unknown field"}` sends a
 * caller reading their own request looking for which one, and the entire value of refusing is to shorten that search to
 * zero. `unrecognized_keys` matches the shape the spaces routes already return, so a client that already handles that
 * one needs no new branch.
 */
/** How many unknown keys a refusal names (and lists in `unrecognized_keys`); the rest are counted in the text. */
const UNKNOWN_NAMED = 10;

export function unknownBodyFields(
  body: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): { error: string; unrecognized_keys: string[] } | null {
  const unknown = Object.keys(body).filter(k => !allowed.has(k));
  if (unknown.length === 0) return null;
  /*
   * A PAGING ALIAS GETS NAMED, because the generic sentence is not enough for the one caller this
   * actually happened to.
   *
   * The fleet integrator paged a list route with `offset`, which was accepted and ignored, and summed
   * 67 identical pages into a count 67 times the truth. The query-string routes answered that with
   * `unsupportedPageParam`; those routes are gone (`B-9` step 3b), and a strict body already refuses an
   * unknown key — but refusing it with "Allowed: space, collection, filter, …" leaves the caller to spot
   * that `skip` is the one they wanted. Saying it costs one sentence.
   */
  const aliases = unknown.filter(k => k in UNSUPPORTED_PAGE_PARAMS)
    .map(k => `'${k}' is not a parameter of this endpoint — use '${UNSUPPORTED_PAGE_PARAMS[k]}'`);
  return {
    // The caller's keys through the one renderer (`peerList`, each cut at `NAME_QUOTED`) — the MCP validator quotes
    // an unknown property by the same bound (bundle-30 I6, C18); a key echoed whole could be any size the body was.
    error: [...aliases, `Unknown field(s): ${peerList(unknown, ', ', { count: UNKNOWN_NAMED, each: NAME_QUOTED })}. `
      + `Allowed: ${[...allowed].join(', ')}`].join('; '),
    unrecognized_keys: unknown.slice(0, UNKNOWN_NAMED).map(k => peerText(k, { max: NAME_QUOTED })),
  };
}

/**
 * How many rows `filter` returns when the caller does not say — A DEFAULT, NOT A CAP.
 *
 * Owner, 2026-09-17: *"cap should be a parameter and default to 200"*. It WAS a hard clamp of 100, applied
 * silently: a caller asking for 200 got 100 back, with `total` and `truncated` making it read as a correct
 * short page. That mattered because `filter` is replacing the nine per-collection list routes, which cap at
 * 200 (`edges`, `files`) and 500 (`facts`, `entities`, `chrono`) — so the replacement returned LESS than
 * every door it replaces, and the three it replaces did not agree with each other either.
 *
 * **What actually bounds an answer, now that the row count does not.** The clamp was never the protection:
 *   - the BYTE budget (`maxChars` / `maxBytes`) trims the page and says so, with `nextSkip` to continue;
 *   - `maxTimeMS`, hard-capped at 10 000, bounds the query's duration whatever `limit` says;
 *   - on a VIEW `skip + limit` must stay under `PROXY_PAGE_CEILING`, which is an explicit 400 naming
 *     the limit rather than a silent trim.
 *
 * So an absurd `limit` is refused loudly on a view, bounded in time on a single space, and trimmed with
 * disclosure either way. A silent clamp added nothing those three do not do, and hid the one thing they
 * report.
 */
export const DEFAULT_QUERY_LIMIT = 200;

/**
 * `limit` and `skip` for a `filter` call — one parser, because the two doors had two and they disagreed.
 *
 * ## The defect this fixes, found by deleting the routes that hid it
 *
 * Measured against a live instance while moving the last list callers onto `filter`:
 *
 * | sent | `skip` | `limit` |
 * |---|---|---|
 * | `"abc"` | `400` | accepted, silently the default |
 * | `-5` | `400` | accepted, silently the default |
 * | `0` | valid — the first page | accepted, silently the default |
 *
 * One endpoint, one question — *where does this page start and how big is it* — and two answers to a value
 * it cannot use. `skip` refused out loud for the reason written beside it: reading a bad value as "start
 * from the beginning" returns a page that is not the page asked for, with a 200 on it. Every word of that
 * applies to `limit`, which was quietly answering with 200 rows to a caller who asked for something else.
 *
 * The per-collection list routes coerced BOTH, and had to: a query string has no types, so `?limit=abc` is
 * indistinguishable from a caller who meant something. A JSON body does have types, so there is no guess
 * left to make and refusing is strictly better information.
 *
 * ## Why one function rather than the same six lines on each door
 *
 * They already were the same six lines on each door, which is how they came to differ: `skip`'s refusal was
 * copied to both and `limit`'s default was copied to both, and nobody compared the two parameters to each
 * other. A caller cannot be told "the body is the tool's arguments" and then find one argument stricter
 * than its neighbour depending on which one they typo'd.
 *
 * `0` is a valid `skip` and NOT a valid `limit`: the first page starts at zero, and a page of zero rows is
 * a request for nothing that would come back looking like an empty collection.
 */
export function parseQueryPaging(
  raw: { limit?: unknown; skip?: unknown },
): { limit: number; skip: number } | { error: string } {
  const { limit, skip } = raw;
  const skipError = skip === undefined ? null : skipRefusal(skip);
  if (skipError) return { error: skipError };
  if (limit !== undefined && (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1)) {
    return { error: 'limit must be a positive integer' };
  }
  return {
    limit: typeof limit === 'number' ? limit : DEFAULT_QUERY_LIMIT,
    skip: typeof skip === 'number' ? skip : 0,
  };
}

/**
 * The ceiling on a VIEW's merged window.
 *
 * A view page needs `skip + limit` rows from EACH member, so a deep page on a fleet multiplies. The ceiling makes that
 * cost bounded and, more importantly, makes exceeding it an explicit 400 naming the limit — the alternative, which shipped
 * in 2.8.0, was an empty page for any `skip` past the window while `total` reported the true count.
 *
 * A single space is not subject to it: `skip` goes to MongoDB and is correct at any depth.
 */
export const PROXY_PAGE_CEILING = 1000;

/** LANDING order, the default of every Brain list: defined beside the sort parse every list function reads (`brain/list-sort.ts`) and exported from here too. */
export { LANDING_ORDER };

/**
 * The default result order, as DATA so the same value can go to MongoDB and to the merge comparator: landing order, whatever the collection.
 *
 * `_id` last is not decoration: it makes the order TOTAL, which is what lets `skip` page without a row drifting between
 * pages and being seen twice or missed. Any caller-supplied sort gets `_id` appended for the same reason — see
 * `toMongoSort` in list-sort.ts, which has always done this for the list endpoints.
 */
export const DEFAULT_QUERY_SORT: Record<string, 1 | -1> = LANDING_ORDER;

/**
 * A comparator for a given sort document, for merging pages across the members of a personal view.
 *
 * Built FROM the sort that was handed to MongoDB rather than written out separately. The previous version hardcoded the
 * default keys, which was correct only for as long as `/query` had no `sort` parameter: the moment a caller could choose
 * an order, a personal view would have merged its members by the OLD one and returned a page in an order it did not ask
 * for — a wrong answer with a 200, which is the defect class this route was just fixed for.
 */
export function compareBySort(sort: Record<string, 1 | -1>): (a: unknown, b: unknown) => number {
  const keys = Object.entries(sort);
  return (a, b) => {
    const A = a as Record<string, unknown>;
    const B = b as Record<string, unknown>;
    for (const [i, [key, dir]] of keys.entries()) {
      // A dotted key (`_converted.weight`, Q-997) is read by path: a flat lookup found nothing and ordered by `_id` alone.
      const av = key.includes('.') ? readDotted(A, key) : A[key];
      const bv = key.includes('.') ? readDotted(B, key) : B[key];
      if (av === bv) continue;
      const aMissing = av === undefined || av === null;
      const bMissing = bv === undefined || bv === null;
      if (aMissing && bMissing) continue;
      if (aMissing || bMissing) {
        // The FIRST key: a record missing it sorts LAST in either direction (`queryBrain` reads an ascending sort in two segments to put
        // it there, Q-997): `undefined` must not win a descending sort, or a partially projected document would lead a page it has no claim to.
        // A LATER key (the `pos` tie of a chosen sort, a row whose position is still being carried): the store's own order, which sorts a
        // missing value as null, below every value: first ascending, last descending. Each member's window is read in that order, so a
        // merge that placed the row elsewhere would cut a page across windows that are not in its order and skip or repeat a row.
        const missingFirst = i > 0 && dir === 1;
        return aMissing === missingFirst ? -1 : 1;
      }
      return (av > bv ? -1 : 1) * (dir === -1 ? 1 : -1);
    }
    return 0;
  };
}

/** The value at a dotted path of `row`, or `undefined`. */
function readDotted(row: Record<string, unknown>, path: string): unknown {
  let v: unknown = row;
  for (const k of path.split('.')) v = v !== null && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined;
  return v;
}

/** The default order, as a comparator. Kept as a named export because most callers want exactly this. */
export const compareQueryOrder = compareBySort(DEFAULT_QUERY_SORT);

/** Structured read-only query (operator whitelist enforced) */
/**
 * How far past the answer budget a single-space read may go before it stops — the READ bound (`Q-108`).
 *
 * `filter`'s `limit` is documented as NOT capped (a clamp made a page of 200 read as a correct page of 100), and
 * the byte budget trims the ANSWER — but only after `limit` rows were read into the heap, so `limit: 1e6` held the
 * whole collection to return a page of it. The bound is on what is read instead: rows are taken off the cursor until
 * they are twice the budget, which the answer trims to the budget and hands back `nextSkip` for. Twice rather than
 * once because the answer is decorated after the read, so a raw row is not exactly the size of what is returned.
 */
export const READ_BUDGET_SLACK = 2;

/**
 * Take rows off `docs` until they would outgrow `READ_BUDGET_SLACK` × the answer budget, then stop — leaving the
 * iterator, so a cursor is closed rather than drained. `cut` says the read stopped before the rows ran out.
 */
export async function readWithinBound<T>(docs: AsyncIterable<T>, budget: { chars: number; bytes: number | null }): Promise<{ rows: T[]; cut: boolean }> {
  const charCap = READ_BUDGET_SLACK * budget.chars;
  const byteCap = budget.bytes === null ? null : READ_BUDGET_SLACK * budget.bytes;
  const rows: T[] = [];
  let chars = 0;
  let bytes = 0;
  for await (const doc of docs) {
    rows.push(doc);
    const text = JSON.stringify(doc) ?? '';
    chars += text.length;
    if (byteCap !== null) bytes += Buffer.byteLength(text, 'utf8');
    if (chars > charCap || (byteCap !== null && bytes > byteCap)) return { rows, cut: true };
  }
  return { rows, cut: false };
}

/**
 * Milliseconds of a call's deadline that are left when `now`: the budget less what was spent since `startedAt`, at least 1 (the store reads a
 * `maxTimeMS` of 0 as no bound at all, so a spent deadline is sent as the shortest one there is).
 */
export function remainingMs(startedAt: number, budgetMs: number, now: number = Date.now()): number {
  return Math.max(1, budgetMs - (now - startedAt));
}

/** Whether the second segment of a missing-last read needs the size of the first: only a page that began past it (it took nothing from it, and skipped some). */
export function secondSegmentNeedsCount(p: { skip: number; taken: number }): boolean {
  return p.taken === 0 && p.skip > 0;
}

/**
 * Where the records without the sort key are read from, after the first segment (the records holding it) answered `taken` rows for a page of
 * `take` rows from `skip`; `undefined` when the page is full. A page that began inside the first segment skips nothing of the second; one that
 * began past it skips what is left of its skip after the `present` rows that hold the key ({@link secondSegmentNeedsCount} says when `present` is read).
 * Pure, so the arithmetic that decides where a page across the boundary resumes is tested over every row of its table.
 */
export function planSecondSegment(p: { skip: number; take: number; taken: number; present?: number }): { skip: number; take: number } | undefined {
  if (p.taken >= p.take) return undefined;
  return { skip: secondSegmentNeedsCount(p) ? Math.max(0, p.skip - (p.present ?? 0)) : 0, take: p.take - p.taken };
}

export async function queryBrain(
  spaceId: string,
  collectionName: BrainCollection,
  filter: CallerCheckedFilter,
  projection?: Record<string, unknown>,
  limit = 20,
  maxTimeMS = 5000,
  /**
   * Rows to discard before the page. The fleet integrator reported `skip` being accepted at 200 and silently ignored on
   * `POST /query`, which cost them a fabricated number: a paged sweep re-read page one every time and was counted as
   * if it had advanced. A wrong number that looks right is worse than an error, so this parameter is honoured here
   * rather than validated at the door and dropped.
   *
   * Paging is only meaningful because the sort below is TOTAL — `_id` breaks every tie — so no row can drift between
   * pages and be seen twice or missed.
   */
  skip = 0,
  /**
   * Order to apply, defaulting to `DEFAULT_QUERY_SORT`. Passed in rather than chosen here so the caller can hand the
   * SAME value to `compareBySort` when merging a personal view's members — two expressions of one order is the drift this
   * codebase keeps paying for.
   */
  sort: Record<string, 1 | -1> = DEFAULT_QUERY_SORT,
  /**
   * The answer budget, when the caller wants the READ bounded by it (`readWithinBound`), and what to call when the
   * read stopped early. A view merge must NOT pass it: a member cut short would drop rows the merged order needs.
   */
  read?: { bound: { chars: number; bytes: number | null }; onCut: () => void },
  /**
   * When the CALL began (`Date.now()` taken once by the caller): every read of a call over the members of a view, and the counts, take what is
   * left of one `maxTimeMS` from it, so N members cost the bound and not N times it. Absent: this read starts the clock itself.
   */
  startedAt: number = Date.now(),
) {
  if (!ALLOWED_COLLECTIONS.has(collectionName)) {
    throw new Error(`Unknown collection '${collectionName}'`);
  }
  // NOT re-checked here. The caller's filter was checked where it was still identifiable as theirs — see
  // `CallerCheckedFilter`, which is what makes this parameter impossible to pass a raw object to.
  // A feed marker is no record of a file, so this door never serves one (`withoutFeedMarkersIfFiles`); the audit rows soft delete keeps it still serves.
  const safeFilter = withoutFeedMarkersIfFiles(collectionName, filter as Record<string, never>) as Record<string, never>;
  const safeMaxTime = Math.min(maxTimeMS, 10_000);
  // One deadline for every read of the call (the first segment, the count of it, the second segment, and every member's): each takes what is left of it.
  const timeLeft = () => remainingMs(startedAt, safeMaxTime);
  const collName = `${spaceId}_${collectionName}`;
  const find = (predicate: Record<string, never>, rowsToSkip: number, rowsToTake: number) => col(collName)
    // The deadline is an option of the read, not a call on its cursor: a scope's bound lowers only a `maxTimeMS` it can
    // see in the options, and the driver drops a chained one when it applies an injected `timeoutMS` (Q-358).
    .find(predicate, { maxTimeMS: timeLeft() })
    // Deterministic landing order by default (`LANDING_ORDER`: what landed here most recently first), which keeps recent arrivals and writes visible
    // under the default limit even when historical datasets grow large. Every order ends in `_id`, so it is total and pageable.
    .sort(sort)
    // Skip BEFORE limit, which is the order the driver applies regardless of call order — spelled out here because
    // the reverse reading (limit the page, then drop rows from it) would silently return short pages.
    .skip(rowsToSkip)
    // Clamped by the CALLERS (both routes cap the caller-facing page at 100) rather than here, because the view merge
    // legitimately needs a larger internal fetch: to return rows [skip, skip+limit) of a MERGED set it must read
    // skip+limit from each member. Clamping at 100 here is what made every page past row 100 come back EMPTY while
    // `total` reported the true count — a wrong answer that looked right, shipped in 2.8.0 and caught by auditing the
    // surface rather than by any test, because the tests tiled 12 and 25 rows entirely inside the window.
    //
    // A floor of 1 so a computed 0 cannot mean "no rows"; the ceiling is the callers' business and is documented there.
    .limit(rowsToTake)
    // No withheld field is returned (`NEVER_RETURNED_FIELDS`: the vector, `deliveredBy`, the write guard). This is
    // MERGED with the caller's projection rather than applied as a second `.project()` — a second call replaces the
    // first in the MongoDB driver, which previously discarded the caller's projection entirely.
    .project(mergeEmbeddingExclusion(projection) as Record<string, never>);
  const rowsToSkip = Math.max(Math.floor(skip) || 0, 0);
  const rowsToTake = Math.max(1, Math.floor(limit));
  const [primary, primaryDir] = Object.entries(sort)[0] ?? ['_id', -1];
  /*
   * MISSING LAST, on an ascending sort too (Q-997). The store sorts a missing field with `null`, below every value, so an ascending sort put the
   * records without the key FIRST while the merge across a view's members (`compareBySort`) puts them last in either direction: one member and
   * a view of two answered one question in two orders. So an ascending sort by anything but `_id` reads in two segments: the records holding
   * the key in the requested order, then, only when that page comes back short, the records without it in the same order (the keys after it),
   * with what is left of the skip and the limit. The segments partition the predicate, so `countBrain` is unchanged. A descending sort
   * already puts the missing last, and the default `LANDING_ORDER` is descending, so its `(pos, _id)` index path is untouched.
   */
  const docs: AsyncIterable<Record<string, unknown>> = primary === '_id' || primaryDir !== 1
    ? find(safeFilter, rowsToSkip, rowsToTake)
    : (async function* missingLast() {
      const present = { $and: [safeFilter, { [primary]: { $ne: null } }] } as unknown as Record<string, never>;
      let taken = 0;
      for await (const doc of find(present, rowsToSkip, rowsToTake)) { taken++; yield doc; }
      const presentRows = secondSegmentNeedsCount({ skip: rowsToSkip, taken })
        ? await col(collName).countDocuments(present, { maxTimeMS: timeLeft() }) : 0;
      const second = planSecondSegment({ skip: rowsToSkip, take: rowsToTake, taken, present: presentRows });
      if (!second) return;
      // The same order: every row of this segment lacks the primary key, so it orders by the keys after it (`_id` at least).
      const absent = { $and: [safeFilter, { [primary]: null }] } as unknown as Record<string, never>;
      yield* find(absent, second.skip, second.take);
    })();
  if (!read) {
    const all: Record<string, unknown>[] = [];
    for await (const doc of docs) all.push(doc);
    return all;
  }
  const { rows, cut } = await readWithinBound(docs, read.bound);
  if (cut) read.onCut();
  return rows;
}

/**
 * How many documents the filter matches, ignoring `limit` and `skip`.
 *
 * The fleet integrator had to fabricate a number because `count` on the response is the PAGE length: a caller sweeping with `skip`
 * cannot tell a short last page from a truncated one without an extra request that returns nothing. This is the number
 * they were computing by hand.
 *
 * Same `sanitizeFilter` and same deadline as the read, so a filter that is safe to query is safe to count and a count
 * cannot outlive the query it belongs to.
 */
export async function countBrain(
  spaceId: string,
  collectionName: BrainCollection,
  filter: CallerCheckedFilter,
  maxTimeMS = 5000,
  /** When the call began: the count takes what is left of the bound (see {@link queryBrain}'s `startedAt`). */
  startedAt: number = Date.now(),
): Promise<number> {
  if (!ALLOWED_COLLECTIONS.has(collectionName)) {
    throw new Error(`Unknown collection '${collectionName}'`);
  }
  return await col(`${spaceId}_${collectionName}`).countDocuments(
    // The same rows the read serves: never a feed marker.
    withoutFeedMarkersIfFiles(collectionName, filter as Record<string, never>) as Record<string, never>,
    { maxTimeMS: remainingMs(startedAt, Math.min(maxTimeMS, 10_000)) },
  );
}

/**
 * The store projection of a caller's projection: the caller's fields, and never a withheld one (`Q-446`).
 *
 * MongoDB forbids mixing inclusion and exclusion (except for `_id`), so the withheld fields
 * (`NEVER_RETURNED_FIELDS`) cannot simply be appended as `field: 0` to whatever arrived:
 *  - no projection, or an exclusion → every withheld field gains `field: 0`;
 *  - an inclusion → a withheld field (or a path into one) is dropped rather than honoured, and an inclusion
 *    left with nothing is `{_id: 1}` — never `{}`, which the store reads as "every field".
 *
 * The name is older than the rule: it said "embedding" while the vector was the only withheld field, and the
 * tests that pin the store form import it by that name.
 */
export function mergeEmbeddingExclusion(
  projection?: Record<string, unknown>,
): Record<string, 0 | 1> {
  // The reading of the caller's intent and the withheld step live in `brain/projection.ts`, so every door — this
  // store read, recall's in-memory projection, the graph walks — decides them the same way.
  return toMongoProjection(normaliseProjection(projection));
}
