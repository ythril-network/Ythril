/**
 * The star evaluator: a star plan (`plan.ts`, S3) answered from a star snapshot (`snapshot.ts`, S1) with exactly the rows Comunica gives
 * over the same data (Q-961, slice S4; design "Evaluation" and pick e; ideas picks B and C). Called from the query path by `engine.ts`
 * (S2), only over a snapshot at the index's write counter.
 *
 * ## How a plan is answered
 *
 * 1. **Constants** (predicates, constant objects, anchored subjects, IRIs a filter compares with) are looked up in the snapshot's own
 *    dictionary (`dictionary.ts`, S4b): a warm query sends nothing to the database.
 * 2. **Candidates** per branch: the AND of the posting bitmaps of its star patterns with a constant object, of the subjects of each star
 *    pattern whose object an anchored pattern binds (by both stored forms of each value), and of the value-column ranges of its pushed
 *    filters (a temporal range widened by XSD's 14 hours on both columns) and of its filters comparing a star pattern's number with a number
 *    of the anchored values (`?sim < (?orig + 120)`: one range per anchored row, S4c), of the objects of an anchored pattern whose object is
 *    the star variable (S10), and of the subjects that reach, through a star object, a holder of a hop's constant object (`?s :a ?o . ?o :b
 *    :K`: the subjects of (:a, o) for each o of (:b, :K), skipped when those holders are far more than the candidates, S10). This only
 *    prunes to a superset; without any, the subjects of its first star pattern.
 * 3. **Rows** per candidate subject, bound exactly from the forward lists with bag semantics: a star pattern with a constant object keeps
 *    the row once per stored object it matches; a variable object already bound must be among the subject's objects, once for each stored
 *    form of its term (a plain string and the same string typed `xsd:string` are one term, as Comunica joins them); an unbound one
 *    multiplies the row by them. Anchored patterns are bound once per branch; one with a constant object (a gate) multiplies the branch's
 *    rows by its matches and empties the branch without one; one whose object is the star variable is never crossed into the rows. A hop
 *    with a constant object keeps the row once per stored form of the constant its subject holds, after the patterns that bind and before
 *    the leaf hops, and once on the anchored rows when an anchored pattern binds its subject. A planned pattern no step takes throws
 *    `StarUnsupported('plan-pattern')`, so the query goes to Comunica. A leaf hop reads the predicate's single-valued column when
 *    every subject has at most one object of it, else its forward list. OPTIONAL groups are left joins, in order. UNION branches are
 *    concatenated, the first branch's rows first. Patterns that only test (a constant object, an object an anchored pattern binds) run
 *    first, on the shared anchored rows; a filter the evaluator answers itself (a pushed range, `=` by id, numbers alone) also runs as
 *    soon as a required pattern has bound every variable it reads, so a row it drops is never extended (S4b). It runs again after the
 *    OPTIONAL groups, so its answer is the one its scope gives.
 * 4. **Filters** run per row after the OPTIONAL groups (a FILTER's scope is its whole group): a pushed numeric comparison and `=` or `!=`
 *    against a constant IRI are tested here (by value, by id); so is a filter over integers and decimals alone (arithmetic, comparisons,
 *    `&&`, `||`, `!`), with SPARQL's error rules, and a row whose operand is any other term goes to Comunica. Every other filter is
 *    Comunica's own evaluator (`expressions.ts`). Its terms come from the snapshot's literal table when the filter only compares or
 *    computes values and the term is a number; a variable read only by `bound` gets a stand-in term, one read only by `lang`,
 *    `datatype`, `isIRI`, `isLiteral` or `isBlank` a stand-in of its kind, language and datatype (S4b); every other term is decoded in
 *    one batched dictionary read per chunk of rows. A compiled filter is kept per snapshot by its text and the slots of its variables,
 *    at most {@link FILTERS_KEPT}, so a repeated query compiles nothing. When no filter reads a decoded term, each row is tested as it is
 *    bound and only a test that answers with a promise is awaited: the walk awaits nothing per subject (S11a). A plain star (one branch,
 *    star patterns alone, no filter, OPTIONAL or ORDER BY: `columnarShape`) is bound by the columnar loop (`columnar.ts`, S11b2) straight
 *    into projected term ids, with the same rows, reads, work and stop as the walk below, and no row array per row.
 * 5. **ORDER BY.** A rank plan (one key, a star pattern's object, LIMIT) reads the predicate's rank column (`rank.ts`): when the walk is
 *    cheaper than binding every candidate, it walks the column in rank order and stops after OFFSET plus LIMIT rows that pass every filter;
 *    else it binds every candidate and sorts by rank. Any other ORDER BY decodes its key terms and sorts with Comunica's comparator.
 *    Without ORDER BY, a LIMIT stops the walk after OFFSET plus LIMIT rows, and the door's row bound (`bound`) after OFFSET plus bound + 1
 *    answer rows (counted after DISTINCT): enough for the door to refuse the answer `sparql_too_many_results`, as the existing engine
 *    stops at bound + 1 rows, so an answer past both the row bound and the read cap is refused for its rows on both paths (S11a).
 * 6. **Answer.** Projection, DISTINCT, OFFSET and LIMIT; then the names of the returned rows' terms in one batched dictionary read, or,
 *    asked with `ids` (the door, S11b1), the rows as term ids beside the snapshot's dictionary, no name read (`answer-bytes.ts`).
 *    DISTINCT compares a term's canonical id, so a plain string and its `xsd:string` form are one term, as Comunica has them. Either loop
 *    hands its rows over as projected term ids (`answerOf`); the distinct ids they name are counted by one bit per id.
 *
 * ## Bounds
 *
 * Every statement read from a forward list or a column counts toward `cap` (as the stored-index path counts rows toward
 * `sparql.maxIndexRowsRead`): the statement after it refuses with `413 sparql_too_much_read`. The deadline is read before the first row
 * and every {@link CHECK_EVERY} statements: past it, `503 sparql_timeout`. Every {@link YIELD_EVERY} statements the walk yields to the
 * event loop.
 *
 * ## What it prevents
 *
 * - **A fast wrong answer.** Pruning never decides a row: every row is bound from the forward lists and tested by every filter.
 * - **A file statement read without the files right**: the snapshot's one `read(files)` door, asked once per answer.
 * - **A decode per row**: names are read once per answer, for the returned rows only.
 */
