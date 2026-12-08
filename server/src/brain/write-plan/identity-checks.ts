/**
 * Does this identity edge contradict the identity edges and the types already held? (Q-774, D-75 row C2.)
 *
 * ## What it prevents
 *
 * With RDF on, `sameAs` says two records are one thing and `differentFrom` that they are not (OWL 2 SameIndividual, DifferentIndividuals), and a
 * type's `disjointWith` says nothing is both (DisjointClasses). Unchecked, a space holds `A sameAs B` beside `A differentFrom B`, or calls an
 * Employee the same as a Company its schema declares disjoint, and every reasoner reading it meets a contradiction. So:
 *
 * - `sameAs A-B` is refused (`identity_disjoint_types`) when a typed member of A's `sameAs` class and one of B's are of disjoint types, by the
 *   space's one type closure (`typeClosureOf`), and (`identity_contradiction`) when a `differentFrom` edge spans the two classes;
 * - `differentFrom A-B` is refused (`identity_contradiction`) when a `sameAs` chain joins A and B;
 * - past the walk's bound the write passes with `identity_not_checked`, which never refuses (`neverRefuses`). For `differentFrom` one complete
 *   class is enough (a class that ends without meeting the other is certainly not joined to it); `sameAs` needs both (U-3).
 *
 * ## The walk
 *
 * ONE joint walk from both ends of every identity edge a load asks about ({@link walkIdentity}): each hop is one query, through
 * `eitherSideEdgeQuery`, the builder `frontierEdgeQuery` writes a symmetric label's read with, so a fork row is never a class member
 * (`CHOSEN_VERSION_ROWS` is inside it); the resolver itself is not imported, since the read set (in the largest import cycle) imports this. Walking from
 * both ends, a chain of up to twice the depth is met in the middle. A node already explored (by an earlier ask of the same read set) is walked
 * through without a read. Then, only for `sameAs`, one read of the `differentFrom` edges at the members (at the two ends when a class is cut
 * short) and one of their types. At most `IDENTITY_WALK.depth` hop finds plus those two reads per load; nothing for any other label, nothing
 * with RDF off. A hop read that overflows the load's shared budget is read again per ask (one hub cuts only its own ask), when several asks are open,
 * and every later hop of the load reads per ask too (the joint budget is spent by then).
 *
 * What was walked is held ({@link IdentityHeld}) with the batch's own planned identity edges (`noteWritten`, `noteDeleted`), so a bulk's
 * `sameAs A-B` is seen by its `differentFrom A-B`. The judgement ({@link identityViolations}) is pure over what is held, so the write doors, an
 * arrival, the dry run (over its page) and the merge judge by one function.
 */
import { rdfIsOn, isFixedDefinition } from '@ythril-network/schema';
import type { TypeClosure } from '@ythril-network/schema/internal';
import { col, asFilter } from '../../db/mongo.js';
import { spaceCollection } from '../../db/space-collection.js';
import { readStoredById } from '../../db/read-by-id.js';
// The walk's predicate from the resolver's leaf, never `frontier-query.ts`: the read set, inside the largest import cycle, imports this module.
import { eitherSideEdgeQuery } from '../resolved-narrowing.js';
import { IDENTITY_WALK } from '../walk-bounds.js';
import { typeClosureOf, getSpaceMeta } from '../../spaces/schema-validation.js';
import { ReadSetMiss } from './read-set-miss.js';
import { schemaViolation, type IdentityEdgeLabel, type IdentityWalkBound, type SchemaViolation } from '../../spaces/schema-violation-codes.js';
import type { EdgeDoc, SpaceMeta } from '../../config/types.js';

/** The fixed identity labels (RDF on). */
export type IdentityLabel = IdentityEdgeLabel;
/** An identity edge a load walks from both ends. */
export interface IdentityAsk { readonly label: IdentityLabel; readonly from: string; readonly to: string }
/** An identity edge as held: its id (the `other` a row names), its ends and label. */
export interface IdentityEdge { readonly _id: string; readonly from: string; readonly to: string; readonly label: string }

/** Whether `label` is a fixed identity label of `meta` (an effective meta): RDF on, and the label's definition the fixed one, never an own one. */
export function identityLabelIn(meta: SpaceMeta | undefined, label: string): label is IdentityLabel {
  return rdfIsOn(meta) && (label === 'sameAs' || label === 'differentFrom') && isFixedDefinition('edge', label, meta?.typeSchemas?.edge?.[label]);
}

