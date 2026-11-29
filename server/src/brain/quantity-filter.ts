/**
 * What does this caller's predicate on a quantity mean in this space, for this kind of record? (Q-996, Q-997)
 *
 * A property a type marks `carries: { kind: 'quantity', unit }` stores the number in the unit its writer used, and its value in the usual
 * unit as `_converted.<q>` (Q-992). A numeric comparison on `properties.<q>` is therefore rewritten, per space and per kind, into one branch
 * per usual unit over the marking types (`{type: {$in: [...]}, '_converted.<q>': <the comparison, its operand converted>}`) and one raw branch
 * for every other record (`{type: {$nin: [...]}, 'properties.<q>': <the comparison as written>}`); an edge is keyed by `label`.
 *
 * ## What it prevents
 *
 *  - **One grammar or one door comparing raw numbers where another compares usual units.** Both filter grammars reach here in the Mongo form
 *    (the operator form is lowered by `buildMongoFilter`, which carries `unit` as `$unit`), and both read doors (`filter`, `recall`) compose
 *    the result per member, so 600 g matches `>= 0.5` kg everywhere or nowhere.
 *  - **A `$unit` reaching the store.** The sanitizer accepts unknown `$` operators by design; a `$unit` the rewrite does not consume would be
 *    the store's unknown-operator error. {@link readQuantityOperands} refuses a misplaced or malformed one before any read, and the rewrite
 *    consumes every one it accepts (a space where nothing marks the property contributes a clause that matches nothing).
 *  - **An answer from stale converted values.** {@link quantityPredicateFor} and {@link convertedValuesCurrent} join the space's sweep for at most
 *    {@link CONVERTED_WAIT_MS} and refuse with `503 converted_values_building` when it has not finished; a predicate naming no marked quantity
 *    never asks, so a stale marker costs nothing to the rest of the reads.
 *
 * Runs AFTER the caller's filter was checked (`checkCallerFilter`, `resolveRecallFilter`): a caller's own `_converted` predicate is refused
 * there, by the order-only rule, while the composition here is the server's (`composedByServer`).
 */
import { readUcum, ucumConvert, UcumRefused } from '@ythril-network/schema';
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { CONVERTED } from '../sync/local-only-fields.js';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import { restampConvertedIfStale } from './converted-sweep.js';
import { kindOfCollection } from './converted-values.js';
import { ConvertedValuesBuilding } from '../util/errors.js';
import { peerText } from '../util/log.js';
import { RECORD_TYPES } from '../config/types-knowledge.js';
import { buildMongoFilter, type FilterExpression } from './filter.js';
import { isRawFilter, rawFilterFor, type RawMongoFilter, type RecallFilter, type PerSpaceRecallFilter } from './recall-filter.js';

/** How long a read naming a quantity waits for a stale space's sweep before it answers 503: below every read door's own deadline. */
export const CONVERTED_WAIT_MS = 2000;

const PROPERTIES = 'properties.';
const NUMERIC_OPS: ReadonlySet<string> = new Set(['$eq', '$ne', '$gt', '$gte', '$lt', '$lte', '$in', '$nin']);
/** Operators that say something of the stored property that is not a numeric comparison, kept on it in every branch. */
const PASS_THROUGH_OPS: ReadonlySet<string> = new Set(['$exists', '$type']);
const UNIT = '$unit';

type Doc = Record<string, unknown>;
const isPlain = (v: unknown): v is Doc => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** A numeric comparison operand: a number, or for `$in`/`$nin` a non-empty list of numbers. */
function numericOperand(op: string, v: unknown): boolean {
  return op === '$in' || op === '$nin' ? Array.isArray(v) && v.length > 0 && v.every(isNumber) : isNumber(v);
}

/** `{$gt: 1}` and the like: an object of numeric comparisons only. */
function isNumericComparison(v: unknown): v is Doc {
  return isPlain(v) && Object.keys(v).length > 0 && Object.entries(v).every(([op, x]) => NUMERIC_OPS.has(op) && numericOperand(op, x));
}

/**
 * The value of a `properties.<q>` key read as a numeric comparison: the numeric part, the pass-through part and the unit; or `undefined`
 * when it is not one (a string, a regex, `null`, a sub-document), which leaves it whole on the raw path.
 */
function readComparison(v: unknown): { numeric: Doc; pass: Doc; unit: string | undefined } | undefined {
  if (isNumber(v)) return { numeric: { $eq: v }, pass: {}, unit: undefined };
  if (!isPlain(v)) return undefined;
  const numeric: Doc = {};
  const pass: Doc = {};
  let unit: string | undefined;
  for (const [op, x] of Object.entries(v)) {
    if (op === UNIT && typeof x === 'string') unit = x;
    else if (NUMERIC_OPS.has(op) && numericOperand(op, x)) numeric[op] = x;
    else if (op === '$not' && isNumericComparison(x)) numeric[op] = x;
    else if (PASS_THROUGH_OPS.has(op)) pass[op] = x;
    else return undefined;
  }
  return Object.keys(numeric).length > 0 ? { numeric, pass, unit } : undefined;
}

