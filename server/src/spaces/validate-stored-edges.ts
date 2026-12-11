import { readStoredById } from '../db/read-by-id.js';
import { validateEdge } from './schema-validation.js';
import { labelReadingsOfEdgeTypes } from './schema-closure-memo.js';
import { declaredEdge } from '../brain/write-plan/edge-declared-form.js';
import type { RefKind } from '../config/types-knowledge.js';
import { recordViewOf } from '../brain/record-view.js';
import type { SpaceMeta } from '../config/types.js';
import type { SchemaViolation } from './schema-validation.js';
import { spaceCollection } from '../db/space-collection.js';
import { edgeCardinalityOf, endCountsOf, type SubjectEdge } from '../brain/functional-subject.js';
import { GUARD_FIELDS, guardFieldNamesItsEdge, guardKeys, type GuardField } from '../brain/guard-names-its-edge.js';
import { identityOfPage } from '../brain/write-plan/identity-checks.js';

/** One stored edge, as much of it as validation reads. */
export interface StoredEdge {
  _id: string;
  label?: string;
  from?: string;
  to?: string;
  fromKind?: string;
  toKind?: string;
  /** The period (Q-877): a functional label counts only the edges whose periods overlap (Q-879). */
  validFrom?: string;
  validUntil?: string;
  description?: string;
  tags?: string[];
  properties?: Record<string, unknown>;
  /** Each write guard the row holds (`WRITE_GUARDS`), as stored. */
  [guard: string]: unknown;
}

/** What the dry run reports for one document. */
export interface StoredViolation {
  collection: string;
  _id: string;
  violations: SchemaViolation[];
}

/** An edge whose write guard names another subject than the one it is under: its id, and the label it is under. */
export interface StaleGuard {
  _id: string;
  label: string;
}

/** What the dry run found over a page of stored edges: violations of the schema, and (apart from them) stale write guards. */
export interface StoredEdgeFindings {
  violations: StoredViolation[];
  staleGuards: StaleGuard[];
}

/**
 * What the dry run reads of a stored edge. EXPLICIT, and it names the guards: a marker is withheld from every answer
 * (`NEVER_RETURNED_FIELDS`), so a read that wants them says so, and this is one of the readers that do; every guard of the one table
 * (`GUARD_FIELDS`, Q-773). Everything else is what `validateEdge` and the end counts read — the description and tags included, because a rule
 * reads them (F-46) and a view built from a projection that left them out would make every such rule silently judge an empty field.
 */
export const STORED_EDGE_PROJECTION: Readonly<Record<string, 1>> = {
  _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, validFrom: 1, validUntil: 1, description: 1, tags: 1, properties: 1, forkOf: 1,
  ...Object.fromEntries(GUARD_FIELDS.map((f: GuardField) => [f, 1])),
};

/**
 * Does this edge hold a write guard it should not? Each guard is the function of its row its table row says, or absent, so one that holds a key
 * (`guardKeys`: a string, or the both-ends guard's array of strings, Q-1067) and is anything else is a PHANTOM: it holds a unique slot for a
 * relationship that is not there. Every guard is judged (an inverse-functional phantom as a functional one); the edge is listed once. Reported
 * as its own list and never as a schema violation — the schema did not break, an index entry outlived its edge — so `violations` means what it
 * meant before the guards existed. A value that holds no key (absent, a stored `null`, `[]`, an array of a non-string) holds no slot of the
 * index (its partial filter) and nothing clears it, so it is not listed.
 */
function staleGuardOf(e: StoredEdge): StaleGuard | null {
  const phantom = GUARD_FIELDS.some(f => guardKeys(e[f]).length > 0 && !guardFieldNamesItsEdge(f, e));
  return phantom ? { _id: String(e._id), label: typeof e.label === 'string' ? e.label : '' } : null;
}

/**
 * Validate a page of stored edges against a space's schema, including the parts that need a lookup. The caller reads the page (the
 * dry run pages by `_id`, `spaces/schema-validate-door.ts`) with {@link STORED_EDGE_PROJECTION}.
 *
 * ## Why edges are the one collection with a module of their own
 *
 * Entities, facts and chrono entries validate from the document. An edge does not: an `endpoints`
 * declaration is about the TYPE of the entity at each end, and `functional` is about how many edges share a
 * subject. Neither is readable from the edge, and `validateEdge` is pure and synchronous — two gates import it
 * from `dist` and call it with plain objects — so the caller resolves and hands over what it found.
 *
 * It lives here rather than inline in `api/spaces.ts` because that file is frozen for size, and the gate's
 * message is the reason rather than the rule: every change lands in the same place because that is where the
 * code already is.
 *
 * ## Two batched queries for the whole page, never one per edge
 *
 * A per-edge lookup is one round trip per row, and a page holds hundreds. `assertRefsResolve`
 * next door already learned this: one `$in` for every endpoint on the page, one pass to count subjects.
 *
 * ## The distinction that decides what gets reported
 *
 * A `null` type means the entity is THERE and has no type, which an `endpoints` list matches with `UNTYPED`. An
 * endpoint MISSING from the map means the entity is not there at all — a dangling reference, which
 * `strictLinkage: false` makes a deliberate documented state and `ErModel.danglingEdges` already reports on its
 * own row. Folding that into a type violation would make one setting's escape hatch look like another setting's
 * breach, so an unresolvable endpoint is passed as "not resolved" and the type rule stays silent about it.
 *
 * ## One page, several versions
 *
 * `metaOf` names the schema each edge is judged by: the same meta for every edge (the check against the current schema), or the version
 * each edge carries (`against: 'stamp'`), `null` for an edge that is judged by none (it is counted by the caller, never listed). The ends
 * are read ONCE for the page, whatever number of versions it holds, and the edges are then judged per version: a functional count spans
 * the edges of one version only, as the version that declared it would have counted. Stale guards are not about a schema and are
 * reported for every edge of the page.
 */
