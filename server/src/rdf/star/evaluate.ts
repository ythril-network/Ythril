/**
 * The star evaluator: a star plan (`plan.ts`, S3) answered from a star snapshot (`snapshot.ts`, S1) with exactly the rows Comunica gives
 * over the same data (Q-961, slice S4; design "Evaluation" and pick e; ideas picks B and C). Not yet called from the query path: the wiring
 * is the next slice, after the write counter lands.
 *
 * ## How a plan is answered
 *
 * 1. **Constants** (predicates, constant objects, anchored subjects, IRIs a filter compares with) are looked up in one dictionary read.
 * 2. **Candidates** per branch: the AND of the posting bitmaps of its star patterns with a constant object, of the subjects of each star
 *    pattern whose object an anchored pattern binds, and of the value-column ranges of its pushed filters (a temporal range widened by
 *    XSD's 14 hours on both columns). This only prunes to a superset; without any, the subjects of its first star pattern.
 * 3. **Rows** per candidate subject, bound exactly from the forward lists with bag semantics: a star pattern with a constant object keeps
 *    the row once per stored object it matches; a variable object already bound must be among the subject's objects; an unbound one
 *    multiplies the row by them. Anchored patterns are bound once per branch. A leaf hop reads the predicate's single-valued column when
 *    every subject has at most one object of it, else its forward list. OPTIONAL groups are left joins, in order. UNION branches are
 *    concatenated, the first branch's rows first.
 * 4. **Filters** run per row after the OPTIONAL groups (a FILTER's scope is its whole group): a pushed numeric comparison and `=` or `!=`
 *    against a constant IRI are tested here (by value, by id); every other filter is Comunica's own evaluator (`expressions.ts`). Its
 *    terms come from the snapshot's literal table when the filter only compares or computes values and the term is a number; a variable
 *    read only by `bound` gets a stand-in term; every other term is decoded in one batched dictionary read per chunk of rows.
 * 5. **ORDER BY.** A rank plan (one key, a star pattern's object, LIMIT) reads the predicate's rank column (`rank.ts`): when the walk is
 *    cheaper than binding every candidate, it walks the column in rank order and stops after OFFSET plus LIMIT rows that pass every filter;
 *    else it binds every candidate and sorts by rank. Any other ORDER BY decodes its key terms and sorts with Comunica's comparator.
 *    Without ORDER BY, a LIMIT stops the walk after OFFSET plus LIMIT rows.
 * 6. **Answer.** Projection, DISTINCT, OFFSET and LIMIT; then the names of the returned rows' terms in one batched dictionary read.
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
import { DataFactory } from 'n3';
import type { StarPlan, PlanBranch, PlanPattern, PlanTerm, PlanFilter, FilterPushed } from './plan.js';
import type { StarSnapshot, SnapshotRead, ColumnLiteral } from './snapshot.js';
import { Bitmap } from './bitmap.js';
import { literalValueOf, UNZONED_SPREAD_MS } from './literal-values.js';
import { starExpressions, type StarExpressions, type ExpressionRow } from './expressions.js';
import { rankColumn, type RankColumn } from './rank.js';
import type { StarDictionary } from './dictionary.js';
import { keysOfTerm } from '../triple-index/read.js';
import { SparqlRefusal, SPARQL_TOO_LARGE, SPARQL_TOO_MUCH_READ, timeoutRefusal } from '../sparql-refusal.js';
import { yieldToEventLoop } from '../../util/yield-to-event-loop.js';

export { spaceDictionary, type StarDictionary } from './dictionary.js';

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
const UNBOUND = -1;
/** Operators that read only a term's value, so a number rebuilt from the literal table answers as its stored form would. */
const VALUE_ONLY = new Set(['=', '!=', '<', '<=', '>', '>=', '+', '-', '*', '/', '&&', '||', '!', 'bound', 'in', 'notin']);
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const INTEGER_FAMILY = /#(?:integer|long|int|short|byte|nonNegativeInteger|positiveInteger|nonPositiveInteger|negativeInteger|unsignedLong|unsignedInt|unsignedShort|unsignedByte)$/;
const STAND_IN = DataFactory.namedNode('urn:x-ythril:star:bound');

