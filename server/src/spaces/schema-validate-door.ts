/**
 * The live check of a schema — `POST /api/spaces/:id/validate-schema` and MCP `schema_validate` — from a request to an answer, so the two
 * doors cannot differ in which meta they check, which records they read, what they show whom, what they cost or when they refuse. Each
 * door only shapes the answer: REST as a status code (and, in stored mode, its published echo of the meta it checked), MCP as a tool
 * result that never echoes the meta (F-46, ruling R6-12).
 *
 * ## The two modes
 *
 * - **sample** (`sample: { kind, record }`): the meta (the caller's proposed one, or the stored one) run over ONE record the caller
 *   typed, in the stored shape `recordViewOf` takes. Nothing stored is read, so it costs one evaluation and the record needs no right
 *   beyond the route's: it is the caller's own. The RULES it runs, in either mode, are another matter (see below).
 * - **stored data** (no `sample`): the meta run over the space's stored records, a page at a time. With `against: 'stamp'` each record
 *   is judged by the version it carries instead (`spaces/schema-validate-against.ts`): records with no version to judge them by are
 *   counted in `skipped`, and the edges of one page are judged per version with their ends read once for the page. `against` is echoed
 *   in every answer.
 *
 * ## What it prevents
 *
 * - **A schema door that reads the data.** The stored-data check answers the stored value of the property that broke a schema. Only a
 *   caller who may read the space's knowledge sees it (`canReadValues`); every other caller gets the rows with their field and reason
 *   and NO `value` key. A rule's row carries no value for anybody: its reason is the rule's message.
 * - **A read that takes the vectors with it.** Each collection is read with a FIXED projection — the fields a view is built from — and
 *   never one a caller names; a body key the check does not take is dropped, never followed.
 * - **A page that reads far past what it shows.** It pages by `_id` (`db/id-keyset-page.ts`), spelled `after` / `nextAfter` as every
 *   keyset page on this server is, and a call STOPS reading at the record that fills its page — `limit` violating records, `limit`
 *   stale guards, or the byte budget — or at {@link SCHEMA_VALIDATE_SCAN_BOUND} records, or at the end. The next call continues right
 *   after the last record this one read, so no record is read twice: `progress.checked` is what THIS call read, a caller sums it over
 *   its pages, and it reaches `progress.total` when the walk ends (`complete`). Counting the violations a page does not show used to
 *   read up to the bound for every page of fifty rows, and read the same records again on the next.
 * - **An answer nobody can carry.** Rows go through the byte budget (`brain/result-budget.ts`) like every other read: `maxChars` /
 *   `maxBytes` / `maxTokens`, a door default (the one sanctioned divergence: lower on MCP), the number used disclosed, whole rows only
 *   and the cut continued by `nextAfter`.
 * - **A reader that blocks the server with a rule it could not save.** A check evaluates a PROPOSED meta at `schema: read`, on the
 *   event loop; the heaviest rule set a save accepts takes about half a second on one record, a sample is off the heavy-call rail and
 *   the stored-data walk runs the rules over up to 10 000 records, yielding only between pages. EITHER mode
 *   therefore runs only rules its caller could save (`refusalOfUnsavableRules`): a proposed meta whose rules differ from the stored
 *   ones is a 403 naming each rule field and what it needs, decided by the rights table and answered BEFORE the rail is charged; the
 *   stored rules, or a proposed meta that carries them unchanged (what the UI sends), stay open to a reader.
 * - **A check that stalls the server.** The stored-data check is priced like the ingest (`consumeHeavyToolCall`, one count per token
 *   across both doors) and runs once per space at a time; it yields to the event loop after every page. A refusal costs no slot.
 */
