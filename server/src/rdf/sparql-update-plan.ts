/**
 * An evaluated SPARQL Update's change set as planned record writes (bundle-272, Q-761; design d, h, r2 R5, R6): the translate and plan steps
 * of the Update's act (`spaces/sparql-update-act.ts`), between the evaluation (`sparql-update-eval.ts`) and the one write group
 * (`commitWriteGroup`). Nothing here writes a record.
 *
 * ## Why it lives in `rdf/`
 *
 * A new record is planned under an id the instance minted, handed to the planners as a trusted argument (`trustedPlan`), and only the write
 * planners and the RDF code may name one (`a-planner-judges-a-whole-import-before-anything-is-stored`): no door can build a trust from what
 * a request carries.
 *
 * ## What it prevents
 *
 * - **A translation that reads less than it changes.** The translator (`subjectChanges`) is handed every record the change set names (its
 *   subjects, its objects, the ends of its triple terms), each with its link rows, and the stored edge each removed or inserted relation
 *   statement (`<from> <label> <to>`) asserts, read by its triplet.
 * - **An ordinary template DELETE taken for a lost race.** A removal the stored record does not hold is a no-op, as SPARQL says (a template
 *   states one for every match, held or not). It is stale only by the record: its stored version differs from the one the evaluation read, or
 *   it was read, named by the change set and is gone (review B1, B10; amends design-r2 R5). The record is judged before the statements are
 *   translated, so what `subjectChanges` still calls stale is, by then, a no-op.
 * - **A plan made against a record other than the one evaluated.** A record the evaluation read at one version and a planner reads at
 *   another is a lost race ({@link PlannedChangeSet} `stale`): the act runs the whole Update again. That is judged twice: on the first read
 *   of the records the change set names, and on each plan's own `expectSeq`, since a record can move between those two reads.
 * - **A statement counted as landed that was not.** The counts say what became of every statement: taken, no-op, or not taken (a reason the
 *   space's mode recorded, or a statement the server owns), and which.
 * - **An identity taken from an address.** A new subject under an address of this space is inserted under a minted UUID, never the
 *   address's id; an edge stated as a bare relation is minted under its triplet.
 * - **A delete planned after what it frees.** Deletes are planned first, so the read set knows them gone (`noteDeleted`) when the inserts
 *   and converges of the same Update are judged.
 */
import { v4 as uuidv4 } from 'uuid';
import { peerText } from '../util/log.js';
import type * as N3 from 'n3';
import type { SpaceMeta } from '@ythril-network/schema';
import { ReadSet, ReadSetMiss, tripletKey as edgeIdOfTriplet } from '../brain/write-plan/read-set.js';
import { trustedPlan, type PlanTrust } from '../brain/write-plan/trust.js';
import { planEntity, entityWant, type EntityInput } from '../brain/write-plan/plan-entity.js';
import { planFact, factWant, type FactInput } from '../brain/write-plan/plan-fact.js';
import { planChrono, chronoWant, type ChronoInput } from '../brain/write-plan/plan-chrono.js';
import { planEdge, edgeWant, type EdgeInput } from '../brain/write-plan/plan-edge.js';
import { planDelete } from '../brain/write-plan/plan-delete.js';
import { dryPlan, type DryItem } from '../brain/write-plan/dry-plan.js';
import type { PlanKind, WritePlan } from '../brain/write-plan/types.js';
import type { ChronoStatus, ChronoType } from '../config/types.js';
import type { RefKind } from '../config/types-knowledge.js';
import { RequestRefusal, ForkRowReadOnly, NotFoundError } from '../util/errors.js';
import { RecordVersionAtCeiling } from '../brain/write-precondition.js';
import { loadStoredRecords, seedImported, type MintedEnd } from './import-plan.js';
import { subjectChanges, type ChangedOp, type RecordDelete } from './subject-changes.js';
import { rdfEraReader, type RecordEra } from './record-era.js';
import { edgeLabelOf, spokenOf } from './edge-label-of.js';
import { groupSubjectOf, recordKey, tripletKey, type MintedRecord, type NotTakenEntry, type ReasonEntry, type StoredRecord } from './quads-to-ops.js';
import { addressNames, recordOfAddress, type AddressNames } from './term-reverse.js';
import { recordIri, resolveTermIri, type RecordKind } from './term-iri.js';
import { iri, type Quad, type Term } from './literals.js';
import { spellingsOf } from '../brain/write-plan/edge-declared-form.js';
import { labelReadingsOfEdgeTypes } from '../spaces/schema-closure-memo.js';
import { fromRdfJs, type RdfJsLike } from './rdf-js-terms.js';
import type { ReadRecord } from './quad-source.js';
import { IMPORT_REASONS, type ImportMode } from './import-reasons.js';
import { sourceAddressRefusal } from './source-address.js';
import { holdersOrRefusal } from './source-address-door-read.js';
import { OWL_SAME_AS, storedSourceAddresses } from './source-address-values.js';
import { datesAsStored, refusalsOfUpdate } from './sparql-update-dates.js';