/** A plan the evaluator cannot answer exactly (the wiring sends it to Comunica). */
export class StarUnsupported extends Error {
  constructor(readonly reason: 'order-expression') {
    super(`the star evaluator does not answer this plan: ${reason}`);
    this.name = 'StarUnsupported';
  }
}

export interface EvaluateOptions {
  /** Whether the reader holds the files right: without it the snapshot's F layer is never read. */
  files: boolean;
  dictionary: StarDictionary;
  /** Epoch milliseconds. */
  deadline: number;
  /** The most statements the answer may read; the next one refuses with `sparql_too_much_read`. */
  cap: number;
  /** The clock the deadline is read by; `Date.now` when absent. */
  now?: () => number;
}

export interface StarStats {
  /** Candidate subjects bound into rows. */
  examined: number;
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
}

export interface StarAnswer {
  variables: string[];
  /** Each row's terms in the order of `variables`; `undefined` is unbound. */
  rows: Array<Array<RDF.Term | undefined>>;
  /** An ASK's answer; `null` for a SELECT. */
  boolean: boolean | null;
  stats: StarStats;
}

type Row = number[];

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
    if (this.read > this.cap) {
      throw new SparqlRefusal(SPARQL_TOO_LARGE, SPARQL_TOO_MUCH_READ,
        `The query reads more than ${this.cap} statements of its space's index (sparql.maxIndexRowsRead), so nothing of it is answered: bind more of its patterns`);
    }
    this.work(n);
  }

  /** `n` units of work (statements read, rows bound): the deadline is read and the loop yielded to by it. */
  work(n: number): void {
    this.bound += n;
    this.sinceCheck += n;
    this.sinceYield += n;
    if (this.sinceCheck >= CHECK_EVERY) { this.sinceCheck = 0; this.check(); }
  }

  async maybeYield(): Promise<void> {
    if (this.sinceYield < YIELD_EVERY) return;
    this.sinceYield = 0;
    await yieldToEventLoop();
    this.check();
  }
}

// -------------------------------------------------------------------------------------------------------------------------------------
// Compiling a plan against the dictionary and the snapshot.

type CPattern =
  | { kind: 'const'; p: number; ids: number[] }
  | { kind: 'var'; p: number; slot: number; rankSite: boolean }
  | { kind: 'hop'; p: number; from: number; slot: number; single: Uint32Array | null };

type Test = (row: Row, terms: TermSource) => boolean | Promise<boolean>;
/** A compiled filter: its test, the slots whose terms it reads, and whether a number rebuilt from the literal table may stand for one. */
interface CFilter { test: Test; decodes: number[]; rebuilds: boolean }

interface CBranch {
  anchorRows: Row[];
  required: CPattern[];
  optionals: CPattern[][];
  filters: CFilter[];
  candidates: Bitmap;
}

/** The terms a Comunica filter reads: decoded ones by id, numbers rebuilt from the literal table. */
interface TermSource { decoded: Map<number, RDF.Term> }

const termKeyOf = (t: PlanTerm): string[] => {
  if (t.kind === 'iri') return [`I${t.value}`];
  if (t.kind === 'literal') {
    return keysOfTerm({ termType: 'Literal', value: t.value, language: t.language, datatype: { termType: 'NamedNode', value: t.datatype } } as Parameters<typeof keysOfTerm>[0]);
  }
  return [];
};

type Expr = Record<string, unknown>;
const isExpr = (e: unknown): e is Expr => e !== null && typeof e === 'object' && !Array.isArray(e);
const argsOf = (e: Expr): unknown[] => (Array.isArray(e['args']) ? e['args'] : []);
const termOfExpr = (e: unknown): Expr | null => (isExpr(e) && e['subType'] === 'term' && isExpr(e['term']) ? e['term'] : null);

