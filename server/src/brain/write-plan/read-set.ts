/**
 * What a write planner may know about the store — read once for a whole batch, and nothing read behind it.
 *
 * ## Why the planners read through this and nothing else
 *
 * A batch of 500 edges used to make about ten round trips per item: each end looked up twice, the triplet twice,
 * a functional count, an existence check. Read here, the batch is a handful of reads in total — one `$in` per
 * kind for every id it names, one `$or` of exact triplets on the unique index (measured: 500 clauses, 14–17 ms,
 * one key examined per clause), one read per functional label, one for the name+type warning.
 *
 * And a planner that read the store itself would read it WITHOUT the batch's own earlier items, so a repeated
 * triplet, a functional count or an `$ref` end would stop seeing them. The read set carries those too: a
 * planner records what it decided (`noteWritten`), and the next item asking about that record, that subject or
 * that name sees it as written.
 *
 * ## What it refuses
 *
 * A question about something nobody loaded. Answering "absent" for an id that was never read is the silent
 * wrong answer this design exists to remove, so `stored` throws instead — the caller forgot to name it in
 * `load`, and that is a bug to see rather than a record to miss.
 */
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { notFlaggedIfFile } from '../../files/live-file-row.js';
import { readRecordsById, type RecordsById } from '../walk-reads.js';
import { NEVER_RETURNED_PROJECTION } from '../read-projection.js';
import { edgeIdFor } from '../edge-id.js';
import { tripletClause } from '../edge-lookup.js';
import { CHOSEN_VERSION_ROWS } from '../chosen-versions.js';
import { refuseForkEdit } from '../forks.js';
import { SubjectEdges, functionalSubjectKey, inverseFunctionalObjectKey, mirroredEdge, type EndCounts, type SubjectEdge } from '../functional-subject.js';
import { inChunks } from '../../util/chunks.js';
import { RequestRefusal } from '../../util/errors.js';
import { missingRefs } from '../entity-refs.js';
import { RECORD_COLLECTION, REF_KINDS, type RefKind } from '../../config/types-knowledge.js';
import type { EdgeDoc, LinkDoc, SpaceMeta } from '../../config/types.js';
import { MAX_LINKS_PER_KIND } from '../../util/request-bounds.js';
import type { DesiredLinks } from '../links.js';
import { versionTakesNoSuccessor } from '../../util/seq.js';
import type { PlanKind } from './types.js';
import { IdentityHeld, walkIdentity, identityOfAsked, type IdentityAsk } from './identity-checks.js';
import { ReadSetMiss } from './read-set-miss.js';
import { turnedRound } from './edge-declared-form.js';
import type { SchemaViolation } from '../../spaces/schema-violation-codes.js';

/** Any record the store holds, as the read returned it (never-returned fields projected away). */
export type StoredRecord = Record<string, unknown> & { _id: string; seq?: number };

/** The kinds a read set loads records of: every planned kind, plus files (an edge or link end can be one). */
export type ReadKind = PlanKind | RefKind;

/**
 * An edge's identity, as the unique index holds it: the triplet, the end kinds and the start of the period (Q-879, in the stored form; absent for an
 * edge with none). `validUntil` is no part of the identity: it rides along for the functional count, which counts only overlapping periods.
 */
export interface Triplet { from: string; to: string; label: string; fromKind?: RefKind; toKind?: RefKind; validFrom?: string | undefined; validUntil?: string | undefined }

/** Everything a batch will ask about, named up front. */
export interface ReadWant {
  records?: Partial<Record<ReadKind, readonly string[]>>;
  /**
   * Ids whose EXISTENCE is all that is asked — an edge's far end of a kind whose type no rule reads. Answered with the
   * ids-only read every reference check makes (`missingRefs`), so a fact or a chrono entry is not read whole to learn
   * that it is there. An id also named in `records` is answered from that read.
   */
  exist?: Partial<Record<RefKind, readonly string[]>>;
  triplets?: readonly Triplet[];
  /** Subjects whose edges under a functional label are counted. */
  functional?: ReadonlyArray<{ from: string; label: string; /** The label's inverse name: rows stored under it before the declaration count at their declared subject (A1). */ alsoUnder?: string }>;
  /** Q-773: objects whose edges under an inverse-functional label are counted (and, for a symmetric functional label, each end's incoming edges). */
  inverseFunctional?: ReadonlyArray<{ to: string; label: string; /** The label's inverse name: a row stored under it counts at its declared object. */ alsoUnder?: string }>;
  /** Entity names whose existing copies the insert warning counts. */
  nameTypes?: ReadonlyArray<{ name: string; type: string }>;
  /**
   * Records whose stored LINK ROWS are read (`storedLinks`): what a converge that rewrites a record's link set would take away, so a caller that
   * must take nothing away (an import, amendment A4) can pass the union.
   */
  links?: ReadonlyArray<{ fromKind: RefKind; id: string }>;
  /** Q-774: identity edges (`sameAs`, `differentFrom`, RDF on) whose ends are walked for the identity check (`identityWant`, identity-checks.ts). */
  identity?: ReadonlyArray<IdentityAsk>;
}

/** The kinds a read set can be seeded with: the records an import brings, which an edge or a link can name. */
export type SeedKind = 'entity' | 'fact' | 'chrono';