/** The read-set want of an identity check: `{ identity: [ask] }` for an identity label of `meta`, else nothing (no read for any other label). */
export function identityWantIn(meta: SpaceMeta | undefined, label: string, from: string, to: string): { identity?: IdentityAsk[] } {
  return identityLabelIn(meta, label) ? { identity: [{ label, from, to }] } : {};
}

/** {@link identityWantIn} with the space's effective meta. */
export function identityWant(spaceId: string, label: string, from: string, to: string): { identity?: IdentityAsk[] } {
  return identityWantIn(getSpaceMeta(spaceId), label, from, to);
}

const askKey = (a: IdentityAsk): string => [a.label, ...[a.from, a.to].sort()].join('\u0000');
const worse = (a: IdentityWalkBound | undefined, b: IdentityWalkBound | undefined): IdentityWalkBound | undefined =>
  (a === 'documents' || b === 'documents' ? 'documents' : a ?? b);

/** The id prefix of the edge a merge holds for its pair: made up for the judgement, stored nowhere, so no row names it. */
const MERGE_EDGE_PREFIX = 'merge:';

/**
 * A class: each member's distance from the start, and the first STORED edge of its path (the `other` a contradiction names, the guide's "the
 * chain's first edge"); `''` for a member reached only by the merge's own edge, and `first` for such a member is that edge, the last resort.
 */
type Class = Map<string, { dist: number; first: string; stored: string }>;

/**
 * What is held about the identity edges: the walked and planned `sameAs` and `differentFrom` edges, the nodes whose edges were read whole, the
 * nodes a walk reached but stopped at (and why), and the members' types. A node nobody walked or reached (a record minted by the batch) has no
 * stored identity edge, so it counts as complete.
 */
export class IdentityHeld {
  private readonly edges = new Map<string, IdentityEdge>();
  private readonly same = new Map<string, Map<string, string>>();
  private readonly diff = new Map<string, Map<string, string>>();
  private readonly explored = new Set<string>();
  private readonly reached = new Set<string>();
  private readonly cutBy = new Map<string, IdentityWalkBound>();
  private readonly diffCut = new Set<string>();
  private readonly diffRead = new Set<string>();
  private readonly types = new Map<string, string | null>();
  private readonly asks = new Set<string>();

  /** The ids a batch deletes or replaces (`remove`): a walk that reads the still-stored row must not hold it again. */
  private readonly gone = new Set<string>();

  /** Hold an identity edge a walk read (any other label is ignored, and so is an edge the batch has deleted). */
  add(e: IdentityEdge): void {
    const adj = e.label === 'sameAs' ? this.same : e.label === 'differentFrom' ? this.diff : undefined;
    if (!adj || this.gone.has(e._id) || this.edges.has(e._id) || e.from === e.to) return;
    this.edges.set(e._id, e);
    for (const [a, b] of [[e.from, e.to], [e.to, e.from]] as const) (adj.get(a) ?? adj.set(a, new Map()).get(a)!).set(e._id, b);
  }

  /**
   * Hold an edge the batch itself plans (`noteWritten`): written again after a delete of the same id, it is held once more.
   */
  plan(e: IdentityEdge, mintedType: (id: string) => string | null | undefined = () => undefined): void {
    this.gone.delete(e._id);
    this.add(e);
    // A record the batch minted has no stored row to read a type from, so the edge that names it carries its type (`mintedType`: `undefined` for
    // a record the batch did not mint). Only an identity edge's ends are held: any other label joins no class.
    if (e.label !== 'sameAs' && e.label !== 'differentFrom') return;
    for (const end of [e.from, e.to]) { const t = mintedType(end); if (t !== undefined) this.types.set(end, t); }
  }

  /**
   * Hold `e` for ONE judgement (the same write's earlier edges, which are noted nowhere) and give back what releases it: the batch's memory of a
   * deleted id is untouched by the hold and the release.
   */
  holdForJudgement(e: IdentityEdge): () => void {
    const wasGone = this.gone.delete(e._id);
    const had = this.edges.has(e._id);
    this.add(e);
    return () => {
      if (!had) this.drop(e._id);
      if (wasGone) this.gone.add(e._id);
    };
  }

  /**
   * Forget an identity edge a batch deletes (or a patch replaces), and remember the id: the walk reads STORED rows, and this one is still stored,
   * so without the memory a later read would hold it again and judge the batch against an edge it removes.
   */
  remove(id: string): void {
    this.gone.add(id);
    this.drop(id);
  }

