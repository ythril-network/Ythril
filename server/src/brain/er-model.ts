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
 *   - entities are read as `{ _id, type }`, so the id→type map is built from two small fields and no document body
 *     is returned;
 *   - edges are read as `{ from, to, label, fromKind, toKind }`: the three fields the grouping needs and the two
 *     kinds that say which collection each end lives in.
 *
 * No index serves these scans: each row is read, and only the projected fields leave the server. A `$lookup` per
 * edge is avoided entirely. That matters because this feeds a page an operator is WAITING on: the trade documented
 * in `perf-vs-accuracy` says performance wins when someone is watching, and the honesty below is how the accuracy
 * half is paid.
 *
 * ## Bounded, and it says when it was bounded
 *
 * Both scans are capped. A space large enough to exceed the cap gets a model built from what was read
 * and `truncated: true` naming which scan hit its limit — never a quietly partial diagram presented as
 * complete. "Absent" and "not looked at" are different answers and this endpoint is required to say
 * which one it is giving.
 *
 * What the records are called is bounded as well, since a type and a label are any text. A name over
 * `ER_NAME_MAX` characters does not leave the database: its records count together in the row `LONG_NAME`. And the
 * model lists every declared type, the two rows for records without a name of their own (`UNTYPED`, `LONG_NAME`), and
 * of the other types and of the relationships the `ER_ROWS_MAX` with the most records. A relationship is listed only
 * beside both its types. `notListed` numbers the other types and relationships, with their records. In no number is
 * what links to a type that is not listed, and an edge whose ends both exist and of which one is a fact, chrono entry
 * or file: it joins no two types.
 *
 * `danglingByKind` has no such limit. Every door that writes or receives an edge takes one of four kinds for its ends;
 * only a restored backup or a record from before 6.0 can hold another, and that is listed as it is stored.
 */
import { col, asFilter } from '../db/mongo.js';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import type { EntityDoc, EdgeDoc, PropertySchema, SpaceMeta } from '../config/types.js';
import { inheritedFromOf } from '@ythril-network/schema/internal';
import { rdfIsOn, isFixedDefinition } from '@ythril-network/schema';
import { labelReadingsOfEdgeTypes } from '../spaces/schema-closure-memo.js';
import { LINK_CLASSES, linkGroupsOfClass } from './link-adjacency.js';
import { spaceCollection } from '../db/space-collection.js';
import { namedWithin, TOO_LONG, type NameRead } from '../db/named-within.js';
import { MAX_PEER_PATH_LENGTH } from '../util/request-bounds.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { collectionForStoredKind, edgeEndpointKind, missingRefs, type RefKind } from './entity-refs.js';

/** Read caps. Generous enough that no real space hits them, low enough that a runaway one cannot hang a page. */
export const ER_ENTITY_SCAN_LIMIT = 200_000;
export const ER_EDGE_SCAN_LIMIT = 200_000;
/**
 * The most characters of a type, a label, a stored kind or an id that is read; a file lies at its path, which is read up to the length of a path.
 * No declared name is longer: a schema takes at most this many.
 */
export const ER_NAME_MAX = 200;
/** The most rows of one kind the model lists: relationships, and types nobody declared. The declared types, `UNTYPED` and `LONG_NAME` come on top. */
export const ER_ROWS_MAX = 5_000;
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
   * stored kind no collection holds, under its own name (`LONG_NAME` when that is too long). An edge with both ends
   * gone counts once, under its `from` end. Only kinds with a count are present; the values add up to `danglingEdges`.
   */
  danglingByKind: Record<string, number>;
  truncated: null | { scan: 'entities' | 'edges' | 'links'; limit: number };
  /** Totals BEFORE any cap, so the caller can see what share of the space the diagram represents. */
  totals: { entities: number; edges: number };
  /** Q-775: per declared edge label, what it reads as; absent for a space that declares no edge type. */
  labelReadings?: Record<string, ErLabelReading>;
  /**
   * What was read and is not listed: how many types with how many entities, how many relationships with how many edges. `limit` is
   * `ER_ROWS_MAX`. Absent when everything is listed.
   */
  notListed?: { entityTypes: number; entities: number; relationships: number; edges: number; limit: number };
}

/** The bucket an entity with no `type` falls into. Named rather than dropped: untyped records are real. */
export const UNTYPED = '(untyped)';
/** The bucket of the types over `ER_NAME_MAX` characters, and the label of the relationships with such a label. */
export const LONG_NAME = `(name over ${ER_NAME_MAX} characters)`;
/** The rows that stand for records without a name of their own: always listed, so that such records are never missed. */
const BUCKETS: readonly string[] = [UNTYPED, LONG_NAME];