// ── Terms ────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A change set's statement in the model the translator reads; the graph is dropped (the change set holds the space's graph alone). The one
 * conversion of an RDF/JS statement (`fromRdfJs`), the engine's rows and the quad source's stream use too: a second copy here read n3's
 * `language` and never its `direction`, so `"kursi"@ar--rtl` was stored as `label@ar` and a DELETE DATA of it found nothing.
 */
export function modelQuad(q: N3.Quad): Quad {
  const { graph: _graph, ...statement } = fromRdfJs(q as unknown as RdfJsLike);
  return statement;
}

// ── What the change set names ────────────────────────────────────────────────────────────────────────────────────────────

const spaceRecordOf = (t: Term, names: AddressNames): { kind: RecordKind; id: string } | null => {
  if (t.kind !== 'iri') return null;
  const read = recordOfAddress(t.value, names);
  if (read.answer === 'record' && read.of === 'space') return { kind: read.kind, id: read.id };
  if (read.answer === 'record-part' && read.of === 'space') return { kind: 'chrono', id: read.id };
  return null;
};

function nodesOf(q: Quad): Term[] {
  const nodes: Term[] = [q.subject];
  const visit = (t: Term): void => { if (t.kind === 'triple') { nodes.push(t.subject); visit(t.object); } else nodes.push(t); };
  visit(q.object);
  return nodes;
}

/** A minted id per new subject (by its address), and per bare relation (by its triplet key) on first ask, as the import mints them. */
class MintedOnAsk extends Map<string, MintedRecord> {
  /** `storedTriplets`: the triplet keys of the stored edges the change set names, which converge and are never minted (the import's index rule). */
  constructor(private readonly storedTriplets: ReadonlySet<string>) { super(); }
  override get(key: string): MintedRecord | undefined {
    const known = super.get(key);
    if (known !== undefined || !key.startsWith('[') || this.storedTriplets.has(key)) return known;
    const minted: MintedRecord = { kind: 'edge', id: uuidv4() };
    super.set(key, minted);
    return minted;
  }
  override has(key: string): boolean { return this.get(key) !== undefined; }
}

// ── Planning ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A planned write and the record it is of, by its address: what a refusal names. */
interface Item { item: DryItem; kind: PlanKind; id: string; address: string }

function trustOf(spaceId: string, op: ChangedOp): PlanTrust {
  // `sourceAddresses`: the record's addresses as the change set leaves them (Q-967), a trusted input no request body can send.
  const sources = op.sourceAddresses !== undefined ? { sourceAddresses: op.sourceAddresses } : {};
  return trustedPlan(spaceId, op.op === 'insert' && op.kind !== 'edge' ? { mintedId: op.id, ...sources } : sources);
}

/**
 * The refusals of operations that would give a record a source address another record of the space already holds (Q-967): two holders of one
 * address leave every reader unable to say which record it is. Only the addresses an operation adds are asked (`holdersOf`, one read).
 */