/** The refusal a misplaced `$unit` gets, with the form that works. */
const MISPLACED_UNIT = '`$unit` belongs in the comparison of a property, beside the number it qualifies: '
  + '{"properties.weight": {"$gte": 500, "$unit": "g"}} (in the operator form: {"properties.weight": {"gte": 500, "unit": "g"}}).';

/** Any `$unit` anywhere under `node`, which is a refusal: it is out of place. */
function refuseNestedUnit(node: unknown): string | undefined {
  if (Array.isArray(node)) { for (const x of node) { const e = refuseNestedUnit(x); if (e) return e; } return undefined; }
  if (!isPlain(node)) return undefined;
  for (const [k, v] of Object.entries(node)) {
    if (k === UNIT) return MISPLACED_UNIT;
    const e = refuseNestedUnit(v);
    if (e) return e;
  }
  return undefined;
}

/** The refusal of a unit code that is no UCUM unit, in the converter's own sentence, or `undefined`. */
function unitCodeRefusal(code: unknown): string | undefined {
  if (typeof code !== 'string') return '`$unit` must be a UCUM unit code written as a string, such as "g", "kg" or "[lb_av]".';
  const read = readUcum(code);
  return 'refused' in read ? read.sentence : undefined;
}

/**
 * Check every `$unit` of a caller's predicate without any meta: a string the converter reads, beside a numeric comparison, directly in the
 * operator object of a `properties.<p>` key at field position (the top level and inside `$and`/`$or`/`$nor`). Run once per call where the
 * caller's filter is checked, so a malformed ask is refused before any read and before recall embeds anything.
 */
export function readQuantityOperands(predicate: Doc): { ok: true } | { error: string } {
  const walk = (doc: unknown): string | undefined => {
    if (!isPlain(doc)) return undefined;
    for (const [key, val] of Object.entries(doc)) {
      if (key === '$and' || key === '$or' || key === '$nor') {
        if (Array.isArray(val)) for (const clause of val) { const e = walk(clause); if (e) return e; }
        continue;
      }
      if (key.startsWith(PROPERTIES) && isPlain(val) && UNIT in val) {
        const bad = unitCodeRefusal(val[UNIT]);
        if (bad) return bad;
        if (!readComparison(val)) {
          return `\`$unit\` qualifies a number: '${peerText(key)}' carries it beside no numeric comparison ($eq, $ne, $gt, $gte, $lt, $lte, $in, $nin, `
            + 'or $not over one of those). ' + MISPLACED_UNIT;
        }
        const nested = refuseNestedUnit(Object.fromEntries(Object.entries(val).filter(([k]) => k !== UNIT)));
        if (nested) return nested;
        continue;
      }
      const nested = refuseNestedUnit(val);
      if (nested) return nested;
    }
    return undefined;
  };
  const error = walk(predicate);
  return error ? { error } : { ok: true };
}

/** The quantity marks of `kind` in `meta`: property → (type → usual unit). An edge's types are its labels, as `convertedOf` keys them. */
function marksOf(meta: SpaceMeta | undefined, kind: KnowledgeType | undefined): Map<string, Map<string, string>> {
  const marks = new Map<string, Map<string, string>>();
  if (!kind) return marks;
  for (const [type, schema] of Object.entries(meta?.typeSchemas?.[kind] ?? {})) {
    for (const [property, p] of Object.entries(schema?.propertySchemas ?? {})) {
      if (p?.carries?.kind !== 'quantity') continue;
      let byType = marks.get(property);
      if (!byType) { byType = new Map(); marks.set(property, byType); }
      byType.set(type, p.carries.unit);
    }
  }
  return marks;
}

/** The operand converted from `unit` to `to`, through the one converter (`ucumConvert`); throws `UcumRefused` for units that do not compare. */
function convertOps(numeric: Doc, unit: string | undefined, to: string): Doc {
  if (unit === undefined) return numeric;
  const one = (x: number) => ucumConvert(x, unit, to);
  const out: Doc = {};
  for (const [op, x] of Object.entries(numeric)) {
    if (op === '$not') out[op] = convertOps(x as Doc, unit, to);
    else out[op] = Array.isArray(x) ? (x as number[]).map(one) : one(x as number);
  }
  return out;
}

/** Thrown inside the walk and answered as the caller's refusal. */
class QuantityRefusal extends Error {}

/** What a predicate means once its quantities are rewritten: the predicate, and the properties a `$unit` named that no type of the kind marks. */
export type QuantityPredicate = { predicate: Doc; unmarked: string[] } | { error: string };