import type * as RDF from '@rdfjs/types';
import type { StarPlan, PlanBranch, PlanPattern, PlanTerm, FilterPushed } from './plan.js';
import type { StarView, SnapshotRead } from './snapshot.js';
import { Bitmap } from './bitmap.js';
import { literalValueOf, UNZONED_SPREAD_MS } from './literal-values.js';
import { starExpressions, type StarExpressions } from './expressions.js';
import { rankColumn, type RankColumn } from './rank.js';
import type { StarDictionary } from './dictionary.js';
import type { StarIds } from './answer-bytes.js';
import { columnarShape, columnarRows, has, copiesOf, STAR_COLUMN, UNBOUND_COLUMN, type ColumnarJob } from './columnar.js';
import { filterOf, anchoredRanges, variablesOf, idComparison, rebuilt, standsIn, type CFilter, type FilterScope, type Row, type TermSource } from './filters.js';
import { keysOfTerm } from '../triple-index/read.js';
import { indexReadCapRefusal, timeoutRefusal } from '../sparql-refusal.js';
import { yieldToEventLoop } from '../../util/yield-to-event-loop.js';

export type { StarDictionary } from './dictionary.js';
export { FILTERS_KEPT } from './filters.js';

/** Units of work (statements read, rows bound) between two readings of the deadline. */
export const CHECK_EVERY = 256;
/** Units of work between two yields to the event loop. */
export const YIELD_EVERY = 512;
/** Candidate subjects bound between two filter stages when a filter needs decoded terms (the first chunk; it doubles up to the last). */
const FIRST_CHUNK = 16;
const LAST_CHUNK = 1_024;
const CHUNK_GROWTH = 2;
/** How much cheaper a column entry is to skip than a candidate is to bind: the rank walk is taken when it scans less than this buys. */
const WALK_GAIN = 16;
/** A pushed range wider than this many times the candidates already held is not made a bitmap (its filter tests each row anyway). */
const RANGE_GAIN = 8;
/** An anchored range of at most this many entries is always made a bitmap: it costs less than the candidates it cuts. */
const WIDE_RANGE = 4_096;
/** A flat bitset's word: 32 sids. */
const WORD_BITS = 32;
const WORD_SHIFT = 5;
const WORD_MASK = 31;
const UNBOUND = -1;

/** A plan the evaluator cannot answer exactly (the wiring sends it to Comunica). */
export class StarUnsupported extends Error {
  /** `order-expression`: an ORDER BY key that is no variable; `plan-pattern`: a planned pattern no step of the branch compiler consumes. */
  constructor(readonly reason: 'order-expression' | 'plan-pattern') {
    super(`the star evaluator does not answer this plan: ${reason}`);
    this.name = 'StarUnsupported';
  }
}

export interface EvaluateOptions {
  /** Whether the reader holds the files right: without it the snapshot's F layer is never read. */
  files: boolean;
  /** The dictionary constants and names are read from: the snapshot's own when absent (a test wraps it to count its reads). */
  dictionary?: StarDictionary;
  /** Epoch milliseconds. */
  deadline: number;
  /** The most statements the answer may read; the next one refuses with `sparql_too_much_read`. */
  cap: number;
  /** The clock the deadline is read by; `Date.now` when absent. */
  now?: () => number;
  /**
   * The door's row bound (`sparql.maxResults`, or the request's `limit`). Without ORDER BY the walk stops once the answer holds bound + 1
   * rows (counted after DISTINCT, and after OFFSET): enough for the door to refuse it, as the existing engine stops at bound + 1 rows.
   * Absent: no bound.
   */
  bound?: number;
  /**
   * Answer a SELECT with term ids (S11b1, the door's ask): no name is read; the door meters and writes the rows from each id's stored key
   * (`answer-bytes.ts`). Absent: the rows are decoded to RDF/JS terms.
   */
  ids?: boolean;
}

export interface StarStats {
  /** Candidate subjects bound into rows. */
  examined: number;
  /** Rows bound, before the filters run. */
  rows: number;
  /** Filter stages run over a chunk of rows (a batched decode, then the tests): none when no filter reads a decoded term. */
  flushes: number;
  /** Statements read from forward lists and columns. */
  read: number;
  /** Units of work: statements read and rows bound (what the deadline and the yields are counted by). */
  work: number;
  /** Terms decoded for the answer's rows. */
  decoded: number;
  /** Terms decoded for filters. */
  filterDecoded: number;
  /** Leaf-hop bindings read from a single-valued column, and from a forward list. */
  hopColumn: number;
  hopForward: number;
  /** Whether a rank column was walked in rank order. */
  walked: boolean;
  /** Whether the columnar loop answered (`columnar.ts`, S11b2): a plain star, bound straight into term ids. */
  columnar: boolean;
}

export interface StarAnswer {
  variables: string[];
  /** Each row's terms in the order of `variables`; `undefined` is unbound. */
  rows: Array<Array<RDF.Term | undefined>>;
  /** Asked with `ids`: the rows as term ids beside the snapshot's dictionary (`rows` is then empty); else `null`. */
  ids: StarIds | null;
  /** An ASK's answer; `null` for a SELECT. */
  boolean: boolean | null;
  stats: StarStats;
}

/** The statement count, the cap and the deadline of one answer. */
class Bounds {
  read = 0;
  bound = 0;
  private sinceCheck = 0;
  private sinceYield = 0;
  constructor(private readonly cap: number, private readonly deadline: number, private readonly now: () => number) {}

  check(): void { if (this.now() > this.deadline) throw timeoutRefusal(); }

  /** `n` statements read: counted toward the cap, and as work. */
  count(n: number): void {
    this.read += n;
    // The stored index's own refusal (S2): a query refused on either path is refused with the same body.
    if (this.read > this.cap) throw indexReadCapRefusal(this.cap);
    this.work(n);
  }

