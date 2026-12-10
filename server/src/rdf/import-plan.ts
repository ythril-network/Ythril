/**
 * The RDF import's record operations as planner calls: the dry plan that judges a window of them, and the commit that lands it (bundle-270,
 * slice S6; plan section 3 (b), amendments A1, A2, A4).
 *
 * ## What it prevents
 *
 * - **A second judge.** The dry plan and the commit call the same planners with the same input, the same trusted arguments and a read set
 *   seeded the same way: an item is built once here (`opItem`), so what the commit lands is what the dry plan passed. Nothing else in the
 *   import names a planner or `trustedPlan` (the lint of `trust.ts` allows only `brain/write-plan/` and `rdf/`).
 * - **A supplied id made an identity.** A new record is planned under the id the import minted for it (`trustedPlan`'s `mintedId`, a UUID v4
 *   the instance generated); a stored record is addressed by its stored id, which only addresses. A minted id that is stored by the time the
 *   commit plans it (a resumed commit whose first attempt landed it) converges onto it: no record is written twice.
 * - **An end that exists only in the file refused.** Before a window is planned, every record the window names that the import brings and the
 *   store does not hold yet is seeded into the read set (`ReadSet.seed`, with an entity's type for the endpoint rules), so an edge or a link to
 *   it is judged as one to a record that exists (A2). A record already stored is never seeded (the seed refuses that).
 * - **A window that cannot land because the store moved under the hold.** A stored record the dry plan judged can go before its window commits
 *   (the database's own expiry removes a record at any time): a converge onto it is refused ({@link StoredRecordGone}), and an edge or a link to
 *   it is refused by its planner. Once earlier windows landed the import cannot be refused whole, and a retry would meet the same refusal for
 *   ever, so the window lands every other operation and answers the ones it left out ({@link LeftOut}); the act names each in the report
 *   (`ReportBuilder.leftOutAtCommit`) and takes its minted id back from the later windows' seeds.
 * - **A partial commit reported as a success.** A commit outcome that is not `ok` throws: the act stays owed and runs again, and a second run
 *   converges (A1: the commit never refuses, so a failure is the store's, and a retry meets it again or lands).
 *
 * Edges are planned in one read set across the whole import's dry plan, so an edge under a functional label in one window sees the edges the
 * other windows planned; records of the other kinds are planned in a fresh read set per window, which bounds what the dry plan holds.
 */
import { LINK_INPUT_FIELDS, type RefKind } from '../config/types-knowledge.js';
import { missingRefsRefusal } from '../brain/entity-refs.js';
import { plannedMissingField } from '../brain/record-checks.js';
import type { ChronoStatus, ChronoType } from '../config/types.js';
import { ReadSet, mergeWants, type SeedKind } from '../brain/write-plan/read-set.js';
import type { ImportReasonCode } from './import-reasons.js';
import { changesNothing, foldRestatedEdges, type ConvergeBefore } from './import-unchanged.js';
import { MAX_SOURCE_ADDRESSES, storedSourceAddresses, unionOfAddresses } from './source-address-values.js';
import { STATED_FIELDS } from '../brain/write-plan/converge-changes.js';
import { trustedPlan, type PlanTrust } from '../brain/write-plan/trust.js';
import { planEntity, entityWant, type EntityInput } from '../brain/write-plan/plan-entity.js';
import { planFact, factWant, type FactInput } from '../brain/write-plan/plan-fact.js';
import { planChrono, chronoWant, type ChronoInput } from '../brain/write-plan/plan-chrono.js';
import { planEdge, edgeWant, edgeNamedBy, type EdgeInput } from '../brain/write-plan/plan-edge.js';
import { declaredEdge, tripletsToRead } from '../brain/write-plan/edge-declared-form.js';
import { labelReadingsFor } from '../spaces/schema-closure-memo.js';
import { readMetaForWrite, type MetaForWrite } from '../spaces/schema-stamp.js';
import { dryPlan, type DryItem, type DryPlanResult, type DryRefusal } from '../brain/write-plan/dry-plan.js';
import { RequestRefusal } from '../util/errors.js';
import { commitPlans } from '../brain/write-plan/commit.js';
import type { CommitOutcome, WritePlan } from '../brain/write-plan/types.js';
import { recordKey, type RecordOp, type StoredRecord } from './quads-to-ops.js';
import type { RecordKind } from './term-iri.js';