/** A record only the import holds, as much of it as a planner asks about an edge's or a link's end: its id, and an entity's type. */
export interface SeedRecord { readonly _id: string; readonly type?: string | null }

/** Per read, at most this many `$or` clauses (a by-id read is chunked by its reader). Well under every bound the probe measured. */
const CHUNK = 500;
/** The link rows one owner may hold, as every link writer holds it: the per-class cap in each class. */
const LINK_ROWS_PER_OWNER = MAX_LINKS_PER_KIND * REF_KINDS.length;

/**
 * What a functional or inverse-functional count reads of each stored edge: its identity and its PERIOD (Q-879). The count is of the stored periods,
 * never of the incoming one alone: an edge read without its bounds holds for ever, and every second job would overlap it.
 */
const COUNTED_EDGE_PROJECTION = { _id: 1, from: 1, to: 1, label: 1, fromKind: 1, toKind: 1, validFrom: 1, validUntil: 1 } as const;

/** A triplet's key is the edge's own id — an end stated as `entity` and one left unstated are one key. */
export const tripletKey = (t: Triplet) => edgeIdFor(t.from, t.to, t.label, t.fromKind, t.toKind, t.validFrom);
const nameTypeKey = (name: string, type: string) => `${name}\u0000${type}`;
const linkOwnerKey = (fromKind: RefKind, id: string) => `${fromKind}\u0000${id}`;
/**
 * Several wants as one — a batch's single `load`, and an inline edge set's.
 *
 * Here, beside the type it merges, because two callers asked for it (the batch door and the single-record doors'
 * pre-write check) and the second spelling is how the two would come to disagree about which of the four wants a
 * merge forgets.
 */
export function mergeWants(wants: readonly ReadWant[]): ReadWant {
  const records: NonNullable<ReadWant['records']> = {};
  const exist: NonNullable<ReadWant['exist']> = {};
  const triplets: NonNullable<ReadWant['triplets']>[number][] = [];
  const functional: NonNullable<ReadWant['functional']>[number][] = [];
  const inverseFunctional: NonNullable<ReadWant['inverseFunctional']>[number][] = [];
  const nameTypes: NonNullable<ReadWant['nameTypes']>[number][] = [];
  const links: NonNullable<ReadWant['links']>[number][] = [];
  const identity: IdentityAsk[] = [];
  for (const w of wants) {
    identity.push(...(w.identity ?? []));
    for (const [kind, ids] of Object.entries(w.records ?? {}) as Array<[keyof typeof records, readonly string[]]>) {
      records[kind] = [...(records[kind] ?? []), ...ids];
    }
    for (const [kind, ids] of Object.entries(w.exist ?? {}) as Array<[keyof typeof exist, readonly string[]]>) {
      exist[kind] = [...(exist[kind] ?? []), ...ids];
    }
    triplets.push(...(w.triplets ?? []));
    functional.push(...(w.functional ?? []));
    inverseFunctional.push(...(w.inverseFunctional ?? []));
    nameTypes.push(...(w.nameTypes ?? []));
    links.push(...(w.links ?? []));
  }
  return { records, exist, triplets, functional, ...(inverseFunctional.length > 0 ? { inverseFunctional } : {}), nameTypes, ...(links.length > 0 ? { links } : {}),
    ...(identity.length > 0 ? { identity } : {}) };
}

/** What a read of a stored record does with a fork row: refuse it (a write's read), or answer it as unresolved (a look). */
export type ForkRows = 'refuse' | 'unresolved';

/**
 * The other edges `held` keeps at `edge`'s subject, `sameBody` counted as held: minus the edges this batch deletes there (`deleted`, by subject key:
 * `noteDeleted` holds each, so the subtraction is exact), unless the same identity is written again in this body. The one arithmetic of the
 * subject's count and of the object's (asked with every edge mirrored).
 */
function countHeld(held: SubjectEdges, deletedBy: ReadonlyMap<string, Set<string>>, edge: SubjectEdge, sameBody: readonly SubjectEdge[]): number {
  // The identities counted (overlapping periods only, Q-879), so a deleted edge is taken away only where it was counted.
  const others = held.otherIdentities(edge, sameBody);
  const deleted = deletedBy.get(functionalSubjectKey(edge.from, edge.label));
  if (!deleted) return others.size;
  const again = new Set(sameBody.map(e => edgeIdFor(e.from, e.to, e.label, e.fromKind, e.toKind, e.validFrom)));
  for (const identity of deleted) if (!again.has(identity)) others.delete(identity);
  return others.size;
}

// A count or an identity walk asked of the read set that its load was never asked for (a schema save between the want and the plan): `read-set-miss.ts`.
export { ReadSetMiss };