/**
 * The caller's predicate with every numeric comparison on a marked quantity rewritten for `kind` in a space whose meta is `meta`. Pure. A
 * predicate naming no marked quantity and no `$unit` is returned itself (the same object), so every existing filter is byte for byte the
 * predicate it was.
 */
export function quantityPredicate(meta: SpaceMeta | undefined, kind: KnowledgeType | undefined, predicate: Doc): QuantityPredicate {
  const marks = marksOf(meta, kind);
  const typeKey = kind === 'edge' ? 'label' : 'type';
  const unmarked = new Set<string>();

  const clauseFor = (key: string, val: unknown): Doc | undefined => {
    if (!key.startsWith(PROPERTIES)) return undefined;
    const property = key.slice(PROPERTIES.length);
    const cmp = readComparison(val);
    if (!cmp) return undefined;
    const byType = marks.get(property);
    if (!byType || byType.size === 0) {
      if (cmp.unit === undefined) return undefined;
      unmarked.add(property);
      return { _id: { $in: [] } };
    }
    const byUnit = new Map<string, string[]>();
    for (const [type, unit] of byType) {
      const types = byUnit.get(unit);
      if (types) types.push(type); else byUnit.set(unit, [type]);
    }
    if (cmp.unit === undefined && byUnit.size > 1) {
      const which = [...byType].map(([type, unit]) => `${peerText(unit)} (${peerText(type)})`).join(' and in ');
      throw new QuantityRefusal(`${peerText(property)} is a quantity in ${which}; say which unit the number is in with `
        + '`$unit` (Mongo form) or `unit` (operator form).');
    }
    const passOf = (): Doc => (Object.keys(cmp.pass).length > 0 ? { [key]: cmp.pass } : {});
    const branches: Doc[] = [];
    for (const [unit, types] of byUnit) {
      let ops: Doc;
      try { ops = convertOps(cmp.numeric, cmp.unit, unit); } catch (err) {
        if (err instanceof UcumRefused) throw new QuantityRefusal(err.sentence);
        throw err;
      }
      branches.push({ [typeKey]: { $in: types }, [`${CONVERTED}.${property}`]: ops, ...passOf() });
    }
    // An unmarked number has no unit to compare with, so a comparison that names one leaves every record of another type out.
    if (cmp.unit === undefined) branches.push({ [typeKey]: { $nin: [...byType.keys()] }, [key]: { ...cmp.numeric, ...cmp.pass } });
    return branches.length === 1 ? branches[0] : { $or: branches };
  };

  const refuseExpr = (expr: unknown): void => {
    if (typeof expr === 'string') {
      if (expr.startsWith(`$${PROPERTIES}`) && marks.has(expr.slice(1 + PROPERTIES.length))) {
        const field = expr.slice(1);
        throw new QuantityRefusal(`inside \`$expr\` a quantity would compare its stored number, not its value in the usual unit; write the `
          + `comparison as a field: {"${peerText(field)}": {"$gte": 0.5}}`);
      }
      return;
    }
    if (Array.isArray(expr)) { for (const x of expr) refuseExpr(x); return; }
    if (isPlain(expr)) for (const v of Object.values(expr)) refuseExpr(v);
  };

  /** The object at a field position, rewritten, or itself when nothing in it changed. */
  const rewrite = (doc: Doc): Doc => {
    let changed = false;
    const rest: Doc = {};
    const added: Doc[] = [];
    for (const [key, val] of Object.entries(doc)) {
      if ((key === '$and' || key === '$or' || key === '$nor') && Array.isArray(val)) {
        const clauses = val.map(c => (isPlain(c) ? rewrite(c) : c));
        if (clauses.some((c, i) => c !== val[i])) { changed = true; rest[key] = clauses; } else rest[key] = val;
        continue;
      }
      if (key === '$expr') { refuseExpr(val); rest[key] = val; continue; }
      const clause = clauseFor(key, val);
      if (clause) { changed = true; added.push(clause); } else rest[key] = val;
    }
    if (!changed) return doc;
    if (added.length === 0) return rest;
    return Object.keys(rest).length === 0 && added.length === 1 ? added[0]! : { $and: [...(Object.keys(rest).length > 0 ? [rest] : []), ...added] };
  };

  try {
    return { predicate: rewrite(predicate), unmarked: [...unmarked] };
  } catch (err) {
    if (err instanceof QuantityRefusal) return { error: err.message };
    throw err;
  }
}

/**
 * Wait until `spaceId`'s converted values are current: start or join its single-flight sweep and wait at most {@link CONVERTED_WAIT_MS}.
 * @throws ConvertedValuesBuilding when the sweep has not finished in time, or could not: a read never answers from stale values.
 */
