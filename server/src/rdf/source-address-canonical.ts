/**
 * A SPARQL query's or Update's address constants that records hold as source addresses, replaced by those records' own addresses before the
 * engine runs (Q-967, design §1b, D6, Q5).
 *
 * ## Why here, and not in the quad source
 *
 * The quad source sees a constant only when the engine's planner hands it into a pattern (a bind join). A `VALUES` row is joined by term
 * equality and a `FILTER (<X> != ?p)` compares terms, so neither ever reaches it (probe 1 of the design): the answer would depend on the plan.
 * Rewritten in the parsed algebra, every form answers as the source graph would (probe 2).
 *
 * ## The rule, and what is inside so no caller can drop it
 *
 * - **Node positions only.** A pattern's or a path's subject and object, a `VALUES` row, a bare `BIND(<X> AS ?v)`, an operand of `=`, `!=`,
 *   `sameTerm`, `IN` and `NOT IN` (through `&&`, `||` and `!`). A constant inside any other function stays as written: `STR(<X>)` is X's own
 *   text. A predicate, a graph name, the object of an `owl:sameAs` pattern (it asks BY the address) and the object of an `rdf:type` pattern (a CLASS,
 *   which a peer can plant as a record's source address through sync, and every query naming the class would then name a record) are never replaced; the
 *   same for a path built over either predicate.
 * - **Two holders expand to both** (OWL: each is the same as the address). A pattern slot becomes a fresh variable joined with `VALUES` of both
 *   records, a `VALUES` row is repeated per record, `=` and `sameTerm` become `IN`, `!=` becomes `NOT IN`. A projection made at parse time does
 *   not list the fresh variable. In an Update's templates (`INSERT`/`DELETE` quads) only a single holder replaces a constant.
 * - **One reader.** Holders are read by `holdersOrRefusal` (`source-address-door-read.ts`, over `holdersOf`), which reads only the members asked for,
 *   leaves fork rows out, drops every address under a base of this instance, lists at most `MAX_HOLDERS_LISTED` holders of an address and answers a
 *   failed read as the refusal of the SPARQL family; nothing is read when the algebra names no address that could be held. The star path's
 *   door hands in a reader that holds what `holdersOrRefusal` answered while the store took no write to the space (Q-961 S9a).
 */
import { DataFactory } from 'n3';
import type { SpaceMeta } from '@ythril-network/schema';
import { keepableAddressesOf, type SourceHolder } from './source-address.js';
import { holdersOrRefusal } from './source-address-door-read.js';
import { OWL_SAME_AS } from './source-address-values.js';
import { recordIri } from './term-iri.js';

const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
/** The predicates whose object is no node to resolve: `owl:sameAs` asks by the address, `rdf:type` names a class. */
const OBJECT_NOT_RESOLVED_BY: ReadonlySet<string> = new Set([OWL_SAME_AS, RDF_TYPE]);
/** The comparisons whose operands are nodes, and what each becomes when the constant names two records. */
const NODE_OPERATORS: Readonly<Record<string, 'in' | 'notin'>> = Object.freeze({ '=': 'in', sameterm: 'in', '!=': 'notin', in: 'in', notin: 'notin' });
const LOGICAL = new Set(['&&', '||', '!']);
/** `=`, `!=` and `sameTerm` compare two operands; a constant among them is replaced only then. */
const OPERANDS_OF_A_COMPARISON = 2;
/** The prefix of a fresh variable this rewrite makes: long and specific, so no query's own variable meets it. */
const FRESH = '__ythril_source_address_';

type Node = Record<string, unknown>;
interface Term { termType: string; value: string }
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v);
const isIri = (v: unknown): v is Term => isNode(v) && v['termType'] === 'NamedNode' && typeof v['value'] === 'string';

/** How deep a path is searched for the predicates above: a path of a query is shallow, and this bounds a hand-built one. */
const PATH_DEPTH_MAX = 32;
/** Whether a pattern's predicate (a link, or a path built over links) names a predicate whose object is no node to resolve ({@link OBJECT_NOT_RESOLVED_BY}). */
function objectIsNotResolved(predicate: unknown, depth = 0): boolean {
  if (!isNode(predicate) || depth > PATH_DEPTH_MAX) return false;
  if (isIri(predicate)) return OBJECT_NOT_RESOLVED_BY.has(predicate.value);
  return Object.values(predicate).some(v => (Array.isArray(v) ? v.some(i => objectIsNotResolved(i, depth + 1)) : objectIsNotResolved(v, depth + 1)));
}

/** Copy of a node keeping its prototype (a pattern is an RDF/JS quad carrying the operation's fields). */
function copyOf<T extends object>(node: T): T {
  const out = Object.create(Object.getPrototypeOf(node)) as T;
  for (const k of Reflect.ownKeys(node)) (out as Record<string | symbol, unknown>)[k] = (node as Record<string | symbol, unknown>)[k];
  return out;
}

