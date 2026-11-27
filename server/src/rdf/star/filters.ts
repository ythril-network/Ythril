/**
 * A star plan's FILTER expressions compiled into tests over the evaluator's rows of term ids (Q-961, slices S4 and S4b), moved out of
 * `evaluate.ts` along its seam: the evaluator binds rows, this module says which rows a filter keeps.
 *
 * ## The question it answers
 *
 * "Does this row pass this filter, and which of its terms must be decoded for the answer?" for one filter of a plan, compiled once per
 * snapshot, filter text and slots of its variables ({@link filterOf}, at most {@link FILTERS_KEPT} kept per snapshot).
 *
 * ## The tests
 *
 * - **Pushed numeric ranges** and **`=` or `!=` against a constant IRI** are answered here, by value and by id.
 * - **Numbers alone** (integers and decimals, arithmetic, comparisons, `&&`, `||`, `!`) are answered here with SPARQL's error rules
 *   (17.2, 17.3): an unbound variable and a division by zero are errors; `&&` is false when either side is false, `||` true when either
 *   is true, else an error on either side is the answer. A row whose operand is any other term goes to Comunica.
 * - **Every other filter** is Comunica's own evaluator (`expressions.ts`), on terms that are decoded or stand in for them: a number
 *   rebuilt from the literal table when the filter reads only values, a constant for a variable read only by `bound`, and a term of the
 *   same kind, language and datatype, built from the dictionary's codes, for a variable read only by `lang`, `datatype`, `isIRI`,
 *   `isLiteral` or `isBlank`.
 *
 * ## What it prevents
 *
 * - **A filter compiled per query**: the cache above, keyed by what the compiled test depends on; a filter that reads the clock or draws
 *   a random value is compiled for each answer.
 * - **A decode for a language or a datatype**: the stand-ins above.
 * - **A second semantics where it cannot be checked**: only integers and decimals are computed here; a double, a float, a string or a
 *   date goes to Comunica.
 */
import type * as RDF from '@rdfjs/types';
import { DataFactory } from 'n3';
import type { PlanFilter, FilterPushed } from './plan.js';
import type { StarSnapshot, ColumnLiteral } from './snapshot.js';
import { literalValueOf, INTEGER_DATATYPES, type LiteralValue } from './literal-values.js';
import { unstable, type StarExpressions, type ExpressionRow } from './expressions.js';
import { TERM_IRI, TERM_LITERAL } from './dictionary.js';
import { LruMap } from '../../util/lru-map.js';

/** A row: one term id per slot of the plan's variables, -1 where unbound. */
export type Row = number[];

/** What compiling a filter reads of the query: the snapshot, Comunica's evaluators, and the plan's slots and constants. */
export interface FilterScope {
  snapshot: StarSnapshot;
  expressions: StarExpressions;
  /** The slot of a variable of the plan. */
  slotOf(name: string): number;
  /** The id of a constant's key, or -1 when the dictionary holds none. */
  idOf(key: string): number;
}

/** Operators that read only a term's value, so a number rebuilt from the literal table answers as its stored form would. */
const VALUE_ONLY = new Set(['=', '!=', '<', '<=', '>', '>=', '+', '-', '*', '/', '&&', '||', '!', 'bound', 'in', 'notin']);
const XSD = 'http://www.w3.org/2001/XMLSchema#';
const STAND_IN = DataFactory.namedNode('urn:x-ythril:star:bound');
/** The stand-in of an IRI for a function that reads only a term's kind. */
const SHAPE_IRI = DataFactory.namedNode('urn:x-ythril:star:iri');
/** Functions that read only their argument's kind, language or datatype (a stand-in term of the same three answers them alike). */
const SHAPE_ONLY = new Set(['bound', 'lang', 'datatype', 'isiri', 'isuri', 'isliteral', 'isblank']);
/** The compiled filters kept per snapshot, by their text and the slots of their variables. */
export const FILTERS_KEPT = 256;
/** Three-valued truth of the evaluator's own filters: SPARQL's true, false and error. */
const TRUE = 1;
const FALSE = 0;
const ERROR = -1;