  /** `n` units of work (statements read, rows bound): the deadline is read and the loop yielded to by it. */
  work(n: number): void {
    this.bound += n;
    this.sinceCheck += n;
    this.sinceYield += n;
    if (this.sinceCheck >= CHECK_EVERY) { this.sinceCheck = 0; this.check(); }
  }

  /** Whether the walk owes the event loop a turn: test this before awaiting {@link maybeYield}, so a walk awaits nothing in between. */
  yieldDue(): boolean { return this.sinceYield >= YIELD_EVERY; }

  async maybeYield(): Promise<void> {
    if (!this.yieldDue()) return;
    this.sinceYield = 0;
    await yieldToEventLoop();
    this.check();
  }
}

// -------------------------------------------------------------------------------------------------------------------------------------
// Compiling a plan against the dictionary and the snapshot.

type CPattern =
  | { kind: 'const'; p: number; ids: number[]; once: boolean }
  | { kind: 'var'; p: number; slot: number; rankSite: boolean }
  | { kind: 'hop'; p: number; from: number; slot: number; single: Uint32Array | null }
  /** A hop with a constant object (S10): tests the hop subject's forward list, once per stored form of the constant it holds. */
  | { kind: 'hop-const'; p: number; from: number; ids: number[]; once: boolean };

interface CBranch {
  anchorRows: Row[];
  required: CPattern[];
  /** How many leading patterns of `required` only test (bind nothing): run on the anchored rows before they are copied. */
  checks: number;
  optionals: CPattern[][];
  filters: CFilter[];
  /** The early tests ready before the first required pattern (index 0) and after each (index i + 1): see {@link CFilter.early}. */
  earlyAt: CFilter[][];
  candidates: Bitmap;
}

const termKeyOf = (t: PlanTerm): string[] => {
  if (t.kind === 'iri') return [`I${t.value}`];
  if (t.kind === 'literal') {
    return keysOfTerm({ termType: 'Literal', value: t.value, language: t.language, datatype: { termType: 'NamedNode', value: t.datatype } } as Parameters<typeof keysOfTerm>[0]);
  }
  return [];
};

/** The range of a pushed filter: [lo, hi] of the value column, a superset of the subjects whose value passes. */
function rangeOf(f: FilterPushed): [number, number] | null {
  const v = literalValueOf(f.value.value, f.value.datatype);
  if (v === null) return null;
  const spread = v.kind === 'temporal' ? UNZONED_SPREAD_MS : 0;
  switch (f.op) {
    case '<': case '<=': return [-Infinity, v.value + spread];
    case '>': case '>=': return [v.value - spread, Infinity];
    default: return [v.value - spread, v.value + spread];
  }
}

interface Context {
  plan: StarPlan;
  /** The snapshot at the answer's counter (S13b1: patched by the writes after it): every read of statements and subjects goes through it. */
  view: StarView;
  read: SnapshotRead;
  ids: Map<string, number>;
  slots: Map<string, number>;
  expressions: StarExpressions;
  /** What the filters are compiled against (`filters.ts`). */
  scope: FilterScope;
  bounds: Bounds;
  stats: StarStats;
}

const idOf = (ctx: Context, key: string): number => ctx.ids.get(key) ?? UNBOUND;
const slotOf = (ctx: Context, name: string): number => ctx.slots.get(name)!;

/** The keys a pattern's constant object is looked up by: its stored forms, or, for a type that entails, the address of each type it matches. */
const objectKeysOf = (pat: PlanPattern): string[] => (pat.matched !== undefined ? pat.matched.map(iri => `I${iri}`) : termKeyOf(pat.object));

/** The ids of a pattern's constant object the dictionary holds (a plain string and its `xsd:string` form are two; a type that entails, each matched type); none for an unknown one. */
const idsOfConstant = (ctx: Context, pat: PlanPattern): number[] => objectKeysOf(pat).map(k => idOf(ctx, k)).filter(id => id >= 0);

/** A star or hop pattern compiled; any other kind is a plan this evaluator does not answer. */
function compilePattern(ctx: Context, pat: PlanPattern): CPattern {
  const p = idOf(ctx, `I${pat.predicate}`);
  if (pat.kind === 'hop' && pat.subject.kind === 'var') {
    const from = slotOf(ctx, pat.subject.name);
    if (pat.object.kind !== 'var') return { kind: 'hop-const', p, from, ids: idsOfConstant(ctx, pat), once: pat.matched !== undefined };
    return { kind: 'hop', p, from, slot: slotOf(ctx, pat.object.name), single: p >= 0 ? ctx.read.single(p) : null };
  }
  if (pat.kind !== 'star') throw new StarUnsupported('plan-pattern');
  if (pat.object.kind === 'var') return { kind: 'var', p, slot: slotOf(ctx, pat.object.name), rankSite: pat.uses.rank };
  return { kind: 'const', p, ids: idsOfConstant(ctx, pat), once: pat.matched !== undefined };
}

