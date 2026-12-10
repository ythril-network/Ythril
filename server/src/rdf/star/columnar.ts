/**
 * The columnar loop of the star evaluator (Q-961, slice S11b2; plan section "S11 design", S11b): the plain star shape answered straight
 * into a flat array of term ids, with no row array, no filter stage and no string key per row.
 *
 * ## The shape it answers
 *
 * {@link columnarShape} is the one test: a SELECT of one branch whose patterns are all star patterns on the star variable, each with a
 * constant object or its own variable (never the star variable, never a variable another pattern binds), with no filter, no OPTIONAL
 * group and no ORDER BY. Every field it does not check sends the plan to the general loop (`evaluate.ts`): a field added to the plan
 * later is the general loop's until this test is taught it.
 *
 * ## How a subject is answered
 *
 * Exactly as the general loop binds it (`bindSubject`): the patterns with a constant object first, in the plan's order, each keeping the
 * row once per stored form of the constant among the subject's objects; then the patterns that bind, in the plan's order, each multiplying
 * the rows by the subject's objects. A pattern read after the rows came to none is never read, as `extend` reads none. The rows come out
 * in the general loop's order: the constant's copies outermost, then the first binding pattern's objects, and so on.
 *
 * ## What it prevents
 *
 * - **Another answer than the general loop's.** The same candidates, the same rows in the same order, the same statements counted toward
 *   the cap, the same work toward the deadline and the yields (`count`, `work`, `yieldDue` of the evaluator's own bounds, called with the
 *   same amounts in the same order), the same stop after the subject that brought the answer to `stopAt` rows.
 * - **A string key per row under DISTINCT.** {@link DistinctCells} compares the canonical ids of a row's cells in an open-addressing table.
 */
import type { StarPlan } from './plan.js';
import type { Bitmap } from './bitmap.js';

/** How many answers the columnar loop gave since the process started (for the specs: which loop answered through the door). */
let answered = 0;
export const columnarAnswers = (): number => answered;

/** Whether `plan` has the shape the columnar loop answers (see the module docblock); any field not checked here means `false`. */
export function columnarShape(plan: StarPlan): boolean {
  if (plan.form !== 'select' || plan.order !== null || plan.filters.length > 0 || plan.branches.length !== 1) return false;
  const b = plan.branches[0]!;
  if (b.optionals.length > 0 || b.filters.length > 0 || b.patterns.length === 0) return false;
  const bound = new Set<string>([plan.star]);
  for (const p of b.patterns) {
    if (p.kind !== 'star' || p.subject.kind !== 'var' || p.subject.name !== plan.star || p.uses.rank) return false;
    if (p.object.kind === 'var') {
      if (bound.has(p.object.name)) return false;
      bound.add(p.object.name);
    } else if (p.object.kind !== 'iri' && p.object.kind !== 'literal') {
      return false;
    }
  }
  return true;
}

/** The evaluator's bounds, as the loop calls them (`evaluate.ts`'s `Bounds`). */
export interface LoopBounds {
  count(n: number): void;
  work(n: number): void;
  yieldDue(): boolean;
  maybeYield(): Promise<void>;
}

/** One plain star, compiled by the evaluator: its candidates, its patterns in the general loop's order, and what each answer column holds. */
export interface ColumnarJob {
  candidates: Bitmap;
  /** The patterns with a constant object: the predicate id (below 0: unknown) and the ids of the constant's stored forms. */
  checks: ReadonlyArray<{ p: number; ids: readonly number[]; once: boolean }>;
  /** The patterns that bind, by predicate id (below 0: unknown). */
  binds: readonly number[];
  /** Per answer column: {@link STAR_COLUMN}, a binding pattern's index into `binds`, or {@link UNBOUND_COLUMN}. */
  columns: readonly number[];
  objects(sid: number, p: number): Uint32Array;
  termOf(sid: number): number;
  /** DISTINCT: each row kept once by the canonical ids of its cells. */
  distinct: boolean;
  canonical(id: number): number;
  /** Stop after the subject that brings the kept rows to this many. */
  stopAt: number;
  bounds: LoopBounds;
  stats: { examined: number; rows: number };
}

export const STAR_COLUMN = -1;
export const UNBOUND_COLUMN = -2;
const UNBOUND = -1;
const FIRST_CAPACITY = 1_024;
const GROWTH = 2;

/** The kept rows: `rows` rows of `width` cells, row after row, in `cells` (longer than it needs). */
export interface ColumnarRows { cells: Int32Array; rows: number }