/** Every variable an expression reads, and those it reads only as the direct argument of `bound`. */
function variablesOf(e: unknown): { all: Set<string>; presence: Set<string> } {
  const all = new Set<string>();
  const valued = new Set<string>();
  const walk = (x: unknown, inBound: boolean): void => {
    const t = termOfExpr(x);
    if (t !== null) {
      if (t['termType'] === 'Variable') { all.add(String(t['value'])); if (!inBound) valued.add(String(t['value'])); }
      return;
    }
    if (!isExpr(x)) return;
    const bound = x['subType'] === 'operator' && x['operator'] === 'bound';
    for (const a of argsOf(x)) walk(a, bound);
  };
  walk(e, false);
  return { all, presence: new Set([...all].filter(v => !valued.has(v))) };
}

/** Whether `e` uses only operators that read values (the literal table can stand in for the dictionary). */
function valueOnly(e: unknown): boolean {
  if (termOfExpr(e) !== null) return true;
  if (!isExpr(e) || e['subType'] !== 'operator' || typeof e['operator'] !== 'string' || !VALUE_ONLY.has(e['operator'].toLowerCase())) return false;
  return argsOf(e).every(valueOnly);
}

/** The constant IRIs of `=` and `!=` against a variable (the tests by id), in every filter of the plan. */
function idComparison(e: unknown): { op: '=' | '!='; variable: string; iri: string } | null {
  if (!isExpr(e) || e['subType'] !== 'operator' || (e['operator'] !== '=' && e['operator'] !== '!=')) return null;
  const [a, b] = argsOf(e).map(termOfExpr);
  if (!a || !b) return null;
  const op = e['operator'] as '=' | '!=';
  if (a['termType'] === 'Variable' && b['termType'] === 'NamedNode') return { op, variable: String(a['value']), iri: String(b['value']) };
  if (b['termType'] === 'Variable' && a['termType'] === 'NamedNode') return { op, variable: String(b['value']), iri: String(a['value']) };
  return null;
}

/** A number of the literal table as a term, when its text can be rebuilt from its value (an integer in range, a finite plain decimal). */
function rebuilt(l: ColumnLiteral | null): RDF.Term | null {
  if (l === null || l.kind !== 'numeric' || !Number.isFinite(l.value)) return null;
  const text = String(l.value);
  if (INTEGER_FAMILY.test(l.datatype) && !Number.isSafeInteger(l.value)) return null;
  if (l.datatype === `${XSD}decimal` && /e/i.test(text)) return null;
  return DataFactory.literal(text, DataFactory.namedNode(l.datatype));
}

const has = (sorted: Uint32Array, x: number): boolean => {
  let a = 0;
  let b = sorted.length;
  while (a < b) { const m = (a + b) >>> 1; if (sorted[m]! < x) a = m + 1; else b = m; }
  return a < sorted.length && sorted[a] === x;
};

/** The comparison of a pushed numeric filter, tested on the literal table's value. */
function numericTest(op: FilterPushed['op'], bound: number): (v: number) => boolean {
  switch (op) {
    case '<': return v => v < bound;
    case '<=': return v => v <= bound;
    case '>': return v => v > bound;
    case '>=': return v => v >= bound;
    default: return v => v === bound;
  }
}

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
  snapshot: StarSnapshot;
  read: SnapshotRead;
  ids: Map<string, number>;
  slots: Map<string, number>;
  expressions: StarExpressions;
  bounds: Bounds;
  stats: StarStats;
}

const idOf = (ctx: Context, key: string): number => ctx.ids.get(key) ?? UNBOUND;
const slotOf = (ctx: Context, name: string): number => ctx.slots.get(name)!;

