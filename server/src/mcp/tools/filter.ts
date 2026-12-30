/**
 * The `filter` tool — a structured, read-only query over one brain collection.
 *
 * ## Why it is not in `search.ts` with `recall` and `find_similar`
 *
 * It was, and `no-new-god-files` is what moved it: that file reached its ceiling and the next change to
 * this tool could not be made without either splitting something out or writing an exemption. The split is
 * the honest one, because the three tools were never one responsibility. `recall` and `find_similar` RANK
 * — they embed, they score, they fuse two rankings. `filter` does not: it takes a predicate and returns
 * every row that satisfies it, which is the EXACT counterpart the tool description already calls it.
 *
 * ## What it shares, and where that shared thing lives
 *
 * Almost everything this tool does beyond dispatching is in a module both doors call — `resolvePredicate`
 * for the conveniences, the file path and the derived chrono status; `decorateMemberRows` and
 * `decoratePage` for the endpoint names and the job progress; `pageAcrossMembers` for a proxy space. That
 * is what makes the move a move rather than a fork: there is no per-door logic here to leave behind.
 */
import { ToolHandler, ToolContext, ToolResult, ToolSchemas } from './types.js';
import { BRAIN_COLLECTIONS, type BrainCollection } from '../../config/types.js';
import { REFUSED_OPERATORS, REGEX_OPERATORS } from '../../brain/filter-sanitizer.js';
import { WITHHELD_FROM_ANSWERS } from '../../brain/recall-shape.js';
import { resolveBudget, applyBudget, budgetFields, type BudgetRequest, defaultBudgetChars, carriagesFor } from '../../brain/result-budget.js';
import {
  queryBrain, countBrain, compareBySort, DEFAULT_QUERY_SORT, DEFAULT_QUERY_LIMIT, PROXY_PAGE_CEILING,
  parseQueryPaging,
} from '../../brain/query.js';
import { parseSortParam, toMongoSort, SORTABLE_FIELDS } from '../../brain/list-sort.js';
import { CONVENIENCE_SCHEMA, EXACT_TYPE_SCHEMA } from '../../brain/list-conveniences.js';
import { FILE_PATH_SCHEMA } from '../../brain/file-path-arg.js';
import { decorateMemberRows, decoratePage, resolvePredicate, PAGE_DECORATION_SCHEMA } from '../../brain/list-decorations.js';
import { DATES_IN_A_FILTER } from '../../brain/chrono-date-filter.js';
import { DERIVED_STATUS_READS } from '../../brain/chrono.js';
import { withoutListDiagnostics } from '../../brain/read-projection.js';
import { FORK_ROWS_IN_READS } from './shared.js';
import { readSpacesOfCallAcross } from '../../spaces/read-scope.js';
import { pageAcrossMembers } from '../../spaces/page-across-members.js';
import { projectionForOrderedMerge } from '../../brain/projection.js';
import { resolveEntityIdsByName } from '../../brain/entities.js';
import { attachedToEntityNamed } from '../../brain/entity-name-scope.js';
import { budgetSizeSchema } from './_page-budget-schema.js';
import { SCHEMA_VERSION_FILTER_SCHEMA, readSchemaVersionAsk } from '../../brain/schema-version-args.js';
import { schemaVersionResolver, schemaVersionEcho } from '../../brain/schema-version-filter.js';
import { networkIdsSharedWithCaller } from '../../networks/network-spaces.js';
import { andPredicates } from '../../db/and-predicates.js';
import { askedSpaces, classOfFilter, usesOfSearch } from '../../metrics/search-use.js';
import { readQuantityOperands, quantityPredicatesFor, quantitySortables, typesNamedByAll } from '../../brain/quantity-filter.js';
import { LANG_SCHEMA, langOf, projectionForLanguageRead } from '../../brain/language-read.js';
import { kindOfCollection } from '../../brain/converted-values.js';
import { getSpaceMeta } from '../../spaces/schema-validation.js';
import { LITERAL_VALIDITY_SCHEMAS, literalValidity, validityPredicate } from '../../brain/edge-validity.js';
import { datesHeld } from '../../sync/positions-ready.js';