import { z } from 'zod';
import { getConfig } from '../config/loader.js';
import type { SpaceMeta } from '../config/types.js';
import { lostSpaceAnswer } from './unknown-space.js';
import { KNOWLEDGE_TYPES, type BrainCollection } from '../config/types-knowledge.js';
import type { TokenRights } from '../config/rights-shape.js';
import { HEAVY_CALLS_PER_WINDOW } from '../rate-limit/heavy-tool.js';
import { heavyRunner } from '../rate-limit/heavy-run.js';
import { idKeysetPage } from '../db/id-keyset-page.js';
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { yieldToEventLoop } from '../util/yield-to-event-loop.js';
import { refusalOfParse } from '../util/log.js';
import { isDeepStrictEqual } from 'node:util';
import { mayReadArea } from '../auth/reachable-spaces.js';
import { describeFieldRequirement, refusalsForSpaceUpdate, typeRuleEditsIn } from '../auth/space-field-rights.js';
import { isPlainObject } from '../util/plain-object.js';
import { viewSourceProjection, type ViewKind } from '../brain/record-view.js';
import { boundedRows } from '../brain/write-validation.js';
import {
  budgetCeilingZ, budgetFields, budgetMeter, carriagesFor, defaultBudgetChars, resolveBudget, type CeilingRefusal, type ResolvedBudget,
} from '../brain/result-budget.js';
import { parseSpaceMeta, readStoredMeta, typeSchemasRefusal, typeSchemasRefusalBody, type TypeSchemasZ } from './body-schemas.js';
import { rdfIsOn } from '@ythril-network/schema/internal';
import { violationsOfRecord, resolveMetaRefs, endsNotResolved, type SchemaViolation } from './schema-validation.js';
import { reservedEdgeNames } from './reserved-edge-names.js';
import { validateStoredEdges, STORED_EDGE_PROJECTION, type StoredEdge, type StaleGuard } from './validate-stored-edges.js';
import {
  VALIDATE_AGAINST, currentJudge, stampJudge, type RecordJudge, type ValidateAgainst, type ValidateSkipped,
} from './schema-validate-against.js';
import { SCHEMA_FINGERPRINT_FIELD } from './schema-stamp.js';
import { eraResolverUnder } from './era-under-meta.js';
import { meantRecord } from '../brain/unit-stamp-on-touch.js';

/** The most violating records one page holds, and the default. */
export const SCHEMA_VALIDATE_MAX_LIMIT = 500;
/** The most records one call reads before it stops and hands back a cursor. */
export const SCHEMA_VALIDATE_SCAN_BOUND = 10_000;
/** The longest `after` a caller can send back: a cursor this check made is far shorter. */
export const SCHEMA_VALIDATE_CURSOR_MAX = 2048;
/** Records read per database round trip. */
const READ_PAGE = 500;

/**
 * The body, and the tool's arguments once `space` is taken off. NOT `.strict()`, unlike the space bodies: a key this check does not
 * take is dropped, never followed — `projection` or `fields` in the body must change nothing about what is read, and a refusal would be
 * a second way of honouring them. The keys it does take are bounded as the tool's schema states.
 */
export const SchemaValidateBody = z.object({
  /** The meta to check: a proposed schema, parsed as a save would parse it. Absent: the space's stored meta. */
  meta: z.unknown().optional(),
  /** One record the caller typed, in the stored shape; with it nothing stored is read. */
  sample: z.object({
    // Every kind with a validator: the knowledge types, by their one declaration (the MCP tool's enum reads the same tuple).
    kind: z.enum(KNOWLEDGE_TYPES),
    record: z.record(z.string(), z.unknown()),
  }).strict().optional(),
  /**
   * What each stored record is judged by: the space's current schema (the default), or the version the record carries (`stamp`, stored
   * mode only: with `meta` or `sample` it is `400 against_needs_stored`). Always echoed in the answer.
   */
  against: z.enum(VALIDATE_AGAINST).optional(),
  limit: z.number().int().min(1).max(SCHEMA_VALIDATE_MAX_LIMIT).optional(),
  after: z.string().min(1).max(SCHEMA_VALIDATE_CURSOR_MAX).optional(),
  // The size ceilings, bounded as the tools declare them (`budgetCeilingZ`, one floor for both doors); `resolveBudget` reads what passes.
  maxChars: budgetCeilingZ().optional(),
  maxBytes: budgetCeilingZ().optional(),
  maxTokens: budgetCeilingZ().optional(),
});

/** One record's rows. */
export interface RecordViolations { collection: string; _id?: string; violations: SchemaViolation[] }