/** Answer `job`: every candidate subject's rows, kept as term ids, until the stop. */
export async function columnarRows(job: ColumnarJob): Promise<ColumnarRows> {
  const { checks, binds, columns, bounds, stats } = job;
  const width = columns.length;
  const seen = job.distinct ? new DistinctCells(width, job.canonical) : null;
  let cells = new Int32Array(Math.max(width, 1) * FIRST_CAPACITY);
  let kept = 0;
  const row = new Int32Array(width);
  const lists: Uint32Array[] = new Array<Uint32Array>(binds.length);
  const at = new Int32Array(binds.length);
  for (const sid of job.candidates.toArray()) {
    stats.examined++;
    let copies = 1;
    for (let i = 0; i < checks.length && copies > 0; i++) {
      const c = checks[i]!;
      if (c.p < 0) { copies = 0; break; }
      const objects = job.objects(sid, c.p);
      bounds.count(objects.length);
      copies *= copiesOf(objects, c.ids, c.once);
    }
    let rows = copies;
    for (let k = 0; k < binds.length && rows > 0; k++) {
      const p = binds[k]!;
      if (p < 0) { rows = 0; break; }
      const objects = job.objects(sid, p);
      bounds.count(objects.length);
      lists[k] = objects;
      rows *= objects.length;
    }
    bounds.work(rows);
    stats.rows += rows;
    if (rows > 0) {
      const term = job.termOf(sid);
      for (let copy = 0; copy < copies; copy++) {
        at.fill(0);
        // The binding patterns' objects as an odometer, the first pattern's the slowest: the general loop's order.
        for (;;) {
          for (let c = 0; c < width; c++) {
            const col = columns[c]!;
            row[c] = col === STAR_COLUMN ? term : col === UNBOUND_COLUMN ? UNBOUND : lists[col]![at[col]!]!;
          }
          if (seen === null || seen.add(row)) {
            if ((kept + 1) * width > cells.length) {
              const grown = new Int32Array(cells.length * GROWTH);
              grown.set(cells);
              cells = grown;
            }
            const base = kept * width;
            for (let c = 0; c < width; c++) cells[base + c] = row[c]!;
            kept++;
          }
          let k = binds.length - 1;
          while (k >= 0 && ++at[k]! >= lists[k]!.length) { at[k] = 0; k--; }
          if (k < 0) break;
        }
      }
    }
    if (kept >= job.stopAt) break;
    if (bounds.yieldDue()) await bounds.maybeYield();
  }
  answered++;
  return { cells, rows: kept };
}

/** Whether ascending `sorted` holds `x` (a binary search): the evaluator's test of a subject's objects. */
export const has = (sorted: Uint32Array, x: number): boolean => {
  let a = 0;
  let b = sorted.length;
  while (a < b) { const m = (a + b) >>> 1; if (sorted[m]! < x) a = m + 1; else b = m; }
  return a < sorted.length && sorted[a] === x;
};

/**
 * How many rows a constant object gives a subject whose ascending `objects` it is tested against: once per stored form of the constant the
 * subject holds (a plain string is stored with and without `xsd:string`). `once`: the constant is a type that entails (`plan.ts`
 * `PlanPattern.matched`, `ids` the matched types), and a subject that holds several of them answers once, as the existing engine answers
 * a statement it entails once per member and match. The one rule of the evaluator's four tests of a constant object, so none counts it its own way.
 */
export const copiesOf = (objects: Uint32Array, ids: readonly number[], once: boolean): number => {
  let n = 0;
  for (const id of ids) if (has(objects, id)) n++;
  return once && n > 1 ? 1 : n;
};

const HASH_SEED = 0x811c9dc5;
const HASH_PRIME = 0x01000193;
/** The high half folded onto the low, so the table's mask reads every bit of the hash. */
const HASH_FOLD = 16;
const MIN_SLOTS = 1_024;
/** The table grows when more than half its slots are taken. */
const LOAD_SHIFT = 1;

/** The rows kept so far under DISTINCT, by the canonical ids of their cells: one open-addressing table, no key string per row. */
class DistinctCells {
  /** Each slot: a kept row's index + 1, or 0. */
  private slots = new Int32Array(MIN_SLOTS);
  /** The canonical cells of the kept rows, row after row. */
  private canon: Int32Array;
  private size = 0;
  /** The canonical cells of the row asked about. */
  private readonly asked: Int32Array;

  constructor(private readonly width: number, private readonly canonical: (id: number) => number) {
    this.canon = new Int32Array(Math.max(width, 1) * MIN_SLOTS);
    this.asked = new Int32Array(width);
  }

  /** Whether `row` is new (and now kept); a plain string and its `xsd:string` form are one term. `row` itself is not changed. */
  add(row: Int32Array): boolean {
    const w = this.width;
    const asked = this.asked;
    for (let c = 0; c < w; c++) { const id = row[c]!; asked[c] = id < 0 ? id : this.canonical(id); }
    const h = this.hash(asked, 0);
    const mask = this.slots.length - 1;
    for (let at = h & mask; ; at = (at + 1) & mask) {
      const s = this.slots[at]!;
      if (s === 0) break;
      if (this.same(s - 1)) return false;
    }
    if ((this.size + 1) * w > this.canon.length) {
      const grown = new Int32Array(this.canon.length * GROWTH);
      grown.set(this.canon);
      this.canon = grown;
    }
    this.canon.set(asked, this.size * w);
    this.size++;
    if (this.size > this.slots.length >>> LOAD_SHIFT) this.rehash();
    else this.place(this.size - 1, h);
    return true;
  }

  private hash(cells: Int32Array, from: number): number {
    let h = HASH_SEED;
    for (let c = 0; c < this.width; c++) h = Math.imul(h ^ cells[from + c]!, HASH_PRIME);
    return (h ^ (h >>> HASH_FOLD)) >>> 0;
  }

  /** Whether kept row `index` has the asked row's canonical cells. */
  private same(index: number): boolean {
    const from = index * this.width;
    for (let c = 0; c < this.width; c++) if (this.canon[from + c] !== this.asked[c]) return false;
    return true;
  }

  private place(index: number, h: number): void {
    const mask = this.slots.length - 1;
    let at = h & mask;
    while (this.slots[at] !== 0) at = (at + 1) & mask;
    this.slots[at] = index + 1;
  }

  private rehash(): void {
    this.slots = new Int32Array(this.slots.length * GROWTH);
    for (let i = 0; i < this.size; i++) this.place(i, this.hash(this.canon, i * this.width));
  }
}