/** The declared half of the model — `typeSchemas.entity`, narrowed to what a diagram uses. */
export type DeclaredTypes = Record<string, {
  namingPattern?: string;
  propertySchemas?: Record<string, PropertySchema>;
}>;

/** Everything the assembly needs, already read. Separated so the logic can be tested without a database. */
export interface ErInputs {
  spaceId: string;
  /** The rows as `namedWithin` reads them: a name that is too long is there as a mark, one that is no text is not there. */
  entities: Array<{ _id?: NameRead; type?: NameRead }>;
  /** Each edge with the stored kind of each end; an absent kind means an entity. */
  edges: Array<{ from?: NameRead; to?: NameRead; label?: NameRead; fromKind?: NameRead; toKind?: NameRead }>;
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
 * at once and nothing has to remember to invalidate on one. One row per type, per relationship and per kind of a gone
 * end, never per record; `observedRows` says how many there are, for the cache to weigh.
 */
export interface ErObserved {
  spaceId: string;
  /**
   * Records per entity type. All types, since which are declared is known only at the read; when there are more than `ER_ROWS_MAX`, most
   * records first and equal ones by name.
   */
  counts: ReadonlyMap<string, number>;
  /** The entities behind `counts`. */
  entitiesRead: number;
  /** The relationships with the most edges, at most `ER_ROWS_MAX`. */
  relationships: ErRelationship[];
  /** How many relationships there are, and the edges behind them. */
  relationshipsRead: { relationships: number; edges: number };
  danglingEdges: number;
  danglingByKind: Record<string, number>;
  /** Per entity type, the records of the other three kinds that link to it. */
  linkedFrom: ReadonlyMap<string, { facts: number; chrono: number; files: number }>;
  truncated: ErModel['truncated'];
  totals: { entities: number; edges: number };
}

/** What a kept half weighs: its rows. */
export function observedRows(shape: ErObserved): number {
  return shape.counts.size + shape.relationships.length + Object.keys(shape.danglingByKind).length;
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
    const t = row.type === TOO_LONG ? LONG_NAME : (row.type ?? '').trim() || UNTYPED;
    if (typeof row._id === 'string') typeOf.set(row._id, t);
    observed.set(t, (observed.get(t) ?? 0) + 1);
  }

  const missing = new Map<string, Set<string>>(
    Object.entries(input.missingEnds ?? {}).map(([kind, ids]) => [kind, new Set(ids ?? [])]));
  /*
   * Whether one end resolves, against the collection of the kind the edge states for it (Q-186). An entity end
   * resolves when the entity read holds it: one we cannot resolve is either genuinely dangling or beyond the
   * entity cap, counted either way, so a truncated read never invents a relationship. Any other end resolves
   * unless the reader found no record of its kind for it; a kind no collection holds never resolves, and neither
   * does an end that is too long for an id or a path.
   */
  const resolves = (id: NameRead, kind: string): boolean => {
    if (typeof id !== 'string') return false;
    return kind === 'entity' ? typeOf.has(id)
      : collectionForStoredKind(kind) !== null && !(missing.get(kind)?.has(id) ?? false);
  };