type ChangeSetOps = ReturnType<typeof subjectChanges>['ops'];

/** Every record a change set adds an address to, per address: two additions of one address in one change set make two holders as surely as a stored one. */
function addsOf(ops: ChangeSetOps, stored: ReadonlyMap<string, StoredRecord>): Map<string, Array<{ kind: RecordKind; id: string }>> {
  const adds = new Map<string, Array<{ kind: RecordKind; id: string }>>();
  for (const o of ops) {
    if (o.op === 'delete' || o.sourceAddresses === undefined) continue;
    const had = storedSourceAddresses(stored.get(recordKey(o.kind, o.id))?.doc);
    for (const a of o.sourceAddresses) {
      if (had.includes(a)) continue;
      const list = adds.get(a);
      if (list === undefined) adds.set(a, [{ kind: o.kind, id: o.id }]); else list.push({ kind: o.kind, id: o.id });
    }
  }
  return adds;
}

async function secondHoldersOf(
  spaceId: string, ops: ChangeSetOps, stored: ReadonlyMap<string, StoredRecord>, inserted: readonly Quad[],
): Promise<ReasonEntry[]> {
  const adds = addsOf(ops, stored);
  if (adds.size === 0) return [];
  const heldBy = await holdersOrRefusal(spaceId, adds.keys());
  // A holder whose own operation in this change set takes the address away (the record is deleted, or the list it is left with no longer names the address)
  // holds nothing of the result: `DELETE { <R1> owl:sameAs <Z> } INSERT { <R2> owl:sameAs <Z> }` moves an address, and leaves one holder.
  const drops = (h: { kind: RecordKind; id: string }, address: string): boolean => ops.some(o => o.kind === h.kind && o.id === h.id
    && (o.op === 'delete' || (o.sourceAddresses !== undefined && !o.sourceAddresses.includes(address))));
  const out: ReasonEntry[] = [];
  for (const [address, adders] of adds) {
    const others = (heldBy.get(address) ?? []).filter(h => !adders.some(a => a.kind === h.kind && a.id === h.id) && !drops(h, address));
    if (others.length === 0 && adders.length <= 1) continue;
    // The case it is, in its own sentence: several additions of the address in this change set, else two records that hold it, else one.
    const code = adders.length > 1 ? 'source-address-claimed-twice' : others.length > 1 ? 'source-address-held-twice' : 'source-address-held-by-another';
    const quads = inserted.filter(q => q.predicate.value === OWL_SAME_AS && q.object.kind === 'iri' && q.object.value === address);
    out.push({
      code, message: IMPORT_REASONS[code].message, outcome: 'refused', kept: false, quads,
      records: [...(adders.length > 1 ? adders : []), ...others].map(h => peerText(h.id)),
    });
  }
  return out;
}