/** A record the import brings that the store may not hold yet: its kind, and an entity's type. */
export interface MintedEnd { kind: SeedKind; type?: string | null }

/** What the import minted, by id: the records it inserts. */
export type MintedEnds = ReadonlyMap<string, MintedEnd>;

const SEED_KINDS: readonly SeedKind[] = ['entity', 'fact', 'chrono'];
const isSeedKind = (k: string): k is SeedKind => (SEED_KINDS as readonly string[]).includes(k);

/**
 * The trusted arguments of an operation: always issued, so every item the import plans meets what a planner asks of a trusted caller only (the
 * chrono type list among it, review F2), a converge and an edge included; a minted id besides for an insert of a kind whose identity is minted.
 */
function trustOf(spaceId: string, op: RecordOp, planMeta: object): PlanTrust {
  // `planMeta`: the one schema the dry plan and every commit window of an import judge and stamp by (`planMetaFor`, read once under the hold).
  // `sourceAddresses`: the record's addresses as the operation leaves them (Q-967), a trusted input no request can send.
  const sources = op.sourceAddresses !== undefined ? { sourceAddresses: op.sourceAddresses } : {};
  return trustedPlan(spaceId, op.op === 'insert' && op.kind !== 'edge' ? { mintedId: op.id, planMeta, ...sources } : { planMeta, ...sources });
}

/** The id the read set is seeded with for an operation's record, when the import brings it: an insert of a kind that can be an end. */
export const seededIdOf = (op: RecordOp): string | undefined => (op.op === 'insert' && op.kind !== 'edge' ? op.id : undefined);

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * The stored record a converge addresses is not stored any more (its expiry removed it, say): the planners would plan the converge as an insert
 * under a fresh id, bringing the record back as one nothing names. It is a refusal of that one operation instead.
 */
export class StoredRecordGone extends RequestRefusal {
  override name = 'StoredRecordGone';
  constructor(readonly kind: RecordKind, readonly id: string) {
    super(`the ${kind} '${id}' the import converges onto is no longer stored`);
  }
}

/** Plan a converge only onto a record that is stored (read into `view`), {@link StoredRecordGone} otherwise; an insert and an edge plan as they are. */
async function plannedOnto<T>(op: RecordOp, view: ReadSet, plan: () => Promise<T>): Promise<T> {
  if (op.op === 'converge' && op.kind !== 'edge' && view.stored(op.kind, op.id, 'unresolved') === null) throw new StoredRecordGone(op.kind, op.id);
  return plan();
}

