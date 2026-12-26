/**
 * What a type reads as in one space, and the hierarchy a space answers on its meta (Q-771).
 *
 * ## What it prevents
 *
 * `Cat subTypeOf Animal` is stored (Q-770) and a `Cat` is held to `Animal` (Q-772); asking for `Animal` must then answer every `Cat` too, in
 * ONE query (`type $in [Animal, Cat, ...]`, never a walk). Two slips this module takes off its callers:
 * - reading a type with ANOTHER space's hierarchy: a personal view's members each declare their own, so the reading is asked per member
 *   meta, never once for the call;
 * - a second closure: the reading is `typeClosureOf(meta).readingOf`, the closure every validator reads, memoised on the effective meta,
 *   so what a filter selects and what an endpoint admits cannot disagree. The closure holds an answer only for a type the space declares,
 *   so a caller naming made-up types grows nothing.
 *
 * A space with no relation reads every type as itself ({@link EXACT_TYPE}, the same function), so its predicate is today's byte for byte.
 */
import type { SpaceMeta } from '../config/types.js';
import { RELATION_KINDS } from '@ythril-network/schema/internal';
import { EXACT_TYPE, type TypeReading } from '../brain/list-conveniences.js';
import { kindOfCollection } from '../brain/converted-values.js';
import { getSpaceMeta, typeClosureOf, kindsNotRead, buildSchemaSummary } from './schema-validation.js';
import { labelReadingsOfEdgeTypes } from './schema-closure-memo.js';

/** The readings made per closure and kind, so one call hands every member the same function for the same schema version. */
const READINGS = new WeakMap<object, Map<string, TypeReading>>();

/**
 * How `type` reads for records of `collection` (a brain collection part) in the space whose effective meta is `meta`: the type, its
 * equivalents and every subtype of either; the type alone ({@link EXACT_TYPE}) under `exactType`, for a kind without a hierarchy (edges,
 * files) and for a space that declares no relation. A type the space does not declare reads as itself.
 */
export function typeReadingOf(meta: SpaceMeta | undefined, collection: string, exactType: boolean): TypeReading {
  const kind = kindOfCollection(collection);
  if (exactType || !meta || kind === undefined || !RELATION_KINDS.includes(kind)) return EXACT_TYPE;
  const closure = typeClosureOf(meta);
  let byKind = READINGS.get(closure);
  if (!byKind) { byKind = new Map(); READINGS.set(closure, byKind); }
  const held = byKind.get(kind);
  if (held) return held;
  // A closure that relates nothing of this kind reads every type of it as itself: the same function, so the predicate is today's.
  const declared = Object.keys(meta.typeSchemas?.[kind as keyof NonNullable<SpaceMeta['typeSchemas']>] ?? {});
  const reading: TypeReading = declared.some(t => closure.readingOf(kind, t).length > 1) ? t => closure.readingOf(kind, t) : EXACT_TYPE;
  byKind.set(kind, reading);
  return reading;
}

/**
 * One type's place in its space's hierarchy, as the meta answers it: the links it has itself, never the closure. The ancestors, subtypes and
 * equivalents the closure makes are derived by walking them, and listing those instead is N^2 names on a chain of N types. `disjointWith`
 * (Q-775, O-4 a): the types it is declared disjoint with on either side; a disjointness its ancestors declare is derived the same way.
 */
export interface TypePlace { parents: readonly string[]; children: readonly string[]; equivalents: readonly string[]; disjointWith: readonly string[] }
/**
 * A space's hierarchy, keyed per kind (a type name is unique per kind only), with what the space ignores as `<kind>:<name>.<field>`, relations of its types
 * and fields of its edge labels alike (the first {@link IGNORED_NAMED_MAX} by name, those of a kind it does not read last, and how many there are), and the
 * kinds of which it reads no hierarchy, because they inherit too much (`kindsNotRead`; `edge` for the labels).
 */
export type TypeHierarchy = { [kind: string]: { [type: string]: TypePlace } } & { ignored?: readonly string[]; ignoredTotal?: number; tooLarge?: readonly string[] };
/** How many ignored fields a meta answer names: past the limit of a hierarchy each of its types has one, and a schema can hold tens of thousands. */
const IGNORED_NAMED_MAX = 1_000;

