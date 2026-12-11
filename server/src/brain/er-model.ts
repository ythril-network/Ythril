/**
 * The entity-relationship model of a space, inferred from its schema AND from what is actually stored.
 *
 * ## Why it is inferred from both, and not just from the schema
 *
 * A space's `typeSchemas` declares what SHOULD be there. The records say what IS. Those two disagree
 * constantly and the disagreement is the interesting part — an operator arrived at this product with a
 * space holding 21 entity types nobody had declared, imported from the wrong schema file, and no view
 * anywhere would have shown them that. So every type reports which side it came from:
 *
 *   - `declared` and used  — the ordinary case.
 *   - `declared` and empty — a type nobody writes. Either the schema is aspirational or the writers do
 *     not know it exists; both are worth seeing, and a count of 0 is the only way to see it.
 *   - used but NOT declared — records outside the agreed vocabulary. Under `strict` validation these
 *     cannot be written any more, so they are history; under `warn` they are still arriving.
 *
 * A diagram drawn from the schema alone would show the second case and silently omit the third, which is
 * exactly backwards: the undeclared types are the ones nobody knows about.
 *
 * ## How the relationships are derived
 *
 * An edge joins two entity INSTANCES. A relationship joins two TYPES. So the type-level model is the
 * edge set grouped by `(fromType, label, toType)`, which needs every edge's endpoints resolved to their
 * types.
 *
 * Done with two projected scans and an in-memory join, rather than a `$lookup` per edge:
 *
 *   - entities are read as `{ type }` (with `_id`, which every row carries), so the id→type map is built from
 *     two small fields and no document body is returned;
 *   - edges are read as `{ from, to, label, fromKind, toKind }`, the fields of the unique identity index
 *     (`spaces/edge-identity-index.ts`): the three the grouping needs and the two kinds that say which
 *     collection each end lives in.
 *
 * Both scans keep the chosen rows only (`forkOf: null`, see `readErShape`), and `forkOf` is in neither index, so
 * a scan is not served by the index alone: each row is read to apply that filter, and only the projected fields
 * leave the server. A `$lookup` per edge is avoided entirely. That matters
 * because this feeds a page an operator is WAITING on: the trade documented in `perf-vs-accuracy` says
 * performance wins when someone is watching, and the honesty below is how the accuracy half is paid.
 *
 * ## Bounded, and it says when it was bounded
 *
 * Both scans are capped. A space large enough to exceed the cap gets a model built from what was read
 * and `truncated: true` naming which scan hit its limit — never a quietly partial diagram presented as
 * complete. "Absent" and "not looked at" are different answers and this endpoint is required to say
 * which one it is giving.
 */
import { col, asFilter } from '../db/mongo.js';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import type { EntityDoc, EdgeDoc, PropertySchema, SpaceMeta } from '../config/types.js';
import { inheritedFromOf } from '@ythril-network/schema/internal';
import { rdfIsOn, isFixedDefinition } from '@ythril-network/schema';
import { labelReadingsOfEdgeTypes } from '../spaces/schema-closure-memo.js';
import { LINK_CLASSES, linkGroupsOfClass } from './link-adjacency.js';
import { spaceCollection } from '../db/space-collection.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { collectionForStoredKind, edgeEndpointKind, missingRefs, type RefKind } from './entity-refs.js';

/** Read caps. Generous enough that no real space hits them, low enough that a runaway one cannot hang a page. */
export const ER_ENTITY_SCAN_LIMIT = 200_000;
export const ER_EDGE_SCAN_LIMIT = 200_000;
/** A property is only listed if the schema declares it; observed property keys are counted, not enumerated. */
export interface ErProperty {
  name: string;
  type?: PropertySchema['type'];
  required: boolean;
  /** Present only when the schema constrains the value set — the diagram shows this as a badge. */
  enumValues?: (string | number | boolean)[];
  /** Q-775: the ancestor or equivalent the property comes from (`inheritedFromOf` over the effective meta); absent on one the type declares. */
  inheritedFrom?: string;
}

/**
 * Q-775: what one declared edge label reads as, from the effective meta: its inverse name and the flags it declares, and `fixed` for a fixed
 * RDF label (`sameAs`, `differentFrom` while RDF is on). A flag that is false is absent. The type relations are NOT here: `typeHierarchy`
 * answers them on the same doors, and a second answer of the same links would drift.
 */