/** The planner call of one operation, as a dry-plan item: the same closure the commit calls. */
export function opItem(spaceId: string, op: RecordOp, planMeta: object): DryItem {
  const trust = trustOf(spaceId, op, planMeta);
  const addressed = op.op === 'converge' ? { id: op.id } : {};
  switch (op.kind) {
    case 'entity': {
      const f = op.fields;
      const input: EntityInput = {
        name: text(f.name), type: text(f.type), tags: f.tags, properties: f.properties,
        ...(f.description !== undefined ? { description: f.description } : {}), ...addressed,
      };
      return { kind: 'entity', input, seededId: seededIdOf(op), want: entityWant(input, trust), plan: view => plannedOnto(op, view, () => planEntity(spaceId, input, view, trust)) };
    }
    case 'fact': {
      const f = op.fields;
      const input: FactInput = {
        fact: text(f.fact), tags: f.tags, properties: f.properties, linkEntities: op.links.entity ?? [],
        ...(f.type !== undefined ? { type: f.type } : {}), ...(f.description !== undefined ? { description: f.description } : {}), ...addressed,
      };
      return { kind: 'fact', input, seededId: seededIdOf(op), want: factWant(input, trust), plan: view => plannedOnto(op, view, () => planFact(spaceId, input, view, trust)) };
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
      };
      return { kind: 'chrono', input, seededId: seededIdOf(op), want: chronoWant(input, trust), plan: view => plannedOnto(op, view, () => planChrono(spaceId, input, view, trust)) };
    }
    case 'edge': {
      const f = op.fields;
      const input: EdgeInput = {
        from: f.from, to: f.to, label: f.label, tags: f.tags, properties: f.properties, opts: { fromKind: f.fromKind, toKind: f.toKind },
        ...(f.type !== undefined ? { type: f.type } : {}), ...(f.weight !== undefined ? { weight: f.weight } : {}),
        ...(f.description !== undefined ? { description: f.description } : {}),
        // A statement at a stored edge's address names that edge: one relationship stored as two rows is told apart by it (M12-1).
        ...namedEdge(op),
      };
      return { kind: 'edge', input, want: edgeWant(spaceId, input, undefined, trust), plan: view => planEdge(spaceId, input, view, trust) };
    }
  }
}

/** The stored edge a converge is a statement of (`EdgeInput.edgeId`), or nothing: an insert names no stored row. One spelling for the planned write and the judged one, so both read the same row. */
function namedEdge(op: RecordOp): { edgeId?: string } {
  return op.op === 'converge' ? { edgeId: op.id } : {};
}

/** The records an operation names as an end or a link, by kind. */
function endsOf(op: RecordOp): Array<{ kind: RefKind; id: string }> {
  if (op.kind === 'fact') return (op.links.entity ?? []).map(id => ({ kind: 'entity' as RefKind, id }));
  if (op.kind === 'chrono') {
    return [...(op.links.entity ?? []).map(id => ({ kind: 'entity' as RefKind, id })), ...(op.links.fact ?? []).map(id => ({ kind: 'fact' as RefKind, id }))];
  }
  if (op.kind === 'edge') return [{ kind: op.fields.fromKind, id: op.fields.from }, { kind: op.fields.toKind, id: op.fields.to }];
  return [];
}

/**
 * Seed `view` with every record `ops` name that the import brings and the store does not hold now (read once to know), with an entity's type.
 * A record the view already holds (seeded, planned or loaded) is left as it is.
 */
export async function seedImported(view: ReadSet, ops: readonly RecordOp[], minted: MintedEnds): Promise<void> {
  const wanted = new Map<SeedKind, Set<string>>();
  for (const op of ops) {
    for (const end of endsOf(op)) {
      const m = minted.get(end.id);
      if (!m || m.kind !== end.kind || !isSeedKind(end.kind) || view.seeded(end.kind, end.id)) continue;
      let ids = wanted.get(end.kind);
      if (!ids) { ids = new Set(); wanted.set(end.kind, ids); }
      ids.add(end.id);
    }
  }
  if (wanted.size === 0) return;
  await view.load({ records: Object.fromEntries([...wanted].map(([k, ids]) => [k, [...ids]])) });
  for (const [kind, ids] of wanted) {
    const absent = [...ids].filter(id => view.stored(kind, id, 'unresolved') === null && !view.seeded(kind, id));
    if (absent.length > 0) await view.seed(kind, absent.map(id => ({ _id: id, ...(kind === 'entity' ? { type: minted.get(id)?.type ?? null } : {}) })));
  }
}

/**
 * A stored record the translation must read cannot be read whole: it holds more link rows than an import reads (`ReadSet.storedLinks`), so
 * what a converge would take away cannot be known and nothing can be converged onto it. It is the file's to answer, not a fault: the import
 * is REFUSED for it (the report names the record's kind and id), and a retry would meet it again.
 */