export class ReadSet {
  private readonly records = new Map<ReadKind, Map<string, StoredRecord | null>>();
  /** Per kind: whether an id names a stored record, for the ids only asked about (`ReadWant.exist`). */
  private readonly existence = new Map<RefKind, Map<string, boolean>>();
  private readonly triplets = new Map<string, EdgeDoc | null>();
  /** The edges held under functional labels, by subject and identity — the one counting definition (`functional-subject.ts`). */
  private readonly subjectEdges = new SubjectEdges();
  /** The functional subjects whose stored edges were read; asking about any other is a bug, not a zero. */
  private readonly loadedSubjects = new Set<string>();
  /** Per functional subject: the identities (`tripletKey`) of the held edges this batch deletes (`noteDeleted`). */
  private readonly deletedEdges = new Map<string, Set<string>>();
  /** Q-773: the same three, at the OBJECT: the held edges mirrored (`mirroredEdge`), so the object's count is the subject rule read backwards. */
  private readonly objectEdges = new SubjectEdges();
  private readonly loadedObjects = new Set<string>();
  private readonly deletedAtObject = new Map<string, Set<string>>();
  /**
   * The labels an object count was asked for: only their edges are held at the object, so a batch with no inverse-functional (or symmetric
   * functional) label holds nothing more per edge than before (the import charges each planned edge a fixed amount). A label met for the
   * first time is backfilled from the edges already held ({@link backfillObjects}), so a write noted before the load is still counted.
   */
  private readonly objectLabels = new Set<string>();
  /** The declared label of each inverse name a loaded functional subject named (`alsoUnder`): what a row stored under that name is turned into (`declaredForm`). */
  private readonly declaredOfInverse = new Map<string, string>();
  /** The held edges this batch deletes, by identity (`tripletKey`), as they were stored: `deletedTriplet`. Emptied when the identity is written again. */
  private readonly deletedDocs = new Map<string, EdgeDoc>();
  private readonly nameTypeCounts = new Map<string, number>();
  /** Ids this batch minted — records that cannot appear in any stored edge or link. */
  private readonly mintedIds = new Set<string>();
  /** Per kind: the records only the import holds (`seed`), until their own plan notes them written. */
  private readonly seededIds = new Map<SeedKind, Set<string>>();
  /** Per record (`linkOwnerKey`): its stored link rows' ends, by end kind — for the records `ReadWant.links` named. */
  private readonly linkRows = new Map<string, Map<RefKind, string[]>>();
  /** The owners (`linkOwnerKey`) that hold more link rows than {@link LINK_ROWS_PER_OWNER}: their links are not held, and asking for them is refused. */
  private readonly overLinked = new Set<string>();
  /** Q-774: the identity edges walked for `ReadWant.identity`, with this batch's planned ones (`noteWritten`, `noteDeleted`). */
  private readonly identityHeld = new IdentityHeld();
  /** The stored edges this write replaces (`noteReplaced`): never held at a subject or an object, so they count against nothing. */
  private readonly replaced = new Set<string>();

  constructor(readonly spaceId: string, private readonly read: RecordsById = readRecordsById) {}