export interface ErLabelReading {
  inverseName?: string;
  symmetric?: true;
  transitive?: true;
  functional?: true;
  inverseFunctional?: true;
  fixed?: true;
}

export interface ErEntityType {
  type: string;
  /** How many records of this type the space actually holds. `0` is a real and interesting answer. */
  count: number;
  /** Whether the space's `typeSchemas.entity` declares it. `false` means records outside the vocabulary. */
  declared: boolean;
  /** Declared naming constraint, if any — shown as the type's key format. */
  namingPattern?: string;
  properties: ErProperty[];
  /** Records of the other three kinds that LINK to this type — a fact, a chrono entry or a file. */
  linkedFrom: { facts: number; chrono: number; files: number };
}

export interface ErRelationship {
  from: string;
  to: string;
  label: string;
  count: number;
}

export interface ErModel {
  spaceId: string;
  entityTypes: ErEntityType[];
  relationships: ErRelationship[];
  /**
   * Edges with an end that no record of the end's own kind holds — dangling, and worth surfacing rather than
   * dropping. An edge to a fact, chrono entry or file that exists is not dangling (Q-186).
   */
  danglingEdges: number;
  /**
   * {@link danglingEdges} split by the kind of the end that is gone: `entity`, `fact`, `chrono`, `file`, or a
   * stored kind no collection holds, under its own name. An edge with both ends gone counts once, under its
   * `from` end. Only kinds with a count are present; the values add up to `danglingEdges`.
   */
  danglingByKind: Record<string, number>;
  truncated: null | { scan: 'entities' | 'edges' | 'links'; limit: number };
  /** Totals BEFORE any cap, so the caller can see what share of the space the diagram represents. */
  totals: { entities: number; edges: number };
  /** Q-775: per declared edge label, what it reads as; absent for a space that declares no edge type. */
  labelReadings?: Record<string, ErLabelReading>;
}

/** The bucket an entity with no `type` falls into. Named rather than dropped: untyped records are real. */
export const UNTYPED = '(untyped)';

/** The declared half of the model — `typeSchemas.entity`, narrowed to what a diagram uses. */
export type DeclaredTypes = Record<string, {
  namingPattern?: string;
  propertySchemas?: Record<string, PropertySchema>;
}>;

/** Everything the assembly needs, already read. Separated so the logic can be tested without a database. */
export interface ErInputs {
  spaceId: string;
  entities: Array<{ _id: string; type?: string }>;
  /** Each edge with the stored kind of each end; an absent kind means an entity. */
  edges: Array<{ from: string; to: string; label: string; fromKind?: string; toKind?: string }>;
  /**
   * Per stored kind other than entity, the ids its edge ends name that no record of that kind holds (a flagged
   * file row counts as missing). Absent means none is missing. An entity end is resolved from `entities` instead.
   */
  missingEnds?: Partial<Record<string, readonly string[]>>;
  /** Per source record, the entity ids it links to — one group list per linking collection. */
  links: { facts: string[][]; chrono: string[][]; files: string[][] };
  declared: DeclaredTypes;
  /** The declared labels' readings ({@link erLabelReadingsOf}); absent, none. */
  labelReadings?: Record<string, ErLabelReading>;
  totals: { entities: number; edges: number };
  truncated: ErModel['truncated'];
}

/**
 * What the RECORDS say, with nothing the schema says — the half of the model that only a write can change.
 *
 * Split from the declared half (`Q-95`) so it can be cached: a space's records change only through writes the
 * record-write observer reports, while its declared schema changes through a meta edit that writes no record.
 * `brain/space-shape.ts` keeps this per space and joins the declared half at read time, so a schema edit shows
 * at once and nothing has to remember to invalidate on one. Small by construction — one row per type and per
 * relationship, never per record — which is what makes it cheap to keep.
 */
export interface ErObserved {
  spaceId: string;
  /** Records per entity type. */
  counts: Record<string, number>;
  relationships: ErRelationship[];
  danglingEdges: number;
  danglingByKind: Record<string, number>;
  /** Per entity type, the records of the other three kinds that link to it. */
  linkedFrom: Record<string, { facts: number; chrono: number; files: number }>;
  truncated: ErModel['truncated'];
  totals: { entities: number; edges: number };
}