export type Test = (row: Row, terms: TermSource) => boolean | Promise<boolean>;
/**
 * How a filter reads a variable's term: only whether it is bound, only its kind, language and datatype, only its value (a number rebuilt
 * from the literal table stands for it), or the term itself (decoded).
 */
type Need = 'presence' | 'shape' | 'value' | 'term';
interface FilterVar { name: string; slot: number; need: Need }
/** A compiled filter: its test, and the variables whose terms it reads. */
export interface CFilter {
  test: Test;
  vars: FilterVar[];
  /** The slots of every variable it reads. */
  reads: number[];
  /**
   * A test answered at once, run while a row is bound, as soon as every slot it reads is bound by a required pattern: false drops the
   * row early; true keeps it for the full test after the OPTIONAL groups. Absent for a filter only Comunica answers.
   */
  early?: (row: Row) => boolean;
  /** Whether the evaluator answers `row` itself, so none of its terms is decoded. */
  settled?: (row: Row) => boolean;
}

/** The terms a Comunica filter reads: decoded ones by id, numbers rebuilt from the literal table. */
export interface TermSource { decoded: Map<number, RDF.Term> }

type Expr = Record<string, unknown>;
const isExpr = (e: unknown): e is Expr => e !== null && typeof e === 'object' && !Array.isArray(e);
const argsOf = (e: Expr): unknown[] => (Array.isArray(e['args']) ? e['args'] : []);
const termOfExpr = (e: unknown): Expr | null => (isExpr(e) && e['subType'] === 'term' && isExpr(e['term']) ? e['term'] : null);

/** What an expression reads of each variable: presence (only `bound`), shape (only `SHAPE_ONLY` functions), or its value. */
type Use = 'presence' | 'shape' | 'value';
const USE_ORDER: Record<Use, number> = { presence: 0, shape: 1, value: 2 };

/** Every variable an expression reads, and the most it reads of each. */
export function variablesOf(e: unknown): { all: Set<string>; uses: Map<string, Use> } {
  const uses = new Map<string, Use>();
  const walk = (x: unknown, parent: string | null): void => {
    const t = termOfExpr(x);
    if (t !== null) {
      if (t['termType'] !== 'Variable') return;
      const name = String(t['value']);
      const use: Use = parent === 'bound' ? 'presence' : parent !== null && SHAPE_ONLY.has(parent) ? 'shape' : 'value';
      const had = uses.get(name);
      if (had === undefined || USE_ORDER[use] > USE_ORDER[had]) uses.set(name, use);
      return;
    }
    if (!isExpr(x)) return;
    const op = x['subType'] === 'operator' && typeof x['operator'] === 'string' ? x['operator'].toLowerCase() : null;
    for (const a of argsOf(x)) walk(a, op);
  };
  walk(e, null);
  return { all: new Set(uses.keys()), uses };
}

const isXsdInteger = (datatype: string): boolean => INTEGER_DATATYPES.has(datatype);

/** The value of a number the evaluator computes with itself: an integer in the safe range, or a decimal; else `null`. */
function nativeNumber(l: ColumnLiteral | LiteralValue | null, datatype: string): number | null {
  if (l === null || l.kind !== 'numeric') return null;
  if (isXsdInteger(datatype)) return Number.isSafeInteger(l.value) ? l.value : null;
  return datatype === `${XSD}decimal` && Number.isFinite(l.value) ? l.value : null;
}

const COMPARISONS = new Set(['=', '!=', '<', '<=', '>', '>=']);
/** The arguments of a binary operator. */
const BINARY = 2;
/** A number of the evaluator's own filters, or `NaN` for SPARQL's error (an unbound variable, a division by zero). */
type NumFn = (row: Row) => number;
/** A truth of the evaluator's own filters: {@link TRUE}, {@link FALSE} or {@link ERROR}. */
type BoolFn = (row: Row) => number;

/**
 * The evaluator's own test of a filter over integers and decimals alone (arithmetic, comparisons, `&&`, `||`, `!`), with SPARQL's error
 * rules (17.2, 17.3): `null` for any other expression. Its `ready` says whether a row's bound variables are such numbers; a row that is
 * not goes to Comunica.
 */
