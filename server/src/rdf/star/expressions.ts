/**
 * Comunica's own FILTER evaluator and ORDER BY comparator, run outside a query on terms the star evaluator hands them (Q-961, slice S4,
 * contract row 1).
 *
 * ## The question it answers
 *
 * "Does this row pass this FILTER expression, and how do these two terms order?" answered exactly as Comunica answers them inside a query,
 * because it is Comunica's code: the probe of S4 found that the engine's ORDER BY actor holds the two mediators the engine itself uses
 * (`mediatorExpressionEvaluatorFactory`, `mediatorTermComparatorFactory`), and that both run on RDF/JS terms with a context of three
 * entries (the data factory, the query timestamp, the function arguments cache).
 *
 * ## How it reaches them
 *
 * One `QueryEngine` of this module's own (the query path's engine is not touched) is walked breadth-first over its public fields, at most
 * {@link WALK_MAX_NODES} objects, for the actor named {@link ORDER_BY_ACTOR}. Nothing is patched or replaced: the actor is only read.
 *
 * ## What it prevents
 *
 * - **A second semantics.** No operator is re-implemented here: a type error is Comunica's, and is a failed filter, as in a query.
 * - **A changed engine read silently.** An engine without that actor, or an actor without the two mediators, throws at the first use
 *   with the reason; the star evaluator is then unusable, never wrong.
 * - **A stale clock.** An expression that reads the clock or draws a random value (`now`, `rand`, `uuid`, `struuid`, `bnode`) gets an
 *   evaluator of its own per answer; every other expression's evaluator is kept by its text, at most {@link EVALUATORS_MAX}.
 */
import type * as RDF from '@rdfjs/types';
import { QueryEngine } from '@comunica/query-sparql-rdfjs';
import { ActionContext } from '@comunica/core';
import { KeysInitQuery } from '@comunica/context-entries';
import { isExpressionError } from '@comunica/utils-expression-evaluator';
import { DataFactory } from 'n3';
import { LruMap } from '../../util/lru-map.js';

/** The name of the engine's ORDER BY actor, which holds both mediators. */
export const ORDER_BY_ACTOR = 'urn:comunica:default:query-operation/actors#orderby';
/** The most objects the walk for the actor visits: the engine's whole graph is far smaller. */
const WALK_MAX_NODES = 200_000;
/** The most evaluators kept by their expression's text. */
const EVALUATORS_MAX = 256;
/** Functions whose answer is not fixed by their arguments. */
const UNSTABLE = new Set(['now', 'rand', 'uuid', 'struuid', 'bnode']);

/** A row as an expression reads it: variable name (without `?`) to term; an unbound variable is absent. */
export type ExpressionRow = ReadonlyMap<string, RDF.Term>;

export interface StarExpressions {
  /** The test of `expression` (a filter expression of the parsed algebra): true when a row passes, false when it fails or errs as a type. */
  test(expression: unknown): Promise<(row: ExpressionRow) => Promise<boolean>>;
  /** ORDER BY's comparison of two terms (`undefined`: unbound, first), as Comunica sorts them ascending. */
  compare(a: RDF.Term | undefined, b: RDF.Term | undefined): number;
}

interface Mediator { mediate(action: Record<string, unknown>): Promise<unknown> }
interface Evaluator {
  evaluateAsEBV(bindings: unknown): Promise<boolean>;
  bindingsFactory: { bindings(entries: Array<[RDF.Variable, RDF.Term]>): unknown };
}
interface Comparator { orderTypes(a: RDF.Term | undefined, b: RDF.Term | undefined): number }

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object';
const isMediator = (v: unknown): v is Mediator => isObject(v) && typeof v['mediate'] === 'function';

/** The ORDER BY actor of `engine`: breadth-first over public fields, bounded. */
function orderByActor(engine: QueryEngine): { evaluators: Mediator; comparators: Mediator } {
  const queue: unknown[] = [engine];
  const seen = new Set<unknown>(queue);
  for (let at = 0; at < queue.length && at < WALK_MAX_NODES; at++) {
    const node = queue[at];
    if (!isObject(node)) continue;
    if (node['name'] === ORDER_BY_ACTOR) {
      const evaluators = node['mediatorExpressionEvaluatorFactory'];
      const comparators = node['mediatorTermComparatorFactory'];
      if (!isMediator(evaluators) || !isMediator(comparators)) throw new Error(`Comunica's ${ORDER_BY_ACTOR} holds no expression evaluator or term comparator mediator: the engine changed`);
      return { evaluators, comparators };
    }
    for (const value of Object.values(node)) if (isObject(value) && !seen.has(value)) { seen.add(value); queue.push(value); }
  }
  throw new Error(`Comunica's engine has no ${ORDER_BY_ACTOR}: the engine changed, and the star evaluator cannot run its filters`);
}

/** A context of the three entries the evaluator reads, with this answer's timestamp. */
const contextNow = (): ActionContext => new ActionContext({
  [KeysInitQuery.dataFactory.name]: DataFactory,
  [KeysInitQuery.queryTimestamp.name]: new Date(),
  [KeysInitQuery.functionArgumentsCache.name]: {},
});

/** Whether `e` calls a function whose answer is not fixed by its arguments. */
export function unstable(e: unknown): boolean {
  if (!isObject(e)) return false;
  if (typeof e['operator'] === 'string' && UNSTABLE.has(e['operator'].toLowerCase())) return true;
  return Array.isArray(e['args']) && e['args'].some(unstable);
}

let made: Promise<StarExpressions> | null = null;

/** The process's one {@link StarExpressions}, made on first use. */
export function starExpressions(): Promise<StarExpressions> {
  made ??= make().catch((err: unknown) => { made = null; throw err; });
  return made;
}

async function make(): Promise<StarExpressions> {
  const { evaluators, comparators } = orderByActor(new QueryEngine());
  const comparator = await comparators.mediate({ context: contextNow() }) as Comparator;
  if (typeof comparator.orderTypes !== 'function') throw new Error('Comunica\'s term comparator has no orderTypes: the engine changed');
  const kept = new LruMap<string, Evaluator>(EVALUATORS_MAX);
  const variables = new Map<string, RDF.Variable>();
  const variable = (name: string): RDF.Variable => {
    let v = variables.get(name);
    if (!v) { v = DataFactory.variable(name); variables.set(name, v); }
    return v;
  };

  async function evaluatorOf(expression: unknown): Promise<Evaluator> {
    const stable = !unstable(expression);
    const text = stable ? JSON.stringify(expression) : '';
    const hit = stable ? kept.get(text) : undefined;
    if (hit) return hit;
    const evaluator = await evaluators.mediate({ algExpr: expression, context: contextNow() }) as Evaluator;
    if (stable) kept.set(text, evaluator);
    return evaluator;
  }

  return {
    async test(expression) {
      const evaluator = await evaluatorOf(expression);
      return async (row) => {
        const entries: Array<[RDF.Variable, RDF.Term]> = [];
        for (const [name, term] of row) entries.push([variable(name), term]);
        try {
          return await evaluator.evaluateAsEBV(evaluator.bindingsFactory.bindings(entries));
        } catch (err) {
          // A FILTER whose expression errs as a type is false (SPARQL 1.1, 17.2); any other failure is ours.
          if (isExpressionError(err as Error)) return false;
          throw err;
        }
      };
    },
    compare: (a, b) => comparator.orderTypes(a, b),
  };
}