/**
 * Turn what was read into the model. Pure — no I/O, no clock, no config.
 *
 * Split out because everything that can be WRONG here is arithmetic and set logic: which type a record
 * counts toward, whether a fact linking two services counts once or twice, what an unresolvable edge
 * endpoint means. Those deserve a test that runs in milliseconds against hand-built rows, not one that
 * needs a container and a seeded space.
 */
export function assembleErModel(input: ErInputs): ErModel {
  const { declared, labelReadings, ...read } = input;
  return joinDeclared(observeErShape(read), declared, labelReadings ?? {});
}

/** The observed half, from rows already read. Pure. */
export function observeErShape(input: Omit<ErInputs, 'declared'>): ErObserved {
  const typeOf = new Map<string, string>();
  const observed = new Map<string, number>();
  for (const row of input.entities) {
    const t = (row.type ?? '').trim() || UNTYPED;
    typeOf.set(row._id, t);
    observed.set(t, (observed.get(t) ?? 0) + 1);
  }

  const missing = new Map<string, Set<string>>(
    Object.entries(input.missingEnds ?? {}).map(([kind, ids]) => [kind, new Set(ids ?? [])]));
  /*
   * Whether one end resolves, against the collection of the kind the edge states for it (Q-186). An entity end
   * resolves when the entity read holds it: one we cannot resolve is either genuinely dangling or beyond the
   * entity cap, counted either way, so a truncated read never invents a relationship. Any other end resolves
   * unless the reader found no record of its kind for it; a kind no collection holds never resolves.
   */
  const resolves = (id: string, kind: string): boolean =>
    kind === 'entity' ? typeOf.has(id)
      : collectionForStoredKind(kind) !== null && !(missing.get(kind)?.has(id) ?? false);

  const rel = new Map<string, ErRelationship>();
  let danglingEdges = 0;
  const danglingByKind = new Map<string, number>();
  for (const e of input.edges) {
    // A stored kind can be one no collection holds (`resolves` counts it gone), so it is read as stored, not narrowed.
    const fromKind: string = edgeEndpointKind(e.fromKind as RefKind | undefined);
    const toKind: string = edgeEndpointKind(e.toKind as RefKind | undefined);
    // The kind of the first end that is gone, from before to, so an edge with both ends gone counts once.
    const gone = !resolves(e.from, fromKind) ? fromKind : !resolves(e.to, toKind) ? toKind : undefined;
    if (gone !== undefined) {
      danglingEdges++;
      danglingByKind.set(gone, (danglingByKind.get(gone) ?? 0) + 1);
      continue;
    }
    // A relationship joins two entity TYPES; an edge with a fact, chrono entry or file end has no type there.
    if (fromKind !== 'entity' || toKind !== 'entity') continue;
    const from = typeOf.get(e.from)!;
    const to = typeOf.get(e.to)!;
    const key = JSON.stringify([from, e.label, to]);
    const hit = rel.get(key);
    if (hit) hit.count++;
    else rel.set(key, { from, to, label: e.label, count: 1 });
  }

  const byType = new Map<string, { facts: number; chrono: number; files: number }>();
  for (const [kind, rows] of Object.entries(input.links) as Array<['facts' | 'chrono' | 'files', string[][]]>) {
    for (const ids of rows) {
      // A record linking three entities of the SAME type counts ONCE for that type. "How many facts
      // mention a service" must not double because one fact mentions two services.
      const seen = new Set<string>();
      for (const id of ids) {
        const t = typeOf.get(id);
        if (t !== undefined) seen.add(t);
      }
      for (const t of seen) {
        const hit = byType.get(t) ?? { facts: 0, chrono: 0, files: 0 };
        hit[kind]++;
        byType.set(t, hit);
      }
    }
  }

  return {
    spaceId: input.spaceId,
    counts: Object.fromEntries(observed),
    relationships: [...rel.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from)),
    danglingEdges,
    danglingByKind: Object.fromEntries(danglingByKind),
    linkedFrom: Object.fromEntries(byType),
    truncated: input.truncated,
    totals: input.totals,
  };
}

/**
 * The model: the observed half joined with the declared schema. Pure, and cheap — one step per type. `declared` is the effective meta's
 * entity types (each folded with what it inherits, so `inheritedFromOf` names the source of an inherited property); `labelReadings`
 * the declared labels' ({@link erLabelReadingsOf}), answered only when there is one.
 */