async function compileBranch(ctx: Context, b: PlanBranch): Promise<CBranch> {
  const width = ctx.slots.size;
  const starSlot = slotOf(ctx, ctx.plan.star);
  // Every planned pattern must be taken by one step below; one left over (a kind this evaluator does not know) sends the query to Comunica.
  const consumed = new Set<PlanPattern>();
  const take = (xs: PlanPattern[]): PlanPattern[] => { for (const x of xs) consumed.add(x); return xs; };
  // Anchored patterns: bound once, their rows crossed. A gate (a constant object) multiplies the rows by its matches, and empties them
  // without one. One whose object is the star variable is never crossed: its objects are the only candidates (S10).
  let anchorRows: Row[] = [new Array<number>(width).fill(UNBOUND)];
  const anchoredNames: string[] = [];
  let starAnchors: Bitmap | null = null;
  for (const pat of take(b.patterns.filter(x => x.kind === 'anchored'))) {
    const s = pat.subject.kind === 'iri' ? ctx.view.sidOf(idOf(ctx, `I${pat.subject.value}`)) : UNBOUND;
    const p = idOf(ctx, `I${pat.predicate}`);
    const objects = s >= 0 && p >= 0 ? ctx.read.objects(s, p) : new Uint32Array(0);
    ctx.bounds.count(objects.length);
    if (pat.object.kind !== 'var') {
      const n = copiesOf(objects, idsOfConstant(ctx, pat), pat.matched !== undefined);
      anchorRows = n === 0 ? [] : n === 1 ? anchorRows : anchorRows.flatMap(r => Array.from({ length: n }, () => r.slice()));
      continue;
    }
    const name = pat.object.name;
    if (name === ctx.plan.star) {
      const sids = Bitmap.from(Array.from(objects, o => ctx.view.sidOf(o)).filter(sid => sid >= 0));
      starAnchors = starAnchors === null ? sids : starAnchors.and(sids);
      continue;
    }
    anchoredNames.push(name);
    const slot = slotOf(ctx, name);
    anchorRows = anchorRows.flatMap(r => Array.from(objects, o => { const x = r.slice(); x[slot] = o; return x; }));
  }
  const stars = take(b.patterns.filter(x => x.kind === 'star'));
  const hops = b.patterns.filter(x => x.kind === 'hop');
  const isConstHop = (x: PlanPattern): boolean => x.object.kind !== 'var';
  // A hop with a constant object from an anchored variable is tested once, on the anchored rows (the LUBM Q7 shape).
  const fromAnchor = (x: PlanPattern): boolean => x.subject.kind === 'var' && anchoredNames.includes(x.subject.name);
  for (const pat of take(hops.filter(x => isConstHop(x) && fromAnchor(x)))) anchorRows = extend(ctx, anchorRows, compilePattern(ctx, pat), UNBOUND, UNBOUND);
  // The values each anchored variable keeps on the rows that are left.
  const anchoredValues = new Map<string, number[]>();
  for (const name of anchoredNames) {
    const slot = slotOf(ctx, name);
    anchoredValues.set(name, [...new Set(anchorRows.map(r => r[slot]!))]);
  }
  // Checks first: a star pattern with a constant object, or whose object an anchored pattern binds, binds nothing new, so it is tested
  // on the anchored rows before they are copied for the subject; then the patterns that bind, then the hops with a constant object
  // (they bind nothing either), then the leaf hops.
  const isCheck = (x: PlanPattern): boolean => x.object.kind !== 'var' || anchoredValues.has(x.object.name);
  const checks = stars.filter(isCheck);
  const constHops = take(hops.filter(x => isConstHop(x) && !fromAnchor(x)));
  const required = [
    ...checks.map(x => compilePattern(ctx, x)),
    ...stars.filter(x => !isCheck(x)).map(x => compilePattern(ctx, x)),
    ...constHops.map(x => compilePattern(ctx, x)),
    ...take(hops.filter(x => !isConstHop(x))).map(x => compilePattern(ctx, x)),
  ];
  for (const pat of b.patterns) if (!consumed.has(pat)) throw new StarUnsupported('plan-pattern');
  const optionals = b.optionals.map(g => g.map(x => compilePattern(ctx, x)));
  const filters = await Promise.all(b.filters.map(f => filterOf(ctx.scope, f)));
  // Each early test at the first point where every slot it reads is bound: by an anchored pattern or the star, or by a required pattern.
  const bound = new Set<number>([starSlot, ...[...anchoredValues.keys()].map(name => slotOf(ctx, name))]);
  const earlyAt: CFilter[][] = [];
  const waiting = filters.filter(f => f.early !== undefined);
  const settle = (): void => {
    const ready = waiting.filter(f => f.reads.every(s => bound.has(s)));
    earlyAt.push(ready);
    for (const f of ready) waiting.splice(waiting.indexOf(f), 1);
  };
  settle();
  for (const pat of required) {
    if (pat.kind !== 'const' && pat.kind !== 'hop-const') bound.add(pat.slot);
    settle();
  }

  // Candidates: the AND of every constraint the snapshot answers.
  const held: { bm: Bitmap | null } = { bm: null };
  const and = (bm: Bitmap): void => { held.bm = held.bm === null ? bm : held.bm.and(bm); };
  // An anchored star variable: only the subjects the anchored pattern names (first, so the width gates below compare with them).
  if (starAnchors !== null) and(starAnchors);
  for (const pat of b.patterns.filter(x => x.kind === 'star')) {
    const p = idOf(ctx, `I${pat.predicate}`);
    if (p < 0) { and(new Bitmap()); continue; }
    if (pat.object.kind !== 'var') {
      const ids = idsOfConstant(ctx, pat);
      and(ids.map(id => ctx.read.subjects(p, id)).reduce((x, y) => x.or(y), new Bitmap()));
    } else if (anchoredValues.has(pat.object.name)) {
      // Each value by both of its stored forms.
      const forms = anchoredValues.get(pat.object.name)!.flatMap(o => { const twin = ctx.view.dictionary.twinOf(o); return twin >= 0 ? [o, twin] : [o]; });
      and(forms.map(o => ctx.read.subjects(p, o)).reduce((x, y) => x.or(y), new Bitmap()));
    }
  }
  for (const f of b.filters) {
    if (f.pushed === null) continue;
    const pat = b.patterns[f.pushed.pattern]!;
    const p = idOf(ctx, `I${pat.predicate}`);
    const range = rangeOf(f.pushed);
    if (p < 0 || range === null) { and(new Bitmap()); continue; }
    const [lo, hi] = range;
    const columns = f.pushed.column === 'numeric' ? [ctx.read.numeric(p)] : (() => { const t = ctx.read.temporal(p); return t === null ? [null] : [t.zoned, t.unzoned]; })();
    if (columns.every(c => c === null)) { and(new Bitmap()); continue; }
    // A range far wider than the candidates already held prunes little and costs its whole width: its filter tests each row anyway.
    const width = columns.reduce((n, c) => n + (c?.count(lo, hi) ?? 0), 0);
    if (held.bm !== null && width > RANGE_GAIN * held.bm.cardinality()) continue;
    and(columns.map(c => c?.between(lo, hi) ?? new Bitmap()).reduce((x, y) => x.or(y)));
  }
  // A filter comparing a star pattern's value with a number of the anchored values is a range on that value's column once they are known.
  const anchoredSlots = new Set<number>([...anchoredValues.keys()].map(name => slotOf(ctx, name)));
  const ranged = anchoredRanges(ctx.view, name => slotOf(ctx, name), b.filters.map(f => f.expression), anchoredSlots, anchorRows);
  for (const [variable, ranges] of ranged) {
    const pat = stars.find(x => x.object.kind === 'var' && x.object.name === variable);
    if (pat === undefined) continue;
    const p = idOf(ctx, `I${pat.predicate}`);
    const column = p >= 0 ? ctx.read.numeric(p) : null;
    // Every value the comparisons keep is a number, so a predicate with no number has no row.
    if (column === null) { and(new Bitmap()); continue; }
    const width = ranges.reduce((n, [lo, hi]) => n + column.count(lo, hi), 0);
    if (held.bm !== null && width > RANGE_GAIN * held.bm.cardinality() && width > WIDE_RANGE) continue;
    and(ranges.map(([lo, hi]) => column.between(lo, hi)).reduce((x, y) => x.or(y), new Bitmap()));
  }
  // A hop with a constant object (`?s :a ?o . ?o :b :K`): the subjects that hold (:a, o) for an o that holds (:b, :K). Skipped when the
  // holders of (:b, :K) are far more than the candidates already held, as a wide range is; each row is tested exactly anyway.
  for (const pat of constHops) {
    const p = idOf(ctx, `I${pat.predicate}`);
    const holders = p < 0 ? new Bitmap() : idsOfConstant(ctx, pat).map(id => ctx.read.subjects(p, id)).reduce((x, y) => x.or(y), new Bitmap());
    const width = holders.cardinality();
    if (held.bm !== null && width > RANGE_GAIN * held.bm.cardinality() && width > WIDE_RANGE) continue;
    const from = (pat.subject as { name: string }).name;
    for (const site of stars.filter(x => x.object.kind === 'var' && x.object.name === from)) {
      const a = idOf(ctx, `I${site.predicate}`);
      const reached: number[] = [];
      if (a >= 0) holders.forEach(o => ctx.read.subjects(a, ctx.view.termOf(o)).forEach(sid => { reached.push(sid); }));
      and(Bitmap.from(reached));
    }
  }
  if (held.bm === null) {
    const first = b.patterns.find(x => x.kind === 'star')!;
    const p = idOf(ctx, `I${first.predicate}`);
    held.bm = p >= 0 ? ctx.read.subjectsWith(p) : new Bitmap();
  }
  const candidates = anchorRows.length === 0 ? new Bitmap() : held.bm;
  return { anchorRows, required, checks: checks.length, optionals, filters, earlyAt, candidates };
}