export async function convertedValuesCurrent(spaceId: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), CONVERTED_WAIT_MS); });
  try {
    const done = await Promise.race([restampConvertedIfStale(spaceId), late]);
    if (!done?.finished) throw new ConvertedValuesBuilding(spaceId);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The predicate one member of a call reads with, for the records of `collection` (a brain collection part: `entities`, `edges`, ...): the
 * rewrite under that member's own marks, after the staleness gate when the predicate names a marked quantity there. The forgettable part
 * (the gate) is inside, so no door can compose a rewritten predicate without it.
 */
export async function quantityPredicateFor(spaceId: string, collection: string, predicate: Doc): Promise<{ predicate: Doc; unmarked: string[] }> {
  const r = quantityPredicate(getSpaceMeta(spaceId), kindOfCollection(collection), predicate);
  if ('error' in r) throw new QuantityRefusalError(r.error);
  if (r.predicate !== predicate && containsConverted(r.predicate)) await convertedValuesCurrent(spaceId);
  return r;
}

/** Whether a rewritten predicate reads `_converted` anywhere (an all-unmarked rewrite matches nothing and needs no gate). */
function containsConverted(doc: unknown): boolean {
  if (Array.isArray(doc)) return doc.some(containsConverted);
  if (!isPlain(doc)) return false;
  return Object.entries(doc).some(([k, v]) => k.startsWith(`${CONVERTED}.`) || containsConverted(v));
}

/** A caller's quantity ask refused: the door answers it as the caller's error. */
export class QuantityRefusalError extends Error {}

/** The sentence for a `$unit` on a property no member of the call marks: a typo is a refusal, not an empty page. */
export function unmarkedUnitRefusal(properties: Iterable<string>): string {
  const names = [...new Set(properties)].map(p => peerText(p));
  return `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} not a quantity in any space this call reads; \`$unit\` applies to a property `
    + 'a type marks as a quantity.';
}

/**
 * The quantities `collection`'s records can be sorted by in the spaces of a call: every property some type of its kind marks in some member.
 * A member that does not mark it contributes records without the key, which sort last.
 */
export function quantitySortables(spaceIds: readonly string[], collection: string): Set<string> {
  const kind = kindOfCollection(collection);
  const out = new Set<string>();
  for (const id of spaceIds) for (const property of marksOf(getSpaceMeta(id), kind).keys()) out.add(property);
  return out;
}

/**
 * A recall filter as each space of the call reads it (Q-996): the caller's filter itself when no space marks a quantity it names (so an
 * operator-form filter keeps its native pre-filter), otherwise one raw filter per space whose `__byKind` holds the rewrite of every record
 * kind. Resolved before the query is embedded, so a refusal or the `converted_values_building` 503 comes first.
 */
export async function quantityRecallFilters(filter: FilterExpression | RawMongoFilter | undefined, spaceIds: readonly string[]):
  Promise<RecallFilter | PerSpaceRecallFilter | undefined> {
  if (!filter) return filter;
  const mongo = isRawFilter(filter) ? rawFilterFor(filter, undefined) : buildMongoFilter(filter as FilterExpression);
  const operands = readQuantityOperands(mongo);
  if ('error' in operands) throw new QuantityRefusalError(operands.error);
  const perSpace = new Map<string, RecallFilter | undefined>();
  const unmarkedIn = new Map<string, number>();
  let pairs = 0;
  let changed = false;
  for (const id of spaceIds) {
    const meta = getSpaceMeta(id);
    const byKind: Record<string, Doc> = {};
    let reads = false;
    for (const kind of RECORD_TYPES) {
      pairs++;
      const r = quantityPredicate(meta, kind === 'file' ? undefined : kind, mongo);
      if ('error' in r) throw new QuantityRefusalError(r.error);
      for (const p of r.unmarked) unmarkedIn.set(p, (unmarkedIn.get(p) ?? 0) + 1);
      if (r.predicate === mongo) continue;
      byKind[kind] = r.predicate;
      changed = true;
      reads ||= containsConverted(r.predicate);
    }
    if (reads) await convertedValuesCurrent(id);
    perSpace.set(id, Object.keys(byKind).length > 0 ? { __raw: mongo, __byKind: byKind } : filter);
  }
  const unmarked = [...unmarkedIn].filter(([, n]) => n === pairs).map(([p]) => p);
  if (unmarked.length > 0) throw new QuantityRefusalError(unmarkedUnitRefusal(unmarked));
  return changed ? perSpace : filter;
}

/** Whether `spaceId` marks `property` on some type of `collection`'s kind: the members a quantity sort must gate on. */
export function marksQuantity(spaceId: string, collection: string, property: string): boolean {
  return marksOf(getSpaceMeta(spaceId), kindOfCollection(collection)).has(property);
}