/** The planner call of one operation, with the removals the Update states (`deleteFields`, `replaceTags`). */
function itemOf(spaceId: string, op: ChangedOp): DryItem {
  const trust = trustOf(spaceId, op);
  const addressed = op.op === 'converge' ? { id: op.id } : {};
  const removals = {
    ...(op.deleteFields && op.deleteFields.length > 0 ? { deleteFields: op.deleteFields } : {}),
    ...(op.replaceTags !== undefined ? { replaceTags: op.replaceTags } : {}),
  };
  switch (op.kind) {
    case 'entity': {
      const f = op.fields;
      const input: EntityInput = {
        name: text(f.name), type: text(f.type), tags: f.tags, properties: f.properties,
        ...(f.description !== undefined ? { description: f.description } : {}), ...addressed, ...removals,
      };
      return { kind: 'entity', input, ...(op.op === 'insert' ? { seededId: op.id } : {}), want: entityWant(input, trust), plan: view => planEntity(spaceId, input, view, trust) };
    }
    case 'fact': {
      const f = op.fields;
      const input: FactInput = {
        fact: text(f.fact), tags: f.tags, properties: f.properties, linkEntities: op.links.entity ?? [],
        ...(f.type !== undefined ? { type: f.type } : {}), ...(f.description !== undefined ? { description: f.description } : {}), ...addressed, ...removals,
      };
      return { kind: 'fact', input, ...(op.op === 'insert' ? { seededId: op.id } : {}), want: factWant(input, trust), plan: view => planFact(spaceId, input, view, trust) };
    }
    case 'chrono': {
      const f = op.fields;
      const input: ChronoInput = {
        fields: {
          title: text(f.title), type: text(f.type) as ChronoType, startsAt: text(f.startsAt), tags: f.tags, properties: f.properties,
          linkEntities: op.links.entity ?? [], linkFacts: op.links.fact ?? [],
          ...(f.endsAt !== undefined ? { endsAt: f.endsAt } : {}), ...(f.status !== undefined ? { status: f.status as ChronoStatus } : {}),
          ...(f.confidence !== undefined ? { confidence: f.confidence } : {}), ...(f.description !== undefined ? { description: f.description } : {}),
          ...(f.recurrence !== undefined ? { recurrence: f.recurrence as NonNullable<ChronoInput['fields']['recurrence']> } : {}),
          ...addressed,
        },
        ...removals,
      };
      return { kind: 'chrono', input, ...(op.op === 'insert' ? { seededId: op.id } : {}), want: chronoWant(input, trust), plan: view => planChrono(spaceId, input, view, trust) };
    }
    case 'edge': {
      const f = op.fields;
      const input: EdgeInput = {
        from: f.from, to: f.to, label: f.label, tags: f.tags, properties: f.properties, opts: { fromKind: f.fromKind, toKind: f.toKind },
        ...(f.type !== undefined ? { type: f.type } : {}), ...(f.weight !== undefined ? { weight: f.weight } : {}),
        ...(f.description !== undefined ? { description: f.description } : {}), ...removals,
      };
      return { kind: 'edge', input, want: edgeWant(spaceId, input, undefined, trust), plan: view => planEdge(spaceId, input, view, trust) };
    }
  }
}

/** A planner's refusal of one record, named by its kind, id and address: the reason, a code when it has one, the rule it broke. */
export interface PlanRefusal { kind: PlanKind; id: string; subject: string; reason: string; code?: string; violation?: Record<string, unknown> }

/**
 * What became of the change set's statements. `taken`: part of a write (`removed` and `inserted` count only these); `noops`: a removal no
 * record holds, an insert a record already holds (an insert of a type statement the record's type entails, `<cat> a Animal` for a Cat, is one); `notTaken`: left out, a reason the space's mode recorded and dropped, or a statement the
 * server owns. They add up to the change set's size.
 */
export interface PlannedStatements { removed: number; inserted: number; taken: number; noops: number; notTaken: number }

/** What the translation and the plan of an Update answer. */
export type PlannedChangeSet =
  /** The writes, deletes first, in the order the group writes them; what became of the statements; the reasons the mode recorded; what was left out on purpose. */
  | {
    kind: 'planned'; plans: WritePlan[]; statements: PlannedStatements; reasons: ReasonEntry[]; notTaken: NotTakenEntry[];
    /**
     * Present when the change set adds a source address to a record: reads the holders again and answers the refusals it finds now (`secondHoldersOf`). The act
     * asks it under the space's source-address section (`source-address-section.ts`), right before the commit, so two Updates planned at once cannot both add one address.
     */
    recheckHolders?: () => Promise<ReasonEntry[]>;
  }
  /** A statement no write can take, or a record a planner refused: nothing may land. */
  | { kind: 'refused'; reasons: ReasonEntry[]; refusals: PlanRefusal[] }
  /** The Update read an older record than the one now stored (a record read at another version, or read, named and gone). */
  | { kind: 'stale'; record: { kind: string; id: string } | null };