// -------------------------------------------------------------------------------------------------------------------------------------
// Binding rows.

/** `rows` extended by `pat` for star subject `sid`; `key` restricts the rank site's object to one value. */
function extend(ctx: Context, rows: Row[], pat: CPattern, sid: number, key: number): Row[] {
  if (rows.length === 0 || pat.p < 0) return [];
  if (pat.kind === 'hop-const') {
    // Once per stored form of the constant among the hop subject's objects, as a constant star object is (twins, language keys).
    const out: Row[] = [];
    for (const row of rows) {
      const hs = ctx.view.sidOf(row[pat.from]!);
      if (hs < 0) continue;
      const objects = ctx.read.objectsView(hs, pat.p);
      ctx.bounds.count(objects.length);
      const n = copiesOf(objects, pat.ids, pat.once);
      for (let k = 0; k < n; k++) out.push(k === 0 ? row : row.slice());
    }
    return out;
  }
  if (pat.kind === 'hop') {
    const out: Row[] = [];
    for (const row of rows) {
      const hs = ctx.view.sidOf(row[pat.from]!);
      if (hs < 0) continue;
      let objects: ArrayLike<number>;
      if (pat.single !== null) {
        ctx.stats.hopColumn++;
        const v = pat.single[hs]!;
        objects = v === 0 ? [] : [v - 1];
      } else {
        ctx.stats.hopForward++;
        objects = ctx.read.objectsView(hs, pat.p);
      }
      ctx.bounds.count(objects.length);
      for (let i = 0; i < objects.length; i++) { const x = row.slice(); x[pat.slot] = objects[i]!; out.push(x); }
    }
    return out;
  }
  const objects = ctx.read.objectsView(sid, pat.p);
  ctx.bounds.count(objects.length);
  if (pat.kind === 'const') {
    // Once per stored object the constant matches (a plain string is stored with and without xsd:string).
    const n = copiesOf(objects, pat.ids, pat.once);
    if (n === 0) return [];
    return n === 1 ? rows : rows.flatMap(r => Array.from({ length: n }, () => r.slice()));
  }
  const allowed = pat.rankSite && key >= 0 ? (has(objects, key) ? Uint32Array.of(key) : new Uint32Array(0)) : objects;
  const out: Row[] = [];
  for (const row of rows) {
    const bound = row[pat.slot]!;
    if (bound >= 0) {
      // A bound term meets each stored form of itself: the row stays once per form among the subject's objects (a plain string and the
      // same string typed xsd:string are one term, as Comunica's join has them).
      const twin = ctx.view.dictionary.twinOf(bound);
      const n = (has(allowed, bound) ? 1 : 0) + (twin >= 0 && has(allowed, twin) ? 1 : 0);
      if (n > 0) out.push(row);
      if (n > 1) out.push(row.slice());
      continue;
    }
    for (let i = 0; i < allowed.length; i++) { const x = row.slice(); x[pat.slot] = allowed[i]!; out.push(x); }
  }
  return out;
}

/** The rows of `rows` no early test of `tests` drops (each row keeps its full test for later). */
function earlyKept(rows: Row[], tests: CFilter[]): Row[] {
  if (tests.length === 0 || rows.length === 0) return rows;
  return rows.filter(r => tests.every(f => f.early!(r)));
}