async function compileFilter(ctx: Context, f: PlanFilter): Promise<CFilter> {
  const pushed = f.pushed;
  if (pushed !== null && pushed.column === 'numeric') {
    const slot = slotOf(ctx, pushed.variable);
    const v = literalValueOf(pushed.value.value, pushed.value.datatype);
    const passes = numericTest(pushed.op, v?.value ?? NaN);
    return {
      decodes: [], rebuilds: true,
      test: (row) => {
        const l = row[slot]! >= 0 ? ctx.snapshot.literalOf(row[slot]!) : null;
        return l !== null && l.kind === 'numeric' && passes(l.value);
      },
    };
  }
  const byId = idComparison(f.expression);
  if (byId !== null) {
    const slot = slotOf(ctx, byId.variable);
    const id = idOf(ctx, `I${byId.iri}`);
    // An unbound variable is a type error, so false; a bound one equals the IRI only by its id (an IRI is one key).
    return { decodes: [], rebuilds: true, test: (row) => row[slot]! >= 0 && (byId.op === '=' ? row[slot] === id : row[slot] !== id) };
  }
  const { all, presence } = variablesOf(f.expression);
  const values = valueOnly(f.expression);
  const vars = [...all].map(name => ({ name, slot: slotOf(ctx, name), presence: presence.has(name) }));
  const evaluate = await ctx.expressions.test(f.expression);
  const termAt = (id: number, terms: TermSource): RDF.Term | null => (values ? rebuilt(ctx.snapshot.literalOf(id)) : null) ?? terms.decoded.get(id) ?? null;
  return {
    decodes: vars.filter(v => !v.presence).map(v => v.slot), rebuilds: values,
    test: (row, terms) => {
      const bindings = new Map<string, RDF.Term>();
      for (const v of vars) {
        const id = row[v.slot]!;
        if (id < 0) continue;
        const term = v.presence ? STAND_IN : termAt(id, terms);
        if (term === null) throw new Error(`term ${id} of ?${v.name} was not decoded for its filter`);
        bindings.set(v.name, term);
      }
      return evaluate(bindings as ExpressionRow);
    },
  };
}

function compilePattern(ctx: Context, pat: PlanPattern): CPattern {
  const p = idOf(ctx, `I${pat.predicate}`);
  if (pat.kind === 'hop') {
    const from = slotOf(ctx, (pat.subject as { name: string }).name);
    const slot = slotOf(ctx, (pat.object as { name: string }).name);
    return { kind: 'hop', p, from, slot, single: p >= 0 ? ctx.read.single(p) : null };
  }
  if (pat.object.kind === 'var') return { kind: 'var', p, slot: slotOf(ctx, pat.object.name), rankSite: pat.uses.rank };
  return { kind: 'const', p, ids: termKeyOf(pat.object).map(k => idOf(ctx, k)).filter(id => id >= 0) };
}

async function compileBranch(ctx: Context, b: PlanBranch): Promise<CBranch> {
  const width = ctx.slots.size;
  const starSlot = slotOf(ctx, ctx.plan.star);
  // Anchored patterns: bound once, their rows crossed.
  let anchorRows: Row[] = [new Array<number>(width).fill(UNBOUND)];
  const anchoredValues = new Map<string, number[]>();
  for (const pat of b.patterns.filter(x => x.kind === 'anchored')) {
    const s = ctx.snapshot.sidOf(idOf(ctx, `I${(pat.subject as { value: string }).value}`));
    const p = idOf(ctx, `I${pat.predicate}`);
    const objects = s >= 0 && p >= 0 ? [...ctx.read.objects(s, p)] : [];
    ctx.bounds.count(objects.length);
    const name = (pat.object as { name: string }).name;
    anchoredValues.set(name, objects);
    const slot = slotOf(ctx, name);
    anchorRows = anchorRows.flatMap(r => objects.map(o => { const x = r.slice(); x[slot] = o; return x; }));
  }
  const required = [
    ...b.patterns.filter(x => x.kind === 'star').map(x => compilePattern(ctx, x)),
    ...b.patterns.filter(x => x.kind === 'hop').map(x => compilePattern(ctx, x)),
  ];
  const optionals = b.optionals.map(g => g.map(x => compilePattern(ctx, x)));
  const filters = await Promise.all(b.filters.map(f => compileFilter(ctx, f)));

  // Candidates: the AND of every constraint the snapshot answers.
  const held: { bm: Bitmap | null } = { bm: null };
  const and = (bm: Bitmap): void => { held.bm = held.bm === null ? bm : held.bm.and(bm); };
  for (const pat of b.patterns.filter(x => x.kind === 'star')) {
    const p = idOf(ctx, `I${pat.predicate}`);
    if (p < 0) { and(new Bitmap()); continue; }
    if (pat.object.kind !== 'var') {
      const ids = termKeyOf(pat.object).map(k => idOf(ctx, k)).filter(id => id >= 0);
      and(ids.map(id => ctx.read.subjects(p, id)).reduce((x, y) => x.or(y), new Bitmap()));
    } else if (anchoredValues.has(pat.object.name)) {
      and(anchoredValues.get(pat.object.name)!.map(o => ctx.read.subjects(p, o)).reduce((x, y) => x.or(y), new Bitmap()));
    }
  }
  for (const f of b.filters) {
    if (f.pushed === null) continue;
    const pat = b.patterns[f.pushed.pattern]!;
    const p = idOf(ctx, `I${pat.predicate}`);
    const range = rangeOf(f.pushed);
    if (p < 0 || range === null) { and(new Bitmap()); continue; }
    if (f.pushed.column === 'numeric') and(ctx.read.numeric(p)?.between(range[0], range[1]) ?? new Bitmap());
    else {
      const t = ctx.read.temporal(p);
      and(t === null ? new Bitmap() : t.zoned.between(range[0], range[1]).or(t.unzoned.between(range[0], range[1])));
    }
  }
  if (held.bm === null) {
    const first = b.patterns.find(x => x.kind === 'star')!;
    const p = idOf(ctx, `I${first.predicate}`);
    held.bm = p >= 0 ? ctx.read.subjectsWith(p) : new Bitmap();
  }
  const candidates = anchorRows.length === 0 ? new Bitmap() : held.bm;
  for (const r of anchorRows) r[starSlot] = UNBOUND;
  return { anchorRows, required, optionals, filters, candidates };
}