  private drop(id: string): void {
    const e = this.edges.get(id);
    if (!e) return;
    this.edges.delete(id);
    for (const adj of [this.same, this.diff]) for (const n of [e.from, e.to]) adj.get(n)?.delete(id);
  }

  has(id: string): boolean { return this.edges.has(id); }
  noteType(id: string, type: string | null): void { this.types.set(id, type); }

  /**
   * Hold `type` as `id`'s for ONE judgement (the type a record being written will have, which a refusal never stores) and give back what releases
   * it: the type held before (or none) comes back, so a refused item leaves no type noted for the items after it.
   */
  holdTypeForJudgement(id: string, type: string | null): () => void {
    const had = this.types.has(id);
    const before = this.types.get(id) ?? null;
    this.types.set(id, type);
    return () => { if (had) this.types.set(id, before); else this.types.delete(id); };
  }

  asked(a: IdentityAsk): boolean { return this.asks.has(askKey(a)); }
  markAsked(a: IdentityAsk): void { this.asks.add(askKey(a)); }
  /** A node the walk will read (or has read) the identity edges of: until read whole, it is a cut node. */
  reach(id: string): void { this.reached.add(id); }
  /** The node's `sameAs` edges were read whole. */
  explore(id: string): void { this.explored.add(id); this.cutBy.delete(id); }
  cut(id: string, bound: IdentityWalkBound): void { if (!this.explored.has(id) && this.cutBy.get(id) !== 'documents') this.cutBy.set(id, bound); }
  isExplored(id: string): boolean { return this.explored.has(id); }
  sameAsOf(id: string): ReadonlyMap<string, string> { return this.same.get(id) ?? new Map(); }
  differentOf(id: string): ReadonlyMap<string, string> { return this.diff.get(id) ?? new Map(); }
  typeOf(id: string): string | null | undefined { return this.types.get(id); }
  typed(id: string): boolean { return this.types.has(id); }
  diffWasRead(id: string): boolean { return this.diffRead.has(id); }
  markDiffRead(id: string, cut: boolean): void { this.diffRead.add(id); if (cut) this.diffCut.add(id); }
  /** A joint read that overflowed says nothing about any one node: each is read again under its own bound. */
  unmarkDiffRead(id: string): void { this.diffRead.delete(id); this.diffCut.delete(id); }

  /** Why the node's `sameAs` edges are not known whole, or `undefined` when they are (explored, or never reached: nothing stored). */
  cutOf(id: string): IdentityWalkBound | undefined {
    if (this.explored.has(id)) return undefined;
    return this.cutBy.get(id) ?? (this.reached.has(id) ? 'depth' : undefined);
  }

  /** Why some member's `differentFrom` edges are not known whole. */
  diffCutOf(id: string): IdentityWalkBound | undefined { return this.diffCut.has(id) ? 'documents' : undefined; }

  /** The `sameAs` class of `start` over what is held, minus the edges `skip` names. */
  classOf(start: string, skip: (edgeId: string) => boolean = () => false): Class {
    const out: Class = new Map([[start, { dist: 0, first: '', stored: '' }]]);
    let layer = [start];
    while (layer.length > 0) {
      const next: string[] = [];
      for (const n of layer) {
        const at = out.get(n)!;
        for (const [edgeId, other] of this.sameAsOf(n)) {
          if (skip(edgeId) || out.has(other)) continue;
          out.set(other, { dist: at.dist + 1, first: at.dist === 0 ? edgeId : at.first, stored: at.stored || (edgeId.startsWith(MERGE_EDGE_PREFIX) ? '' : edgeId) });
          next.push(other);
        }
      }
      layer = next;
    }
    return out;
  }

  /** The worst cut among a class's members, `undefined` when the class is known whole. */
  cutIn(c: Class, withDiff = false): IdentityWalkBound | undefined {
    let found: IdentityWalkBound | undefined;
    for (const n of c.keys()) found = worse(found, worse(this.cutOf(n), withDiff ? this.diffCutOf(n) : undefined));
    return found;
  }
}

/** The direct `sameAs` edges between `x` and `y`: the edge a `sameAs x-y` judgement is about, never its own evidence. */
const directSameAs = (held: IdentityHeld, x: string, y: string) => (edgeId: string): boolean => held.sameAsOf(x).get(edgeId) === y;