  /** Read everything `want` names that is not already held. Idempotent: asking twice reads once. */
  async load(want: ReadWant): Promise<void> {
    for (const [kind, ids] of Object.entries(want.records ?? {}) as Array<[ReadKind, readonly string[]]>) {
      const held = this.recordsOf(kind);
      const missing = [...new Set(ids)].filter(id => !held.has(id));
      // Unchunked here: the by-id reader chunks (and bounds) its own reads — a second loop around it only split
      // one read set into more round trips (bundle-30 I6, C2).
      if (missing.length === 0) continue;
      // The batch door's twin of `missingRefs`: without the predicate a batch accepts a deleted file as a link
      // target where the single-write doors refuse it.
      const docs = await this.read<StoredRecord>(spaceCollection(this.spaceId, RECORD_COLLECTION[kind]), missing,
        (guard => guard && { ...guard })(notFlaggedIfFile(kind)));
      for (const id of missing) held.set(id, null);
      for (const d of docs) held.set(String(d._id), d);
    }

    for (const [kind, ids] of Object.entries(want.exist ?? {}) as Array<[RefKind, readonly string[]]>) {
      const known = this.existenceOf(kind);
      const held = this.recordsOf(kind);
      const asked = [...new Set(ids)].filter(id => !known.has(id) && !held.has(id));
      if (asked.length === 0) continue;
      const absent = new Set(await missingRefs(this.spaceId, kind, asked));
      for (const id of asked) known.set(id, !absent.has(id));
    }

    // An end this batch minted has no stored edge, so its triplet and its subject are answered without a read —
    // the rule `triplet()` and `otherEdgesFromSubject()` apply. Reading them anyway costs one query per edge on
    // the commonest batch: records and the edges between them in one call.
    const tripletsWanted = (want.triplets ?? []).filter(t => !this.triplets.has(tripletKey(t))
      && !this.mintedIds.has(t.from) && !this.mintedIds.has(t.to));
    // Each collection is reached only when something is read from it: a load that asks only about seeded or minted records reads nothing.
    const edges = () => col<EdgeDoc>(spaceCollection(this.spaceId, 'edges'));
    for (const chunk of inChunks(tripletsWanted, CHUNK)) {
      // Exact clauses, the same one `findEdgeByTriplet` reads by. One clause per triplet is one index key each.
      const found = await edges().find(asFilter<EdgeDoc>({
        spaceId: this.spaceId, $or: chunk.map(tripletClause),
      } as never), { projection: NEVER_RETURNED_PROJECTION }).toArray() as EdgeDoc[];
      for (const t of chunk) this.triplets.set(tripletKey(t), null);
      for (const e of found) this.triplets.set(tripletKey(e), e);
    }

    const subjectsWanted = (want.functional ?? []).filter(s => !this.loadedSubjects.has(functionalSubjectKey(s.from, s.label))
      && !this.mintedIds.has(s.from));
    for (const chunk of inChunks(subjectsWanted, CHUNK)) {
      // A fork edge under the label is not a second edge from the subject (`CHOSEN_VERSION_ROWS`, Q-624).
      // A row stored under the inverse name (`Fluffy keptBy Mia`) is one of the declared subject's (`Mia keeps Fluffy`), read in the same `$or`.
      const found = await edges().find(asFilter<EdgeDoc>({
        $or: chunk.flatMap(s => [{ from: s.from, label: s.label }, ...(s.alsoUnder !== undefined ? [{ to: s.from, label: s.alsoUnder }] : [])]),
        ...CHOSEN_VERSION_ROWS,
      } as never), { projection: COUNTED_EDGE_PROJECTION }).toArray() as EdgeDoc[];
      for (const s of chunk) {
        this.loadedSubjects.add(functionalSubjectKey(s.from, s.label));
        if (s.alsoUnder !== undefined) this.declaredOfInverse.set(s.alsoUnder, s.label);
      }
      for (const e of found) {
        if (this.replaced.has(String(e._id))) continue;
        const declared = this.declaredForm(e);
        this.subjectEdges.add(declared);
        // A delete planned before this subject was loaded (`noteDeleted` could not yet tell the row was stored under the inverse name): it frees the declared subject.
        if (declared !== e && this.deletedDocs.has(tripletKey(e))) this.holdDeleted(declared);
      }
    }

    // Q-773: the object's edges, the same chunked `$or` mirrored: `(to, label)`, and a row stored under the inverse name by its `from` (`Fluffy
    // ownedBy Bob` is one of Fluffy's `owns`). Served by `{ to: 1 }` and `{ from: 1 }`; asked only for a label that reads inverse-functional.
    for (const o of want.inverseFunctional ?? []) {
      if (o.alsoUnder !== undefined) this.declaredOfInverse.set(o.alsoUnder, o.label);
      if (!this.objectLabels.has(o.label)) { this.objectLabels.add(o.label); this.backfillObjects(o.label); }
    }
    const objectsWanted = (want.inverseFunctional ?? []).filter(o => !this.loadedObjects.has(inverseFunctionalObjectKey(o.to, o.label))
      && !this.mintedIds.has(o.to));
    for (const chunk of inChunks(objectsWanted, CHUNK)) {
      const found = await edges().find(asFilter<EdgeDoc>({
        $or: chunk.flatMap(o => [{ to: o.to, label: o.label }, ...(o.alsoUnder !== undefined ? [{ from: o.to, label: o.alsoUnder }] : [])]),
        ...CHOSEN_VERSION_ROWS,
      } as never), { projection: COUNTED_EDGE_PROJECTION }).toArray() as EdgeDoc[];
      for (const o of chunk) this.loadedObjects.add(inverseFunctionalObjectKey(o.to, o.label));
      for (const e of found) {
        if (this.replaced.has(String(e._id))) continue;
        const declared = this.declaredForm(e);
        this.objectEdges.add(mirroredEdge(declared));
        // A delete planned before this object was loaded (its label not yet held at objects): it frees the object.
        if (this.deletedDocs.has(tripletKey(e))) this.holdDeletedAtObject(declared);
      }
    }

    const namesWanted = (want.nameTypes ?? []).filter(n => !this.nameTypeCounts.has(nameTypeKey(n.name, n.type)));
    const entities = () => col<{ name: string; type: string }>(spaceCollection(this.spaceId, 'entities'));
    for (const chunk of inChunks(namesWanted, CHUNK)) {
      // An unchosen version carries its subject's name and type and is not another entity of them (`CHOSEN_VERSION_ROWS`, Q-624).
      const found = await entities().find(asFilter<{ name: string; type: string }>({
        spaceId: this.spaceId, $or: chunk.map(n => ({ name: n.name, type: n.type })), ...CHOSEN_VERSION_ROWS,
      } as never), { projection: { _id: 0, name: 1, type: 1 } }).toArray();
      for (const n of chunk) this.nameTypeCounts.set(nameTypeKey(n.name, n.type), 0);
      for (const e of found) {
        const k = nameTypeKey(e.name, e.type);
        this.nameTypeCounts.set(k, (this.nameTypeCounts.get(k) ?? 0) + 1);
      }
    }

    // A record this batch minted (or seeded) has no stored link rows, so it is answered without a read, as its triplets are.
    const ownersWanted = [...new Map((want.links ?? []).map(o => [linkOwnerKey(o.fromKind, o.id), o])).values()]
      .filter(o => !this.linkRows.has(linkOwnerKey(o.fromKind, o.id)) && !this.mintedIds.has(o.id));
    const links = () => col<LinkDoc>(spaceCollection(this.spaceId, 'links'));
    type Row = Pick<LinkDoc, 'from' | 'fromKind' | 'to' | 'toKind'>;
    const projection = { _id: 0, from: 1, fromKind: 1, to: 1, toKind: 1 };
    const fill = (rows: readonly Row[]): void => {
      for (const row of rows) {
        const held = this.linkRows.get(linkOwnerKey(row.fromKind, row.from));
        if (!held) continue;
        const ends = held.get(row.toKind);
        if (ends) ends.push(row.to);
        else held.set(row.toKind, [row.to]);
      }
    };
    for (const chunk of inChunks(ownersWanted, CHUNK)) {
      // Bounded by its owners: each holds at most MAX_LINKS_PER_KIND rows per class, the bound every link writer refuses past.
      const limit = chunk.length * LINK_ROWS_PER_OWNER;
      const found = await links().find(asFilter<LinkDoc>({
        spaceId: this.spaceId, $or: chunk.map(o => ({ from: o.id, fromKind: o.fromKind })),
      } as never), { projection }).limit(limit).toArray() as Row[];
      for (const o of chunk) this.linkRows.set(linkOwnerKey(o.fromKind, o.id), new Map());
      if (found.length < limit) { fill(found); continue; }
      // The chunk's limit was reached, so some owner may hold more than its share (rows that arrived by sync are not held to the cap) and
      // may have crowded another's rows out of the one limit. Read each owner under its own: an owner within its bound is read whole, one
      // over it is marked, and is never answered with the part of its links that happened to fit (`storedLinks`).
      for (const o of chunk) {
        const own = await links().find(asFilter<LinkDoc>({ spaceId: this.spaceId, from: o.id, fromKind: o.fromKind } as never), { projection })
          .limit(LINK_ROWS_PER_OWNER + 1).toArray() as Row[];
        if (own.length > LINK_ROWS_PER_OWNER) this.overLinked.add(linkOwnerKey(o.fromKind, o.id));
        else fill(own);
      }
    }

    // Q-774: one joint walk from both ends of every identity edge asked (a record this batch minted has no stored edge, and is not read for).
    if (want.identity?.length) await walkIdentity(this.spaceId, this.identityHeld, want.identity, id => this.mintedIds.has(id));
  }

