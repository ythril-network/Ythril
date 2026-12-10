/**
 * The star router: a parsed SPARQL query in, either a plan the star engine answers exactly or the reason the query stays on Comunica
 * (Q-961, slice S3; design "Star plan accepted (stage 1)", pick e).
 *
 * ## The question it answers
 *
 * "Is this query a star the engine answers exactly, and which bitmaps, value columns and forward lists does each pattern and filter use?"
 * {@link starPlanOf} reads the algebra the query door already parsed (`checkSparqlAlgebra`) and the door's context (how many members it
 * reads, whether it is a CONSTRUCT view's query). It is pure: no database, no clock, no write into the algebra. It is not called from the
 * query path yet; the evaluator (S4) will call it once in `judgeSparql`.
 *
 * ## What is accepted
 *
 * - SELECT or ASK; project, DISTINCT (REDUCED is read as no DISTINCT: duplicates stay), slice and ORDER BY over filters and a BGP;
 *   OPTIONAL groups whose every pattern has the star variable for subject and that hold no filter; a UNION of such stars over one
 *   subject variable.
 * - Every required triple pattern is one of three kinds, with a constant predicate (an IRI, `rdf:type` included):
 *   - **star**: the subject is the star variable; the object is a constant or a variable;
 *   - **anchored**: the subject is a constant; the object a constant (a gate on its branch, S10) or a variable, which may be projected, a hop
 *     subject or the star variable (S10), but never an ORDER BY key, another anchored pattern's object or a hop's object;
 *   - **hop**: the subject is a variable that is some star pattern's object, the object a constant (S10) or a fresh variable no other pattern
 *     binds. A sequence path and a blank-node property list parse to exactly this, so they are hops.
 *   The star variable is the one subject variable no variable-subject pattern has for object.
 *
 * ## What is refused, and how
 *
 * {@link STAR_REFUSALS} lists every code; a refusal is `{ refused: code }` and nothing else. The checks run in a fixed order, so a query with
 * two faults always gets the same code: the context, the form, a dataset, then one walk of the whole algebra (GRAPH, property path, BIND,
 * VALUES, MINUS, aggregate, subquery, EXISTS, variable predicate), then the shape (star variable, OPTIONAL groups, hops, anchored patterns).
 *
 * ## A filter is pushed or kept, never dropped
 *
 * The plan holds every top-level conjunct of every FILTER (`a && b` is two). A conjunct is **pushed** (the pattern's value column may prune
 * candidate subjects by it) only when it is `< <= > >= =` between one variable and one numeric or temporal literal, and the variable is bound
 * by exactly one pattern of its branch, a required star pattern with the variable for object. Every other conjunct carries the reason it is
 * **kept** for row-by-row evaluation: `not-a-comparison`, `not-a-range-operator` (`!=`), `not-a-constant` (the other side is no literal),
 * `not-a-column-type`, `variable-not-single`, `variable-optional`, `variable-not-star`, or `union-scope` (a filter over a UNION belongs to no
 * branch). A pushed filter only prunes to a superset; the evaluator still applies the filter to each row.
 *
 * ## ORDER BY
 *
 * With a LIMIT, one variable key that is one star or hop pattern's object in every branch (the same predicate in each, never optional) is
 * marked `rank`: a rank column can answer it without decoding candidates. Every other ORDER BY is `full`.
 *
 * ## What it prevents
 *
 * - **A plan that loses part of its query.** Before it answers, the plan's patterns, OPTIONAL groups and filter conjuncts are counted against
 *   a separate count over the algebra; a difference is the refusal `plan-incomplete` (the query stays on Comunica), so no caller can use a
 *   plan that dropped a filter or an OPTIONAL. The spec `a-star-plan-keeps-every-pattern-optional-and-filter-of-its-query` holds the rule.
 * - **A form accepted by default.** Anything the walk does not recognise is `unsupported-form`, never accepted.
 */
import { formOf } from '../sparql-form.js';
import { languageKeyOf } from '../literals.js';
import { literalValueOf } from './literal-values.js';