/** The rows of branch `b` for star subject `sid` before its filters (rows an early test drops are never extended). */
function bindSubject(ctx: Context, b: CBranch, sid: number, key: number): Row[] {
  const starSlot = slotOf(ctx, ctx.plan.star);
  const term = ctx.view.termOf(sid);
  // The checks keep or drop the shared anchored rows (never written); the survivors are copied with the subject.
  let rows = b.anchorRows;
  for (let i = 0; i < b.checks; i++) rows = earlyKept(extend(ctx, rows, b.required[i]!, sid, key), b.earlyAt[i + 1]!);
  rows = earlyKept(rows.map(r => { const x = r.slice(); x[starSlot] = term; return x; }), b.earlyAt[0]!);
  for (let i = b.checks; i < b.required.length; i++) rows = earlyKept(extend(ctx, rows, b.required[i]!, sid, key), b.earlyAt[i + 1]!);
  for (const group of b.optionals) {
    const next: Row[] = [];
    for (const row of rows) {
      let ext = [row];
      for (const pat of group) ext = extend(ctx, ext, pat, sid, UNBOUND);
      if (ext.length === 0) next.push(row); else next.push(...ext);
    }
    rows = next;
  }
  ctx.bounds.work(rows.length);
  ctx.stats.rows += rows.length;
  return rows;
}

/**
 * The rows of `rows` (each with its filter lists: its branch's, then the outer ones) that pass every filter, in order, after one batched
 * decode of the terms the filters read. One filter stage: counted in `flushes`.
 */
async function passing(ctx: Context, rows: Array<[Row, CFilter[][]]>, dictionary: StarDictionary): Promise<Row[]> {
  ctx.stats.flushes++;
  const terms: TermSource = { decoded: new Map() };
  const need = new Set<number>();
  for (const [row, lists] of rows) {
    for (const list of lists) {
      for (const f of list) {
        if (f.settled?.(row)) continue;
        for (const v of f.vars) {
          const id = row[v.slot]!;
          if (id >= 0 && !standsIn(ctx.view, v.need, id)) need.add(id);
        }
      }
    }
  }
  if (need.size > 0) {
    terms.decoded = await dictionary.termsOf([...need]);
    ctx.stats.filterDecoded += need.size;
  }
  const out: Row[] = [];
  for (const [row, lists] of rows) {
    const ok = passes(row, lists, terms);
    if (ok === true || (ok !== false && await ok)) out.push(row);
  }
  return out;
}

/**
 * Whether `row` passes every filter of `lists`, in order: a boolean when every test answered at once, so the caller awaits nothing;
 * a promise only from the first test that answered with one (Comunica's evaluator), which is awaited with the tests after it.
 */
function passes(row: Row, lists: CFilter[][], terms: TermSource): boolean | Promise<boolean> {
  for (let l = 0; l < lists.length; l++) {
    const list = lists[l]!;
    for (let i = 0; i < list.length; i++) {
      const r = list[i]!.test(row, terms);
      if (r === false) return false;
      if (r !== true) return passesAfter(r, row, lists, l, i + 1, terms);
    }
  }
  return true;
}

/** {@link passes} from the test of `lists[l][i - 1]`, whose answer `first` is a promise. */
async function passesAfter(first: Promise<boolean>, row: Row, lists: CFilter[][], l: number, i: number, terms: TermSource): Promise<boolean> {
  if (!(await first)) return false;
  for (let at = i; l < lists.length; l++, at = 0) {
    const list = lists[l]!;
    for (; at < list.length; at++) {
      const r = list[at]!.test(row, terms);
      if (!(typeof r === 'boolean' ? r : await r)) return false;
    }
  }
  return true;
}

// -------------------------------------------------------------------------------------------------------------------------------------
// The answer.

/** Every variable name the plan mentions, each a slot of a row. */
function slotsOf(plan: StarPlan): Map<string, number> {
  const names = new Set<string>([plan.star, ...plan.variables]);
  const term = (t: PlanTerm): void => { if (t.kind === 'var') names.add(t.name); };
  for (const b of plan.branches) {
    for (const p of [...b.patterns, ...b.optionals.flat()]) { term(p.subject); term(p.object); }
    for (const f of b.filters) for (const v of variablesOf(f.expression).all) names.add(v);
  }
  for (const f of plan.filters) for (const v of variablesOf(f.expression).all) names.add(v);
  for (const k of plan.order?.keys ?? []) if (k.variable !== null) names.add(k.variable);
  return new Map([...names].map((n, i) => [n, i]));
}

/** Every key the plan's constants are looked up by. */
function constantKeys(plan: StarPlan): string[] {
  const keys = new Set<string>();
  const filterIris = (e: unknown): void => { const c = idComparison(e); if (c) keys.add(`I${c.iri}`); };
  for (const b of plan.branches) {
    for (const p of [...b.patterns, ...b.optionals.flat()]) {
      keys.add(`I${p.predicate}`);
      if (p.subject.kind === 'iri') keys.add(`I${p.subject.value}`);
      for (const k of objectKeysOf(p)) keys.add(k);
    }
    for (const f of b.filters) filterIris(f.expression);
  }
  for (const f of plan.filters) filterIris(f.expression);
  return [...keys];
}

/**
 * Answer `plan` from `view` for one reader (the module docblock gives the steps). Every read goes through the view, the filters' too
 * (S13b2): its subjects, dictionary and literal table hold what the writes after its snapshot added, which the snapshot's lack.
 */