  /**
   * Q-774: the identity rows of `edge` (asked in `ReadWant.identity`) over what is held: the walked edges, this batch's planned ones, and
   * `sameBody`. An end's type is `typeAfterWrite`'s when it names one (the type a record being written WILL have, which this read set never holds:
   * the subject of an inline edge is read from nowhere, or from the store at its old type), else the record this read set holds for it. `[]` for
   * any other label or with RDF off; throws when never asked.
   */
  identityOf(
    edge: Triplet, meta: SpaceMeta | undefined, sameBody: readonly Triplet[] = [],
    typeAfterWrite: (id: string) => string | null | undefined = () => undefined,
  ): SchemaViolation[] {
    const endType = (id: string): string | null | undefined => {
      const after = typeAfterWrite(id);
      if (after !== undefined) return after;
      const r = this.records.get('entity')?.get(id);
      return r === undefined ? undefined : r !== null && typeof r['type'] === 'string' ? r['type'] : null;
    };
    return identityOfAsked(this.identityHeld, edge, meta, sameBody.map(t => ({ _id: tripletKey(t), from: t.from, to: t.to, label: t.label })), endType);
  }

  /**
   * Hold `records` as records only the import brings: an edge or a link that names one is judged as naming a record that exists, an entity's
   * `type` is its end's type, and nothing stored can be an edge from it. Anything neither stored nor seeded is still absent, and anything
   * never loaded still throws.
   *
   * Refused (throws, holding nothing) when an id is STORED, or planned by this batch: a seed would hide the stored record from every plan that
   * asks about it. The ids not already held are read once to know (through the read set's own reader, so the read is the planners' read).
   * A seeded record's own plan inserts it (`trust.ts`, `mintedRecord`), and from then on it is held as written.
   */
  async seed(kind: SeedKind, records: readonly SeedRecord[]): Promise<void> {
    const held = this.recordsOf(kind);
    const planned = records.filter(r => held.get(r._id) && !this.seeded(kind, r._id));
    if (planned.length > 0) throw new Error(`read set: cannot seed ${kind} '${planned[0]!._id}': it is stored or planned`);
    const unread = [...new Set(records.map(r => r._id))].filter(id => !held.has(id));
    if (unread.length > 0) {
      const stored = await this.read<StoredRecord>(spaceCollection(this.spaceId, RECORD_COLLECTION[kind]), unread);
      if (stored.length > 0) throw new Error(`read set: cannot seed ${kind} '${String(stored[0]!._id)}': it is stored`);
    }
    let ids = this.seededIds.get(kind);
    if (!ids) { ids = new Set(); this.seededIds.set(kind, ids); }
    for (const r of records) {
      held.set(r._id, { _id: r._id, spaceId: this.spaceId, ...(r.type !== undefined ? { type: r.type } : {}) });
      ids.add(r._id);
      this.mintedIds.add(r._id);
    }
  }

  /**
   * Take back a seed: the record the import brought will not be written (the dry plan refused it), so an edge or a link planned afterwards
   * finds it absent, as the commit will. A record that is no longer only seeded (planned) or never was is left as it is, and `false` is
   * answered. The id stays one this import minted: nothing stored can be an edge from it, whether or not it is written.
   */
  unseed(kind: SeedKind, id: string): boolean {
    if (!this.seeded(kind, id)) return false;
    this.seededIds.get(kind)!.delete(id);
    this.recordsOf(kind).set(id, null);
    return true;
  }