/** What both doors answer (REST adds `meta` in stored mode, as it always has). */
export interface SchemaValidateAnswer {
  spaceId: string;
  /** What the records were judged by, echoed in every answer: a caller tells an older server that dropped the key by its absence. */
  against: ValidateAgainst;
  /** Against the stamp only: the records THIS call read that no version judged ({@link ValidateSkipped}), counted, never listed. */
  skipped?: ValidateSkipped;
  /** Per collection: the records this call read, and how many the collection holds. */
  checked: Record<string, { checked: number; total: number }>;
  /** True when the walk reached its end: nothing is left after this answer, so no `nextAfter`. */
  complete: boolean;
  violations: RecordViolations[];
  /** Edges whose write guard names another subject: not violations. Stored mode only; the ones among the records THIS call read, at most `limit`. */
  staleGuards?: StaleGuard[];
  /** Pass as `after` to continue. Present only while records are left. */
  nextAfter?: string;
  /**
   * Stored mode only: `checked` is the records THIS call read (a caller sums it over its pages — each record is read once, the next
   * call continues right after the last one this call read), `total` the records the space held when the check started
   * (`estimatedDocumentCount`, collection metadata), so a space that grows while it is paged can read above its total.
   */
  progress?: { checked: number; total: number };
  /** Stored mode only: whether the BYTE BUDGET (not `limit`, not the scan bound) ended this page, and the budget as `budgetFields` states it. */
  truncated?: boolean;
  budgetChars?: number;
  budgetBytes?: number | null;
  charsReturned?: number;
  bytesReturned?: number;
  budgetBoundBy?: string[];
}

export type SchemaValidateOutcome =
  | { status: 200; answer: SchemaValidateAnswer; mode: 'sample' | 'stored'; meta: SpaceMeta }
  /** A refusal. `body` is the whole answer where it has structure — a failed parse's `{ error, issues }` — which both doors send as it is. */
  | { status: 400 | 403 | 404 | 409 | 410 | 422 | 429; error: string; body?: Readonly<Record<string, unknown>> };

/** The code of the refusal of `against: 'stamp'` beside a proposed `meta` or a `sample`, the same on both doors. */
export const AGAINST_NEEDS_STORED = 'against_needs_stored';

/** The refusal a caller over the rail gets, the same words on both doors. */
export const SCHEMA_VALIDATE_RATE_LIMITED = `the stored-data schema check is rate limited — at most ${HEAVY_CALLS_PER_WINDOW} runs a minute per token, `
  + 'counted across the REST route and the tool; try again shortly (a sample check is not limited)';

/** The types' rules a proposed meta holds, as `meta.typeSchemas.<kind>.<type>.rules` -> the rules, for comparing with another meta's. */
function typeRulesOf(meta: unknown): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const types = isPlainObject(meta) && isPlainObject(meta['typeSchemas']) ? meta['typeSchemas'] : {};
  for (const [kind, defs] of Object.entries(types)) {
    for (const [type, def] of Object.entries(isPlainObject(defs) ? defs : {})) {
      out.set(`meta.typeSchemas.${kind}.${type}.rules`, isPlainObject(def) && isPlainObject(def['rules']) ? def['rules'] : {});
    }
  }
  return out;
}
const spaceRulesOf = (meta: unknown): unknown => (isPlainObject(meta) && isPlainObject(meta['rules']) ? meta['rules'] : {});

/**
 * The rule fields a PROPOSED meta changes against what the space stores, as the save prices them (`meta.rules`, and
 * `meta.typeSchemas.<kind>.<type>.rules` per type) — the proposed meta being a whole one that replaces the stored one.
 *
 * What the space stores is its effective meta (`space.meta`, the network layers' rules included) AND its own definitions
 * (`space.ownMeta`): a rule equal to either is a rule the space already holds, so a reader who sends back the whole meta it was
 * shown is not asked for a right it does not need. Rules are compared as content: absent and empty say the same.
 */
function ruleEditsAgainstStored(space: { id: string; meta?: SpaceMeta; ownMeta?: SpaceMeta }, proposed: SpaceMeta): string[] {
  const holds: SpaceMeta[] = [space.meta ?? {}, ...(space.ownMeta ? [space.ownMeta] : [])];
  const proposedTypeRules = typeRulesOf(proposed);
  // `typeRuleEditsIn` compares with the own definitions; a rule the effective meta holds is not an edit either.
  const edits = typeRuleEditsIn({ meta: proposed, typeSchemasMode: 'replace' }, space.id)
    .filter(field => !holds.some(m => isDeepStrictEqual(proposedTypeRules.get(field) ?? {}, typeRulesOf(m).get(field) ?? {})));
  if (!holds.some(m => isDeepStrictEqual(spaceRulesOf(proposed), spaceRulesOf(m)))) edits.unshift('meta.rules');
  return edits;
}