export async function evaluateStar(plan: StarPlan, view: StarView, opts: EvaluateOptions): Promise<StarAnswer> {
  const bounds = new Bounds(opts.cap, opts.deadline, opts.now ?? Date.now);
  bounds.check();
  if (plan.order !== null && plan.order.keys.some(k => k.variable === null)) throw new StarUnsupported('order-expression');
  const stats: StarStats = { examined: 0, rows: 0, flushes: 0, read: 0, work: 0, decoded: 0, filterDecoded: 0, hopColumn: 0, hopForward: 0, walked: false, columnar: false };
  const dictionary = opts.dictionary ?? view.dictionary;
  const constants = await dictionary.idsOf(constantKeys(plan));
  const slots = slotsOf(plan);
  const expressions = await starExpressions();
  const scope: FilterScope = { snapshot: view, expressions, slotOf: name => slots.get(name)!, idOf: key => constants.get(key) ?? UNBOUND };
  const ctx: Context = { plan, view, read: view.read(opts.files), ids: constants, slots, expressions, scope, bounds, stats };
  bounds.check();
  const branches = await Promise.all(plan.branches.map(b => compileBranch(ctx, b)));
  const outer = await Promise.all(plan.filters.map(f => filterOf(ctx.scope, f)));
  const projected = plan.variables.map(v => slotOf(ctx, v));
  // The answer rows the walk needs: OFFSET plus LIMIT, and without ORDER BY at most bound + 1 after the offset, which is enough for the
  // door to refuse an answer past its row bound (an ordered answer is ordered whole first).
  const pastBound = plan.order === null && opts.bound !== undefined ? opts.bound + 1 : Infinity;
  const needed = plan.form === 'ask' ? 1 : plan.offset + Math.min(plan.limit ?? Infinity, pastBound);
  const decodes = [...branches.flatMap(b => b.filters), ...outer].some(f => f.vars.some(v => v.need !== 'presence'));
  /** Each branch's filter lists as a row is tested: its own, then the outer ones. */
  const listsOf = branches.map(b => [b.filters, outer]);
  /** A term's canonical id: DISTINCT counts one term stored in two forms once. */
  const canonical = (id: number): number => (id < 0 ? id : view.dictionary.canonicalOf(id));

  // Rows that passed, in answer order. DISTINCT keeps the first of each projection: as they come when they come in answer order (no
  // ORDER BY, or the rank walk), else after the sort.
  const out: Row[] = [];
  const seen = new Set<string>();
  let dedupeAsTheyCome = true;
  const keepOne = (r: Row): void => {
    if (plan.distinct && dedupeAsTheyCome) {
      const k = projected.map(s => canonical(r[s]!)).join(',');
      if (seen.has(k)) return;
      seen.add(k);
    }
    out.push(r);
  };
  const keep = (rows: Row[]): void => { for (const r of rows) keepOne(r); };
  /**
   * Bind `subjects` ([branch, sid, key] in walk order), keep what passes; stop at `stopAt` kept rows (kept rows are answer rows: after
   * DISTINCT). When no filter reads a decoded term each row is tested as it is bound and the stop is read after each subject; only a
   * test that answers with a promise is awaited (S11a: an awaited stage per subject cost Q14 a fifth of its time). Otherwise rows are
   * bound in chunks that grow from {@link FIRST_CHUNK} to {@link LAST_CHUNK} subjects, each decoded in one batch, the stop read after each.
   */
  async function walk(subjects: Iterable<[number, number, number]>, stopAt: number): Promise<void> {
    if (!decodes) {
      // Every term a filter reads stands in or comes from the literal table: nothing is decoded.
      const terms: TermSource = { decoded: new Map() };
      for (const [bi, sid, key] of subjects) {
        const lists = listsOf[bi]!;
        stats.examined++;
        for (const row of bindSubject(ctx, branches[bi]!, sid, key)) {
          const ok = passes(row, lists, terms);
          if (ok === true || (ok !== false && await ok)) keepOne(row);
        }
        if (out.length >= stopAt) return;
        if (bounds.yieldDue()) await bounds.maybeYield();
      }
      return;
    }
    let pending: Array<[Row, CFilter[][]]> = [];
    let chunk = FIRST_CHUNK;
    let inChunk = 0;
    const flush = async (): Promise<void> => {
      keep(await passing(ctx, pending, dictionary));
      pending = [];
      inChunk = 0;
      chunk = Math.min(LAST_CHUNK, chunk * CHUNK_GROWTH);
    };
    for (const [bi, sid, key] of subjects) {
      const lists = listsOf[bi]!;
      stats.examined++;
      for (const row of bindSubject(ctx, branches[bi]!, sid, key)) pending.push([row, lists]);
      if (++inChunk >= chunk) { await flush(); if (out.length >= stopAt) return; }
      if (bounds.yieldDue()) await bounds.maybeYield();
    }
    if (pending.length > 0) await flush();
  }

  const order = plan.order;
  const rank = order?.mode === 'rank' && order.rank !== undefined ? order : null;
  const rankPredicate = rank ? idOf(ctx, `I${rank.rank!.predicate}`) : UNBOUND;
  const starKey = rank !== null && plan.branches.every(b => b.patterns.some(p => p.uses.rank && p.kind === 'star'));
  const candidateCount = branches.reduce((n, b) => n + b.candidates.cardinality(), 0);
  let column: RankColumn | null = null;
  // None when the writes after the snapshot changed the predicate (S13b1): the walk is off and the rows are sorted.
  if (rank !== null && rankPredicate >= 0) column = await rankColumn(view, opts.files, rankPredicate, dictionary);
  bounds.check();
  const job = columnarShape(plan) ? columnarJobOf(ctx, branches[0]!, projected, canonical, needed) : null;

  const everyCandidate = function* (): Generator<[number, number, number]> {
    for (let bi = 0; bi < branches.length; bi++) for (const sid of branches[bi]!.candidates.toArray()) yield [bi, sid, UNBOUND];
  };

  if (column !== null && starKey && needed * column.length < WALK_GAIN * candidateCount * candidateCount) {
    stats.walked = true;
    const descending = rank!.keys[0]!.descending;
    const col = column;
    // Each branch's candidates as a flat bitset over the sids: the walk asks it once per column entry, most of which it skips.
    const members = branches.map(b => {
      const words = new Uint32Array(Math.ceil(view.subjectCount / WORD_BITS));
      b.candidates.forEach(sid => { words[sid >>> WORD_SHIFT]! |= 1 << (sid & WORD_MASK); });
      return words;
    });
    const inRankOrder = function* (): Generator<[number, number, number]> {
      for (let n = 0; n < col.length; n++) {
        const i = descending ? col.length - 1 - n : n;
        const sid = col.sids[i]!;
        bounds.count(1);
        for (let bi = 0; bi < members.length; bi++) if ((members[bi]![sid >>> WORD_SHIFT]! & (1 << (sid & WORD_MASK))) !== 0) yield [bi, sid, col.objects[i]!];
      }
    };
    await walk(inRankOrder(), needed);
  } else if (job !== null) {
    // S11b2: a plain star, bound straight into term ids, sliced as the general loop's rows are.
    stats.columnar = true;
    const found = await columnarRows(job);
    const width = projected.length;
    const first = Math.min(plan.offset, found.rows);
    const end = plan.limit === null ? found.rows : Math.min(found.rows, plan.offset + plan.limit);
    return answerOf(found.cells.slice(first * width, end * width), end - first);
  } else {
    dedupeAsTheyCome = order === null;
    await walk(everyCandidate(), order === null ? needed : Infinity);
    if (order !== null) {
      await sortRows(ctx, out, column, dictionary);
      if (plan.distinct) {
        const sorted = out.splice(0, out.length);
        dedupeAsTheyCome = true;
        keep(sorted);
      }
    }
  }

  if (plan.form === 'ask') {
    stats.read = bounds.read;
    stats.work = bounds.bound;
    return { variables: [], rows: [], ids: null, boolean: out.length > 0, stats };
  }
  const sliced = out.slice(plan.offset, plan.limit === null ? undefined : plan.offset + plan.limit);
  const width = projected.length;
  const cells = new Int32Array(sliced.length * width);
  sliced.forEach((r, i) => { for (let c = 0; c < width; c++) cells[i * width + c] = r[projected[c]!]!; });
  return answerOf(cells, sliced.length);

  /**
   * The answer of `rows` projected rows of term ids (`cells`, row after row): as ids beside the snapshot's own dictionary when the door
   * asks (S11b1: it meters and writes from them, no name read), else decoded in one batched read of the distinct ids they name.
   */
  async function answerOf(cells: Int32Array, rows: number): Promise<StarAnswer> {
    stats.read = bounds.read;
    stats.work = bounds.bound;
    const named = distinctIds(cells);
    stats.decoded = named.length;
    if (opts.ids === true) return { variables: plan.variables, rows: [], ids: { cells, rows, dictionary: view.dictionary }, boolean: null, stats };
    const names = named.length > 0 ? await dictionary.termsOf(named) : new Map<number, RDF.Term>();
    const termOf = (id: number): RDF.Term | undefined => {
      if (id < 0) return undefined;
      const t = names.get(id);
      if (t === undefined) throw new Error(`term ${id} of the answer is in no dictionary row: the snapshot and the dictionary disagree`);
      return t;
    };
    // `projected.length`, not the tail's `width`: the columnar branch answers before the tail declares it.
    const w = projected.length;
    return { variables: plan.variables, rows: Array.from({ length: rows }, (_, r) => Array.from({ length: w }, (_, c) => termOf(cells[r * w + c]!))), ids: null, boolean: null, stats };
  }
}