/** The stored records a change set names, with the edges its relation statements assert, and the keys of the records it names by address. */
async function storedNamed(spaceId: string, meta: SpaceMeta, names: AddressNames, quads: readonly Quad[]): Promise<{ stored: Map<string, StoredRecord>; named: ReadonlySet<string> }> {
  const wants: Array<{ kind: RecordKind; id: string }> = [];
  const seen = new Set<string>();
  for (const q of quads) {
    for (const t of nodesOf(q)) {
      const r = spaceRecordOf(t, names);
      if (r === null || r.kind === 'file') continue;
      const key = recordKey(r.kind, r.id);
      if (!seen.has(key)) { seen.add(key); wants.push(r); }
    }
  }
  const stored = await loadStoredRecords(spaceId, wants);
  // The stored edge each relation statement asserts, read by its triplet (an edge has no address in that statement).
  const triplets: Array<{ from: string; to: string; label: string; fromKind: RefKind; toKind: RefKind }> = [];
  for (const q of quads) {
    const label = edgeLabelOf(spokenOf(q), names);
    if (label === null || label === 'shared') continue;
    const from = spaceRecordOf(q.subject, names);
    const to = spaceRecordOf(q.object, names);
    if (!from || !to || from.kind === 'edge' || to.kind === 'edge') continue;
    triplets.push({ from: from.id, to: to.id, label, fromKind: from.kind as RefKind, toKind: to.kind as RefKind });
  }
  if (triplets.length > 0) {
    const view = new ReadSet(spaceId);
    // Each statement's relationship under EVERY spelling (`spellingsOf`): `<Fluffy> ownedBy <Mia>` names the stored `Mia owns Fluffy`, and a symmetric
    // statement the stored reverse, so removing or restating it meets the stored edge (pre-ship R5).
    const readings = labelReadingsOfEdgeTypes(meta.typeSchemas?.edge);
    const spelled = triplets.map(t => spellingsOf(readings, t) as Array<typeof t>);
    await view.load({ triplets: spelled.flat() });
    // Every stored row of the relationship is loaded, not the first found: a relationship stored under both spellings (a legacy row under the inverse
    // name beside its declared twin) is two stored edges, and the change set reaches and names both (Q-1099, F8).
    for (const spellings of spelled) {
      for (const t of spellings) {
        const doc = view.triplet(t);
        if (doc === null) continue;
        stored.set(recordKey('edge', String(doc._id)), { doc: doc as unknown as StoredRecord['doc'] });
      }
    }
  }
  return { stored, named: seen };
}

/** Test seam: a hook run between the first read of the records a change set names and the planners' own read (a test moves a record there). */
export interface PlanChangeSetKnobs { betweenReads?: () => Promise<void> }
let knobs: PlanChangeSetKnobs = {};
export function setPlanChangeSetKnobsForTest(k: PlanChangeSetKnobs | null): void { knobs = k ?? {}; }

/** The version a stored record is at. */
/** The era of each stored record of a change set (Q-1002), by its key: one batched read per kind, through the export's own reader. */
async function erasOfStored(spaceId: string, meta: SpaceMeta, stored: ReadonlyMap<string, StoredRecord>): Promise<Map<string, RecordEra>> {
  const byKind = new Map<RecordKind, Array<[string, StoredRecord['doc']]>>();
  for (const [key, rec] of stored) {
    const [kind] = JSON.parse(key) as [RecordKind, string];
    const rows = byKind.get(kind);
    if (rows) rows.push([key, rec.doc]); else byKind.set(kind, [[key, rec.doc]]);
  }
  const eras = rdfEraReader(spaceId, meta);
  const out = new Map<string, RecordEra>();
  for (const [kind, rows] of byKind) {
    const eraOf = await eras.eraOf(kind, rows.map(([, doc]) => doc));
    for (const [key, doc] of rows) out.set(key, eraOf(doc));
  }
  return out;
}

const seqOf = (rec: StoredRecord | undefined): number | null => (typeof rec?.doc?.['seq'] === 'number' ? rec.doc['seq'] as number : null);

/**
 * The change set of an evaluated Update (`removed`, `inserted`, the records it `read`) as the writes of one group, for `spaceId` whose
 * RESOLVED meta is `meta`.
 */