export const queryTool: ToolHandler = {
  name: 'filter',
  description: 'Run a structured read-only query (MongoDB filter) against brain collections. ' + FORK_ROWS_IN_READS + 'This is the EXACT counterpart to `recall`: no embedding, no ranking, no score — a predicate, and every row that satisfies it. Reach for it when you know what you are looking for, and for `recall` when you know what it is about.\n\n'
    + 'A FILE THE OPERATOR DELETED IS STILL READABLE HERE, AND ONLY HERE. Where the instance keeps a record of deleted files, that record carries `deletedAt` and this door answers with it — on purpose, because every other way to it is closed: it is out of the file listing, out of every file count, out of `recall` and `similar`, not a graph node and not a link target. Ask for `deletedAt: {"$exists": false}` on `files` to see only the files the space has.\n\n'
    + 'It also reaches records `recall` cannot: a record retired from semantic ranking has no vector, and this reads the collection.\n\n'
    + 'PAY FOR THE FIELDS YOU BRANCH ON, AND NOTHING ELSE: `projection` is the field-selection lever, and '
    + 'this is the only tool that has one. The embedding vector, the peer that delivered a record and an edge\'s write '
    + 'guard are never returned by anything here and cannot be asked for, so there is no flag to hunt for — what costs '
    + 'you is the record BODIES, and a '
    + 'projection of the four fields you actually read turns a page of them into something small.\n\n'
    + 'THE RESPONSE:\n'
    + '• `results` — the matching documents, with ' + WITHHELD_FROM_ANSWERS.join(', ')
    + ' always stripped. Ordered by when each record most recently landed on THIS instance, newest first, unless you pass `sort` (and `dir`, default desc).\n'
    + '• `count` — how many rows are in THIS page. `total` — how many satisfy the filter overall. They differ whenever `limit` bit, and that difference is the only signal that there is more to page through.\n'
    + '• `limit`, `skip` — echoed back, so a pager can carry on without keeping its own state.\n'
    + '• `datesBeingRead`: on `chrono`, for a while after the server started: the spaces whose stored dates are still being read. A filter on a date can miss an entry there; ask again once the field is gone.\n\n'
    + 'A count with no rows is a BUG, not an empty page: `results` is carried in both `content` and `structuredContent`, and a client that reads only one of them gets the whole answer either way. Before 3.1 the rows were in `content` alone, so a client preferring `structuredContent` saw {"count":15,"total":40} and not a single row — reported independently by the canary operator and reproduced here. If you ever see a positive `count` with nothing in it, the instance predates that fix.',
  // Optional since 5.0, matching `POST /api/brain/filter` and the rest of the search family. Omit it and
  // the read runs across every space this token holds `knowledge: read` in.
  //
  // It was left REQUIRED here when the ROUTE was changed — this repo's signature defect happening
  // inside the change that was fixing another instance of it: one rule, two doors, and the MCP one
  // quietly narrower. Caught by an integration test calling `filter` without a space.
  spaceRequired: false,
  // recall / similar / filter fan out per space already, so a list costs them nothing but
  // the parse. Every other tool acts on exactly one space and refuses a list.
  spaceList: true,
  inputSchema: (s: ToolSchemas) => ({
          type: 'object',
          properties: {
            space: s.optionalSpace,
            collection: {
              type: 'string',
              enum: [...BRAIN_COLLECTIONS],
              description: 'Which collection to read. ONE per call — there is no cross-collection query, so '
                + 'answering "everything about X" means one call each. The listed names are the whole set, '
                + 'and they also decide which `sort` fields are legal and which `filter` keys exist: an '
                + '`edges` filter has `from`/`to`/`label`, a `chrono` one has `startsAt`/`status`, and a '
                + 'predicate naming a field the collection does not have simply matches nothing rather than '
                + 'failing.',
            },
            filter: {
              type: 'object',
              // Built from the sets that ENFORCE it (Q-118): this said "only these operators are allowed" over a list
              // nothing enforced, while every query operator but the JavaScript ones was accepted.
              description: `MongoDB filter document. Every MongoDB query operator is accepted except the ones that run JavaScript in the database, which are refused: ${[...REFUSED_OPERATORS].join(', ')}. A predicate that names a field no read returns (${WITHHELD_FROM_ANSWERS.join(', ')}) directly — as a field key, at the top level or inside $and/$or/$nor, or as a "$field" path inside $expr — is refused, naming the field, because matching on it would read it one row at a time; only {field: {$exists: true|false}} is accepted on one. Nesting is capped at depth 8. Every regex the filter would run — ${[...REGEX_OPERATORS].join(', ')}, the last three inside $expr — must be a literal string pattern (not a field path or an expression), length-limited, and is rejected if it risks catastrophic backtracking; $options is allowed only alongside $regex and only with flags i, m, s, x. Results are ordered by when each record most recently landed on this instance, newest first, unless 'sort' is passed (with 'dir', default desc); 'skip' pages through the order used. A numeric comparison on a property a type marks as a quantity compares its value in the usual unit; $unit beside the number names the number's UCUM unit ({"properties.weight": {"$gte": 500, "$unit": "g"}}), and costs a scan of the matching records. ${DATES_IN_A_FILTER}`,
            },
            projection: {
              type: 'object',
              description: 'Fields to include (1) or exclude (0); the non-`_id` keys decide which, and `_id` alone decides it only when it is the only key, so `{_id: 1}` answers each row\'s `_id` and nothing else. A field no read sends (the vector `embedding`, `deliveredBy`, an edge\'s write guards) is dropped from a projection that names it, never honoured: an inclusion left with nothing to include answers `_id` alone. Worth using rather than skipping: a bare query over a dozen records with full bodies is the cheapest way to overrun a token budget, and a projection of the four fields you actually branch on turns that into a page you can read.',
            },
            /*
             * `minimum` and NO `maximum`, and the asymmetry is deliberate. The MCP dispatcher enforces this
             * schema BEFORE the handler runs, so a `maximum` here would REFUSE a page the REST door
             * serves: a 400 on one door and an answer on the other, which the y-flows convention `convention-ythril-both-doors-same-parameters` names in those
             * words as worse than either alone.
             */
            limit: { type: 'number', minimum: 1, default: DEFAULT_QUERY_LIMIT, description: `Max documents in this page. Default ${DEFAULT_QUERY_LIMIT}, and NOT capped — it was silently clamped to 100 until 5.0, so a caller asking for 200 got 100 with \`truncated\` making it read as a correct short page. What bounds an answer instead: the byte budget (\`maxChars\`/\`maxBytes\`) trims it and hands you \`nextSkip\`, \`maxTimeMS\` bounds the query's duration, and through a personal view \`skip + limit\` past the merge ceiling is an explicit 400 naming the limit. Compare \`count\` against \`total\` to know whether more rows satisfy the filter — a full page is not evidence that it is the last one.` },
            skip: { type: 'number', minimum: 0, description: 'Rows to discard before the page, for paging. The result order is total (`_id` breaks every tie), so no row can be seen twice or missed between pages. Through a personal view the page is computed over the MERGED set, not per member.' },
            sort: { type: 'string', description: 'Field to order by. Allowed values depend on the collection (entities: createdAt, name, type; edges: createdAt, label, from, to, type, weight; facts: createdAt, type; chrono: createdAt, title, startsAt, endsAt, status, type; files: createdAt, updatedAt, path), and properties.<q> for a property a type marks as a quantity, compared in its usual unit. An unknown field is refused and names the allowed ones. In either direction, records without the field come last. Omit for the order records landed on this instance in, most recent first.' },
            dir: { type: 'string', enum: ['asc', 'desc'], description: "Sort direction, default desc. Only meaningful with `sort`." },
            entityName: {
              type: 'string',
              description: 'Only records attached to an entity whose name CONTAINS this, case-insensitively. '
                + 'For `facts` and `chrono` only — they carry entity ids, and this resolves the name to those '
                + 'ids first. It is a join rather than a predicate, which is why `filter` cannot express it: '
                + 'ids belong to the space that owns them, so through a personal view the resolution runs per member. A '
                + 'name that matches nothing returns NOTHING rather than everything.',
            },
            fromName: {
              type: 'string',
              description: 'Only edges whose FROM end is an entity whose name contains this. For `edges` '
                + 'only. Direction is data, not a guess — an edge from Alice to Bob matches `fromName: '
                + '"Alice"` and not `toName: "Alice"`.',
            },
            toName: {
              type: 'string',
              description: 'Only edges whose TO end is an entity whose name contains this. For `edges` only.',
            },
            // An edge's period asked (Q-878), declared beside the module that reads it: `brain/edge-validity.ts`.
            ...LITERAL_VALIDITY_SCHEMAS,
            // From the one schema every budgeted tool takes (Q-161). `skip` stays its own: it pages rows with `limit`.
            ...budgetSizeSchema('row'),
            maxTimeMS: { type: 'number', minimum: 1, maximum: 10000, default: 5000, description: 'Server-side query timeout in ms. Default 5000, hard-capped at 10000.' },
            // The five list conveniences, declared beside the module that assembles them — see
            // `CONVENIENCE_SCHEMA` in `brain/list-conveniences.ts`. Spread rather than spelled so the
            // names, their meanings and their assembly cannot drift into three descriptions.
            ...CONVENIENCE_SCHEMA,
            // How `type` reads (Q-771), declared beside it in the same module.
            ...EXACT_TYPE_SCHEMA,
            // The page-decoration asks, declared beside the module that applies them — see
            // `PAGE_DECORATION_SCHEMA` in `brain/list-decorations.ts`. A tool spelling its own
            // descriptions is a second account of that module's behaviour.
            ...PAGE_DECORATION_SCHEMA,
            // ONE file by its stored path, declared beside the module that normalises it — see
            // `FILE_PATH_SCHEMA` in `brain/file-path-arg.ts`. Same reason as the two above: the
            // transform and its description belong in one place or they stop agreeing.
            ...FILE_PATH_SCHEMA,
            // The schema-version arguments (Q-741), declared beside the module that resolves them per member: see
            // `brain/schema-version-filter.ts`.
            ...SCHEMA_VERSION_FILTER_SCHEMA,
            // One language per marked property (Q-998), declared beside the module that chooses it: see `brain/language-read.ts`.
            ...LANG_SCHEMA,
          },
          /*
           * `filter` is NOT required, since 5.0 and on both doors in the same change. A caller narrowing
           * by `tag` alone had to send `filter: {}` to say "and no predicate", which is a shape you have
           * to be told about. An omitted filter is the empty predicate, exactly as `{}` always was.
           */
          required: ['collection'],
          additionalProperties: false,
        }),
  async handle(ctx: ToolContext): Promise<ToolResult> {
    const { args: a } = ctx;
    const collName = String(a['collection'] ?? '');
    if (!(BRAIN_COLLECTIONS as readonly string[]).includes(collName)) {
      /*
       * The MESSAGE is built from the same list the CHECK uses, and it was written out by hand: five
       * names against an enum that admits six. So a caller who mistyped was handed a list excluding a
       * legal value — `links` — and the REST door, which builds this sentence from the real list, told
       * them something different for the same mistake.
       */
      throw new Error(`collection must be one of: ${BRAIN_COLLECTIONS.join(', ')}`);
    }
    const rawFilter =
      a['filter'] != null && typeof a['filter'] === 'object'
        ? (a['filter'] as Record<string, unknown>)
        : {};
    /*
     * The conveniences are merged UNDER `$and`, by the module, never assigned over the caller's
     * predicate — `search` produces an `$or` and so may the caller. See `brain/list-conveniences.ts`;
     * the refusal branch is why it returns a result rather than a predicate.
     */
    // A NAMED space resolves to itself or, for the caller's own view, to the members the dispatcher resolved for this call; an OMITTED one
    // is every space this connection can reach. A view that reads nothing is an EMPTY list here and reads nothing: only an omitted `space`
    // is the cross-space read, so an empty list is never widened.
    const reachable = ctx.accessibleSpaces.map(sp => sp.id);
    const members = ctx.callSpaces.length > 0
      ? readSpacesOfCallAcross(ctx, ctx.callSpaces)
      : reachable;
    const asked = askedSpaces(ctx.callSpaces.length > 0 ? members : undefined, reachable);
    ctx.recordUse?.(usesOfSearch(asked, new Map(), []));
    // PER MEMBER (Q-771): each member's meta decides what `type` reads as and its due-date policy. Resolved once for the call, a view's
    // members were read with the view's (absent) meta. A call reading no member still resolves once, so a bad argument is refused all the same.
    const predicateOf = new Map<string, Record<string, unknown>>();
    for (const mid of members.length > 0 ? members : ['']) {
      const resolved = resolvePredicate(collName, a, rawFilter, mid);
      if ('error' in resolved) throw new Error(resolved.error);
      // A `$unit` is checked before any read: a string the converter reads, beside a numeric comparison, on a property key (Q-996).
      const operands = readQuantityOperands(resolved.predicate);
      if ('error' in operands) throw new Error(operands.error);
      predicateOf.set(mid, resolved.predicate);
    }
    const lang = langOf(a);
    // The same parser the REST door calls, so the two cannot disagree about a value neither can use.
    const paging = parseQueryPaging({ limit: a['limit'], skip: a['skip'] });
    if ('error' in paging) throw new Error(paging.error);
    const { limit, skip } = paging;

    const projection =
      a['projection'] != null && typeof a['projection'] === 'object'
        ? (a['projection'] as Record<string, unknown>)
        : undefined;

    const coll = collName as BrainCollection;

    // The same parser, allowlist and error text the REST route and the list endpoints use; a quantity some member marks sorts by its value in
    // the usual unit (Q-997), judged over the union of the types the members' predicates read.
    const sortParse = parseSortParam(a['sort'], a['dir'], SORTABLE_FIELDS[collName as keyof typeof SORTABLE_FIELDS], quantitySortables(members, coll, typesNamedByAll(predicateOf.values(), kindOfCollection(coll))));
    if ('error' in sortParse) throw new Error(sortParse.error);
    const order = sortParse.sort ? toMongoSort(sortParse.sort) : DEFAULT_QUERY_SORT;
    const sortQuantity = sortParse.sort?.quantity;

    /*
     * THE NAME CONVENIENCES, and they are a JOIN rather than part of the predicate.
     *
     * A record stores entity IDS. The nine per-collection list routes have always accepted a NAME and
     * resolved it server-side before filtering; `filter` took a Mongo predicate and could not, so an agent
     * could not ask for "facts about Alice" by name while a browser could — a capability REST had and MCP
     * did not, hidden by a capability-map pairing that called the two answered.
     *
     * RESOLVED PER MEMBER, which is the part a caller could not do for itself. An id belongs to the space
     * that owns it, so resolving `Alice` against one member and querying another matches nothing while
     * looking entirely correct. That is also why this cannot be pushed to the client when the routes go.
     */
    const nameArg = (k: string): string | undefined =>
      typeof a[k] === 'string' && (a[k] as string).trim() ? (a[k] as string) : undefined;
    const entityName = nameArg('entityName');
    const fromName = nameArg('fromName');
    const toName = nameArg('toName');

    /*
     * REFUSED on a collection it cannot mean, never ignored.
     *
     * `entityName` on `entities` has no meaning — the predicate for that is `filter: { name: ... }` — and
     * dropping it silently hands back every entity in the space to a caller who believes they narrowed the
     * search. The refusal names what to use instead, because "unsupported" without an alternative is how a
     * caller ends up paging the whole collection by hand.
     */
    // Refused on a collection it cannot mean, word for word what the route answers — a caller comparing
    // the two doors should not have to work out that two wordings mean the same thing.
    if (a['deriveStatus'] !== undefined && coll !== 'chrono') {
      throw new Error(`\`deriveStatus\` applies to chrono only, not '${coll}'. `
        + 'Only a chrono entry has a due moment for a status to be derived from.');
    }
    const ENTITY_LINKED: readonly string[] = ['facts', 'chrono'];
    if (entityName && !ENTITY_LINKED.includes(coll)) {
      throw new Error(`entityName applies to ${ENTITY_LINKED.join(' and ')} only, not '${coll}'. `
        + `For entities themselves use filter: { name: ... }; for edges use fromName or toName.`);
    }
    if ((fromName || toName) && coll !== 'edges') {
      throw new Error(`${fromName ? 'fromName' : 'toName'} applies to edges only, not '${coll}'. `
        + `For facts and chrono use entityName.`);
    }
    // An edge's period (Q-878): only what the caller names, since this is the literal read (D-85), and refused on any other collection.
    const period = literalValidity(a, coll);
    if ('error' in period) throw new Error(period.error);

    // The schema version asked for (Q-741), refused by name on a collection with no stamp, a malformed fingerprint, or `schemaChanged`
    // without `older`; resolved per member, once per call, by the module (`brain/schema-version-filter.ts`).
    const versionAsk = readSchemaVersionAsk(coll, a);
    if ('error' in versionAsk) throw new Error(versionAsk.error);

    // A page that only lists counts as a read of the space, not as a search of it (`metrics/search-use.ts`). Said once the arguments are
    // read and before anything that can fail for another reason than them, so a listing that meets such a failure stays a read.
    const useClass = classOfFilter(predicateOf.values(), !!(entityName || fromName || toName || versionAsk.ask) || period.at !== null);
    ctx.recordUse?.(usesOfSearch(asked, new Map(), []), useClass);

    // Each member's predicate with its quantities rewritten under ITS marks (Q-996), resolved before any read so a refusal or the
    // `converted_values_building` 503 comes first; a member a quantity sort reads by its converted values passes the same staleness gate.
    // Before the call's clock starts below: a wait for values being converted takes nothing from `maxTimeMS`.
    const quantityOf = await quantityPredicatesFor(members, coll, predicateOf, sortQuantity);
    const maxTimeMS = typeof a['maxTimeMS'] === 'number' ? a['maxTimeMS'] : 5000;
    // One start for the call: every member read and count takes what is left of `maxTimeMS` (`queryBrain`, `countBrain`), not a clock of its own.
    const startedAt = Date.now();
    // Per member, in the caller's scope: a token bound to a peer places `older` and `sameAs` only against versions it may have (Q-744).
    const versionOf = versionAsk.ask
      ? schemaVersionResolver(coll, versionAsk.ask, maxTimeMS, (mid) => networkIdsSharedWithCaller(mid, ctx.callerRecord))
      : undefined;

    /**
     * The predicate for ONE member: the caller's filter NARROWED by whatever the names and the schema version resolve to there.
     *
     * Every resolution joins under `$and`, never by assignment. It was assigned: `entityName` wrote over a caller's `_id`, `fromName`
     * over a caller's `from`, `toName` over a caller's `to`, so the answer widened to exactly what the caller had excluded
     * (`a-join-argument-narrows-the-callers-filter-db`).
     */
    const filterFor = async (mid: string): Promise<Record<string, unknown>> => {
      const clauses: Record<string, unknown>[] = [];
      // `$in: []` when a name matches nothing, and that is the answer rather than a reason to widen: a
      // typo must not become a full-collection read that looks like a successful search.
      // Through the shared predicate, which covers BOTH the legacy array and link records — reading
      // only the array misses every record written with `linkEntities`, which is the form the guide
      // leads with. See `entity-name-scope.ts` for the measurement.
      if (entityName) clauses.push(await attachedToEntityNamed(mid, coll === 'chrono' ? 'chrono' : 'fact', entityName));
      if (fromName) clauses.push({ from: { $in: await resolveEntityIdsByName(mid, fromName) } });
      if (toName) clauses.push({ to: { $in: await resolveEntityIdsByName(mid, toName) } });
      if (versionOf) clauses.push((await versionOf(mid)).clause);
      if (period.at !== null) clauses.push(validityPredicate(period.at));
      return andPredicates(quantityOf.get(mid) ?? predicateOf.get(mid) ?? {}, ...clauses) ?? {};
    };

    // Resolved before the read, so a bad `maxBytes` is an error rather than a query that ran first — and because the
    // READ is bounded by it: `limit` is not capped, so what bounds the heap is the budget (`Q-108`).
    const queryBudget = resolveBudget(a as BudgetRequest, defaultBudgetChars(ctx.transport), carriagesFor(ctx.transport));
    if (!queryBudget.ok) throw new Error(queryBudget.error);
    // One member only: the database applies skip and limit there, so a read stopped early is simply a shorter page.
    // A merge across a personal view's members reads a window from every member and is bounded by PROXY_PAGE_CEILING instead.
    let readCut = false;
    // Asked before the rows are read: a pass that ends in between leaves an answer that says too much, never one that says too little (Q-631).
    const datesBeingRead = coll === 'chrono' ? members.filter(datesHeld) : [];
    const read = members.length === 1
      ? { bound: { chars: queryBudget.chars, bytes: queryBudget.bytes }, onCut: () => { readCut = true; } }
      : undefined;
    // A merge across members orders the rows it READ, so it reads the order keys and `_id` whatever the projection says,
    // and takes them off again before anything else sees the page (`Q-446` R8). One member needs no merge and reads as asked.
    // A `lang` reply reads `properties` whole and its type key, and projects after choosing (Q-998); without `lang` the read is as asked.
    const langRead = lang ? projectionForLanguageRead(projection, kindOfCollection(coll) ?? coll) : undefined;
    const answerRead = langRead ? langRead.read : projection;
    // A derived status is worked out from fields the projection may leave out, so those are read too, and taken off again as a merge does its own.
    const statusRead = a['deriveStatus'] === true ? projectionForOrderedMerge(answerRead, DERIVED_STATUS_READS) : undefined;
    const readProjection = statusRead ? statusRead.read : answerRead;
    const merge = members.length > 1
      ? projectionForOrderedMerge(readProjection, Object.keys(order))
      : { read: readProjection, finish: undefined };
    // Which members the answer's rows came from, for the usage counters: kept beside the rows, since a projection may leave `spaceId` out.
    const memberOf = new WeakMap<object, string>();
    const inAnswer = new Set<string>();
    const page = await pageAcrossMembers<Record<string, unknown>>({
      members,
      limit,
      skip,
      ceiling: PROXY_PAGE_CEILING,
      compare: compareBySort(order),
      readMember: async (mid, lim, sk) => {
        const rows = await decorateMemberRows(coll, mid,
          (await queryBrain(mid, coll, await filterFor(mid), merge.read, lim, maxTimeMS, sk, order, read, startedAt)) as Array<Record<string, unknown>>);
        for (const row of rows) memberOf.set(row, mid);
        return rows;
      },
      // The merge takes off what it added to order by (and every order-only field), itself: no caller strips by hand. It runs on the rows of the
      // page alone, so the members it sees are the answer's.
      finish: row => {
        const mid = memberOf.get(row);
        if (mid !== undefined) inAnswer.add(mid);
        return merge.finish ? merge.finish(row) : row;
      },
    });
    if (!page.ok) throw new Error(page.error);
    /*
     * The same two DECORATIONS the REST door applies, through the same module: an edge's endpoint names,
     * and a file's job step progress (joined per member above, before the page is merged). They were on
     * the per-collection list routes and on neither door of `filter`, which is a capability the browser
     * had and an agent did not — and a decoration is not a parameter, so nothing compared them.
     *
     * A NAMED space resolves to itself or to a personal view's members; an omitted one is every space this connection can reach,
     * which is the same list the page was read from.
     */
    // A `lang` reply applies the caller's projection itself, which takes off what the status was read from as well.
    const finish: ((row: Record<string, unknown>) => Record<string, unknown>) | undefined = langRead
      ? row => langRead.finish(row, getSpaceMeta(String(row['spaceId'])), lang)
      : statusRead?.finish;
    const decorated = await decoratePage(coll, ctx.callSpaces[0] ?? members[0] ?? '', page.rows,
      async read => (await Promise.all(members.map(read))).flat(),
      { deriveStatus: a['deriveStatus'] === true, ...(finish ? { finish } : {}) });
    // And the diagnostics projection, read from the tool argument rather than a query string.
    const docs = withoutListDiagnostics(decorated, a['includeDiagnostics'] === true);

    // Counted with the SAME per-member predicate the rows were read with (`Q-160`). It was the bare `filter`, so a
    // name join answered `count: 2, total: 86` on a space of 86 edges, and a pager comparing the two read on for ever.
    let total = 0;
    /** The members that hold a match, whichever page of it this answer is. A predicate has no similarity. */
    const found = new Map<string, undefined>();
    for (const mid of members) {
      const matches = await countBrain(mid, coll, await filterFor(mid), maxTimeMS, startedAt);
      if (matches > 0) found.set(mid, undefined);
      total += matches;
    }
    ctx.recordUse?.(usesOfSearch(asked, found, inAnswer), useClass);
    // Per member: its current version, and how many of its matches (the whole match, not the page) carry a version it cannot classify.
    const versionEcho = versionOf ? await schemaVersionEcho(members, coll, versionOf, filterFor, maxTimeMS) : undefined;

    // `content` stays the bare array it has always been, so a client parsing the text is unaffected. Without `total`
    // a caller sweeping with `skip` cannot tell a short last page from a truncated one, which is the number the fleet integrator
    // ended up fabricating.
    //
    // **`results` is in `structuredContent` too, and that is not redundancy.** This block used to carry the paging
    // facts ALONE, on the stated assumption that "a client that ignores structuredContent loses nothing because
    // `content` remains the whole answer". True — and the opposite client is the one that breaks: a client that
    // SURFACES structuredContent in preference to content showed the caller `{count: 25, total: 32, limit, skip}` and
    // not one row. Observed against Claude Code on 2026-08-15, four calls in a row, while `space_meta` — which
    // returns no structuredContent — rendered its whole body in the same session.
    //
    // That is the worst shape a result can have: the answer is absent and the metadata says how many rows were
    // returned, so it reads as a successful empty-ish page rather than as a client that dropped the payload. It is
    // The MCP spec's own framing is that structuredContent is the structured form of the SAME result, not a sidecar.
    //
    // **THIS COMMENT USED TO CLAIM IT WAS "the only tool with that shape — every other structuredContent in this
    // layer carries its own payload". THAT WAS FALSE, and the claim is why nobody checked.** `help` had the
    // identical shape: an index plus a capability map, with the entire guide in `content` alone. The canary operator
    // then reported the guide as unreachable and filed it as `help()` returning no bodies — which it never did.
    //
    // A universal claim cannot live in a comment. `mcp-structured-content-carries-its-payload.test.js` now sweeps
    // every tool and asserts it, so the next overlooked one fails a test instead of being described as impossible.
    /*
      * THE SIZE CEILING, the same one REST applies — `limit` caps ROWS and says nothing about how big one is.
      *
      * The offset goes in so `nextSkip` is ABSOLUTE. `query` has a real `skip`, so a continuation computed
      * from the page alone would send a caller back to the start of page two for ever.
      */
    const trimmed = applyBudget(docs, { chars: queryBudget.chars, bytes: queryBudget.bytes });
    // A read that stopped at the bound is a truncated answer even when what it read happened to fit: more rows
    // satisfy the page, and `nextSkip` is where they start.
    const budgeted = readCut && !trimmed.truncated ? { ...trimmed, truncated: true } : trimmed;
    const rows = budgeted.returned;

    /*
     * `count` MEANS DIFFERENT THINGS ON THESE TWO ROUTES, and that collision is worth naming.
     *
     * On the recall paths `count` is the TOTAL number of matches, so `budgetFields` reports it as such. On
     * `/query` it has always been the PAGE — documented that way, with `total` beside it for the whole match.
     * Spreading the accounting fields wholesale therefore overwrote a documented meaning with a different one:
     * a caller asking for `limit: 3` got `count: 12`, which is exactly the fabricated-number defect this route
     * was reported for.
     *
     * Stripped by NAME rather than fixed by spread order. Ordering works and is one careless reorder away from
     * silently coming back.
     */
    const { count: _queryBudgetTotal, ...queryAccounting } = budgetFields(budgeted, total, queryBudget, skip);

    return {
      content: [
        {
          type: 'text' as const,
          text: JSON.stringify(rows),
        },
      ],
      structuredContent: {
        /*
         * ECHOED, and it came from the route this tool replaced. `POST /api/brain/filter` sent the
         * collection back with every answer and this tool did not, which is a field a caller loses when
         * the twin is deleted — the one thing a deletion must not do quietly.
         *
         * It earns its place beyond compatibility: `limit` and `skip` are echoed for a pager, and a
         * client holding several in-flight reads needs the same thing for WHICH read this is.
         */
        collection: coll,
        results: rows,
        // `count` is what you were GIVEN, so it still matches `results.length` when the budget bit; `total`
        // is unchanged and still the whole match.
        count: rows.length, total, limit, skip,
        ...queryAccounting,
        ...(sortParse.sort ? { sort: sortQuantity ? `properties.${sortQuantity}` : sortParse.sort.field, dir: sortParse.sort.dir === 1 ? 'asc' : 'desc' } : {}),
        // Only when `schemaVersion` was sent: each member's current version and its unclassified count.
        ...(versionEcho ? { schemaVersion: versionEcho } : {}),
        ...(datesBeingRead.length > 0 ? { datesBeingRead } : {}),
      },
    };
  },
};