/** The hierarchy of one effective meta: every type with a parent, a child or an equivalent; `undefined` when it relates nothing and ignores nothing. */
export function hierarchyOf(meta: SpaceMeta | undefined): TypeHierarchy | undefined {
  if (!meta) return undefined;
  const closure = typeClosureOf(meta);
  const out: TypeHierarchy = {};
  for (const kind of RELATION_KINDS) {
    const places: Record<string, TypePlace> = {};
    for (const t of Object.keys(meta.typeSchemas?.[kind as keyof NonNullable<SpaceMeta['typeSchemas']>] ?? {})) {
      const place: TypePlace = {
        parents: closure.parentsOf(kind, t), children: closure.childrenOf(kind, t), equivalents: closure.equivalentsOf(kind, t), disjointWith: closure.disjointsOf(kind, t),
      };
      if (Object.values(place).some(links => links.length > 0)) places[t] = place;
    }
    if (Object.keys(places).length > 0) out[kind] = places;
  }
  const tooLarge = kindsNotRead(meta), isOfThose = (field: string): boolean => tooLarge.some(kind => field.startsWith(`${kind}:`));
  const ignored = [...labelReadingsOfEdgeTypes(meta.typeSchemas?.edge, meta).ignored, ...closure.ignored].sort();
  // A kind past its limit has a field here for each of its types, which `tooLarge` says already: they come last, so none hides a single contradiction.
  const named = tooLarge.length > 0 ? [...ignored.filter(field => !isOfThose(field)), ...ignored.filter(isOfThose)] : ignored;
  if (named.length > 0) { out.ignored = named.slice(0, IGNORED_NAMED_MAX); out.ignoredTotal = named.length; }
  if (tooLarge.length > 0) out.tooLarge = tooLarge;
  return Object.keys(out).length > 0 ? out : undefined;
}

/** What one member's effective meta declares: its hierarchy, built once, and the summary that prints the parents of that same hierarchy. */
function declarationsOf(spaceId: string): { spaceId: string; hierarchy: TypeHierarchy | undefined; summary: string } {
  const meta = getSpaceMeta(spaceId);
  const hierarchy = hierarchyOf(meta);
  return { spaceId, hierarchy, summary: meta ? buildSchemaSummary(meta, hierarchy) : '' };
}

/**
 * The two derived answers of a meta answer that read a space's declarations (`space_meta`, `GET /api/spaces/:id/meta`), to spread into it:
 * - `typeHierarchy` (Q-771): each type's direct links as {@link hierarchyOf} answers them, `{}` for a space that declares no relation (so its
 *   answer is byte-identical);
 * - `schemaSummary` (Q-775): the compact text of the declarations an agent reads (`buildSchemaSummary` over the effective meta), `{}` for a
 *   space that declares nothing.
 * Per member on a view, like `actualSchema`. Both derived and server-owned (`SERVER_OWNED_META_FIELDS`): a GET-then-PATCH strips them.
 *
 * ONE function for both, so the hierarchy of a member is built once and handed to the summary instead of being walked a second time, and each
 * member's effective meta is read once (Q-775 review F4: `the-meta-answer-folds-and-walks-the-hierarchy-once-db.test.js`).
 */
export function typeDeclarationsAnswer(spaceId: string, memberIds: readonly string[]): { typeHierarchy?: unknown; schemaSummary?: unknown } {
  const members = memberIds.map(mid => declarationsOf(mid));
  if (memberIds.length === 1 && memberIds[0] === spaceId) {
    const own = members[0]!;
    return { ...(own.hierarchy ? { typeHierarchy: own.hierarchy } : {}), ...(own.summary ? { schemaSummary: own.summary } : {}) };
  }
  return {
    ...(members.some(m => m.hierarchy !== undefined)
      ? { typeHierarchy: { spaceId, members: members.map(m => ({ spaceId: m.spaceId, ...(m.hierarchy ?? {}) })) } } : {}),
    ...(members.some(m => m.summary !== '') ? { schemaSummary: { spaceId, members: members.map(m => ({ spaceId: m.spaceId, summary: m.summary })) } } : {}),
  };
}