/** The type that declares `a` and `b` disjoint: `a`'s own, an ancestor's or an equivalent's `disjointWith` naming `b`'s; else `b`'s side. */
function disjointOf(meta: SpaceMeta | undefined, closure: TypeClosure, a: string, b: string): string {
  const wide = (t: string) => new Set([t, ...closure.equivalentsOf('entity', t), ...closure.ancestorsOf('entity', t)]);
  const declares = (xs: Set<string>, ys: Set<string>): string | undefined => [...xs].find(x => {
    const d = (meta?.typeSchemas?.entity?.[x] as { disjointWith?: unknown } | undefined)?.disjointWith;
    return (Array.isArray(d) ? d : typeof d === 'string' ? [d] : []).some(t => ys.has(String(t)));
  });
  return declares(wide(a), wide(b)) ?? declares(wide(b), wide(a)) ?? a;
}

/**
 * The rows an identity edge `edge` earns over what `held` holds (pure): `identity_contradiction`, `identity_disjoint_types`, or
 * `identity_not_checked` where what is held does not decide. `[]` for a clean edge and for any other label.
 */
export function identityViolations(held: IdentityHeld, edge: Pick<IdentityEdge, 'from' | 'to' | 'label'>, closure: TypeClosure, meta: SpaceMeta | undefined): SchemaViolation[] {
  const { from: x, to: y } = edge;
  if (x === y || (edge.label !== 'sameAs' && edge.label !== 'differentFrom')) return [];
  const label: IdentityLabel = edge.label;
  const at = { field: 'identity', value: label };
  const notChecked = (bound: IdentityWalkBound) => [schemaViolation('identity_not_checked', { label, bound, limit: IDENTITY_WALK[bound] }, at)];
  if (label === 'differentFrom') {
    const cx = held.classOf(x);
    const met = cx.get(y);
    if (met) return [schemaViolation('identity_contradiction', { label, other: met.stored || met.first, via: met.dist }, at)];
    const cutX = held.cutIn(cx);
    const cutY = cutX && held.cutIn(held.classOf(y));
    return cutX && cutY ? notChecked(worse(cutX, cutY)!) : [];
  }
  const skip = directSameAs(held, x, y);
  const cx = held.classOf(x, skip);
  const cy = held.classOf(y, skip);
  const rows: SchemaViolation[] = [];
  // The first `differentFrom` from a member of one class to a member of the other, and the chain it closes (through the new `sameAs`).
  const spanning = [...cx].flatMap(([a, ax]) => [...held.differentOf(a)].map(([edgeId, b]) => ({ edgeId, ax, by: cy.get(b) })))
    .find(s => s.by !== undefined);
  if (spanning) rows.push(schemaViolation('identity_contradiction', { label, other: spanning.edgeId, via: spanning.ax.dist + 1 + spanning.by!.dist }, at));
  const typesOf = (c: Class) => [...new Set([...c.keys()].map(n => held.typeOf(n)).filter((t): t is string => typeof t === 'string'))];
  const ty = typesOf(cy);
  for (const s of typesOf(cx)) {
    const t = ty.find(u => closure.disjoint('entity', s, u));
    if (t === undefined) continue;
    rows.push(schemaViolation('identity_disjoint_types', { fromType: s, toType: t, disjointOf: disjointOf(meta, closure, s, t) }, at));
    break;
  }
  // What is held refuses whether or not the classes are known whole: a class cut short still holds the ends' own types and the `differentFrom`
  // between them (the walk reads those for every ask), so a contradiction already known is never hidden by a hub. Only an edge nothing held
  // refuses is passed as not checked.
  if (rows.length > 0) return rows;
  const cut = worse(held.cutIn(cx, true), held.cutIn(cy, true));
  return cut ? notChecked(cut) : [];
}

/**
 * {@link identityViolations} of an edge a load ASKED about (`ReadWant.identity`), with the same write's earlier identity edges (`sameBody`, not
 * noted anywhere: a refusal records nothing) held for the judgement only, and the ends' types the caller knows (`endType`). Throws when the edge
 * was never asked about: answering "clean" for an identity edge nobody walked is the silent wrong answer a read set refuses.
 */