/** What the router knows of the query door: how many members it reads, and whether the query is a CONSTRUCT view's. */
export interface StarContext { members: number; constructView: boolean }

/** Every reason code a refusal carries (the spec holds a row for each but `plan-incomplete`). */
export const STAR_REFUSALS = [
  'multiple-members', 'construct-view', 'describe', 'construct', 'dataset', 'graph', 'variable-predicate', 'property-path', 'bind', 'values',
  'subquery', 'aggregate', 'minus', 'exists', 'no-star-variable', 'two-star-variables', 'optional-filter', 'optional-subject', 'hop-chained',
  'hop-object-shared', 'anchored-object', 'unsupported-form', 'plan-incomplete',
] as const;
export type StarRefusal = typeof STAR_REFUSALS[number];

/** A term of a plan. */
export type PlanTerm =
  | { kind: 'var'; name: string }
  | { kind: 'iri'; value: string }
  | { kind: 'literal'; value: string; datatype: string; language: string };

/** What a pattern reads of the snapshot. */
export interface PatternUses {
  /** The (p, o) posting bitmap: a star or hop pattern with a constant object. */
  posting: boolean;
  /** The forward list of (subject, p): a pattern with a variable object, to bind it; a gate, to count its matches. */
  forward: boolean;
  /** The value column a pushed filter on this pattern's object uses. */
  column: 'numeric' | 'temporal' | null;
  /** Whether ORDER BY ... LIMIT reads this pattern's rank column. */
  rank: boolean;
}

export interface PlanPattern {
  kind: 'star' | 'anchored' | 'hop'; subject: PlanTerm; predicate: string; object: PlanTerm; uses: PatternUses;
  /**
   * Set only by `entailment.ts`, never by the router: the addresses of the types a `rdf:type` pattern with a constant object matches once the
   * member's schema is read (the object itself, its sub-types and equivalents), so the pattern is the OR of their postings and a record
   * that holds several of them answers once. Absent: the object alone, once per stored form of it.
   */
  matched?: readonly string[];
}

export type FilterKept =
  | 'not-a-comparison' | 'not-a-range-operator' | 'not-a-constant' | 'not-a-column-type' | 'variable-not-single' | 'variable-optional'
  | 'variable-not-star' | 'union-scope';

export type RangeOperator = '<' | '<=' | '>' | '>=' | '=';

/** A pushed filter: `variable op value`, answered by `column` over `branch.patterns[pattern]`. */
export interface FilterPushed { variable: string; op: RangeOperator; value: { value: string; datatype: string }; column: 'numeric' | 'temporal'; pattern: number }

/** One top-level conjunct of a filter: pushed, or kept with the reason. `expression` is the parsed algebra expression, as it came. */
export interface PlanFilter { expression: unknown; pushed: FilterPushed | null; kept: FilterKept | null }

export interface PlanBranch {
  /** The required patterns, in the query's order. */
  patterns: PlanPattern[];
  /** The OPTIONAL groups, in the query's order; each group's patterns in the query's order. */
  optionals: PlanPattern[][];
  filters: PlanFilter[];
}

export interface PlanOrderKey { expression: unknown; descending: boolean; variable: string | null }
export interface PlanOrder { mode: 'rank' | 'full'; keys: PlanOrderKey[]; rank?: { predicate: string } }

export interface StarPlan {
  form: 'select' | 'ask';
  /** The projected variable names (a SELECT); empty for an ASK. */
  variables: string[];
  distinct: boolean;
  offset: number;
  limit: number | null;
  /** The star variable's name. */
  star: string;
  branches: PlanBranch[];
  /** The filters over a UNION as a whole (empty for one branch, whose filters are the branch's). */
  filters: PlanFilter[];
  order: PlanOrder | null;
}

/** An algebra node, read loosely: the router checks every field it uses. */
type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => v !== null && typeof v === 'object' && !Array.isArray(v);
const typeOf = (v: unknown): string | null => (isNode(v) && typeof v['type'] === 'string' ? v['type'] : null);
const nodesOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