export async function validateStoredEdges(
  spaceId: string,
  docs: readonly StoredEdge[],
  metaOf: (doc: StoredEdge) => SpaceMeta | null,
): Promise<StoredEdgeFindings> {
  const out: StoredViolation[] = [];
  const staleGuards: StaleGuard[] = [];
  for (const doc of docs) {
    const stale = staleGuardOf(doc);
    if (stale) staleGuards.push(stale);
  }
  const groups = new Map<SpaceMeta, StoredEdge[]>();
  for (const doc of docs) {
    const meta = metaOf(doc);
    if (meta) (groups.get(meta) ?? groups.set(meta, []).get(meta)!).push(doc);
  }
  if (groups.size === 0) return { violations: out, staleGuards };
  const judged = [...groups.values()].flat();
  const typeOf = await endTypesOf(spaceId, judged);
  // In page order, whatever group an edge fell in: the caller hands each record its findings as it reads them.
  const found = new Map<string, StoredViolation>();
  for (const [meta, group] of groups) for (const v of judgeEdgeGroup(meta, group, typeOf)) found.set(v._id, v);
  for (const doc of docs) { const v = found.get(String(doc._id)); if (v) out.push(v); }
  return { violations: out, staleGuards };
}

/** The entity type at each end the edges name, in ONE batched read: `null` for an untyped entity, absent for an entity that is not there. */
async function endTypesOf(spaceId: string, docs: readonly StoredEdge[]): Promise<ReadonlyMap<string, string | null>> {
  const typeOf = new Map<string, string | null>();
  const endpointIds = [...new Set(docs.flatMap(e => [e.from, e.to]).filter((x): x is string => !!x))];
  if (endpointIds.length > 0) {
    const ents = await readStoredById<{ type?: string }>(spaceCollection(spaceId, 'entities'), endpointIds, { type: 1 });
    for (const [id, e] of ents) typeOf.set(id, e.type ?? null);
  }
  return typeOf;
}

/** The violations of edges judged by one `meta`, their ends' types read ({@link endTypesOf}). */
function judgeEdgeGroup(meta: SpaceMeta, docs: readonly StoredEdge[], typeOf: ReadonlyMap<string, string | null>): StoredViolation[] {
  const out: StoredViolation[] = [];

  /*
   * How many edges carry each `(from, label)`, counted over the SCANNED page — its edges judged by this `meta`.
   *
   * The page rather than the collection, because every other row this endpoint returns is about what it scanned:
   * a count reaching past the limit would make one answer depend on rows the caller was never shown, and two
   * runs with different limits would disagree about the same data.
   */
  // The one counting definition (`brain/functional-subject.ts`): a subject's other edges by identity, so the planner, the
  // merge and this report agree on "another edge". A row too malformed to name an edge is not counted.
  // Q-767: a row stored under an inverse name counts at the subject of the edge it declares (`Fluffy keptBy Mia` is one of Mia's `keeps`);
  // `validateEdge` reads its end types from the other side itself.
  const readings = labelReadingsOfEdgeTypes(meta.typeSchemas?.edge);
  const subjectOf = (e: StoredEdge & { from: string; label: string; to: string }): SubjectEdge => {
    const kinds = { ...(e.fromKind ? { fromKind: e.fromKind as RefKind } : {}), ...(e.toKind ? { toKind: e.toKind as RefKind } : {}) };
    const { input } = declaredEdge(readings, { from: e.from, to: e.to, label: e.label, opts: kinds });
    return { from: input.from, label: input.label, to: input.to, fromKind: input.opts?.fromKind, toKind: input.opts?.toKind, validFrom: e.validFrom, validUntil: e.validUntil };
  };
  const named = (e: StoredEdge): e is StoredEdge & { from: string; label: string; to: string } => !!e.from && !!e.label && typeof e.to === 'string';
  // Q-773: at the subject and at the object, and both ends for a symmetric functional label (`edgeCardinalityOf`); each excludes the edge itself.
  const counts = endCountsOf(docs.filter(named).map(subjectOf));
  const rulesOf = (label: string) => ({
    functional: true, inverseFunctional: true, symmetric: readings.of(label)?.symmetric === true,
  });
  // Q-774: with RDF on, the page's identity edges against each other and the types at their ends (the page, as the count above).
  const identityOf = identityOfPage(meta, docs, typeOf);

  for (const doc of docs) {
    const counted = named(doc) ? subjectOf(doc) : undefined;
    const v = validateEdge(meta, recordViewOf('edge', doc), {
      ...(doc.from && typeOf.has(doc.from) ? { fromType: typeOf.get(doc.from) } : {}),
      ...(doc.to && typeOf.has(doc.to) ? { toType: typeOf.get(doc.to) } : {}),
      ...(counted ? edgeCardinalityOf(counts, counted, rulesOf(counted.label)) : {}),
      ...identityOf(doc),
    });
    if (v.length) out.push({ collection: 'edges', _id: String(doc._id), violations: v });
  }
  return out;
}