// -------------------------------------------------------------------------------------------------------------------------------------
// Binding rows.

/** `rows` extended by `pat` for star subject `sid`; `key` restricts the rank site's object to one value. */
function extend(ctx: Context, rows: Row[], pat: CPattern, sid: number, key: number): Row[] {
  if (rows.length === 0 || pat.p < 0) return [];
  if (pat.kind === 'hop') {
    const out: Row[] = [];
    for (const row of rows) {
      const hs = ctx.snapshot.sidOf(row[pat.from]!);
      if (hs < 0) continue;
      let objects: ArrayLike<number>;
      if (pat.single !== null) {
        ctx.stats.hopColumn++;
        const v = pat.single[hs]!;
        objects = v === 0 ? [] : [v - 1];
      } else {
        ctx.stats.hopForward++;
        objects = ctx.read.objects(hs, pat.p);
      }
      ctx.bounds.count(objects.length);
      for (let i = 0; i < objects.length; i++) { const x = row.slice(); x[pat.slot] = objects[i]!; out.push(x); }
    }
    return out;
  }
  const objects = ctx.read.objects(sid, pat.p);
  ctx.bounds.count(objects.length);
  if (pat.kind === 'const') {
    // Once per stored object the constant matches (a plain string is stored with and without xsd:string).
    const n = pat.ids.filter(id => has(objects, id)).length;
    if (n === 0) return [];
    return n === 1 ? rows : rows.flatMap(r => Array.from({ length: n }, () => r.slice()));
  }
  const allowed = pat.rankSite && key >= 0 ? (has(objects, key) ? Uint32Array.of(key) : new Uint32Array(0)) : objects;
  const out: Row[] = [];
  for (const row of rows) {
    const bound = row[pat.slot]!;
    if (bound >= 0) { if (has(allowed, bound)) out.push(row); continue; }
    for (let i = 0; i < allowed.length; i++) { const x = row.slice(); x[pat.slot] = allowed[i]!; out.push(x); }
  }
  return out;
}

/** The rows of branch `b` for star subject `sid` before its filters. */
function bindSubject(ctx: Context, b: CBranch, sid: number, key: number): Row[] {
  const starSlot = slotOf(ctx, ctx.plan.star);
  const term = ctx.snapshot.termOf(sid);
  let rows = b.anchorRows.map(r => { const x = r.slice(); x[starSlot] = term; return x; });
  for (const pat of b.required) rows = extend(ctx, rows, pat, sid, key);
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
  return rows;
}

