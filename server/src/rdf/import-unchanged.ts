/**
 * Two questions about a converge of the RDF import, each answering "nothing is written for it":
 * - does it leave the stored record as it is ({@link changesNothing}, bundle-270, fix round 4, finding R3);
 * - is it the second statement of an edge the same window inserts ({@link insertRestatedBy}, {@link foldRestatement}, bundle-277: A21, and H1 of its
 *   final review), so its stated fields are laid over the insert and it is no write of its own.
 *
 * ## What it prevents
 *
 * - **A rewrite for a file that stated nothing new.** A space's own export imported into it converges every record onto itself, and the planners'
 *   converge always writes (`brain/fact.ts`: a retried create "is not a no-op", `updatedAt` and `seq` move, an embed job is queued): each record got a
 *   new position, a new modified time, an embed job and so sync traffic. That is the single-record doors' rule and their tests hold it, so the
 *   planners keep it; the import, whose file states what is and never asks for a write, hands the commit only the converges that change something.
 * - **A rewrite for a difference the file never stated.** The comparison is the planners' own result against the stored record, on the fields a
 *   write can state (`convergeChanges`), and the translator already fills every field the file does not state from the stored record. So a property
 *   the export leaves out, a tag list in the stored order, a number the file writes as `36.0` where `36` is stored, a record stored with no tag list
 *   or no property bag where the plan leaves an empty one, all read the same and are no change. Server-owned fields (`updatedAt`, `seq`, the stamp, the vector) are the write's own, never a difference.
 * - **A source address the file adds called unchanged.** The addresses are no field a write states ({@link STATED_FIELDS}), so a converge whose only
 *   change is an address the stored record does not hold (an edge restated under a reifier of a new address, an `owl:sameAs` the record lacks) would be
 *   counted unchanged and never written, and the address would be lost (D4, 06f: "the source addresses of both are kept"). One the stored record lacks is a change.
 * - **A link the file adds called unchanged.** A fact's and a chrono entry's converge rewrites the link rows from the plan's desired set; a stored
 *   row the set leaves out is taken away and a row it adds is made, and both are a change. A record whose stored links could not be read whole
 *   is never called unchanged.
 *
 * ## What the second prevents
 *
 * - **A detail of a second statement dropped.** A plain `<a> <sym> <b>` and the reverse `<b> <sym> <a>` stated through a reifier that carries a weight,
 *   a description, tags or properties are one edge (its id is its triplet). Counting the second as unchanged for its id alone wrote the first
 *   statement's insert and dropped the reifier's details without a word: the details are taken into the insert, only the fields a statement states.
 *
 * Pure: it reads the plans and the stored record the caller handed it, and writes nothing.
 */
import { convergeChanges, STATED_FIELDS, type DesiredLinks, type PlanLike } from '../brain/write-plan/converge-changes.js';
import { canonicalJson } from '../util/canonical-json.js';
import type { WritePlan } from '../brain/write-plan/types.js';
import { MAX_SOURCE_ADDRESSES, SOURCE_ADDRESSES_FIELD, storedSourceAddresses, unionOfAddresses } from './source-address-values.js';

/**
 * The index in `window` of the edge insert `plan` is the converge of (the same edge id), or -1: `plan` is no converge of an edge, or no plan of the
 * window inserts it. Such a converge is one relationship a file states twice (a symmetric label from both of its ends, amendment A21): the edge is
 * not stored yet, so the converge could not land and the whole import would owe a retry; the insert says the relationship, so the converge is no
 * write ({@link foldRestatement} keeps what it states).
 */
export function insertRestatedBy(plan: PlanLike & { readonly id: string }, window: ReadonlyArray<(PlanLike & { readonly id: string }) | null>): number {
  if (plan.kind !== 'edge' || plan.op !== 'converge') return -1;
  return window.findIndex(other => other !== null && other.kind === 'edge' && other.op === 'insert' && other.id === plan.id);
}

/** A plan with the document it stores, as an insert has it (`WritePlan.doc`). */
export type InsertLike = PlanLike & { readonly doc?: Readonly<Record<string, unknown>>; readonly enqueue?: boolean };

/** How many source addresses an insert and a converge onto it name together, each once. */
export function restatedAddressCount(insert: InsertLike, converge: InsertLike): number {
  return unionOfAddresses(storedSourceAddresses(insert.result), storedSourceAddresses(converge.result)).length;
}

/** Do the source addresses of an insert and of a converge onto it together pass what one record keeps ({@link MAX_SOURCE_ADDRESSES})? */
export function restatementOverBound(insert: InsertLike, converge: InsertLike): boolean {
  return restatedAddressCount(insert, converge) > MAX_SOURCE_ADDRESSES;
}

/** The fields an insert is its own in, whatever a converge onto it says: its identity and the time it was made. */
const INSERTS_OWN = ['createdAt', 'updatedAt'] as const;