function numericFilter(snapshot: StarSnapshot, slotOf: (name: string) => number, e: unknown): { ready: (row: Row) => boolean; truth: BoolFn } | null {
  const used = new Set<number>();
  const num = (x: unknown): NumFn | null => {
    const t = termOfExpr(x);
    if (t !== null) {
      if (t['termType'] === 'Variable') {
        const slot = slotOf(String(t['value']));
        used.add(slot);
        return (row) => { const id = row[slot]!; return id < 0 ? NaN : snapshot.numericValueOf(id); };
      }
      if (t['termType'] !== 'Literal') return null;
      const datatype = String((t['datatype'] as { value?: unknown } | undefined)?.value ?? '');
      const v = nativeNumber(literalValueOf(String(t['value']), datatype), datatype);
      return v === null ? null : () => v;
    }
    if (!isExpr(x) || x['subType'] !== 'operator' || typeof x['operator'] !== 'string') return null;
    const op = x['operator'].toLowerCase();
    const args = argsOf(x).map(num);
    if (args.some(a => a === null)) return null;
    const [a, b] = args as NumFn[];
    if (args.length === 1) return op === '-' || op === 'uminus' ? (row) => -a!(row) : op === '+' || op === 'uplus' ? a! : null;
    if (args.length !== BINARY) return null;
    switch (op) {
      case '+': return (row) => a!(row) + b!(row);
      case '-': return (row) => a!(row) - b!(row);
      case '*': return (row) => a!(row) * b!(row);
      // Integers and decimals: a division by zero is an error (a double's would be an infinity, and never comes here).
      case '/': return (row) => {
        const d = b!(row);
        const n = a!(row);
        return d === 0 ? NaN : n / d;
      };
      default: return null;
    }
  };
  const truth = (x: unknown): BoolFn | null => {
    if (!isExpr(x) || x['subType'] !== 'operator' || typeof x['operator'] !== 'string') return null;
    const op = x['operator'].toLowerCase();
    const args = argsOf(x);
    if (op === '!' && args.length === 1) {
      const a = truth(args[0]);
      return a && ((row) => { const v = a(row); return v === ERROR ? ERROR : TRUE - v; });
    }
    if ((op === '&&' || op === '||') && args.length === BINARY) {
      const a = truth(args[0]);
      const b = truth(args[1]);
      if (!a || !b) return null;
      // && is false when either side is false, || true when either is true; else an error on either side is the answer.
      const decisive = op === '&&' ? FALSE : TRUE;
      return (row) => {
        const x1 = a(row);
        const x2 = b(row);
        if (x1 === decisive || x2 === decisive) return decisive;
        return x1 === ERROR || x2 === ERROR ? ERROR : TRUE - decisive;
      };
    }
    if (!COMPARISONS.has(op) || args.length !== BINARY) return null;
    const a = num(args[0]);
    const b = num(args[1]);
    if (!a || !b) return null;
    const cmp = numericComparison(op);
    return (row) => {
      const x1 = a(row);
      const x2 = b(row);
      return Number.isNaN(x1) || Number.isNaN(x2) ? ERROR : cmp(x1, x2) ? TRUE : FALSE;
    };
  };
  const top = truth(e);
  if (top === null) return null;
  const slots = [...used];
  const ready = (row: Row): boolean => {
    for (const s of slots) {
      const id = row[s]!;
      if (id < 0) continue;
      const datatype = snapshot.columnDatatypeOf(id);
      const v = snapshot.numericValueOf(id);
      // Only an integer in the safe range or a finite decimal is computed here.
      if (datatype === null || !(isXsdInteger(datatype) ? Number.isSafeInteger(v) : datatype === `${XSD}decimal` && Number.isFinite(v))) return false;
    }
    return true;
  };
  return { ready, truth: top };
}