class Refusal extends Error {
  constructor(readonly code: StarRefusal) { super(code); }
}
const refuse = (code: StarRefusal): never => { throw new Refusal(code); };

/** A pattern with its terms read: the loose algebra node, validated once. */
interface Raw { s: Node; p: string; o: Node }

/** The decision for `algebra` (from `checkSparqlAlgebra`) read over `context`: a plan, or the code of the refusal. */
export function starPlanOf(algebra: unknown, context: StarContext): { plan: StarPlan } | { refused: StarRefusal } {
  try {
    return { plan: build(algebra, context) };
  } catch (err) {
    if (err instanceof Refusal) return { refused: err.code };
    throw err;
  }
}

/** Wrappers above the core, in the order the parser nests them: slice, DISTINCT or REDUCED, project, ORDER BY. */
const WRAPPER_RANK: ReadonlyMap<string, number> = new Map([['slice', 0], ['distinct', 1], ['reduced', 1], ['project', 2], ['orderby', 3]]);

function build(algebra: unknown, context: StarContext): StarPlan {
  if (context.members > 1) refuse('multiple-members');
  if (context.constructView) refuse('construct-view');
  const { form } = formOf(algebra);
  if (form === 'describe') refuse('describe');
  if (form === 'construct') refuse('construct');
  if (typeOf(algebra) === 'from') refuse('dataset');

  let node: unknown = algebra;
  let offset = 0;
  let limit: number | null = null;
  let distinct = false;
  let variables: string[] | null = null;
  let orderExpressions: unknown[] = [];
  if (form === 'ask') {
    if (typeOf(node) !== 'ask') refuse('unsupported-form');
    node = (node as Node)['input'];
  } else {
    let last = -1;
    for (let t = typeOf(node); t !== null; t = typeOf(node)) {
      const rank = WRAPPER_RANK.get(t);
      if (rank === undefined || rank <= last) break;
      const n = node as Node;
      last = rank;
      if (t === 'slice') {
        offset = typeof n['start'] === 'number' ? n['start'] : 0;
        limit = typeof n['length'] === 'number' && Number.isFinite(n['length']) ? n['length'] : null;
      } else if (t === 'distinct') distinct = true;
      else if (t === 'project') variables = nodesOf(n['variables']).map(v => String((v as Node)['value']));
      else if (t === 'orderby') orderExpressions = nodesOf(n['expressions']);
      node = n['input'];
    }
    if (variables === null) refuse('unsupported-form');
  }
  const core = node;

  scanCore(core);
  for (const e of orderExpressions) scanExpression(e);

  // Filters over the whole core, then the core: one UNION of branches, or one branch.
  const outer: unknown[] = [];
  let inner = core;
  while (typeOf(inner) === 'filter') {
    outer.push(...conjuncts((inner as Node)['expression']));
    inner = (inner as Node)['input'];
  }
  const rawBranches = typeOf(inner) === 'union' ? nodesOf((inner as Node)['input']).map(b => rawBranchOf(b)) : [rawBranchOf(inner)];
  if (rawBranches.length === 0) refuse('unsupported-form');
  const single = rawBranches.length === 1;

  const shaped = rawBranches.map(r => shapeOf(r, orderExpressions));
  const star = shaped[0]!.star;
  if (shaped.some(s => s.star !== star)) refuse('two-star-variables');

  const branches: PlanBranch[] = shaped.map((s, i) => {
    const conj = single ? [...outer, ...rawBranches[i]!.filters] : rawBranches[i]!.filters;
    return { patterns: s.patterns, optionals: s.optionals, filters: conj.map(e => filterOf(e, s.patterns, s.optionals, false)) };
  });
  const filters = single ? [] : outer.map(e => filterOf(e, [], [], true));

  const order = orderOf(orderExpressions, limit, branches);
  const plan: StarPlan = { form: form === 'ask' ? 'ask' : 'select', variables: variables ?? [], distinct, offset, limit, star, branches, filters, order };
  assertComplete(plan, core);
  return plan;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The walk of the whole core: what no star plan holds.

/** One walk over every node and expression of the core: the first node a star plan cannot hold is the refusal. */
function scanCore(node: unknown): void {
  if (Array.isArray(node)) { for (const n of node) scanCore(n); return; }
  const type = typeOf(node);
  if (type === null) return;
  const n = node as Node;
  switch (type) {
    case 'graph': return refuse('graph');
    case 'path': return refuse('property-path');
    // The parser wraps an aggregate's group in an `extend` for each SELECT expression: look below first, so a COUNT is an aggregate, not a BIND.
    case 'extend': scanCore(n['input']); return refuse('bind');
    case 'values': return refuse('values');
    case 'minus': return refuse('minus');
    case 'group': return refuse('aggregate');
    case 'project': case 'slice': case 'distinct': case 'reduced': case 'orderby': case 'from': case 'ask': case 'construct': case 'describe':
      return refuse('subquery');
    case 'pattern': return scanPattern(n);
    case 'filter': scanExpression(n['expression']); scanCore(n['input']); return;
    case 'leftjoin': scanExpression(n['expression']); scanCore(n['input']); return;
    case 'bgp': scanCore(n['patterns']); return;
    case 'union': case 'join': scanCore(n['input']); return;
    default: return refuse('unsupported-form');
  }
}

function scanPattern(p: Node): void {
  const predicate = p['predicate'];
  if (isNode(predicate) && predicate['termType'] === 'Variable') refuse('variable-predicate');
  const graph = p['graph'];
  if (isNode(graph) && graph['termType'] !== 'DefaultGraph') refuse('graph');
  if (!isNode(predicate) || predicate['termType'] !== 'NamedNode') refuse('unsupported-form');
  const subject = p['subject'];
  const object = p['object'];
  if (!isNode(subject) || (subject['termType'] !== 'Variable' && subject['termType'] !== 'NamedNode')) refuse('unsupported-form');
  if (!isNode(object) || !['Variable', 'NamedNode', 'Literal'].includes(String(object['termType']))) refuse('unsupported-form');
}

/** An expression walked for EXISTS and aggregates, whatever they are nested in. */
function scanExpression(e: unknown): void {
  if (!isNode(e)) return;
  if (e['subType'] === 'existence') refuse('exists');
  if (e['subType'] === 'aggregate') refuse('aggregate');
  for (const a of nodesOf(e['args'])) scanExpression(a);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The shape of one branch.

interface RawBranch { patterns: Raw[]; optionals: Array<{ patterns: Raw[]; filtered: boolean; plain: boolean }>; filters: unknown[] }

const rawOf = (p: unknown): Raw => {
  const n = p as Node;
  return { s: n['subject'] as Node, p: String((n['predicate'] as Node)['value']), o: n['object'] as Node };
};

/** The top-level conjuncts of an expression: `a && b && c` is three. */
function conjuncts(e: unknown): unknown[] {
  if (isNode(e) && e['subType'] === 'operator' && e['operator'] === '&&') return nodesOf(e['args']).flatMap(conjuncts);
  return [e];
}

/** A branch of the core: filters over a BGP with OPTIONAL groups on it. */
function rawBranchOf(node: unknown): RawBranch {
  const out: RawBranch = { patterns: [], optionals: [], filters: [] };
  const fill = (n: unknown): void => {
    const type = typeOf(n);
    const node2 = n as Node;
    if (type === 'filter') { out.filters.push(...conjuncts(node2['expression'])); fill(node2['input']); return; }
    if (type === 'bgp') {
      const patterns = nodesOf(node2['patterns']);
      if (patterns.length === 0) refuse('unsupported-form');
      out.patterns.push(...patterns.map(rawOf));
      return;
    }
    if (type === 'leftjoin') {
      const [left, right] = nodesOf(node2['input']);
      fill(left);
      // An OPTIONAL group that is not a plain BGP (a UNION, an OPTIONAL, a filter inside) is refused by the shape check, after the star
      // variable is known, so a query with two faults gets the code of the first one in the order the module docblock gives.
      const patterns = typeOf(right) === 'bgp' ? nodesOf((right as Node)['patterns']) : [];
      out.optionals.push({ patterns: patterns.map(rawOf), filtered: node2['expression'] !== undefined, plain: patterns.length > 0 });
      return;
    }
    refuse('unsupported-form');
  };
  fill(node);
  return out;
}

const isVar = (t: Node): boolean => t['termType'] === 'Variable';
const nameOf = (t: Node): string => String(t['value']);

function termOf(t: Node): PlanTerm {
  if (t['termType'] === 'Variable') return { kind: 'var', name: nameOf(t) };
  if (t['termType'] === 'NamedNode') return { kind: 'iri', value: nameOf(t) };
  const datatype = t['datatype'];
  // The language as the index keys it (`languageKeyOf`: lower case, the base direction after two hyphens): a constant `"x"@ar--rtl` is n3's
  // language `ar` and direction `rtl`, and the stored form is the one key.
  const language = languageKeyOf(typeof t['language'] === 'string' ? t['language'] : undefined, typeof t['direction'] === 'string' ? t['direction'] : undefined);
  return { kind: 'literal', value: nameOf(t), datatype: isNode(datatype) ? String(datatype['value']) : '', language };
}

/** Every variable name an expression mentions. */
function variablesOf(e: unknown, into: Set<string> = new Set()): Set<string> {
  if (!isNode(e)) return into;
  const term = e['term'];
  if (e['subType'] === 'term' && isNode(term) && isVar(term)) into.add(nameOf(term));
  for (const a of nodesOf(e['args'])) variablesOf(a, into);
  return into;
}

function shapeOf(raw: RawBranch, order: readonly unknown[]): { star: string; patterns: PlanPattern[]; optionals: PlanPattern[][] } {
  const subjectVars = [...new Set(raw.patterns.filter(r => isVar(r.s)).map(r => nameOf(r.s)))];
  if (subjectVars.length === 0) refuse('no-star-variable');
  const reached = new Set(raw.patterns.filter(r => isVar(r.s) && isVar(r.o) && nameOf(r.o) !== nameOf(r.s)).map(r => nameOf(r.o)));
  const stars = subjectVars.filter(v => !reached.has(v));
  if (stars.length === 0) refuse('no-star-variable');
  if (stars.length > 1) refuse('two-star-variables');
  const star = stars[0]!;

  for (const g of raw.optionals) {
    if (g.filtered) refuse('optional-filter');
    if (!g.plain) refuse('unsupported-form');
    if (g.patterns.some(r => !isVar(r.s) || nameOf(r.s) !== star)) refuse('optional-subject');
  }

  const every = [...raw.patterns, ...raw.optionals.flatMap(g => g.patterns)];
  const starObjects = new Set(raw.patterns.filter(r => isVar(r.s) && nameOf(r.s) === star && isVar(r.o)).map(r => nameOf(r.o)));
  const occurrences = (name: string, except: Raw): { asSubject: number; asObject: number } => {
    let asSubject = 0;
    let asObject = 0;
    for (const r of every) {
      if (r === except) continue;
      if (isVar(r.s) && nameOf(r.s) === name) asSubject++;
      if (isVar(r.o) && nameOf(r.o) === name) asObject++;
    }
    return { asSubject, asObject };
  };

  const kinds = new Map<Raw, PlanPattern['kind']>();
  for (const r of raw.patterns) {
    if (isVar(r.s) && nameOf(r.s) === star) {
      if (isVar(r.o) && nameOf(r.o) === star) refuse('unsupported-form');
      kinds.set(r, 'star');
    } else if (!isVar(r.s)) {
      // A constant object is a gate on the branch (S10): it binds nothing.
      kinds.set(r, 'anchored');
    } else {
      if (!starObjects.has(nameOf(r.s))) refuse('hop-chained');
      // A constant object tests the hop's subject (S10): it binds nothing, so no other pattern can share it.
      if (!isVar(r.o)) { kinds.set(r, 'hop'); continue; }
      if (nameOf(r.o) === nameOf(r.s)) refuse('unsupported-form');
      const seen = occurrences(nameOf(r.o), r);
      if (seen.asSubject > 0) refuse('hop-chained');
      if (seen.asObject > 0) refuse('hop-object-shared');
      kinds.set(r, 'hop');
    }
  }

  // An anchored variable may be projected, a hop subject or the star variable (S10); a hop object it cannot be (`hop-object-shared`
  // above). One that is an ORDER BY key, or that two anchored patterns bind, stays on Comunica.
  const keyed = new Set<string>();
  for (const e of order) variablesOf(e, keyed);
  const anchoredVars = new Map<string, number>();
  for (const r of raw.patterns) if (kinds.get(r) === 'anchored' && isVar(r.o)) anchoredVars.set(nameOf(r.o), (anchoredVars.get(nameOf(r.o)) ?? 0) + 1);
  for (const [v, count] of anchoredVars) {
    if (count > 1 || keyed.has(v)) refuse('anchored-object');
  }

  // A constant object of a star or hop pattern reads the (p, o) posting bitmap; a variable object, and a gate's constant one, the forward list.
  const planned = (r: Raw, kind: PlanPattern['kind']): PlanPattern => ({
    kind, subject: termOf(r.s), predicate: r.p, object: termOf(r.o),
    uses: { posting: kind !== 'anchored' && !isVar(r.o), forward: isVar(r.o) || kind === 'anchored', column: null, rank: false },
  });
  return {
    star,
    patterns: raw.patterns.map(r => planned(r, kinds.get(r)!)),
    optionals: raw.optionals.map(g => g.patterns.map(r => planned(r, 'star'))),
  };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Filters and ORDER BY.

/** A comparison has two sides. */
const COMPARISON_ARITY = 2;
const RANGE_OPERATORS: ReadonlySet<string> = new Set(['<', '<=', '>', '>=', '=']);
/** The operator that reads the same when its two sides are swapped. */
const TURNED: Readonly<Record<RangeOperator, RangeOperator>> = { '<': '>', '<=': '>=', '>': '<', '>=': '<=', '=': '=' };

/** The term of a `term` expression, or null. */
function termExpression(e: unknown): Node | null {
  return isNode(e) && e['subType'] === 'term' && isNode(e['term']) ? e['term'] : null;
}

/** Where a variable is bound in a branch: how many patterns hold it, and the required one's index when exactly one required pattern does. */
function bindings(name: string, patterns: PlanPattern[], optionals: PlanPattern[][]): { count: number; required: number; optional: boolean } {
  const holds = (p: PlanPattern): boolean => (p.subject.kind === 'var' && p.subject.name === name) || (p.object.kind === 'var' && p.object.name === name);
  const required = patterns.map((p, i) => (holds(p) ? i : -1)).filter(i => i >= 0);
  const optional = optionals.flat().filter(holds).length;
  return { count: required.length + optional, required: required[0] ?? -1, optional: optional > 0 };
}

/** One conjunct: pushed when a value column may prune by it, else kept with the reason. */
function filterOf(expression: unknown, patterns: PlanPattern[], optionals: PlanPattern[][], overUnion: boolean): PlanFilter {
  const kept = (reason: FilterKept): PlanFilter => ({ expression, pushed: null, kept: reason });
  if (overUnion) return kept('union-scope');
  if (!isNode(expression) || expression['subType'] !== 'operator') return kept('not-a-comparison');
  const op = expression['operator'];
  if (op === '!=') return kept('not-a-range-operator');
  if (typeof op !== 'string' || !RANGE_OPERATORS.has(op)) return kept('not-a-comparison');
  const args = nodesOf(expression['args']);
  if (args.length !== COMPARISON_ARITY) return kept('not-a-comparison');
  const a = termExpression(args[0]);
  const b = termExpression(args[1]);
  let variable: Node;
  let literal: Node;
  let range = op as RangeOperator;
  if (a !== null && b !== null && isVar(a) && b['termType'] === 'Literal') { variable = a; literal = b; }
  else if (a !== null && b !== null && isVar(b) && a['termType'] === 'Literal') { variable = b; literal = a; range = TURNED[range]; }
  else return kept('not-a-constant');
  const datatype = isNode(literal['datatype']) ? String(literal['datatype']['value']) : '';
  const value = literalValueOf(nameOf(literal), datatype);
  if (value === null) return kept('not-a-column-type');
  const name = nameOf(variable);
  const bound = bindings(name, patterns, optionals);
  if (bound.count !== 1) return kept('variable-not-single');
  if (bound.required < 0) return kept('variable-optional');
  const pattern = patterns[bound.required]!;
  if (pattern.kind !== 'star' || pattern.object.kind !== 'var' || pattern.object.name !== name) return kept('variable-not-star');
  pattern.uses.column = value.kind;
  return { expression, pushed: { variable: name, op: range, value: { value: nameOf(literal), datatype }, column: value.kind, pattern: bound.required }, kept: null };
}

/** The ORDER BY of the plan: a rank column when the key is one star or hop pattern's object in every branch, else full evaluation. */
function orderOf(expressions: readonly unknown[], limit: number | null, branches: PlanBranch[]): PlanOrder | null {
  if (expressions.length === 0) return null;
  const keys: PlanOrderKey[] = expressions.map(expression => {
    let inner = expression;
    let descending = false;
    if (isNode(expression) && expression['subType'] === 'operator' && (expression['operator'] === 'desc' || expression['operator'] === 'asc')) {
      descending = expression['operator'] === 'desc';
      inner = nodesOf(expression['args'])[0];
    }
    const term = termExpression(inner);
    return { expression, descending, variable: term !== null && isVar(term) ? nameOf(term) : null };
  });
  const name = keys[0]!.variable;
  if (limit === null || keys.length !== 1 || name === null) return { mode: 'full', keys };
  const sites = branches.map(b => {
    const bound = bindings(name, b.patterns, b.optionals);
    const pattern = bound.count === 1 && bound.required >= 0 ? b.patterns[bound.required]! : null;
    return pattern !== null && (pattern.kind === 'star' || pattern.kind === 'hop') && pattern.object.kind === 'var' && pattern.object.name === name ? pattern : null;
  });
  const predicate = sites[0]?.predicate;
  if (predicate === undefined || sites.some(p => p === null || p.predicate !== predicate)) return { mode: 'full', keys };
  for (const p of sites) p!.uses.rank = true;
  return { mode: 'rank', keys, rank: { predicate } };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// The check that nothing was lost.

/** The pattern nodes, leftjoin nodes and filter conjuncts the core holds, counted by one walk that shares nothing with the builder above. */
function countsOf(node: unknown, into = { patterns: 0, optionals: 0, conjuncts: 0 }): { patterns: number; optionals: number; conjuncts: number } {
  if (Array.isArray(node)) { for (const n of node) countsOf(n, into); return into; }
  const type = typeOf(node);
  if (type === null) return into;
  const n = node as Node;
  if (type === 'pattern') into.patterns++;
  if (type === 'leftjoin') into.optionals++;
  if (type === 'filter') into.conjuncts += conjuncts(n['expression']).length;
  countsOf(n['patterns'], into);
  countsOf(n['input'], into);
  return into;
}

function assertComplete(plan: StarPlan, core: unknown): void {
  const held = { patterns: 0, optionals: 0, conjuncts: plan.filters.length };
  for (const b of plan.branches) {
    held.patterns += b.patterns.length + b.optionals.reduce((n, g) => n + g.length, 0);
    held.optionals += b.optionals.length;
    held.conjuncts += b.filters.length;
  }
  const found = countsOf(core);
  if (held.patterns !== found.patterns || held.optionals !== found.optionals || held.conjuncts !== found.conjuncts) refuse('plan-incomplete');
}