export class StoredRecordUnreadable extends Error {
  override readonly name = 'StoredRecordUnreadable';
  constructor(readonly kind: RecordKind, readonly id: string) {
    super(`the ${kind} '${id}' holds more links than an import reads`);
  }
}

/** The report's code for {@link StoredRecordUnreadable}. */
export const STORED_RECORD_LINKS_OVER_BOUND = 'stored_record_links_over_bound';

/**
 * The stored records the translation of a window reads, by `recordKey`: each with its link rows when its kind holds links. Read through the
 * planners' own read set (one merged read), so the import reads the store the way its planners will; a fork row reads as absent. Throws
 * {@link StoredRecordUnreadable} for a record whose links are over the bound.
 */
export async function loadStoredRecords(spaceId: string, wants: ReadonlyArray<{ kind: RecordKind; id: string }>): Promise<Map<string, StoredRecord>> {
  const found = new Map<string, StoredRecord>();
  if (wants.length === 0) return found;
  const view = importReadSet(spaceId);
  const records: Partial<Record<RecordKind, string[]>> = {};
  for (const w of wants) (records[w.kind] ??= []).push(w.id);
  const links = wants.filter(w => w.kind === 'fact' || w.kind === 'chrono').map(w => ({ fromKind: w.kind as RefKind, id: w.id }));
  await view.load({ records, ...(links.length > 0 ? { links } : {}) });
  for (const w of wants) {
    const doc = view.stored(w.kind, w.id, 'unresolved');
    if (doc === null) continue;
    let links: StoredRecord['links'];
    if (w.kind === 'fact' || w.kind === 'chrono') {
      try { links = view.storedLinks(w.kind, w.id); } catch (err) {
        if (err instanceof RequestRefusal) throw new StoredRecordUnreadable(w.kind, w.id);
        throw err;
      }
    }
    found.set(recordKey(w.kind, w.id), { doc, ...(links !== undefined ? { links } : {}) });
  }
  return found;
}

/** What a dry plan of a window answers: per operation its plan (`null` when refused), and every refusal by operation index. */
export interface DryWindow {
  plans: ReadonlyArray<WritePlan | null>;
  refusals: readonly ImportRefusal[];
  /** The seeds the dry plan took back for a record it refused (`DryPlanResult.unseeded`). */
  unseeded: DryPlanResult['unseeded'];
  /** Per operation: its plan is a converge that changes nothing the stored record does not already say, so the commit writes nothing for it. */
  unchanged: readonly boolean[];
  /** The stored edges whose statement's further source addresses are not kept: the report records each (a strict space refuses the import for it). */
  addressesNotKept: readonly AddressesNotKept[];
}

/**
 * The stored form of every record a window's operations converge onto, read BEFORE any of them is planned: once a plan is made the read set holds the
 * record as planned. A record that is no converge (an insert of a new record) answers `null`; an edge is looked up by its triplet, since an edge
 * written as new can be an edge that is stored. The link rows of a fact or chrono entry are read with it.
 */