/**
 * The sentence a caller gets for running rules it could not save, naming each rule field and what it needs — decided by the rights
 * table (`refusalsForSpaceUpdate`, over exactly the rule fields the proposed meta changes) and worded by `describeFieldRequirement`,
 * so a rung is never spelled here. `null` when the caller may run them.
 */
export function refusalOfUnsavableRules(
  space: { id: string; meta?: SpaceMeta; ownMeta?: SpaceMeta }, proposed: SpaceMeta, rights: TokenRights | null | undefined,
): string | null {
  const edits = ruleEditsAgainstStored(space, proposed);
  if (edits.length === 0) return null;
  // Everything `refusalsForSpaceUpdate` prices in the whole meta is asked, and only the rule fields are kept: a check writes
  // nothing, so the rest of a whole meta (its shape, its enforcement) is not the caller's to answer for here.
  // `rules` is named even when the proposed meta leaves it out: a whole meta without them REPLACES the stored ones with none, and
  // an update body is priced only for the keys it names.
  const refused = refusalsForSpaceUpdate(
    { meta: { ...proposed, rules: proposed.rules ?? {} }, typeSchemasMode: 'replace' }, space.id, !!rights?.instanceAdmin, rights,
  ).filter(field => edits.includes(field));
  if (refused.length === 0) return null;
  return `A check runs only the rules its caller could save, and this one would run rules it could not: ${refused.map(describeFieldRequirement).join(', ')}. `
    + 'Check with the stored rules, or ask for the right to change them.';
}

/** The stored-data checks running, by space. Module state, so a second door finds the first one's run. */
const checks = heavyRunner();

/** The stamp, read with every record: against the stamp, it names the version the record is judged by. */
const STAMP = { [SCHEMA_FINGERPRINT_FIELD]: 1 } as const;

/**
 * The collections in the order they are walked, with the fixed projection each is read with: the stored fields a view is built from
 * (`viewSourceProjection`, so a field added to the view is read here too) — and for an edge the stored-edge check's, which also needs the
 * ends and the write guard — and the stamp.
 */
const WALK: ReadonlyArray<{ collection: Exclude<BrainCollection, 'links'>; kind: ViewKind; projection: Readonly<Record<string, 1>> }> = [
  { collection: 'entities', kind: 'entity', projection: { _id: 1, ...viewSourceProjection('entity'), ...STAMP } },
  { collection: 'edges', kind: 'edge', projection: { ...STORED_EDGE_PROJECTION, ...STAMP } },
  { collection: 'facts', kind: 'fact', projection: { _id: 1, ...viewSourceProjection('fact'), ...STAMP } },
  { collection: 'chrono', kind: 'chrono', projection: { _id: 1, ...viewSourceProjection('chrono'), ...STAMP } },
];

/** A position in the walk: a member space, a collection, the last `_id` read. Opaque to the caller. */
interface Cursor { space: string; collection: string; last: string }
const encodeCursor = (c: Cursor): string =>
  Buffer.from(JSON.stringify([c.space, c.collection, c.last]), 'utf8').toString('base64url');
function decodeCursor(text: string, memberIds: readonly string[]): Cursor | null {
  try {
    const v: unknown = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (!Array.isArray(v) || v.length !== 3 || !v.every(x => typeof x === 'string')) return null;
    const [space, collection, last] = v as [string, string, string];
    if (!memberIds.includes(space) || !WALK.some(w => w.collection === collection)) return null;
    return { space, collection, last };
  } catch {
    return null;
  }
}

/**
 * Run the live check for `spaceId`.
 *
 * @param memberIds      the spaces to read, as each door narrows a proxy (REST by request, MCP by the connection's reach)
 * @param body           the caller's arguments — any value; refused here when it is not that shape
 * @param rights         the caller's rights — a REQUIRED key, so a door cannot leave it out: they decide whether it may see stored
 *                       values ({@link mayReadArea} on `knowledge`) and whether a check may run the rules of a proposed meta
 *                       ({@link refusalOfUnsavableRules}). `null` / `undefined` is a caller with none.
 * @param callerKey      who the rail counts against: the calling token's id, or its address when it has none
 * @param transport      the door, which decides the byte budget's default and how many times it carries the answer
 */