/**
 * The columnar loop's job for branch `b` of a plain star (`columnarShape`): its constant patterns, then its binding ones, in the order the
 * general loop extends them, and each projected slot's column. `null` when the compiled branch is not that (the general loop answers).
 */
function columnarJobOf(ctx: Context, b: CBranch, projected: number[], canonical: (id: number) => number, stopAt: number): ColumnarJob | null {
  const checks = b.required.slice(0, b.checks).flatMap(c => (c.kind === 'const' ? [{ p: c.p, ids: c.ids, once: c.once }] : []));
  const binds = b.required.slice(b.checks).flatMap(c => (c.kind === 'var' ? [c] : []));
  if (checks.length + binds.length !== b.required.length || b.anchorRows.length !== 1) return null;
  const starSlot = slotOf(ctx, ctx.plan.star);
  const columns = projected.map(s => {
    if (s === starSlot) return STAR_COLUMN;
    const k = binds.findIndex(x => x.slot === s);
    return k >= 0 ? k : UNBOUND_COLUMN;
  });
  return {
    candidates: b.candidates, checks, binds: binds.map(x => x.p), columns,
    objects: (sid, p) => ctx.read.objectsView(sid, p), termOf: sid => ctx.view.termOf(sid),
    distinct: ctx.plan.distinct, canonical, stopAt, bounds: ctx.bounds, stats: ctx.stats,
  };
}

/** The distinct ids at or above 0 of `cells`, in the order of first sight: one bit per id up to the highest, no set of numbers. */
function distinctIds(cells: Int32Array): number[] {
  let top = -1;
  for (let i = 0; i < cells.length; i++) if (cells[i]! > top) top = cells[i]!;
  const seen = new Uint32Array(top < 0 ? 0 : (top >>> WORD_SHIFT) + 1);
  const out: number[] = [];
  for (let i = 0; i < cells.length; i++) {
    const id = cells[i]!;
    if (id < 0) continue;
    const bit = 1 << (id & WORD_MASK);
    if ((seen[id >>> WORD_SHIFT]! & bit) !== 0) continue;
    seen[id >>> WORD_SHIFT]! |= bit;
    out.push(id);
  }
  return out;
}

/** Sort `rows` in place by the plan's ORDER BY: by rank when a rank column is given, else by Comunica's comparator over decoded keys. */
async function sortRows(ctx: Context, rows: Row[], column: RankColumn | null, dictionary: StarDictionary): Promise<void> {
  const keys = ctx.plan.order!.keys.map(k => ({ slot: slotOf(ctx, k.variable!), sign: k.descending ? -1 : 1 }));
  if (column !== null && keys.length === 1) {
    const { slot, sign } = keys[0]!;
    const rankAt = (r: Row): number => (r[slot]! >= 0 ? column.rankOf(r[slot]!) : -1);
    rows.sort((a, b) => sign * (rankAt(a) - rankAt(b)));
    return;
  }
  const ids = new Set<number>();
  for (const r of rows) for (const k of keys) if (r[k.slot]! >= 0 && rebuilt(ctx.view.literalOf(r[k.slot]!)) === null) ids.add(r[k.slot]!);
  const decoded = ids.size > 0 ? await dictionary.termsOf([...ids]) : new Map<number, RDF.Term>();
  ctx.stats.filterDecoded += ids.size;
  const termAt = (id: number): RDF.Term | undefined => (id < 0 ? undefined : rebuilt(ctx.view.literalOf(id)) ?? decoded.get(id));
  rows.sort((a, b) => {
    for (const k of keys) {
      const c = ctx.expressions.compare(termAt(a[k.slot]!), termAt(b[k.slot]!));
      if (c !== 0) return k.sign * c;
    }
    return 0;
  });
}