  const rel = new Map<string, ErRelationship>();
  const numberOf = numbering();
  let danglingEdges = 0;
  const danglingByKind = new Map<string, number>();
  for (const e of input.edges) {
    const fromKind = storedKind(e.fromKind);
    const toKind = storedKind(e.toKind);
    // The kind of the first end that is gone, from before to, so an edge with both ends gone counts once.
    const gone = !resolves(e.from, fromKind) ? fromKind : !resolves(e.to, toKind) ? toKind : undefined;
    if (gone !== undefined) {
      danglingEdges++;
      danglingByKind.set(gone, (danglingByKind.get(gone) ?? 0) + 1);
      continue;
    }
    // A relationship joins two entity TYPES; an edge with a fact, chrono entry or file end has no type there.
    if (fromKind !== 'entity' || toKind !== 'entity') continue;
    const from = typeOf.get(e.from as string)!;
    const to = typeOf.get(e.to as string)!;
    const label = e.label === TOO_LONG ? LONG_NAME : e.label ?? '';
    const key = `${numberOf(from)} ${numberOf(label)} ${numberOf(to)}`;
    const hit = rel.get(key);
    if (hit) hit.count++;
    else rel.set(key, { from, to, label, count: 1 });
  }
  const relationships = [...rel.values()];
  const relationshipsRead = { relationships: relationships.length, edges: relationships.reduce((sum, r) => sum + r.count, 0) };
  // Which ones are listed must not depend on the order the edges were read in, so the cut is made over all three names.
  if (relationships.length > ER_ROWS_MAX) {
    relationships.sort((a, b) => b.count - a.count || byText(a.from, b.from) || byText(a.to, b.to) || byText(a.label, b.label)).splice(ER_ROWS_MAX);
  }
  relationships.sort((a, b) => b.count - a.count || a.from.localeCompare(b.from));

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
    counts: observed.size > ER_ROWS_MAX ? new Map([...observed].sort(([a, m], [b, n]) => n - m || byText(a, b))) : observed,
    entitiesRead: input.entities.length,
    relationships,
    relationshipsRead,
    danglingEdges,
    danglingByKind: Object.fromEntries(danglingByKind),
    linkedFrom: byType,
    truncated: input.truncated,
    totals: input.totals,
  };
}

/** The kind of an edge's end as it is stored: it can be one no collection holds, so it is not narrowed to the known ones. */
function storedKind(kind: NameRead): string {
  return kind === TOO_LONG ? LONG_NAME : edgeEndpointKind(kind as RefKind | undefined);
}

/** An order of texts that decides between any two that differ, whatever the language. For a choice, not for showing. */
function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Numbers texts in the order they come, so that a key made of several of them is short. */
function numbering(): (text: string) => number {
  const numbers = new Map<string, number>();
  return text => {
    const known = numbers.get(text);
    if (known !== undefined) return known;
    numbers.set(text, numbers.size);
    return numbers.size - 1;
  };
}

/**
 * The model: the observed half joined with the declared schema. Pure, and it costs what it lists: every declared type, the two rows of
 * `BUCKETS` and at most `ER_ROWS_MAX` others, however many types the space holds. `declared` is the effective meta's entity types (each folded with what it
 * inherits, so `inheritedFromOf` names the source of an inherited property); `labelReadings` the declared labels'
 * ({@link erLabelReadingsOf}), answered only when there is one.
 */