/**
 * The insert of an edge with what a second statement of the same edge states, laid over it (H1, bundle-277 final review; R3-F3 of its third
 * round). One relationship stated twice in one window is one edge written once, and what each statement says must stay: the converge of the
 * second statement is no write, so what it states and the insert does not say goes into the insert, or the second statement's details (a
 * weight, a description, tags, properties) would be dropped without a word.
 *
 * The edge is the converge's, not a copy of the insert with some fields laid over it: the converge was planned onto the insert as the read set
 * held it, so its result IS the edge both statements leave, and the fields derived from the content (the schema stamp, the converted quantities,
 * the vector and its text, whether a job is owed) are the planner's own over that edge. A stamp the insert computed for its own content, laid
 * over a second statement's value, would say "conforms" of an edge that does not.
 *
 * What of the converge's result is NOT taken: a content field the statement does not STATE (`stated`, the fields of `STATED_FIELDS.edge` it
 * names) keeps the insert's value, whatever the planner left in its result for a statement that says nothing of it; the insert's own time of
 * making stays; the source addresses are the union of the two statements' (a converge sets the list as the plan leaves it, and each statement
 * only knows its own subject). The insert itself when the converge changes nothing.
 *
 * The union is never trimmed: one that passes {@link MAX_SOURCE_ADDRESSES} is {@link restatementOverBound}, which the caller answers by name before it
 * folds, and a fold asked for such a union throws (L4-1: the surplus was cut off without a word).
 *
 * @throws RangeError when the union of the two statements' source addresses is over the bound.
 */
export function foldRestatement<P extends InsertLike>(insert: P, converge: InsertLike, stated: readonly string[]): P {
  if (restatementOverBound(insert, converge)) throw new RangeError('the source addresses of an edge stated twice are over the bound a record keeps');
  const { seq: _seq, ...left } = converge.result as Record<string, unknown>;
  const merged: Record<string, unknown> = { ...left };
  const keep = (field: string): void => { if (insert.result[field] === undefined) delete merged[field]; else merged[field] = insert.result[field]; };
  for (const field of STATED_FIELDS.edge) if (!stated.includes(field)) keep(field);
  for (const field of INSERTS_OWN) keep(field);
  const addresses = unionOfAddresses(storedSourceAddresses(insert.result), storedSourceAddresses(converge.result));
  if (addresses.length > 0) merged[SOURCE_ADDRESSES_FIELD] = addresses; else delete merged[SOURCE_ADDRESSES_FIELD];
  const enqueue = converge.enqueue ?? insert.enqueue;
  if (canonicalJson(merged) === canonicalJson(insert.result) && enqueue === insert.enqueue) return insert;
  return { ...insert, ...(insert.doc !== undefined ? { doc: merged } : {}), result: merged, ...(enqueue !== undefined ? { enqueue } : {}) };
}

/**
 * One write of a stored edge from the two plans a window made of it: `first`, and `later`, planned onto the edge as `first` left it (the read set holds
 * each plan as written). The write is `first`'s, with what `later` sets and unsets laid over it, and the edge as `later` leaves it, which is the edge
 * both statements leave. A field `later` unsets that `first` set is not set; one `later` sets that `first` unset is not unset.
 *
 * Why not two writes: each converge is planned against the version the store held, so two of one record in one commit are each a statement of the stored
 * edge and not of the edge both leave; one write of the whole is what an edge stated twice is everywhere else (F2, round 8: the first statement's source
 * addresses were lost without a word).
 */
export function foldConverge(first: WritePlan, later: WritePlan): WritePlan {
  const set: Record<string, unknown> = { ...first.set, ...later.set };
  const unset: Record<string, unknown> = { ...first.unset, ...later.unset };
  for (const field of Object.keys(later.unset ?? {})) delete set[field];
  for (const field of Object.keys(later.set ?? {})) delete unset[field];
  return { ...first, set, unset, result: later.result, enqueue: first.enqueue || later.enqueue, ...(later.convertedFrom !== undefined ? { convertedFrom: later.convertedFrom } : {}) };
}

/** A stored record a converge addresses, read BEFORE its plan was made (the read set holds the record as planned afterwards): its document and, for a kind that holds links, its link rows. */
export interface ConvergeBefore {
  doc: Readonly<Record<string, unknown>>;
  links?: DesiredLinks;
}

/** Whether `plan` is a converge that changes nothing `before` does not already say: no stated field, no link row. */
export function changesNothing(before: ConvergeBefore | null, plan: PlanLike): boolean {
  if (plan.op !== 'converge' || before === null) return false;
  // A record stored without tags or properties (a chrono entry, a fact, an edge written with neither) and a plan that leaves an empty list and an empty
  // bag say the same thing: an absent field is an empty one, never a difference the file stated.
  const doc = { ...before.doc, tags: before.doc['tags'] ?? [], properties: before.doc['properties'] ?? {} };
  const changes = convergeChanges(doc, plan, before.links);
  if (changes.changed.length > 0 || changes.removed.length > 0 || Object.keys(changes.linksTakenAway).length > 0) return false;
  const held = storedSourceAddresses(before.doc);
  if (storedSourceAddresses(plan.result).some(a => !held.includes(a))) return false;
  if (plan.links === undefined) return true;
  // The plan names link classes: what it names must be known, and every end it wants must already be a row.
  if (before.links === undefined) return false;
  for (const [kind, wanted] of Object.entries(plan.links.desired)) {
    const have = new Set((before.links as Record<string, readonly string[] | undefined>)[kind] ?? []);
    if ((wanted ?? []).some(id => !have.has(id))) return false;
  }
  return true;
}