export function identityOfAsked(
  held: IdentityHeld, edge: Pick<IdentityEdge, 'from' | 'to' | 'label'>, meta: SpaceMeta | undefined,
  sameBody: readonly IdentityEdge[], endType: (id: string) => string | null | undefined,
): SchemaViolation[] {
  if (!identityLabelIn(meta, edge.label) || meta === undefined) return [];
  // A stale read, not a bug of the caller: the schema gained RDF (or the identity label) after the want was built. A 409 that says retry (`ReadSetMiss`).
  if (!held.asked({ label: edge.label, from: edge.from, to: edge.to })) {
    throw new ReadSetMiss(`read set: identity edge ${edge.from} -${edge.label}-> ${edge.to} was never loaded`, { from: edge.from, to: edge.to, label: edge.label });
  }
  // The ends' types as this write sees them are held for this judgement only, as `sameBody` is: an item refused for the type it would give a record
  // leaves the record as it was, and the items after it are judged by what is stored (or written), never by a type nothing stored.
  const releases = [edge.from, edge.to].flatMap(id => { const t = endType(id); return t === undefined ? [] : [held.holdTypeForJudgement(id, t)]; });
  releases.push(...sameBody.filter(e => !held.has(e._id)).map(e => held.holdForJudgement(e)));
  try { return identityViolations(held, edge, typeClosureOf(meta), meta); } finally { for (const release of releases.reverse()) release(); }
}

/** An edge as a page of stored rows carries it: any field may be absent or not a string. */
interface RowOfPage { readonly _id: unknown; readonly from?: unknown; readonly to?: unknown; readonly label?: unknown; readonly forkOf?: unknown }

/** The row as an identity edge of `meta`, or `undefined` (another label, a malformed row, or a fork row: an unchosen version is no class member). */
function identityRow(meta: SpaceMeta, d: RowOfPage): IdentityEdge | undefined {
  const { from, to, label } = d;
  if (typeof from !== 'string' || typeof to !== 'string' || typeof label !== 'string' || typeof d.forkOf === 'string') return undefined;
  return identityLabelIn(meta, label) ? { _id: String(d._id), from, to, label } : undefined;
}

/**
 * The dry run's identity check over ONE page of stored edges, as its functional count is (the page, not the collection: an answer about rows the
 * caller was shown): every `differentFrom` of the page checked for a `sameAs` join within it, every `sameAs` for a `differentFrom` or disjoint
 * types across it. `typeOf`: the entity types at the page's ends. Answers each row's `identity` field of `ResolvedEdgeEnds` (`{}` for none).
 */
export function identityOfPage(meta: SpaceMeta, docs: readonly RowOfPage[], typeOf: ReadonlyMap<string, string | null>): (doc: RowOfPage) => { identity?: SchemaViolation[] } {
  if (!rdfIsOn(meta)) return () => ({});
  const held = new IdentityHeld();
  for (const d of docs) { const e = identityRow(meta, d); if (e) held.add(e); }
  for (const [id, t] of typeOf) held.noteType(id, t);
  return identityAnswerOf(held, meta);
}

/** Each row's `identity` answer over what `held` holds: the one reading of a stored row as an identity edge and its violations, for the page and the merge. */
function identityAnswerOf(held: IdentityHeld, meta: SpaceMeta): (doc: RowOfPage) => { identity?: SchemaViolation[] } {
  const closure = typeClosureOf(meta);
  return (doc) => {
    const e = identityRow(meta, doc);
    const rows = e ? identityViolations(held, e, closure, meta) : [];
    return rows.length > 0 ? { identity: rows } : {};
  };
}

/**
 * The merge's identity check (`graph_merge`): absorbing a record says it is the survivor (one `sameAs` between them), so each identity edge the
 * merge relinks is judged with that `sameAs` held, after one walk from both ends of each and of the pair. Answers each moving edge's `identity`.
 */