export function joinDeclared(shape: ErObserved, declared: DeclaredTypes, labelReadings: Record<string, ErLabelReading>): ErModel {
  const names = new Set<string>([...Object.keys(shape.counts), ...Object.keys(declared)]);
  const entityTypes: ErEntityType[] = [...names].map(type => {
    const schema = declared[type];
    const props = schema?.propertySchemas ?? {};
    const inherited = inheritedFromOf(schema);
    return {
      type,
      count: shape.counts[type] ?? 0,
      declared: schema !== undefined,
      ...(schema?.namingPattern ? { namingPattern: schema.namingPattern } : {}),
      properties: Object.entries(props).map(([name, p]) => ({
        name,
        ...(p.type ? { type: p.type } : {}),
        required: p.required === true,
        ...(p.enum ? { enumValues: p.enum } : {}),
        ...(inherited?.[name] !== undefined ? { inheritedFrom: inherited[name] } : {}),
      })),
      linkedFrom: { ...(shape.linkedFrom[type] ?? { facts: 0, chrono: 0, files: 0 }) },
    };
  });

  // Biggest first: someone opening this wants the SHAPE of the space, and the shape is carried by the types
  // that hold records. An undeclared type with records outranks a declared empty one, deliberately — the
  // undeclared ones are the ones nobody knows about.
  entityTypes.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));

  return {
    spaceId: shape.spaceId,
    entityTypes,
    relationships: shape.relationships.map(r => ({ ...r })),
    danglingEdges: shape.danglingEdges,
    danglingByKind: { ...shape.danglingByKind },
    truncated: shape.truncated,
    totals: { ...shape.totals },
    ...(Object.keys(labelReadings).length > 0 ? { labelReadings: structuredClone(labelReadings) } : {}),
  };
}

/** The declared half, as the space's meta states it now. */
export function declaredEntityTypes(spaceId: string): DeclaredTypes {
  return (getSpaceMeta(spaceId)?.typeSchemas?.entity ?? {}) as DeclaredTypes;
}

/**
 * Q-775: what each declared edge label of an EFFECTIVE meta reads as (the fixed RDF labels among them while RDF is on), by the one reading
 * the validator and the traversals use (`labelReadingsOfEdgeTypes`), so a contradicting declaration it ignores is not answered either.
 */
export function erLabelReadingsOf(meta: SpaceMeta | undefined): Record<string, ErLabelReading> {
  const edges = meta?.typeSchemas?.edge ?? {};
  const readings = labelReadingsOfEdgeTypes(meta?.typeSchemas?.edge);
  const rdfOn = rdfIsOn(meta);
  const out: Record<string, ErLabelReading> = {};
  for (const [label, def] of Object.entries(edges)) {
    const reading = readings.of(label);
    const inverseName = readings.inverseNameOf(label);
    out[label] = {
      ...(inverseName !== undefined ? { inverseName } : {}),
      ...(reading?.symmetric ? { symmetric: true } : {}),
      ...(reading?.transitive ? { transitive: true } : {}),
      ...(def?.functional === true ? { functional: true } : {}),
      ...(reading?.inverseFunctional ? { inverseFunctional: true } : {}),
      ...(rdfOn && isFixedDefinition('edge', label, def) ? { fixed: true } : {}),
    };
  }
  return out;
}

/** The declared labels' readings, as the space's meta states them now. */
export function declaredLabelReadings(spaceId: string): Record<string, ErLabelReading> {
  return erLabelReadingsOf(getSpaceMeta(spaceId));
}

/**
 * Read one space's records and return the OBSERVED half of its model.
 *
 * Every count is a real count of stored records. The relationships it counts are the CHOSEN ones: a fork edge is an unchosen version of one, not a second
 * relationship under its label (Q-624, `CHOSEN_VERSION_ROWS`). Nothing here is estimated, and nothing is hidden — a
 * capped read reports itself in `truncated`.
 *
 * **Called from `brain/space-shape.ts` and nowhere else** (`space-meta-is-one-answer-on-both-doors.test.js`):
 * this is the expensive read the cache there exists to avoid repeating, and a caller reaching it directly pays
 * the full scan on every call.
 */