/** The rows of `rows` (each with its branch's filters) that pass every filter, the outer ones too, in order. */
async function passing(ctx: Context, rows: Array<[Row, CFilter[]]>, outer: CFilter[], dictionary: StarDictionary): Promise<Row[]> {
  const terms: TermSource = { decoded: new Map() };
  const need = new Set<number>();
  for (const [row, filters] of rows) {
    for (const f of [...filters, ...outer]) {
      for (const slot of f.decodes) {
        const id = row[slot]!;
        if (id >= 0 && !(f.rebuilds && rebuilt(ctx.snapshot.literalOf(id)) !== null)) need.add(id);
      }
    }
  }
  if (need.size > 0) {
    terms.decoded = await dictionary.termsOf([...need]);
    ctx.stats.filterDecoded += need.size;
  }
  const out: Row[] = [];
  for (const [row, filters] of rows) {
    let ok = true;
    for (const f of [...filters, ...outer]) if (!(await f.test(row, terms))) { ok = false; break; }
    if (ok) out.push(row);
  }
  return out;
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
      for (const k of termKeyOf(p.object)) keys.add(k);
    }
    for (const f of b.filters) filterIris(f.expression);
  }
  for (const f of plan.filters) filterIris(f.expression);
  return [...keys];
}

/** Answer `plan` from `snapshot` for one reader (the module docblock gives the steps). */
export async function evaluateStar(plan: StarPlan, snapshot: StarSnapshot, opts: EvaluateOptions): Promise<StarAnswer> {
  const bounds = new Bounds(opts.cap, opts.deadline, opts.now ?? Date.now);
  bounds.check();
  if (plan.order !== null && plan.order.keys.some(k => k.variable === null)) throw new StarUnsupported('order-expression');
  const stats: StarStats = { examined: 0, read: 0, work: 0, decoded: 0, filterDecoded: 0, hopColumn: 0, hopForward: 0, walked: false };
  const ctx: Context = {
    plan, snapshot, read: snapshot.read(opts.files), ids: await opts.dictionary.idsOf(constantKeys(plan)), slots: slotsOf(plan),
    expressions: await starExpressions(), bounds, stats,
  };
  bounds.check();
  const branches = await Promise.all(plan.branches.map(b => compileBranch(ctx, b)));
  const outer = await Promise.all(plan.filters.map(f => compileFilter(ctx, f)));
  const projected = plan.variables.map(v => slotOf(ctx, v));
  const needed = plan.form === 'ask' ? 1 : plan.limit === null ? Infinity : plan.offset + plan.limit;
  const decodes = branches.some(b => b.filters.some(f => f.decodes.length > 0)) || outer.some(f => f.decodes.length > 0);

  // Rows that passed, in answer order. DISTINCT keeps the first of each projection: as they come when they come in answer order (no
  // ORDER BY, or the rank walk), else after the sort.
  const out: Row[] = [];
  const seen = new Set<string>();
  let dedupeAsTheyCome = true;
  const keep = (rows: Row[]): void => {
    for (const r of rows) {
      if (plan.distinct && dedupeAsTheyCome) {
        const k = projected.map(s => r[s]).join(',');
        if (seen.has(k)) continue;
        seen.add(k);
      }
      out.push(r);
    }
  };
  /** Bind `subjects` ([branch, sid, key] in walk order) in chunks, keep what passes; stop at `stopAt` kept rows. */
  async function walk(subjects: Iterable<[number, number, number]>, stopAt: number): Promise<void> {
    let pending: Array<[Row, CFilter[]]> = [];
    let chunk = decodes ? FIRST_CHUNK : 1;
    let inChunk = 0;
    const flush = async (): Promise<void> => {
      keep(await passing(ctx, pending, outer, opts.dictionary));
      pending = [];
      inChunk = 0;
      if (decodes) chunk = Math.min(LAST_CHUNK, chunk * CHUNK_GROWTH);
    };
    for (const [bi, sid, key] of subjects) {
      const b = branches[bi]!;
      stats.examined++;
      for (const row of bindSubject(ctx, b, sid, key)) pending.push([row, b.filters]);
      if (++inChunk >= chunk) { await flush(); if (out.length >= stopAt) return; }
      await bounds.maybeYield();
    }
    if (pending.length > 0) await flush();
  }

  const order = plan.order;
  const rank = order?.mode === 'rank' && order.rank !== undefined ? order : null;
  const rankPredicate = rank ? idOf(ctx, `I${rank.rank!.predicate}`) : UNBOUND;
  const starKey = rank !== null && plan.branches.every(b => b.patterns.some(p => p.uses.rank && p.kind === 'star'));
  const candidateCount = branches.reduce((n, b) => n + b.candidates.cardinality(), 0);
  let column: RankColumn | null = null;
  if (rank !== null && rankPredicate >= 0) column = await rankColumn(snapshot, opts.files, rankPredicate, opts.dictionary);
  bounds.check();

  const everyCandidate = function* (): Generator<[number, number, number]> {
    for (let bi = 0; bi < branches.length; bi++) for (const sid of branches[bi]!.candidates.toArray()) yield [bi, sid, UNBOUND];
  };

  if (column !== null && starKey && needed * column.length < WALK_GAIN * candidateCount * candidateCount) {
    stats.walked = true;
    const descending = rank!.keys[0]!.descending;
    const col = column;
    const inRankOrder = function* (): Generator<[number, number, number]> {
      for (let n = 0; n < col.length; n++) {
        const i = descending ? col.length - 1 - n : n;
        const sid = col.sids[i]!;
        bounds.count(1);
        for (let bi = 0; bi < branches.length; bi++) if (branches[bi]!.candidates.has(sid)) yield [bi, sid, col.objects[i]!];
      }
    };
    await walk(inRankOrder(), needed);
  } else {
    dedupeAsTheyCome = order === null;
    await walk(everyCandidate(), order === null ? needed : Infinity);
    if (order !== null) {
      await sortRows(ctx, out, column, opts.dictionary);
      if (plan.distinct) {
        const sorted = out.splice(0, out.length);
        dedupeAsTheyCome = true;
        keep(sorted);
      }
    }
  }

  const sliced = plan.form === 'ask' ? out : out.slice(plan.offset, plan.limit === null ? undefined : plan.offset + plan.limit);
  stats.read = bounds.read;
  stats.work = bounds.bound;
  if (plan.form === 'ask') return { variables: [], rows: [], boolean: sliced.length > 0, stats };
  const ids = new Set<number>();
  for (const r of sliced) for (const s of projected) if (r[s]! >= 0) ids.add(r[s]!);
  const names = ids.size > 0 ? await opts.dictionary.termsOf([...ids]) : new Map<number, RDF.Term>();
  stats.decoded = ids.size;
  const termOf = (id: number): RDF.Term | undefined => {
    if (id < 0) return undefined;
    const t = names.get(id);
    if (t === undefined) throw new Error(`term ${id} of the answer is in no dictionary row: the snapshot and the dictionary disagree`);
    return t;
  };
  return { variables: plan.variables, rows: sliced.map(r => projected.map(s => termOf(r[s]!))), boolean: null, stats };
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
  for (const r of rows) for (const k of keys) if (r[k.slot]! >= 0 && rebuilt(ctx.snapshot.literalOf(r[k.slot]!)) === null) ids.add(r[k.slot]!);
  const decoded = ids.size > 0 ? await dictionary.termsOf([...ids]) : new Map<number, RDF.Term>();
  ctx.stats.filterDecoded += ids.size;
  const termAt = (id: number): RDF.Term | undefined => (id < 0 ? undefined : rebuilt(ctx.snapshot.literalOf(id)) ?? decoded.get(id));
  rows.sort((a, b) => {
    for (const k of keys) {
      const c = ctx.expressions.compare(termAt(a[k.slot]!), termAt(b[k.slot]!));
      if (c !== 0) return k.sign * c;
    }
    return 0;
  });
}