export async function identityOfMerge(
  spaceId: string, meta: SpaceMeta | undefined, survivorId: string, absorbedId: string, moving: readonly RowOfPage[],
  /** The type the merged record keeps (the survivor's): the absorbed record stops being one, so what its edges are judged by is this, never its own. */
  survivorType: string | null,
): Promise<(doc: RowOfPage) => { identity?: SchemaViolation[] }> {
  if (meta === undefined || !rdfIsOn(meta)) return () => ({});
  const edges = moving.map(d => identityRow(meta, d)).filter((e): e is IdentityEdge => e !== undefined);
  if (edges.length === 0) return () => ({});
  const held = new IdentityHeld();
  const merged: IdentityAsk = { label: 'sameAs', from: survivorId, to: absorbedId };
  // As each relinked edge will stand after the merge: its absorbed end is the survivor, of the survivor's type. The ends' own types are noted
  // first, as `identityOfAsked` notes a write's: the walk reads the types of the members of a class known whole only, so past a hub the ends
  // would be judged untyped and the edge passed as not checked while their types already say it is disjoint.
  held.noteType(absorbedId, survivorType);
  const ends = [...new Set([survivorId, ...edges.flatMap(e => [e.from, e.to])])].filter(n => n !== absorbedId);
  const stored = await readStoredById<{ type?: unknown }>(spaceCollection(spaceId, 'entities'), ends, { type: 1 });
  for (const n of ends) {
    const doc = stored.get(n);
    if (doc !== undefined) held.noteType(n, typeof doc.type === 'string' ? doc.type : null);
  }
  await walkIdentity(spaceId, held, [merged, ...edges.map(e => ({ label: e.label as IdentityLabel, from: e.from, to: e.to }))]);
  held.add({ _id: `${MERGE_EDGE_PREFIX}${absorbedId}`, ...merged });
  return identityAnswerOf(held, meta);
}

/** Whether what is held already decides `a`: for `sameAs`, both classes known whole; for `differentFrom`, met or one class known whole. */
function decided(held: IdentityHeld, a: IdentityAsk): boolean {
  if (a.label === 'differentFrom') {
    const cx = held.classOf(a.from);
    return cx.has(a.to) || !held.cutIn(cx) || !held.cutIn(held.classOf(a.to));
  }
  const skip = directSameAs(held, a.from, a.to);
  return !held.cutIn(held.classOf(a.from, skip)) && !held.cutIn(held.classOf(a.to, skip));
}

/** The nodes not yet read whole that the starts reach through nodes that were: the next hop's frontier. */
function frontierOf(held: IdentityHeld, starts: readonly string[]): string[] {
  const seen = new Set<string>(starts);
  const out: string[] = [];
  let layer = [...seen];
  while (layer.length > 0) {
    const next: string[] = [];
    for (const n of layer) {
      // A node whose read overflowed is a hub: read again it would overflow again, so it stays cut and is not asked for.
      if (!held.isExplored(n)) { if (held.cutOf(n) !== 'documents') out.push(n); continue; }
      for (const other of held.sameAsOf(n).values()) if (!seen.has(other)) { seen.add(other); next.push(other); }
    }
    layer = next;
  }
  return out;
}

const EDGE_PROJECTION = { _id: 1, from: 1, to: 1, label: 1 } as const;

/**
 * Walk the identity edges at both ends of every ask not walked before, into `held`: at most `IDENTITY_WALK.depth` hop finds for the whole load,
 * then (for the `sameAs` asks whose classes came out whole) one read of the `differentFrom` edges at their members and one of their types.
 * `nothingStored(id)`: a record the batch minted, which no stored edge can name, is never read for.
 */