function numericComparison(op: string): (a: number, b: number) => boolean {
  switch (op) {
    case '=': return (a, b) => a === b;
    case '!=': return (a, b) => a !== b;
    case '<': return (a, b) => a < b;
    case '<=': return (a, b) => a <= b;
    case '>': return (a, b) => a > b;
    default: return (a, b) => a >= b;
  }
}

const EMPTY_STRING = DataFactory.literal('');
const TAGGED = new Map<string, RDF.Literal>();

/** A term with the kind, language and datatype of term `id`, built from the dictionary's codes; `null` when only its decode will do. */
function shapeOf(snapshot: StarSnapshot, id: number): RDF.Term | null {
  const dictionary = snapshot.dictionary;
  const kind = dictionary.kindOf(id);
  if (kind === TERM_IRI) return SHAPE_IRI;
  if (kind !== TERM_LITERAL) return null;
  const language = dictionary.languageOf(id);
  if (language !== '') {
    let t = TAGGED.get(language);
    if (!t) { t = DataFactory.literal('', language); TAGGED.set(language, t); }
    return t;
  }
  const datatype = dictionary.datatypeOf(id);
  if (datatype === '' || datatype === `${XSD}string`) return EMPTY_STRING;
  return rebuilt(snapshot.literalOf(id));
}

/** The term a filter reads for `id` without a decode, or `null` when it needs the decoded term. */
function standIn(snapshot: StarSnapshot, need: Need, id: number): RDF.Term | null {
  switch (need) {
    case 'presence': return STAND_IN;
    case 'shape': return shapeOf(snapshot, id);
    case 'value': return rebuilt(snapshot.literalOf(id));
    default: return null;
  }
}

/** Whether {@link standIn} answers without building a term (the check `passing` makes for every row before its decode). */
export function standsIn(snapshot: StarSnapshot, need: Need, id: number): boolean {
  switch (need) {
    case 'presence': return true;
    case 'shape': {
      const kind = snapshot.dictionary.kindOf(id);
      if (kind === TERM_IRI) return true;
      if (kind !== TERM_LITERAL) return false;
      const datatype = snapshot.dictionary.datatypeOf(id);
      return snapshot.dictionary.languageOf(id) !== '' || datatype === '' || datatype === `${XSD}string` || rebuildable(snapshot.literalOf(id));
    }
    case 'value': return rebuildable(snapshot.literalOf(id));
    default: return false;
  }
}

/** Whether `e` uses only operators that read values (the literal table can stand in for the dictionary). */
function valueOnly(e: unknown): boolean {
  if (termOfExpr(e) !== null) return true;
  if (!isExpr(e) || e['subType'] !== 'operator' || typeof e['operator'] !== 'string' || !VALUE_ONLY.has(e['operator'].toLowerCase())) return false;
  return argsOf(e).every(valueOnly);
}

/** The constant IRIs of `=` and `!=` against a variable (the tests by id), in every filter of the plan. */
export function idComparison(e: unknown): { op: '=' | '!='; variable: string; iri: string } | null {
  if (!isExpr(e) || e['subType'] !== 'operator' || (e['operator'] !== '=' && e['operator'] !== '!=')) return null;
  const [a, b] = argsOf(e).map(termOfExpr);
  if (!a || !b) return null;
  const op = e['operator'] as '=' | '!=';
  if (a['termType'] === 'Variable' && b['termType'] === 'NamedNode') return { op, variable: String(a['value']), iri: String(b['value']) };
  if (b['termType'] === 'Variable' && a['termType'] === 'NamedNode') return { op, variable: String(b['value']), iri: String(a['value']) };
  return null;
}

/** A number of the literal table as a term, when its text can be rebuilt from its value (an integer in range, a finite plain decimal). */
export function rebuilt(l: ColumnLiteral | null): RDF.Term | null {
  return l !== null && rebuildable(l) ? DataFactory.literal(String(l.value), DataFactory.namedNode(l.datatype)) : null;
}

/** Whether {@link rebuilt} answers a term for `l`. */
function rebuildable(l: ColumnLiteral | null): l is ColumnLiteral {
  if (l === null || l.kind !== 'numeric' || !Number.isFinite(l.value)) return false;
  if (isXsdInteger(l.datatype) && !Number.isSafeInteger(l.value)) return false;
  return !(l.datatype === `${XSD}decimal` && /e/i.test(String(l.value)));
}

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