async function convergesBefore(view: ReadSet, ops: readonly RecordOp[], items: readonly DryItem[], planMeta: object): Promise<Array<ConvergeBefore | null>> {
  // The readings the items' wants were made under: an edge is looked up under every spelling of its relationship (`tripletsToRead`), which is
  // what its want loaded, so an inverse-name statement of a stored edge is that edge and not a new one.
  const readings = labelReadingsFor(readMetaForWrite(view.spaceId, planMeta as MetaForWrite));
  const links = ops.flatMap(op => (op.op === 'converge' && (op.kind === 'fact' || op.kind === 'chrono') ? [{ fromKind: op.kind as RefKind, id: op.id }] : []));
  await view.load(mergeWants([...items.map(i => i.want), ...(links.length > 0 ? [{ links }] : [])]));
  return ops.map((op): ConvergeBefore | null => {
    if (op.kind === 'edge') {
      const f = op.fields;
      const sent = { from: f.from, to: f.to, label: f.label, opts: { fromKind: f.fromKind, toKind: f.toKind } };
      // A statement at a stored edge's address is that edge, before any lookup by triplet (M12-1): the planner judges its plan against it.
      const named = edgeNamedBy(view, { ...sent, ...namedEdge(op) });
      if (named !== null) return { doc: named as unknown as Readonly<Record<string, unknown>> };
      const { input } = declaredEdge(readings, sent);
      for (const t of tripletsToRead(readings, input)) {
        const doc = view.triplet(t);
        if (doc !== null) return { doc: doc as unknown as Readonly<Record<string, unknown>> };
      }
      return null;
    }
    if (op.op !== 'converge') return null;
    const doc = view.stored(op.kind, op.id, 'unresolved');
    if (doc === null) return null;
    if (op.kind !== 'fact' && op.kind !== 'chrono') return { doc };
    try { return { doc, links: view.storedLinks(op.kind, op.id) }; } catch (err) {
      // Links over the bound cannot be known whole: such a record is never called unchanged (the translation refuses it first).
      if (err instanceof RequestRefusal) return { doc };
      throw err;
    }
  });
}

/** A stored edge's further source address, which is not kept: its operation (by index in the window) and the sentence the report records it by. */
export interface AddressesNotKept { readonly index: number; readonly message: string }

/**
 * The ids of the edges this import has inserted with a statement that names source addresses, by read set (the dry plan's shared one holds them across its
 * edge windows): what tells an edge the file itself inserted from one the store already held. A commit window reads the store afresh and holds none;
 * the dry plan has judged what the commit would meet, so a commit window that reads the addresses of an edge as the store's reads them as the dry plan did.
 */
const insertedEdgeIds = new WeakMap<ReadSet, Set<string>>();

/**
 * The source addresses a statement of an edge leaves it with when the edge holds `held` already and the two together pass what one record keeps: the
 * held ones whole, and of the statement's other ones the reifier's own address first, as a node takes its own first, as many as are left room for.
 */
function addressesKept(held: readonly string[], op: RecordOp): { kept: string[]; further: number } {
  const stated = (op.sourceAddresses ?? []).filter(a => !held.includes(a));
  const ordered = [...stated.filter(a => a === op.correlation), ...stated.filter(a => a !== op.correlation)];
  const room = Math.max(0, MAX_SOURCE_ADDRESSES - held.length);
  return { kept: unionOfAddresses(held, ordered.slice(0, room)), further: Math.max(0, ordered.length - room) };
}

/**
 * Plan a window's operations against `view` as the dry plan and the commit both do (the planners' own `dryPlan`, one item per operation), and judge
 * each converge by what the stored record was before: the plans, the refusals, which plans change nothing ({@link changesNothing}, or an edge the
 * window already inserts, whose statement is folded into that insert, {@link foldRestatedEdges}), and the further source
 * addresses of a stored edge that are not kept. A stored edge stated more than once in this window is written once, with what all its statements state
 * ({@link foldRestatedEdges}). An edge's statements, in this window or an earlier one, are planned with the union of the addresses the edge holds, its
 * earlier statements of this window name and its statement names (the edge keeps all of them); the union of an edge THIS IMPORT states past what one record keeps is refused in
 * every mode (the file's statements say too many, and it can say fewer), and one of an edge the store held is kept as it is, the statement's further
 * address not kept and the reason recorded (the file cannot change what the store holds).
 */