export function joinDeclared(shape: ErObserved, declared: DeclaredTypes, labelReadings: Record<string, ErLabelReading> = {}): ErModel {
  const schemaOf = (type: string): DeclaredTypes[string] | undefined => (Object.hasOwn(declared, type) ? declared[type] : undefined);
  const names = new Set<string>();
  // The kept types come most records first when they are too many, so the walk is over as soon as the list is full.
  let others = 0;
  for (const type of shape.counts.keys()) {
    if (schemaOf(type) === undefined && !BUCKETS.includes(type)) {
      if (others === ER_ROWS_MAX) break;
      others++;
    }
    names.add(type);
  }
  for (const type of BUCKETS) if (shape.counts.has(type)) names.add(type);
  for (const type of Object.keys(declared)) names.add(type);

  let typesListed = 0;
  let entitiesListed = 0;
  const entityTypes: ErEntityType[] = [...names].map(type => {
    const schema = schemaOf(type);
    const props = schema?.propertySchemas ?? {};
    const inherited = inheritedFromOf(schema);
    const count = shape.counts.get(type) ?? 0;
    if (count > 0) typesListed++;
    entitiesListed += count;
    return {
      type,
      count,
      declared: schema !== undefined,
      ...(schema?.namingPattern ? { namingPattern: schema.namingPattern } : {}),
      properties: Object.entries(props).map(([name, p]) => ({
        name,
        ...(p.type ? { type: p.type } : {}),
        required: p.required === true,
        ...(p.enum ? { enumValues: p.enum } : {}),
        ...(inherited?.[name] !== undefined ? { inheritedFrom: inherited[name] } : {}),
      })),
      linkedFrom: { ...(shape.linkedFrom.get(type) ?? { facts: 0, chrono: 0, files: 0 }) },
    };
  });
  // A relationship beside a type that is not listed would point at nothing a reader can find.
  const relationships = shape.relationships.filter(r => names.has(r.from) && names.has(r.to)).map(r => ({ ...r }));
  const notListed = {
    entityTypes: shape.counts.size - typesListed,
    entities: shape.entitiesRead - entitiesListed,
    relationships: shape.relationshipsRead.relationships - relationships.length,
    edges: shape.relationshipsRead.edges - relationships.reduce((sum, r) => sum + r.count, 0),
    limit: ER_ROWS_MAX,
  };

  // Biggest first: someone opening this wants the SHAPE of the space, and the shape is carried by the types
  // that hold records. An undeclared type with records outranks a declared empty one, deliberately — the
  // undeclared ones are the ones nobody knows about.
  entityTypes.sort((a, b) => b.count - a.count || a.type.localeCompare(b.type));

  return {
    spaceId: shape.spaceId,
    entityTypes,
    relationships,
    danglingEdges: shape.danglingEdges,
    danglingByKind: { ...shape.danglingByKind },
    truncated: shape.truncated,
    totals: { ...shape.totals },
    ...(Object.keys(labelReadings).length > 0 ? { labelReadings: structuredClone(labelReadings) } : {}),
    ...(notListed.entityTypes > 0 || notListed.relationships > 0 ? { notListed } : {}),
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
 * capped read reports itself in `truncated`, and a name that is too long is counted under `LONG_NAME`.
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

  // The names alone, each up to `ER_NAME_MAX` characters and the path of a file up to the length of a path: no
  // document bodies are handed over, and there is no `$lookup` per edge.
  // Both reads take the CHOSEN rows only (`CHOSEN_VERSION_ROWS`): a fork row is an unchosen version of a record, so counting it made a type one record larger per fork, and a
  // fork that renamed its record's type drew that type as one of the space (Q-1057). The type statistics route
  // leaves fork rows out too, and the Data model shows both answers side by side.
  const name = (field: string): object => namedWithin(field, ER_NAME_MAX);
  const end = (field: 'from' | 'to'): object => (
    { $cond: [{ $eq: [`$${field}Kind`, 'file'] }, namedWithin(field, MAX_PEER_PATH_LENGTH), name(field)] });
  const [entityRows, edgeRows] = await Promise.all([
    entities.find<ErInputs['entities'][number]>(asFilter<EntityDoc>({ ...CHOSEN_VERSION_ROWS }), {
      projection: { _id: name('_id'), type: name('type') }, limit: ER_ENTITY_SCAN_LIMIT,
    }).toArray(),
    rowsWithEachEndHeldOnce(edges.find<ErInputs['edges'][number]>(asFilter<EdgeDoc>({ ...CHOSEN_VERSION_ROWS }), {
      projection: { _id: 0, from: end('from'), to: end('to'), label: name('label'), fromKind: name('fromKind'), toKind: name('toKind') },
      limit: ER_EDGE_SCAN_LIMIT,
    })),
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
    const { groups, truncated } = await linkGroupsOfClass(spaceId, cls, ER_ENTITY_SCAN_LIMIT, ER_NAME_MAX);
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

/** The edges a cursor hands over, read one by one, with the id or path of a record held once however many of them end at it. */
async function rowsWithEachEndHeldOnce(cursor: AsyncIterable<ErInputs['edges'][number]>): Promise<ErInputs['edges']> {
  const held = new Map<string, string>();
  const once = (end: NameRead): NameRead => {
    if (typeof end !== 'string') return end;
    const known = held.get(end);
    if (known === undefined) held.set(end, end);
    return known ?? end;
  };
  const rows: ErInputs['edges'] = [];
  for await (const row of cursor) rows.push({ ...row, from: once(row.from), to: once(row.to) });
  return rows;
}

/**
 * Per stored kind other than entity, the end ids no record of that kind holds — one batched existence read per
 * kind, through `missingRefs`, the one answer to "does a record of this kind hold this id" (a flagged file row
 * does not). An all-entity space reads nothing more. A kind no collection holds, and an end that is too long for
 * an id or a path, are left out: the model counts such an end as gone without a read.
 */
async function missingNonEntityEnds(spaceId: string, edges: ErInputs['edges']): Promise<Record<string, string[]>> {
  const named = new Map<RefKind, string[]>();
  for (const e of edges) {
    for (const [id, stored] of [[e.from, e.fromKind], [e.to, e.toKind]] as const) {
      const kind = storedKind(stored);
      if (typeof id !== 'string' || kind === 'entity' || collectionForStoredKind(kind) === null) continue;
      const ids = named.get(kind as RefKind) ?? [];
      ids.push(id);
      named.set(kind as RefKind, ids);
    }
  }
  const out: Record<string, string[]> = {};
  for (const [kind, ids] of named) out[kind] = await missingRefs(spaceId, kind, ids);
  return out;
}