  /** Whether `id` is a record only the import brings, not yet planned (`seed`). */
  seeded(kind: SeedKind, id: string): boolean {
    return this.seededIds.get(kind)?.has(id) === true;
  }

  /**
   * The ends of a record's stored link rows, by end kind (an empty map: none). A record this batch minted or seeded has none. Throws when the
   * record was never named in `ReadWant.links`, as `stored` does.
   */
  storedLinks(fromKind: RefKind, id: string): DesiredLinks {
    if (this.mintedIds.has(id) && !this.linkRows.has(linkOwnerKey(fromKind, id))) return {};
    if (this.overLinked.has(linkOwnerKey(fromKind, id))) {
      throw new RequestRefusal(`the ${fromKind} '${id}' holds more links than an import reads (${LINK_ROWS_PER_OWNER}), so what it holds cannot be known whole and nothing can be converged onto it without taking links away`);
    }
    const held = this.linkRows.get(linkOwnerKey(fromKind, id));
    if (!held) throw new Error(`read set: the links of ${fromKind} '${id}' were asked about but never loaded`);
    return Object.fromEntries(held) as DesiredLinks;
  }

  /**
   * The record as stored (or as this batch has planned it), `null` when absent. Throws when never loaded.
   *
   * A FORK row is refused (`forkRow: 'refuse'`, the default): this is the one door every planner reads a stored copy through, so a save by id
   * onto one stops here (Q-624 §8, S7). A reader that only LOOKS (the arrival recorder asking what type an edge's end has) says
   * `'unresolved'` and is answered `null`, as for a record nothing holds: an unchosen version is not what an end names, and a refusal
   * meant for a write must not stop the recording of a page of arrivals (Q-443).
   */
  stored(kind: ReadKind, id: string, forkRow: ForkRows = 'refuse'): StoredRecord | null {
    const held = this.recordsOf(kind);
    if (!held.has(id)) throw new Error(`read set: ${kind} '${id}' was asked about but never loaded`);
    const row = held.get(id)!;
    if (forkRow === 'unresolved' && row && typeof row['forkOf'] === 'string') return null;
    refuseForkEdit(kind, row);
    return row;
  }

  /**
   * Every id among `ids` that names no record — the read set's answer to `assertRefsResolve`. A record this batch
   * has planned counts as there; an id asked about by existence only (`ReadWant.exist`) is answered by that read.
   * Throws when an id was never asked about, as `stored` does.
   */
  missing(kind: ReadKind, ids: readonly string[]): string[] {
    return [...new Set(ids)].filter(id => !this.exists(kind, id));
  }

  private exists(kind: ReadKind, id: string): boolean {
    const held = this.recordsOf(kind);
    if (held.get(id)) return true;
    const known = this.existence.get(kind as RefKind)?.get(id);
    if (known !== undefined) return known;
    if (held.has(id)) return false;
    throw new Error(`read set: ${kind} '${id}' was asked about but never loaded`);
  }

  /**
   * Say that this id belongs to a record nobody has stored — an inline edge's subject before its record is written.
   * Nothing stored can be an edge from it, so its triplets and its functional count are answered without a read.
   * Not a note that anything is written: the id appears in no collection and in no plan.
   */
  mint(id: string): void {
    this.mintedIds.add(id);
  }

  /**
   * The stored edge with this identity, or `null`. Throws when never loaded — except for an end this batch
   * minted: no stored edge can name a record that did not exist until a moment ago, so that answer needs no read.
   */
  triplet(t: Triplet): EdgeDoc | null {
    const k = tripletKey(t);
    if (!this.triplets.has(k)) {
      if (this.mintedIds.has(t.from) || this.mintedIds.has(t.to)) return null;
      throw new Error(`read set: triplet ${t.from} -${t.label}-> ${t.to} was never loaded`);
    }
    return this.triplets.get(k)!;
  }

  /**
   * The stored edge of this identity that this batch DELETES (`noteDeleted`), or `null`: what a later plan of the same triplet converges onto.
   * An edge's identity is its triplet and end kinds, so an edge deleted and planned again in one batch is one record, written once (the group
   * drops the delete). `triplet` still answers `null` for it: nothing else about the deleted edge is held.
   */
  deletedTriplet(t: Triplet): EdgeDoc | null {
    return this.deletedDocs.get(tripletKey(t)) ?? null;
  }

  /** Forget what is held for these records and triplets, so the next `load` reads them as they now stand. */
  forget(records: Partial<Record<ReadKind, readonly string[]>>, triplets: readonly Triplet[] = []): void {
    for (const [kind, ids] of Object.entries(records) as Array<[ReadKind, readonly string[]]>) {
      for (const id of ids) {
        this.recordsOf(kind).delete(id);
        this.existence.get(kind as RefKind)?.delete(id);
      }
    }
    for (const t of triplets) this.triplets.delete(tripletKey(t));
  }