export async function walkIdentity(spaceId: string, held: IdentityHeld, asks: readonly IdentityAsk[], nothingStored: (id: string) => boolean = () => false): Promise<void> {
  const fresh = [...new Map(asks.filter(a => !held.asked(a)).map(a => [askKey(a), a])).values()];
  if (fresh.length === 0) return;
  for (const a of fresh) { held.markAsked(a); for (const n of [a.from, a.to]) if (nothingStored(n)) held.explore(n); else held.reach(n); }
  const starts = [...new Set(fresh.flatMap(a => [a.from, a.to]))];
  const budget = IDENTITY_WALK.documents * fresh.length;
  const edges = () => col<EdgeDoc>(spaceCollection(spaceId, 'edges'));
  let read = 0;
  /** Whether the joint read overflowed once: from then on every hop reads per ask (see the loop). */
  let perAsk = false;
  // `sameAs` is symmetric with no inverse name (an own definition is no identity label), so both sides read the one label.
  const hopRead = async (nodes: readonly string[], limit: number): Promise<EdgeDoc[]> => {
    const found = await edges().find(asFilter<EdgeDoc>(eitherSideEdgeQuery(spaceId, [...nodes], ['sameAs'])), { projection: EDGE_PROJECTION }).limit(limit + 1).toArray() as EdgeDoc[];
    for (const e of found) { held.add(e); held.reach(e.from); held.reach(e.to); }
    return found;
  };
  for (let hop = 0; hop <= IDENTITY_WALK.depth; hop++) {
    const open = fresh.filter(a => !decided(held, a));
    if (open.length === 0) break;
    const frontier = frontierOf(held, starts);
    if (frontier.length === 0) break;
    if (hop === IDENTITY_WALK.depth) { for (const n of frontier) held.cut(n, 'depth'); break; }
    if (!perAsk) {
      const left = budget - read;
      const found = await hopRead(frontier, left);
      read += found.length;
      if (found.length <= left) { for (const n of frontier) held.explore(n); continue; }
      // The joint read overflowed. With one ask open that is its own overflow; with several, one hub must cut only its own ask, so each ask reads its
      // own frontier under its own share of the budget, and only the asks whose own read overflows are cut (the hub's, never the ordinary neighbour's).
      if (open.length === 1) { for (const n of frontier) held.cut(n, 'documents'); break; }
      perAsk = true;
    }
    // Once the joint read has overflowed, `read` is past the budget (the fallback's own reads are counted into it), so the joint read's limit is
    // spent for every later hop: each open ask reads its own frontier under its own bound, a lone one included, never a cut of what another
    // ask's heavy read used up.
    for (const a of open) {
      const own = frontierOf(held, [a.from, a.to]);
      if (own.length === 0) continue;
      const mine = await hopRead(own, IDENTITY_WALK.documents);
      read += Math.min(mine.length, IDENTITY_WALK.documents);
      if (mine.length > IDENTITY_WALK.documents) for (const n of own) held.cut(n, 'documents');
      else for (const n of own) held.explore(n);
    }
  }
  await readSameAsEvidence(spaceId, held, fresh.filter(a => a.label === 'sameAs'), budget);
}

/**
 * For `sameAs` asks whose classes are known whole: the `differentFrom` edges at their members (one read) and their entity types (one read). For an
 * ask whose classes are cut short: the `differentFrom` edges at its two ends, in that same read.
 */
async function readSameAsEvidence(spaceId: string, held: IdentityHeld, asks: readonly IdentityAsk[], budget: number): Promise<void> {
  // An ask whose classes are known whole reads every member. A class cut short still reads the `differentFrom` edges at the two ends: the one
  // that runs between them is evidence whatever the classes' extent, so a hub never hides a contradiction already known (the ends' own types
  // are the caller's, `identityOfAsked`).
  const wholeMembers = new Set<string>();
  const nodesOf: string[][] = [];
  for (const a of asks) {
    const skip = directSameAs(held, a.from, a.to);
    const [cx, cy] = [held.classOf(a.from, skip), held.classOf(a.to, skip)];
    const whole = !held.cutIn(cx) && !held.cutIn(cy);
    const mine = whole ? [...cx.keys(), ...cy.keys()] : [a.from, a.to];
    if (whole) for (const n of mine) wholeMembers.add(n);
    nodesOf.push(mine);
  }
  const members = [...wholeMembers];
  const unread = [...new Set(nodesOf.flat())].filter(n => !held.diffWasRead(n));
  if (unread.length > 0) {
    const read = async (nodes: readonly string[], limit: number): Promise<boolean> => {
      const found = await col<EdgeDoc>(spaceCollection(spaceId, 'edges')).find(asFilter<EdgeDoc>(eitherSideEdgeQuery(spaceId, [...nodes], ['differentFrom'])),
        { projection: EDGE_PROJECTION }).limit(limit + 1).toArray() as EdgeDoc[];
      for (const e of found.slice(0, limit)) held.add(e);
      for (const n of nodes) held.markDiffRead(n, found.length > limit);
      return found.length <= limit;
    };
    // One joint read for the load. When it overflows, one busy record must cut only its own ask (as the hop read does, R1): each ask reads its
    // own members under its own bound, and only an ask whose own read overflows is passed as not checked.
    if (!await read(unread, budget)) {
      for (const n of unread) held.unmarkDiffRead(n);
      for (const mine of nodesOf) {
        const own = [...new Set(mine)].filter(n => !held.diffWasRead(n));
        if (own.length > 0) await read(own, IDENTITY_WALK.documents);
      }
    }
  }
  const untyped = members.filter(n => !held.typed(n));
  if (untyped.length === 0) return;
  const types = await readStoredById<{ type?: unknown }>(spaceCollection(spaceId, 'entities'), untyped, { type: 1 });
  for (const n of untyped) {
    const doc = types.get(n);
    held.noteType(n, doc && typeof doc.type === 'string' ? doc.type : null);
  }
}