export async function planChangeSet(
  spaceId: string, meta: SpaceMeta, mode: ImportMode,
  changes: { removed: readonly N3.Quad[]; inserted: readonly N3.Quad[]; reads: readonly ReadRecord[] },
  /** Whether the space's schema has moved since `meta` was read: the only thing that makes a read set's miss a lost race. Default: never. */
  schemaMoved: () => boolean = () => false,
): Promise<PlannedChangeSet> {
  const names = addressNames(meta);
  const sent = { removed: changes.removed.map(modelQuad), inserted: changes.inserted.map(modelQuad) };
  const { stored, named } = await storedNamed(spaceId, meta, names, [...sent.removed, ...sent.inserted]);
  const { removed, inserted } = datesAsStored(sent, names, stored);

  // A record the evaluation read at one version and the store now holds at another, or read, named by the change set and gone: what it
  // concluded is stale. Judged here, so a removal the record does not hold is, below, only ever a no-op.
  const readAt = new Map<string, number | null>();
  for (const r of changes.reads) {
    if (r.kind === 'file' || r.kind === 'link') continue;
    const key = recordKey(r.kind as RecordKind, r.id);
    readAt.set(key, r.seq);
    const now = stored.get(key);
    if (now === undefined ? named.has(key) : seqOf(now) !== r.seq) return { kind: 'stale', record: { kind: r.kind, id: r.id } };
  }

  const storedTriplets = new Set<string>();
  for (const [key, rec] of stored) {
    const [kind] = JSON.parse(key) as [string, string];
    const doc = rec.doc as Record<string, unknown>;
    if (kind !== 'edge' || typeof doc['from'] !== 'string' || typeof doc['to'] !== 'string' || typeof doc['label'] !== 'string') continue;
    const fromKind = (typeof doc['fromKind'] === 'string' ? doc['fromKind'] : 'entity') as RecordKind;
    const toKind = (typeof doc['toKind'] === 'string' ? doc['toKind'] : 'entity') as RecordKind;
    storedTriplets.add(tripletKey(iri(recordIri(meta, fromKind, doc['from'])), iri(resolveTermIri(meta, 'edge', doc['label'])), iri(recordIri(meta, toKind, doc['to']))));
  }
  const minted = new MintedOnAsk(storedTriplets);
  for (const q of inserted) {
    if (q.subject.kind !== 'iri') continue;
    const key = groupSubjectOf(q.subject, names);
    const r = spaceRecordOf({ kind: 'iri', value: key }, names);
    if (r === null || r.kind === 'file' || stored.has(recordKey(r.kind, r.id)) || minted.has(key)) continue;
    minted.set(key, { kind: r.kind, id: uuidv4() });
  }

  // The records are the ones the evaluation read (above), so a removal `subjectChanges` calls stale, one its record does not hold, is a no-op.
  const out = subjectChanges({ names, meta, mode, stored, eras: await erasOfStored(spaceId, meta, stored), minted, sourceAddressRefusal }, removed, inserted);
  const refusing = refusalsOfUpdate(out.reasons);
  if (refusing.length > 0) return { kind: 'refused', reasons: refusing, refusals: [] };
  // A source address the change gives a record that another record already holds would make two holders (Q-967): refused, naming them. The
  // import never meets this (its index pass resolves a held address to its holder); an Update's explicit `owl:sameAs` does.
  const secondHolders = await secondHoldersOf(spaceId, out.ops, stored, inserted);
  if (secondHolders.length > 0) return { kind: 'refused', reasons: secondHolders, refusals: [] };

  const deletes = out.ops.filter((o): o is RecordDelete => o.op === 'delete');
  const writes = out.ops.filter((o): o is ChangedOp => o.op !== 'delete');
  await knobs.betweenReads?.();
  const view = new ReadSet(spaceId);
  const refusals: PlanRefusal[] = [];
  const plans: WritePlan[] = [];
  const addressOf = (o: { correlation: string }): string => o.correlation;
  if (deletes.length > 0) {
    const records: Partial<Record<PlanKind, string[]>> = {};
    for (const d of deletes) (records[d.kind] ??= []).push(d.id);
    await view.load({ records });
    for (const d of deletes) {
      try {
        plans.push(planDelete(view, d.kind, d.id));
      } catch (err) {
        if (!(err instanceof NotFoundError || err instanceof ForkRowReadOnly || err instanceof RecordVersionAtCeiling || err instanceof RequestRefusal)) throw err;
        refusals.push({ kind: d.kind, id: d.id, subject: addressOf(d), reason: err.message });
      }
    }
  }
  const items: Item[] = writes.map(op => ({ item: itemOf(spaceId, op), kind: op.kind, id: op.id, address: addressOf(op) }));
  const seeds = new Map<string, MintedEnd>();
  for (const op of writes) {
    if (op.op === 'insert' && op.kind !== 'edge') seeds.set(op.id, { kind: op.kind, ...(op.kind === 'entity' ? { type: typeof op.fields.type === 'string' ? op.fields.type : null } : {}) });
  }
  await seedImported(view, writes, seeds);
  let dry: Awaited<ReturnType<typeof dryPlan>>;
  try {
    dry = await dryPlan(items.map(i => i.item), view);
  } catch (err) {
    // A schema save landed between the plan's read and its judgement (an identity edge or a count the want never named): a stale read, the lost
    // race every door answers as a conflict (`ReadSetMiss`), never a 500. The Update runs again, and its want is the new schema's. A miss while the
    // schema stands where the plan read it is no lost race but the planner's own defect (K3): thrown, so it is the 500 with its log line, and never
    // three runs of the same defect ended as "another write changed it".
    if (err instanceof ReadSetMiss && schemaMoved()) return { kind: 'stale', record: { kind: 'edge', id: edgeIdOfTriplet(err.edge) } };
    throw err;
  }
  for (const r of dry.refusals) {
    const i = items[r.index]!;
    refusals.push({ kind: i.kind, id: i.id, subject: i.address, reason: r.reason, ...(r.code ? { code: r.code } : {}), ...(r.violation ? { violation: r.violation } : {}) });
  }
  for (const p of dry.plans) if (p !== null) plans.push(p);
  // A record the planners read at another version than the evaluation did moved since (between the two reads): what the Update concluded
  // from it is stale, whatever else the plan says.
  for (const p of plans) {
    const read = readAt.get(recordKey(p.kind as RecordKind, p.id));
    if (p.op !== 'insert' && read !== undefined && (p.expectSeq ?? null) !== read) return { kind: 'stale', record: { kind: p.kind, id: p.id } };
  }
  if (refusals.length > 0) return { kind: 'refused', reasons: [], refusals };
  const addsAddress = addsOf(out.ops, stored).size > 0;
  return {
    kind: 'planned', plans, ...countedStatements(removed, inserted, out),
    ...(addsAddress ? { recheckHolders: () => secondHoldersOf(spaceId, out.ops, stored, inserted) } : {}),
  };
}

/** What became of each statement of the change set: see {@link PlannedStatements}; and the reasons and left-out statements to name. */
function countedStatements(removed: readonly Quad[], inserted: readonly Quad[], out: ReturnType<typeof subjectChanges>): { statements: PlannedStatements; reasons: ReasonEntry[]; notTaken: NotTakenEntry[] } {
  const recorded = out.reasons.filter(r => r.outcome !== 'refused');
  const noops = new Set<Quad>([...out.noops, ...out.stale]);
  const left = new Set<Quad>([...out.notTaken.map(n => n.quad), ...recorded.filter(r => !r.kept).flatMap(r => r.quads)]);
  const taken = (quads: readonly Quad[]): number => quads.filter(q => !noops.has(q) && !left.has(q)).length;
  const [removedTaken, insertedTaken] = [taken(removed), taken(inserted)];
  return {
    statements: { removed: removedTaken, inserted: insertedTaken, taken: removedTaken + insertedTaken, noops: noops.size, notTaken: left.size },
    reasons: recorded, notTaken: out.notTaken,
  };
}