/** The compiled filters of each snapshot, by their text and the slots of their variables (the plan shape they were compiled for). */
const compiledFilters = new WeakMap<StarSnapshot, LruMap<string, CFilter>>();

/** The compiled filter `f` for this plan's slots: kept per snapshot, unless it reads the clock or draws a random value. */
export async function filterOf(scope: FilterScope, f: PlanFilter): Promise<CFilter> {
  if (unstable(f.expression)) return compileFilter(scope, f);
  const shape = [...variablesOf(f.expression).all].map(name => `${name}=${scope.slotOf(name)}`).join(',');
  const key = `${JSON.stringify(f)}|${shape}`;
  let kept = compiledFilters.get(scope.snapshot);
  if (!kept) { kept = new LruMap<string, CFilter>(FILTERS_KEPT); compiledFilters.set(scope.snapshot, kept); }
  const hit = kept.get(key);
  if (hit) return hit;
  const made = await compileFilter(scope, f);
  kept.set(key, made);
  return made;
}

/** Compile `f`; its test holds only the snapshot, constants and slots, never the query's own context, so it can be kept. */
async function compileFilter(scope: FilterScope, f: PlanFilter): Promise<CFilter> {
  const snapshot = scope.snapshot;
  const expressions = scope.expressions;
  const pushed = f.pushed;
  if (pushed !== null && pushed.column === 'numeric') {
    const slot = scope.slotOf(pushed.variable);
    const v = literalValueOf(pushed.value.value, pushed.value.datatype);
    const passes = numericTest(pushed.op, v?.value ?? NaN);
    // An unbound variable or a term that is no number fails (NaN passes no comparison).
    const test = (row: Row): boolean => row[slot]! >= 0 && passes(snapshot.numericValueOf(row[slot]!));
    return { vars: [], reads: [slot], test, early: test };
  }
  const byId = idComparison(f.expression);
  if (byId !== null) {
    const slot = scope.slotOf(byId.variable);
    const id = scope.idOf(`I${byId.iri}`);
    const equal = byId.op === '=';
    // An unbound variable is a type error, so false; a bound one equals the IRI only by its id (an IRI is one key).
    const test = (row: Row): boolean => row[slot]! >= 0 && (equal ? row[slot] === id : row[slot] !== id);
    return { vars: [], reads: [slot], test, early: test };
  }
  const values = valueOnly(f.expression);
  const vars: FilterVar[] = [...variablesOf(f.expression).uses].map(([name, use]) => ({
    name, slot: scope.slotOf(name), need: use === 'value' ? (values ? 'value' : 'term') : use,
  }));
  const reads = vars.map(v => v.slot);
  const bindingsOf = (row: Row, terms: TermSource): ExpressionRow => {
    const bindings = new Map<string, RDF.Term>();
    for (const v of vars) {
      const id = row[v.slot]!;
      if (id < 0) continue;
      const term = standIn(snapshot, v.need, id) ?? terms.decoded.get(id);
      if (term === undefined) throw new Error(`term ${id} of ?${v.name} was not decoded for its filter`);
      bindings.set(v.name, term);
    }
    return bindings;
  };
  const native = numericFilter(snapshot, name => scope.slotOf(name), f.expression);
  if (native !== null) {
    // Comunica's evaluator is made only when a row's operand is no integer or decimal.
    let evaluate: Promise<(row: ExpressionRow) => Promise<boolean>> | null = null;
    return {
      vars, reads,
      test: (row, terms) => {
        if (native.ready(row)) return native.truth(row) === TRUE;
        evaluate ??= expressions.test(f.expression);
        return evaluate.then(e => e(bindingsOf(row, terms)));
      },
      early: (row) => !native.ready(row) || native.truth(row) === TRUE,
      settled: native.ready,
    };
  }
  const evaluate = await expressions.test(f.expression);
  return { vars, reads, test: (row, terms) => evaluate(bindingsOf(row, terms)) };
}