  /**
   * How many OTHER edges carry `edge.label` from `edge.from` — stored or planned in this batch, counted ONCE each by
   * identity, so an earlier item that updates a stored edge is not counted twice. The edge being written is
   * excluded by its identity, as `resolveEdgeEndsForWrite` excludes it: an edge is not its own duplicate. The count is
   * `SubjectEdges`' (`functional-subject.ts`), the one the store's guard agrees with.
   */
  otherEdgesFromSubject(edge: Triplet, sameBody: readonly Triplet[] = []): number {
    // A subject minted by this batch has no stored edges; only this batch's own can count.
    if (!this.loadedSubjects.has(functionalSubjectKey(edge.from, edge.label)) && !this.mintedIds.has(edge.from)) {
      throw new ReadSetMiss(`read set: functional subject ${edge.from} -${edge.label}-> was never loaded`, edge);
    }
    /*
     * `sameBody`: the edges of the one write that already passed, which no read set has noted — a refusal records
     * nothing, so a second edge under the label in the same body would otherwise meet a count that cannot see the
     * first. Counted by the same identity and the same arithmetic as a stored one, so an edge both stored and
     * repeated in the body is one edge, and the edge being asked about is still not its own duplicate.
     */
    return countHeld(this.subjectEdges, this.deletedEdges, edge, sameBody);
  }

  /**
   * Q-773: how many OTHER edges carry `edge.label` into `edge.to`, by the same rule read from the other end: the held edges mirrored, this
   * batch's own counted once by identity, an edge this batch deletes not counted. Throws when the object was never loaded (and not minted).
   */
  otherEdgesToObject(edge: Triplet, sameBody: readonly Triplet[] = []): number {
    if (!this.loadedObjects.has(inverseFunctionalObjectKey(edge.to, edge.label)) && !this.mintedIds.has(edge.to)) {
      throw new ReadSetMiss(`read set: inverse-functional object -${edge.label}-> ${edge.to} was never loaded`, edge);
    }
    return countHeld(this.objectEdges, this.deletedAtObject, mirroredEdge(edge), sameBody.map(mirroredEdge));
  }

  /** The two counts `edgeCardinalityOf` asks, over what this read set holds and `sameBody`. */
  endCounts(sameBody: readonly Triplet[] = []): EndCounts {
    return { atSubject: (e) => this.otherEdgesFromSubject(e as Triplet, sameBody), atObject: (e) => this.otherEdgesToObject(e as Triplet, sameBody) };
  }

  /**
   * Record that this batch will DELETE the stored `kind` record `id` (`planDelete`, `Q-963`, design-r2 R6). Every later question sees it gone:
   * its existence (absent), its triplet (none, so an edge of the same identity is planned as an insert) and, for an edge, its subject's
   * functional count (no longer another edge there, so a swap in one batch is not refused). An entity no longer counts under its name.
   * Throws when the record was never loaded, as `stored` does.
   */
  noteDeleted(kind: PlanKind, id: string): void {
    const held = this.recordsOf(kind);
    if (!held.has(id)) throw new Error(`read set: ${kind} '${id}' was noted deleted but never loaded`);
    const doc = held.get(id);
    held.set(id, null);
    this.existenceOf(kind as RefKind).set(id, false);
    if (!doc) return;
    if (kind === 'edge') {
      const e = doc as unknown as EdgeDoc;
      // The row's own identity as stored (a later plan of the same triplet converges onto it); its subject as the DECLARED edge it is, so a row stored
      // under the inverse name frees the declared subject it was counted at (F3).
      this.triplets.set(tripletKey(e), null);
      this.deletedDocs.set(tripletKey(e), e);
      this.identityHeld.remove(String(e._id));
      const declared = this.declaredForm(e);
      this.subjectEdges.add(declared);
      this.holdDeleted(declared);
      if (this.objectLabels.has(declared.label)) {
        this.objectEdges.add(mirroredEdge(declared));
        this.holdDeletedAtObject(declared);
      }
    }
    if (kind === 'entity') {
      const k = nameTypeKey(String(doc['name']), String(doc['type']));
      if (this.nameTypeCounts.has(k)) this.nameTypeCounts.set(k, Math.max(0, this.nameTypeCounts.get(k)! - 1));
    }
  }

  /**
   * This write REPLACES the stored edge `edgeId` (a patch that relabels it): it is no evidence for any identity judgement of the write, so a
   * `sameAs` relabelled to `differentFrom` is not refused by the `sameAs` it is leaving. Said before the load: the walk then never holds it.
   * Nor is it another edge at its own subject or object (Q-879): a patch that moves the start of a functional edge's period changes its identity,
   * and the row it leaves must not count against the row it becomes.
   */
  noteReplaced(edgeId: string): void {
    this.identityHeld.remove(edgeId);
    this.replaced.add(edgeId);
  }

  /** How many entities named `name` with `type` exist — stored, plus this batch's earlier inserts. */
  entitiesNamed(name: string, type: string): number {
    const k = nameTypeKey(name, type);
    if (!this.nameTypeCounts.has(k)) throw new Error(`read set: entity name '${name}' (${type}) was never loaded`);
    return this.nameTypeCounts.get(k)!;
  }