export async function readErShape(spaceId: string): Promise<ErObserved> {
  const entities = col<EntityDoc>(spaceCollection(spaceId, 'entities'));
  const edges = col<EdgeDoc>(spaceCollection(spaceId, 'edges'));

  const [totalEntities, totalEdges] = await Promise.all([
    entities.countDocuments(asFilter<EntityDoc>({ ...CHOSEN_VERSION_ROWS })),
    edges.countDocuments(asFilter<EdgeDoc>({ ...CHOSEN_VERSION_ROWS })),
  ]);

  // The unique edge identity index holds the three fields the grouping needs and both end kinds, so no edge body
  // is fetched, and there is no `$lookup` per edge. Both reads take the CHOSEN rows only (`CHOSEN_VERSION_ROWS`):
  // a fork row is an unchosen version of a record, so counting it made a type one record larger per fork, and a
  // fork that renamed its record's type drew that type as one of the space (Q-1057). The type statistics route
  // leaves fork rows out too, and the Data model shows both answers side by side.
  const [entityRows, edgeRows] = await Promise.all([
    entities.find(asFilter<EntityDoc>({ ...CHOSEN_VERSION_ROWS }), { projection: { type: 1 }, limit: ER_ENTITY_SCAN_LIMIT })
      .toArray() as Promise<Array<{ _id: string; type?: string }>>,
    edges.find(asFilter<EdgeDoc>({ ...CHOSEN_VERSION_ROWS }),
      { projection: { from: 1, to: 1, label: 1, fromKind: 1, toKind: 1 }, limit: ER_EDGE_SCAN_LIMIT })
      .toArray() as Promise<ErInputs['edges']>,
  ]);
  const missingEnds = await missingNonEntityEnds(spaceId, edgeRows);

  const links: ErInputs['links'] = { facts: [], chrono: [], files: [] };
  let linksTruncated = false;
  // Through the shared link classes, so the diagram counts what a traversal would reach. This scan had no
  // chunk exclusion of its own: a file split into forty passages could have contributed forty link rows and
  // drawn a relationship forty times thicker than it is.
  /*
   * ENTITY classes only, and that is what an ER model IS rather than a narrowing.
   *
   * `LINK_CLASSES` holds six since 4.0, three of which name a fact or a chrono entry. Those are real links
   * and a traversal reaches them — but this diagram draws ENTITY TYPES and the relationships between them,
   * so a file naming a chrono entry has no entity type at either end and no row to contribute. Included, the
   * three would each be counted under a `cls.collection` bucket that already has an entry, and `files`
   * appears three times: the last class written would silently replace the first two.
   */
  for (const cls of LINK_CLASSES) {
    if (cls.toKind !== 'entity') continue;
    const { groups, truncated } = await linkGroupsOfClass(spaceId, cls, ER_ENTITY_SCAN_LIMIT);
    if (truncated) linksTruncated = true;
    links[cls.collection] = groups;
  }

  // The first cap hit wins the report. One name is enough to tell a reader the diagram is partial; listing
  // all three would suggest they are independently interesting, and they are not.
  const truncated: ErModel['truncated'] =
    entityRows.length >= ER_ENTITY_SCAN_LIMIT ? { scan: 'entities', limit: ER_ENTITY_SCAN_LIMIT }
      : edgeRows.length >= ER_EDGE_SCAN_LIMIT ? { scan: 'edges', limit: ER_EDGE_SCAN_LIMIT }
        : linksTruncated ? { scan: 'links', limit: ER_ENTITY_SCAN_LIMIT }
          : null;

  return observeErShape({
    spaceId,
    entities: entityRows,
    edges: edgeRows,
    missingEnds,
    links,
    totals: { entities: totalEntities, edges: totalEdges },
    truncated,
  });
}

/**
 * Per stored kind other than entity, the end ids no record of that kind holds — one batched existence read per
 * kind, through `missingRefs`, the one answer to "does a record of this kind hold this id" (a flagged file row
 * does not). An all-entity space reads nothing more. A kind no collection holds is left out: the model counts
 * such an end as gone without a read.
 */
async function missingNonEntityEnds(spaceId: string, edges: ErInputs['edges']): Promise<Record<string, string[]>> {
  const named = new Map<RefKind, string[]>();
  for (const e of edges) {
    for (const [id, stored] of [[e.from, e.fromKind], [e.to, e.toKind]] as const) {
      const kind: string = edgeEndpointKind(stored as RefKind | undefined);
      if (kind === 'entity' || collectionForStoredKind(kind) === null) continue;
      const ids = named.get(kind as RefKind) ?? [];
      ids.push(id);
      named.set(kind as RefKind, ids);
    }
  }
  const out: Record<string, string[]> = {};
  for (const [kind, ids] of named) out[kind] = await missingRefs(spaceId, kind, ids);
  return out;
}