/** Every IRI constant in a node position of `node` (see the rule above). */
function constantsOf(node: unknown, out: Set<string>, seen: Set<unknown>): void {
  if (!isNode(node) && !Array.isArray(node)) return;
  if (seen.has(node)) return;
  seen.add(node);
  if (Array.isArray(node)) { node.forEach(n => constantsOf(n, out, seen)); return; }
  if (node['termType'] === 'Quad' || node['type'] === 'path') {
    if (isIri(node['subject'])) out.add(node['subject'].value);
    if (!objectIsNotResolved(node['predicate']) && isIri(node['object'])) out.add(node['object'].value);
    return;
  }
  if (node['type'] === 'values' && Array.isArray(node['bindings'])) {
    for (const row of node['bindings']) if (isNode(row)) for (const t of Object.values(row)) if (isIri(t)) out.add(t.value);
    return;
  }
  if (node['type'] === 'expression') {
    expressionConstants(node, out, seen);
    return;
  }
  if (node['type'] === 'extend' && isNode(node['expression'])) {
    const e = node['expression'];
    if (e['subType'] === 'term' && isIri(e['term'])) out.add(e['term'].value);
    else expressionConstants(e, out, seen);
    constantsOf(node['input'], out, seen);
    return;
  }
  for (const [k, v] of Object.entries(node)) if (k !== 'template') constantsOf(v, out, seen);
}

function expressionConstants(e: Node, out: Set<string>, seen: Set<unknown>): void {
  if (e['subType'] === 'existence') { constantsOf(e['input'], out, seen); return; }
  if (e['subType'] !== 'operator' || typeof e['operator'] !== 'string' || !Array.isArray(e['args'])) return;
  if (LOGICAL.has(e['operator'])) { for (const a of e['args']) if (isNode(a)) expressionConstants(a, out, seen); return; }
  if (Object.hasOwn(NODE_OPERATORS, e['operator'])) {
    for (const a of e['args']) if (isNode(a) && a['subType'] === 'term' && isIri(a['term'])) out.add(a['term'].value);
  }
}

/** The rewrite of one algebra, given each held constant's record addresses. */
class Rewrite {
  private fresh = 0;
  constructor(private readonly held: ReadonlyMap<string, readonly string[]>) {}

  private records(t: unknown): readonly string[] | undefined { return isIri(t) ? this.held.get(t.value) : undefined; }
  /** `t` replaced by its record's address when exactly one record holds it. */
  private term(t: unknown): unknown {
    const r = this.records(t);
    return r && r.length === 1 ? DataFactory.namedNode(r[0]!) : t;
  }
  private valuesOf(variable: Term, records: readonly string[]): Node {
    const name = variable.value;
    return { type: 'values', variables: [variable], bindings: records.map(r => ({ [name]: DataFactory.namedNode(r) })) };
  }

  /** A pattern or path with its held slots replaced; a slot two records hold becomes a fresh variable, its VALUES returned beside it. */
  private slots(node: Node, inTemplate: boolean): { node: Node; values: Node[] } {
    const out = copyOf(node);
    const values: Node[] = [];
    for (const slot of objectIsNotResolved(node['predicate']) ? ['subject'] : ['subject', 'object']) {
      const r = this.records(node[slot]);
      if (!r) continue;
      if (r.length === 1) { out[slot] = DataFactory.namedNode(r[0]!); continue; }
      if (inTemplate) continue;
      const v = DataFactory.variable(`${FRESH}${this.fresh++}`);
      out[slot] = v;
      values.push(this.valuesOf(v as unknown as Term, r));
    }
    return { node: out, values };
  }

  private joined(node: Node, values: Node[]): Node {
    return values.length === 0 ? node : { type: 'join', input: [...values, node] };
  }

  algebra(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(n => this.algebra(n));
    if (!isNode(node) || typeof node['termType'] === 'string' && node['termType'] !== 'Quad') return node;
    if (node['termType'] === 'Quad') return this.slots(node, true).node;
    if (node['type'] === 'bgp' && Array.isArray(node['patterns'])) {
      const values: Node[] = [];
      const patterns = node['patterns'].map((p: unknown) => {
        if (!isNode(p)) return p;
        const s = this.slots(p, false);
        values.push(...s.values);
        return s.node;
      });
      return this.joined({ ...copyOf(node), patterns }, values);
    }
    if (node['type'] === 'path') {
      const s = this.slots(node, false);
      return this.joined(s.node, s.values);
    }
    if (node['type'] === 'values' && Array.isArray(node['bindings'])) {
      const bindings: Node[] = [];
      for (const row of node['bindings'] as Node[]) {
        let rows: Node[] = [{ ...row }];
        for (const [name, t] of Object.entries(row)) {
          const r = this.records(t);
          if (!r) continue;
          rows = rows.flatMap(x => r.map(rec => ({ ...x, [name]: DataFactory.namedNode(rec) })));
        }
        bindings.push(...rows);
      }
      return { ...copyOf(node), bindings };
    }
    if (node['type'] === 'expression') return this.expression(node);
    if (node['type'] === 'extend' && isNode(node['expression']) && node['expression']['subType'] === 'term') {
      const input = this.algebra(node['input']);
      const r = this.records(node['expression']['term']);
      if (r && r.length > 1) return { type: 'join', input: [input, this.valuesOf(node['variable'] as Term, r)] };
      return { ...copyOf(node), input, expression: { ...node['expression'], term: this.term(node['expression']['term']) } };
    }
    const out = copyOf(node);
    for (const [k, v] of Object.entries(node)) {
      // An Update's templates (`delete`, `insert`) are quads, which `slots` replaces only where one record holds the constant (a variable cannot stand in a template).
      out[k] = k === 'template' ? v : this.algebra(v);
    }
    return out;
  }