  /**
   * Record that this batch will write `doc` as a `kind` record. Every later question about it — its existence,
   * its type as an edge end, its triplet, its subject's functional count, its name — sees it as written.
   */
  noteWritten(kind: PlanKind, written: { _id: string }, inserted: boolean): void {
    const doc = written as StoredRecord;
    // An edit of a record whose version takes no successor is refused by the commit (`record_version_at_ceiling`): it is written by nobody, so it is
    // no evidence for any later item of the batch, and they are judged by the record as it stays (Ka).
    if (!inserted && versionTakesNoSuccessor(doc['seq'])) return;
    this.recordsOf(kind).set(doc._id, doc);
    // A seeded record that is now planned is held as written: a second plan of it converges.
    this.seededIds.get(kind as SeedKind)?.delete(doc._id);
    if (inserted) this.mintedIds.add(doc._id);
    if (kind === 'edge') {
      const e = doc as unknown as EdgeDoc;
      // Written again after a delete of the same identity: it is at its subject once more.
      this.deletedEdges.get(functionalSubjectKey(e.from, e.label))?.delete(tripletKey(e));
      this.deletedAtObject.get(inverseFunctionalObjectKey(e.to, e.label))?.delete(tripletKey(mirroredEdge(e) as Triplet));
      this.deletedDocs.delete(tripletKey(e));
      this.triplets.set(tripletKey(e), e);
      // A subject this batch minted was never read (it has no stored edges), so its count starts here; one that was
      // read counts what this batch plans from then on. A subject nobody asked about is held too, and read by nobody.
      // The same at its object (Q-773).
      this.subjectEdges.add(e);
      if (this.objectLabels.has(e.label)) this.objectEdges.add(mirroredEdge(e));
      // Q-774: a planned identity edge joins (or separates) classes for every later identity edge of the batch.
      // K1: and a record this batch minted is a member of the class it joins, of the type it was minted with: noted with the edge, for its ends
      // only (never one entry per minted record: the import keeps this set for a whole file, and its memory charge names the planned identity
      // edges), read from the record this read set already holds.
      this.identityHeld.plan(e, id => this.mintedType(id));
    }
    // Q-774: a STORED record this batch re-types is a class member of the type it will have, for every later identity edge of the batch (a refused
    // item writes nothing, so it notes nothing). A record the batch mints is held by the identity edge that names it (above), never here.
    if (kind === 'entity' && !inserted) this.identityHeld.noteType(doc._id, typeof doc['type'] === 'string' ? doc['type'] : null);
    if (kind === 'entity' && inserted) {
      const k = nameTypeKey(String(doc['name']), String(doc['type']));
      if (this.nameTypeCounts.has(k)) this.nameTypeCounts.set(k, this.nameTypeCounts.get(k)! + 1);
    }
  }

  /** The type of the entity `id` this batch minted (`null` for an untyped one), `undefined` when it minted none. */
  private mintedType(id: string): string | null | undefined {
    if (!this.mintedIds.has(id)) return undefined;
    const r = this.records.get('entity')?.get(id);
    return r === undefined ? undefined : r !== null && typeof r['type'] === 'string' ? r['type'] : null;
  }

  /** The held edge `declared` (an edge in declared form) as one this batch deletes, at its subject. */
  private holdDeleted(declared: EdgeDoc): void {
    const key = functionalSubjectKey(declared.from, declared.label);
    let deleted = this.deletedEdges.get(key);
    if (!deleted) { deleted = new Set(); this.deletedEdges.set(key, deleted); }
    deleted.add(tripletKey(declared));
  }

  /**
   * Hold at their objects the edges under `label` this read set already holds (planned, or read by triplet): the ones a load could not find
   * because they are not stored yet. A stored one the object load reads again is the same identity, held once.
   */
  private backfillObjects(label: string): void {
    for (const e of this.triplets.values()) {
      if (!e) continue;
      const declared = this.declaredForm(e);
      if (declared.label === label) this.objectEdges.add(mirroredEdge(declared));
    }
  }

  /** The same at `declared`'s object: its mirror's identity, under the object's key. */
  private holdDeletedAtObject(declared: EdgeDoc): void {
    const key = inverseFunctionalObjectKey(declared.to, declared.label);
    let deleted = this.deletedAtObject.get(key);
    if (!deleted) { deleted = new Set(); this.deletedAtObject.set(key, deleted); }
    deleted.add(tripletKey(mirroredEdge(declared) as Triplet));
  }

  /**
   * `e` as the declared edge it is: a row stored under an inverse name the loaded subjects named (`alsoUnder`) is turned round (ends and end kinds
   * swapped, the declared label), any other row is itself. ONE turning for the count a load makes and the delete a batch notes, so the two key a
   * legacy row alike whichever is asked first.
   */
  private declaredForm(e: EdgeDoc): EdgeDoc {
    const label = this.declaredOfInverse.get(e.label);
    return label === undefined ? e : turnedRound(e, label);
  }

  private existenceOf(kind: RefKind): Map<string, boolean> {
    let m = this.existence.get(kind);
    if (!m) { m = new Map(); this.existence.set(kind, m); }
    return m;
  }

  private recordsOf(kind: ReadKind): Map<string, StoredRecord | null> {
    let m = this.records.get(kind);
    if (!m) { m = new Map(); this.records.set(kind, m); }
    return m;
  }
}