async function planWindow(
  spaceId: string, ops: readonly RecordOp[], view: ReadSet, planMeta: object,
): Promise<DryPlanResult & { unchanged: boolean[]; items: DryItem[]; addressesNotKept: AddressesNotKept[] }> {
  const first = ops.map(op => opItem(spaceId, op, planMeta));
  const before = await convergesBefore(view, ops, first, planMeta);
  const insertedBefore = insertedEdgeIds.get(view) ?? insertedEdgeIds.set(view, new Set()).get(view)!;
  const overBoundAt = new Map<number, number>();
  const addressesNotKept: AddressesNotKept[] = [];
  // The addresses each stored edge is planned with so far in this window, by id: the stored ones, and every earlier statement's of the window. A later
  // statement of the same edge is planned against this running union, not against the stored record, which says nothing of the earlier statements (F2).
  const plannedWith = new Map<string, string[]>();
  const items = first.map((item, i) => {
    const op = ops[i]!;
    const held = before[i];
    if (op.kind !== 'edge' || op.sourceAddresses === undefined || held === null || held === undefined) return item;
    const id = String(held.doc['_id']);
    const heldAddresses = plannedWith.get(id) ?? storedSourceAddresses(held.doc);
    const union = unionOfAddresses(heldAddresses, op.sourceAddresses);
    if (union.length <= MAX_SOURCE_ADDRESSES) {
      plannedWith.set(id, union);
      return union.length === op.sourceAddresses.length ? item : opItem(spaceId, { ...op, sourceAddresses: union }, planMeta);
    }
    if (insertedBefore.has(id)) { overBoundAt.set(i, union.length); return item; }
    const { kept, further } = addressesKept(heldAddresses, op);
    plannedWith.set(id, kept);
    addressesNotKept.push({ index: i, message: addressesNotKeptText(storedSourceAddresses(held.doc).length, further) });
    return opItem(spaceId, { ...op, sourceAddresses: kept }, planMeta);
  });
  const planned = await dryPlan(items, view);
  const plans = [...planned.plans];
  const overBound: DryRefusal[] = [];
  for (const [index, count] of overBoundAt) {
    plans[index] = null;
    overBound.push(overBoundRefusal(index, count));
  }
  plans.forEach((plan, i) => { if (plan !== null && plan.op === 'insert' && ops[i]!.kind === 'edge' && ops[i]!.sourceAddresses !== undefined) insertedBefore.add(plan.id); });
  const unchanged = plans.map((plan, i) => plan !== null && changesNothing(before[i] ?? null, plan));
  // An edge stated more than once in one window plans as an insert (a new edge) or a converge (a stored one) and then a converge onto what the plan before
  // it left (the order of the window's operations is the order of the plans: a plan is made after the plans before it). A later statement is no write of
  // its own: each goes, in turn, into the first plan that writes the edge, and the edge is written once with what all the statements say (H1, F2, H11-1, M11-2).
  // The statements' source addresses together may pass what one record keeps: the statement that passes it is refused by name, nothing is trimmed (L4-1).
  for (const { index, count } of foldRestatedEdges(plans, unchanged, i => statedEdgeFields(ops[i]!), before)) overBound.push(overBoundRefusal(index, count));
  return { ...planned, plans, items, unchanged, addressesNotKept, refusals: [...planned.refusals, ...overBound].sort((a, b) => a.index - b.index) };
}

/** The code of every answer about source addresses past the bound: the translator's (one statement names too many), and this module's two (an edge this import states more than once, a stored edge's further address). */
const SOURCE_ADDRESSES_OVER_BOUND = 'source-addresses-over-bound' satisfies ImportReasonCode;

/** The refusal of operation `index`, an edge whose statements in this import together name `count` source addresses, more than one record keeps: every mode, nothing trimmed. */
const overBoundRefusal = (index: number, count: number): DryRefusal => ({
  index, kind: 'edge', code: SOURCE_ADDRESSES_OVER_BOUND,
  reason: `The edge is stated more than once in this file and its statements together name ${count} source addresses (owl:sameAs and the reifiers' own addresses), more than the ${MAX_SOURCE_ADDRESSES} one record keeps; the import is refused in every mode and nothing is trimmed: state fewer of them.`,
});

/** What the report records of a stored edge, which the store keeps with `held` source addresses (the stored count, not the running union of the window's statements), when the file's statement of it names `further` more than there is room for. */
const addressesNotKeptText = (held: number, further: number): string =>
  `The edge already keeps ${held} source addresses and the file's statement of it names ${further} more than one record keeps (at most ${MAX_SOURCE_ADDRESSES}): they are not kept, and the stored ones stay as they are. A strict space refuses the import for it; a warn or off space records it and goes on.`;