export async function beginSchemaValidate(input: {
  spaceId: string; memberIds: string[]; body: unknown; rights: TokenRights | null | undefined; callerKey: string; transport: 'mcp' | 'rest';
}): Promise<SchemaValidateOutcome> {
  const { spaceId, memberIds, rights, callerKey, transport } = input;
  // The stored values of the records: `knowledge: read`, or an instance administrator.
  const canReadValues = mayReadArea(rights, spaceId, 'knowledge');
  const space = getConfig().spaces.find(s => s.id === spaceId);
  if (!space) { const lost = lostSpaceAnswer(null, spaceId); return { status: lost.status, error: lost.body.error, body: lost.body }; }
  const parsed = SchemaValidateBody.safeParse(input.body ?? {});
  // Why a body was refused, naming each parameter: the whole refusal every parse door sends, `{ error, issues }` (the spread is its
  // enumerable part; `reasons` is not part of a body).
  if (!parsed.success) {
    const refusal = refusalOfParse(parsed.error);
    return { status: 400, error: refusal.error, body: { ...refusal } };
  }
  const { sample, after } = parsed.data;
  const against = parsed.data.against ?? 'current';
  // A record's own version is a stored record's: a proposed meta or a typed sample has none to judge by.
  if (against === 'stamp' && (parsed.data.meta !== undefined || sample !== undefined)) {
    const error = '`against: stamp` judges each stored record by the version it carries, so it takes neither `meta` nor `sample`: '
      + 'leave them out, or check against the current schema';
    return { status: 400, error, body: { error, code: AGAINST_NEEDS_STORED } };
  }
  const limit = parsed.data.limit ?? SCHEMA_VALIDATE_MAX_LIMIT;
  // Resolved in both modes, so a size parameter that is wrong is refused whichever mode it rides on; only a stored-data answer is cut by it.
  const budget = resolveBudget(parsed.data, defaultBudgetChars(transport), carriagesFor(transport));
  if (!budget.ok) return { status: 400, error: budget.error };

  // A proposed meta is parsed by the one parse a save runs (`parseSpaceMeta`), so a meta the save would refuse is refused here in the
  // same words. The stored meta is read as every store reads what it holds (`readStoredMeta`): it was checked when it was stored, so a
  // key from a newer build, a part that no longer parses or a rule that no longer compiles is left out and reported elsewhere — never a
  // reason to refuse the check of the space's own schema.
  let meta: SpaceMeta;
  if (parsed.data.meta !== undefined) {
    const proposed = parseSpaceMeta(parsed.data.meta);
    if (!proposed.ok) return { status: 400, error: proposed.message };
    // And the `$ref` refusal a save makes after its parse (Q-668, S6): a reference to an entry this instance's library lacks, or to one
    // of another kind, is refused here at 422 in the save's words — a dry run that passed what the save refuses would answer wrongly.
    // Q-765: and the edge-label declarations, as the save judges them.
    // A proposed meta that does not say the switch is judged by the space's, by the refusal and by the fold alike: one meta, made once (a dry
    // run proposes a schema, not a setting).
    const proposal = withSpacesSwitch(space.meta, proposed.meta as SpaceMeta);
    const refRefusal = typeSchemasRefusal(proposal.typeSchemas as z.infer<typeof TypeSchemasZ> | undefined,
      { reserved: reservedEdgeNames(), before: space.meta?.typeSchemas, rdf: { before: rdfIsOn(space.meta), after: rdfIsOn(proposal) } });
    if (refRefusal) return { status: 422, error: refRefusal.message, body: typeSchemasRefusalBody(refRefusal) };
    meta = proposal;
    // A check runs the proposed rules on the event loop, a sample off the heavy-call rail and the walk over thousands of records, so
    // either mode may run only rules the caller could save: the price of a rule is paid by the right to write one. After the parse, so
    // a meta the save would refuse is refused in the save's words first, and BEFORE the rail, so a refusal costs no slot.
    const unsavable = refusalOfUnsavableRules(space, meta, rights);
    if (unsavable !== null) return { status: 403, error: unsavable };
  } else {
    meta = readStoredMeta(space.meta ?? {}).meta as SpaceMeta;
  }
  const resolved = resolveMetaRefs(meta);

  if (sample) {
    // The caller's own record: its values are the caller's, so they stay in the rows whatever the caller may read.
    const rows = boundedRows([
      ...violationsOfRecord(resolved, sample.kind, sample.record, endsNotResolved('a sample is the record the caller wrote, judged without the store')),
    ]);
    return {
      status: 200, mode: 'sample', meta,
      answer: {
        spaceId, against, checked: {}, complete: true,
        violations: rows.length > 0 ? [{ collection: WALK.find(w => w.kind === sample.kind)!.collection, violations: rows }] : [],
      },
    };
  }

  const cursor = after === undefined ? null : decodeCursor(after, memberIds);
  if (after !== undefined && !cursor) return { status: 400, error: 'after: not a cursor this check gave (pass the nextAfter of the previous page)' };
  // One check per space at a time, priced on the heavy rail, in the order that makes it a guard (`heavyRunner`).
  const ran = await checks.run(spaceId, callerKey, {
    busy: `A stored-data schema check of '${spaceId}' is already running — try again when it ends`,
    limited: SCHEMA_VALIDATE_RATE_LIMITED,
  }, () => walkStored(spaceId, memberIds, against === 'stamp' ? stampJudge(meta) : currentJudge(resolved), { limit, cursor, canReadValues, budget }));
  return ran.ok ? { status: 200, mode: 'stored', meta, answer: ran.value } : { status: ran.status, error: ran.error };
}

