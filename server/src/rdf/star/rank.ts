/**
 * Rank columns: one predicate's statements in the order ORDER BY puts their objects (Q-961, slice S4, contract row 3; ideas pick B).
 *
 * ## The question it answers
 *
 * "In which order does ORDER BY put the objects of p, and which statements come first?" Every distinct object of p (for one reader: K, or
 * K and F) is decoded once and sorted by Comunica's own comparator (`expressions.ts`), so the order is the one Comunica gives; objects the
 * comparator calls equal share a rank, so ties stay ties. The statements of p are then held by (rank, sid): a walk in that order meets
 * the rows of an ORDER BY query in their answer order without decoding anything, and stops after OFFSET plus LIMIT of them.
 *
 * ## When it is built
 *
 * On the first query that orders by p, per snapshot and reader, then kept beside the snapshot (a `WeakMap`, so it goes with it). A view
 * whose writes changed p (`view.ts`, S13b1) has none. The build
 * reads the dictionary once for p's objects, in chunks (`dictionary.ts`), outside the query's deadline: one slow first query, never a wrong one.
 *
 * ## What it prevents
 *
 * - **A decode per candidate.** Comparing two rows' keys is comparing two integers.
 * - **A second order.** No comparison is written here; ties are what the comparator says.
 */
import type * as RDF from '@rdfjs/types';
import type { StarSnapshot, StarView } from './snapshot.js';
import type { StarDictionary } from './dictionary.js';
import { starExpressions } from './expressions.js';
import { yieldToEventLoop } from '../../util/yield-to-event-loop.js';

/** Objects sorted between two yields to the event loop while a column is built. */
const YIELD_EVERY = 4_096;
/** Runs one merge joins: a pairwise merge sort. */
const RUNS_PER_MERGE = 2;

/** One predicate's rank column for one reader. */
export class RankColumn {
  constructor(
    /** The statements, ascending by (rank, sid): the subject and the object of each. */
    readonly sids: Uint32Array, readonly objects: Uint32Array,
    /** The rank of each statement's object, parallel to the two above. */
    readonly ranks: Uint32Array,
    /** The distinct objects, ascending by id, and the rank of each. */
    private readonly objectIds: Uint32Array, private readonly objectRanks: Uint32Array,
  ) {}

  /** The rank of object `o`, or -1 when it is no object of the predicate. */
  rankOf(o: number): number {
    let a = 0;
    let b = this.objectIds.length;
    while (a < b) { const m = (a + b) >>> 1; if (this.objectIds[m]! < o) a = m + 1; else b = m; }
    return a < this.objectIds.length && this.objectIds[a] === o ? this.objectRanks[a]! : -1;
  }

  get length(): number { return this.sids.length; }
}

const columns = new WeakMap<StarSnapshot, Map<string, Promise<RankColumn>>>();

/**
 * The rank column of predicate `p` (a term id) at `view` for a reader with (`files`) or without the files right; `null` when writes after the
 * view's snapshot changed a statement of `p` (S13b1: the column is the snapshot's, so it would rank the base's statements, and the evaluator
 * sorts instead). Kept on the view's snapshot.
 */
export function rankColumn(view: StarView, files: boolean, p: number, dictionary: StarDictionary): Promise<RankColumn> | null {
  if (!view.rankable(p)) return null;
  const snapshot = view.base;
  let held = columns.get(snapshot);
  if (!held) { held = new Map(); columns.set(snapshot, held); }
  const key = `${files ? 'F' : 'K'}${p}`;
  let column = held.get(key);
  if (!column) {
    column = build(snapshot, files, p, dictionary);
    held.set(key, column);
    // A failed build is not kept: the next query builds it again.
    column.catch(() => { if (held.get(key) === column) held.delete(key); });
  }
  return column;
}

async function build(snapshot: StarSnapshot, files: boolean, p: number, dictionary: StarDictionary): Promise<RankColumn> {
  const { sids, objects } = snapshot.read(files).pairs(p);
  const distinct = [...new Set(objects)].sort((a, b) => a - b);
  const terms = await dictionary.termsOf(distinct);
  const { compare } = await starExpressions();
  const termOf = (o: number): RDF.Term => terms.get(o) ?? missing(o);
  const sorted = await sortYielding(distinct, (a, b) => compare(termOf(a), termOf(b)));
  const objectIds = Uint32Array.from(distinct);
  const objectRanks = new Uint32Array(distinct.length);
  const rankById = new Map<number, number>();
  let rank = 0;
  sorted.forEach((o, i) => {
    if (i > 0 && compare(termOf(sorted[i - 1]!), termOf(o)) !== 0) rank = i;
    rankById.set(o, rank);
  });
  objectIds.forEach((o, i) => { objectRanks[i] = rankById.get(o)!; });
  const order = [...sids.keys()].sort((a, b) => rankById.get(objects[a]!)! - rankById.get(objects[b]!)! || sids[a]! - sids[b]!);
  return new RankColumn(Uint32Array.from(order, i => sids[i]!), Uint32Array.from(order, i => objects[i]!),
    Uint32Array.from(order, i => rankById.get(objects[i]!)!), objectIds, objectRanks);
}

function missing(o: number): never {
  throw new Error(`term ${o} is an object of the snapshot and in no dictionary row: the snapshot and the dictionary disagree`);
}

/** A merge sort that yields to the event loop every {@link YIELD_EVERY} merged items, so a large column never holds the loop. */
async function sortYielding(xs: number[], cmp: (a: number, b: number) => number): Promise<number[]> {
  let runs = xs.map(x => [x]);
  let merged = 0;
  while (runs.length > 1) {
    const next: number[][] = [];
    for (let i = 0; i < runs.length; i += RUNS_PER_MERGE) {
      const a = runs[i]!;
      const b = runs[i + 1];
      if (!b) { next.push(a); continue; }
      const out: number[] = [];
      let x = 0;
      let y = 0;
      while (x < a.length && y < b.length) out.push(cmp(a[x]!, b[y]!) <= 0 ? a[x++]! : b[y++]!);
      while (x < a.length) out.push(a[x++]!);
      while (y < b.length) out.push(b[y++]!);
      next.push(out);
      merged += out.length;
      if (merged >= YIELD_EVERY) { merged = 0; await yieldToEventLoop(); }
    }
    runs = next;
  }
  return runs[0] ?? [];
}