/** The edge fields an operation states, of the planner's own list (`STATED_FIELDS.edge`): a field when given, tags and properties when not empty. */
function statedEdgeFields(op: RecordOp): string[] {
  if (op.kind !== 'edge') return [];
  const given: Readonly<Record<string, unknown>> = { ...op.fields };
  return STATED_FIELDS.edge.filter(field => (field === 'tags' || field === 'properties'
    ? Object.keys(given[field] as object).length > 0 : given[field] !== undefined));
}

/**
 * A dry plan's refusal as the import's report names it by its cause (Q-759): beside the planner's own answer, the id the refused record was
 * seeded under, the required field whose absence refused it, and the ends of an edge or a link whose absence refused it under strict linkage.
 * Read from the operation and the read set the plan ran in, never back out of the refusal's sentence.
 */
export interface ImportRefusal extends DryRefusal {
  /** The id the refused record was seeded under: a record of this import an edge or a link of it can end at. */
  readonly seededId?: string;
  /** The required field the record lacks, when that is what refused it. */
  readonly missingField?: string;
  /** Set with `missingField` when the record was to take its address's local name and the address gives none ({@link RecordOp.addressGivesNoName}). */
  readonly addressGivesNoName?: true;
  /** The ids of the ends the space does not hold, when strict linkage refused the edge or link for them. */
  readonly missingEnds?: readonly string[];
}

/** Whether a schema refusal's body is strict linkage's: a row `reference_not_found` (`danglingReferenceCheck`), the rule a missing edge end breaks. */
function isDanglingBody(violation: Record<string, unknown>): boolean {
  const rows = Array.isArray(violation['introduced']) ? violation['introduced'] : [];
  return rows.some(row => row !== null && typeof row === 'object' && (row as Record<string, unknown>)['code'] === 'reference_not_found');
}

/**
 * The ends of `op` that `view` does not hold, when strict linkage is what refused it: an edge's refusal body is a missing reference, or a
 * link's refusal is the sentence the link check gives for exactly those ends (`missingRefsRefusal`). Empty otherwise.
 */
function danglingEnds(spaceId: string, op: RecordOp, refusal: DryRefusal, view: ReadSet): string[] {
  const missing = endsOf(op).filter(e => view.missing(e.kind, [e.id]).length > 0);
  if (missing.length === 0 || refusal.code !== undefined) return [];
  if (refusal.violation) return isDanglingBody(refusal.violation) ? missing.map(e => e.id) : [];
  for (const kind of new Set(missing.map(e => e.kind))) {
    const ids = missing.filter(e => e.kind === kind).map(e => e.id);
    if (missingRefsRefusal(spaceId, LINK_INPUT_FIELDS[kind], kind, ids)?.message === refusal.reason) return ids;
  }
  return [];
}

/** Each refusal of a window with what names its cause ({@link ImportRefusal}). */
function causesOf(spaceId: string, ops: readonly RecordOp[], items: readonly DryItem[], refusals: readonly DryRefusal[], view: ReadSet): ImportRefusal[] {
  return refusals.map(refusal => {
    const op = ops[refusal.index]!;
    const item = items[refusal.index]!;
    const seededId = seededIdOf(op);
    const missingField = refusal.violation || refusal.code !== undefined ? null : plannedMissingField(item, refusal.reason);
    const ends = danglingEnds(spaceId, op, refusal, view);
    return {
      ...refusal, ...(seededId !== undefined ? { seededId } : {}), ...(missingField !== null ? { missingField } : {}),
      ...(ends.length > 0 ? { missingEnds: ends } : {}),
      ...(missingField !== null && op.addressGivesNoName ? { addressGivesNoName: true as const } : {}),
    };
  });
}