  private expression(e: Node): Node {
    if (e['subType'] === 'existence') return { ...copyOf(e), input: this.algebra(e['input']) };
    if (e['subType'] !== 'operator' || typeof e['operator'] !== 'string' || !Array.isArray(e['args'])) return e;
    const op = e['operator'];
    if (LOGICAL.has(op)) return { ...copyOf(e), args: (e['args'] as Node[]).map(a => (isNode(a) ? this.expression(a) : a)) };
    const becomes = Object.hasOwn(NODE_OPERATORS, op) ? NODE_OPERATORS[op] : undefined;
    if (becomes === undefined) return e;
    const args = e['args'] as Node[];
    const term = (t: unknown): Node => ({ type: 'expression', subType: 'term', term: t });
    if (op === 'in' || op === 'notin') {
      const [first, ...list] = args;
      const expanded = list.flatMap(a => {
        const r = isNode(a) && a['subType'] === 'term' ? this.records(a['term']) : undefined;
        return r ? r.map(rec => term(DataFactory.namedNode(rec))) : [a];
      });
      return { ...copyOf(e), args: [first, ...expanded] };
    }
    const at = args.findIndex(a => isNode(a) && a['subType'] === 'term' && this.records(a['term']) !== undefined);
    if (at < 0 || args.length !== OPERANDS_OF_A_COMPARISON) return e;
    const r = this.records(args[at]!['term'])!;
    if (r.length === 1) return { ...copyOf(e), args: args.map((a, i) => (i === at ? term(DataFactory.namedNode(r[0]!)) : a)) };
    return { ...copyOf(e), operator: becomes, args: [args[1 - at]!, ...r.map(rec => term(DataFactory.namedNode(rec)))] };
  }
}

/**
 * `algebra` with every node-position constant that `held` maps to records replaced by those records' addresses (see the rule above). Pure: the holders are
 * read by {@link canonicalSourceAddresses}; this is the rewrite alone, so every position it touches (paths, `EXISTS`, `IN`, `&&`, `||`, `!`) is tested without a store.
 */
export function rewriteSourceAddresses<T>(algebra: T, held: ReadonlyMap<string, readonly string[]>): T {
  return new Rewrite(held).algebra(algebra) as T;
}

/** The members a query or Update reads, as this rewrite needs them: the space and its meta (the record address is written under its base). */
export interface CanonicalMember { space: string; meta: SpaceMeta }

/**
 * How the holders of `addresses` (keepable, distinct) in one member are read; a failed read throws the refusal of the SPARQL family. The
 * star path's door hands in one that answers holders held while the store took no write (`star/verdict-mirror.ts` `heldHoldersReader`).
 */
export type HoldersReader = (member: CanonicalMember, addresses: readonly string[], opts: { deadline?: number }) => Promise<Map<string, SourceHolder[]>>;

/** The plain reader: every ask reads the store. */
const readHolders: HoldersReader = (member, addresses, opts) => holdersOrRefusal(member.space, addresses, opts);

/**
 * `algebra` with every node-position constant that records of `members` hold as a source address replaced by those records' addresses (two
 * holders: both). The algebra is returned as it is when it names no address that could be held. A failed read throws: a query is never
 * answered as if nothing held the address. `holders` reads them (default: the store, every time).
 */
export async function canonicalSourceAddresses<T>(
  algebra: T, members: readonly CanonicalMember[], opts: { deadline?: number; holders?: HoldersReader } = {},
): Promise<T> {
  const found = new Set<string>();
  constantsOf(algebra, found, new Set());
  const asked = keepableAddressesOf(found);
  if (asked.length === 0 || members.length === 0) return algebra;
  const held = new Map<string, string[]>();
  for (const m of members) {
    const holders = await (opts.holders ?? readHolders)(m, asked, opts.deadline !== undefined ? { deadline: opts.deadline } : {});
    for (const [address, list] of holders) {
      const records = held.get(address) ?? [];
      for (const h of list) records.push(recordIri(m.meta, h.kind, h.id));
      held.set(address, records);
    }
  }
  if (held.size === 0) return algebra;
  for (const [k, v] of held) held.set(k, [...new Set(v)].sort());
  return rewriteSourceAddresses(algebra, held);
}