/**
 * The proposal with the space's own RDF switch where it names none: what folds the proposal's types (`resolveMetaRefs`) and what refuses its
 * relations (`typeSchemasRefusal`) must read the same switch, the space's.
 */
function withSpacesSwitch(stored: SpaceMeta | undefined, proposed: SpaceMeta): SpaceMeta {
  return proposed.rdf === undefined && stored?.rdf !== undefined ? { ...proposed, rdf: stored.rdf } : proposed;
}

/**
 * The stored-data walk: every member's four collections in turn, by `_id`, from `cursor` — one record at a time, and it stops AT the
 * record that fills the page (see the header), so what it read is what it answers for.
 */
async function walkStored(
  spaceId: string, memberIds: readonly string[], judge: RecordJudge,
  opts: { limit: number; cursor: Cursor | null; canReadValues: boolean; budget: ResolvedBudget },
): Promise<SchemaValidateAnswer> {
  const { limit, cursor, canReadValues, budget } = opts;
  const checked: Record<string, { checked: number; total: number }> = {};
  const page: RecordViolations[] = [];
  const staleGuards: StaleGuard[] = [];
  const meter = budgetMeter(budget);
  let read = 0;
  /** Where the next call starts: set when this one stops before the end of the walk. */
  let next: Cursor | undefined;
  let refusedBy: CeilingRefusal | null = null;

  // Every collection's size, the ones this call will not reach included: `progress.total` is the space's, not this call's. The count
  // is the collection's metadata (`estimatedDocumentCount`), not a scan, and it is the count when this call started.
  const sizes = new Map<string, number>();
  for (const mid of memberIds) {
    for (const { collection } of WALK) {
      const name = spaceCollection(mid, collection);
      sizes.set(name, await col(name).estimatedDocumentCount());
    }
  }

  // Where to start: the cursor's member and collection, after its id; everything before it was answered by an earlier page.
  const startMember = cursor ? memberIds.indexOf(cursor.space) : 0;
  walk: for (let m = startMember; m < memberIds.length; m++) {
    const mid = memberIds[m]!;
    const startCollection = cursor && m === startMember ? WALK.findIndex(w => w.collection === cursor.collection) : 0;
    for (let c = 0; c < WALK.length; c++) {
      const { collection, kind, projection } = WALK[c]!;
      const name = spaceCollection(mid, collection);
      const tally = (checked[collection] ??= { checked: 0, total: 0 });
      tally.total += sizes.get(name) ?? 0;
      if (c < startCollection) continue;
      let afterId = cursor && m === startMember && c === startCollection ? cursor.last : undefined;
      /** The last record of this collection this call has read: where a call that stops before the next record continues from. */
      let previousId = afterId ?? '';
      for (;;) {
        if (read >= SCHEMA_VALIDATE_SCAN_BOUND) {
          next = { space: mid, collection, last: previousId };
          break walk;
        }
        const docs = await idKeysetPage<{ _id: string } & Record<string, unknown>>(
          { collection: name, filter: {}, projection, size: Math.min(READ_PAGE, SCHEMA_VALIDATE_SCAN_BOUND - read) }, afterId);
        // What the page's records are judged by, read once for the page (against the stamp: the versions they carry).
        await judge.readPage(mid, docs.rows);
        // Against the current schema a record is judged as it MEANS: its era's units written beside its unit-less quantities, under the meta checked (the
        // stored one, or the proposed one: a proposed unit change reads the era against the proposal). Judged by its own version, the number means what that
        // version says. A kg-era 2 under `minimum: 10` g is 2000 g (final review, N7).
        const checkedMeta = judge.against === 'current' && docs.rows.length > 0 ? judge.metaOf(mid, kind, docs.rows[0]!) : null;
        const eraOfPage = checkedMeta === null ? undefined : await eraResolverUnder(mid, checkedMeta, kind, docs.rows);
        const pageRows = eraOfPage === undefined ? docs.rows : docs.rows.map(d => meantRecord(d, eraOfPage(d)));
        // An edge is judged against the others of its page (a subject's count, the ends it names), so the page is judged whole and
        // each record then takes its own findings in order — what it does not take, it was never read.
        const edgeFindings = kind === 'edge'
          ? await validateStoredEdges(mid, pageRows as unknown as StoredEdge[], e => judge.metaOf(mid, kind, e as unknown as Record<string, unknown>))
          : null;
        const edgeRows = new Map((edgeFindings?.violations ?? []).map(v => [v._id ?? '', v]));
        const edgeGuards = new Map((edgeFindings?.staleGuards ?? []).map(g => [g._id, g]));
        for (const doc of pageRows) {
          const id = String(doc._id);
          const meta = judge.metaOf(mid, kind, doc);
          // A quantity whose unit has no value in its usual unit is the validator's own row since Q-993 (`unit_unknown`, `unit_not_convertible`).
          const found: RecordViolations | undefined = meta === null ? undefined : kind === 'edge'
            ? edgeRows.get(id)
            : (() => {
              const rows = violationsOfRecord(meta, kind, doc);
              return rows.length > 0 ? { collection, _id: id, violations: rows } : undefined;
            })();
          const guard = edgeGuards.get(id);
          // The one bounded renderer: at most `MAX_ROWS` rows a record, each name and string bounded, and no value for a caller who
          // may not read the stored data.
          const shown = found ? { ...found, violations: boundedRows(found.violations, { value: canReadValues }) } : undefined;
          // The record that does not fit the budget is not read: the next call starts at it, and this one's `checked` ends before it.
          if ((shown || guard) && !meter.admit({ ...(shown ? { violation: shown } : {}), ...(guard ? { guard } : {}) })) {
            refusedBy = meter.refusedBy();
            next = { space: mid, collection, last: previousId };
            break walk;
          }
          read++;
          tally.checked++;
          previousId = id;
          // Read now, so counted now when no version judged it: a record past the one that fills the page is not counted.
          judge.take(mid, kind, doc);
          if (shown) page.push(shown);
          if (guard) staleGuards.push(guard);
          // The record that fills the page ends the read: it is the last one this call has read, and the next one starts after it.
          if (page.length >= limit || staleGuards.length >= limit) {
            next = { space: mid, collection, last: id };
            break walk;
          }
        }
        await yieldToEventLoop();
        if (docs.end || docs.last === undefined) break;
        afterId = docs.last;
      }
    }
  }

  const cut = refusedBy !== null;
  const disclosed = budgetFields({
    returned: page, remainder: [], charsReturned: meter.chars(), bytesReturned: meter.bytes(), truncated: cut,
    ...(refusedBy ? { refusedBy } : {}),
  }, page.length, budget);
  const skipped = judge.skipped();
  return {
    spaceId, against: judge.against, ...(skipped ? { skipped } : {}), checked, complete: next === undefined, violations: page, staleGuards,
    ...(next !== undefined ? { nextAfter: encodeCursor(next) } : {}),
    progress: { checked: read, total: [...sizes.values()].reduce((a, b) => a + b, 0) },
    truncated: cut,
    budgetChars: disclosed['budgetChars'] as number,
    budgetBytes: disclosed['budgetBytes'] as number | null,
    charsReturned: meter.chars(),
    bytesReturned: meter.bytes(),
    ...(disclosed['budgetBoundBy'] ? { budgetBoundBy: disclosed['budgetBoundBy'] as string[] } : {}),
  };
}