/** Dry-plan one window of operations against `view` (seeded here), writing nothing. */
export async function dryPlanWindow(spaceId: string, ops: readonly RecordOp[], view: ReadSet, minted: MintedEnds, planMeta: object): Promise<DryWindow> {
  await seedImported(view, ops, minted);
  const { plans, refusals, unseeded, unchanged, items, addressesNotKept } = await planWindow(spaceId, ops, view, planMeta);
  return { plans, refusals: causesOf(spaceId, ops, items, refusals, view), unseeded, unchanged, addressesNotKept };
}

/** A read set for `spaceId`, as the dry plan and the commit plan against. */
export const importReadSet = (spaceId: string): ReadSet => new ReadSet(spaceId);

/** The commit of a window did not land whole: the act stays owed and runs again. Our sentence; the outcome's reason stays in the log. */
export class ImportCommitIncomplete extends Error {
  override readonly name = 'ImportCommitIncomplete';
}

/** An operation of a window the commit did not write, and why (the planner's refusal against the store as it is at the commit). */
export interface LeftOut { op: RecordOp; refusal: DryRefusal }

/**
 * Plan and commit one window of operations, in the store's order of kinds, against a fresh read of the store. The window is planned by the dry
 * plan's own call (`dryPlan`), so an operation the store now refuses is answered, not thrown: every other operation lands. Answers how many of
 * the window's operations inserted and how many converged, and the operations it left out; throws {@link ImportCommitIncomplete} when a plan
 * that was to land did not (nothing is reported landed then).
 */
export async function commitWindow(
  spaceId: string, ops: readonly RecordOp[], minted: MintedEnds, planMeta: object, beforeCommitPlans?: () => unknown,
): Promise<{ inserted: number; converged: number; leftOut: LeftOut[]; linksNotWritten: RecordOp[] }> {
  const view = importReadSet(spaceId);
  await seedImported(view, ops, minted);
  const planned = await planWindow(spaceId, ops, view, planMeta);
  // Each plan beside the operation it was made for: the outcome of a plan is read back to its operation. A converge that changes nothing is no
  // write at all (R3): no position, no modified time, no embed job; the report counts it converged and unchanged.
  const pairs = planned.plans.flatMap((plan, i) => (plan === null || planned.unchanged[i] ? [] : [{ plan, op: ops[i]! }]));
  const plans = pairs.map(p => p.plan);
  const leftOut = planned.refusals.map(refusal => ({ op: ops[refusal.index]!, refusal }));
  await beforeCommitPlans?.();
  const outcomes = await commitPlans(spaceId, plans);
  const failed = outcomes.findIndex(o => !o.ok);
  // The outcome's own reason can quote a value of the record: it is never put in the sentence, which reaches the act's entry and the log.
  if (failed >= 0) throw new ImportCommitIncomplete(`a ${plans[failed]!.kind} of the import did not land; the import runs again and converges`);
  const planNow = planned.plans.filter((p): p is WritePlan => p !== null);
  return {
    inserted: planNow.filter(p => p.op === 'insert').length, converged: planNow.filter(p => p.op === 'converge').length, leftOut,
    linksNotWritten: pairs.filter((p, i) => linksLost(p.plan, outcomes[i]!)).map(p => p.op),
  };
}

/**
 * Did the commit write the record of `plan` without every link row it states? Its link rows are reconciled straight after the record lands and never
 * refuse it, so what did not land is only told by the outcome: a row taken back with an entity that went meanwhile (`linksTakenBack`), or no link count
 * at all (the reconcile failed after the record was stored). A record that states no link has nothing to lose.
 */
function linksLost(plan: WritePlan, outcome: CommitOutcome): boolean {
  if (!outcome.ok || plan.links === undefined) return false;
  const stated = Object.values(plan.links.desired).reduce((n, ids) => n + (ids?.length ?? 0), 0);
  return stated > 0 && ((outcome.linksTakenBack?.length ?? 0) > 0 || outcome.linksAdded === undefined);
}
