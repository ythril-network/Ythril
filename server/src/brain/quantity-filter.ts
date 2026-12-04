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
 *  - **An answer from stale converted values.** {@link quantityPredicatesFor}, {@link quantityRecallFilters} and {@link convertedValuesCurrent} wait,
 *    under ONE deadline of {@link CONVERTED_WAIT_MS} for every member of the call, for a restamp already running, and refuse with
 *    `503 converted_values_building` when none runs or it has not finished: a read never starts the restamp, which writes into the space (a token
 *    holding only `read` would cause a write). A predicate naming no marked quantity never asks, so a stale marker costs nothing to the rest of the reads.
 *  - **A sort that mixes usual units.** {@link sortableQuantitiesOf} refuses `properties.<q>` where the marking types, or the members of a call,
 *    disagree on the usual unit, in the filter's own words; when the filter names its types ({@link typesNamedBy}) only those types' marks decide.
 *  - **A stored number compared beside a `null` test.** A comparison with a `null` sibling converts the number and keeps the test ON THE STORED
 *    property (a record whose unit does not convert holds a value and no converted value, so the test cannot read `_converted`); a sibling that is
 *    neither is refused on a marked property.
 *
 * Runs AFTER the caller's filter was checked (`checkCallerFilter`, `resolveRecallFilter`): a caller's own `_converted` predicate is refused
 * there, by the order-only rule, while the composition here is the server's (`composedByServer`).
 */
import { readUcum, ucumConvert, UcumRefused } from '@ythril-network/schema';
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { CONVERTED } from '../sync/local-only-fields.js';
import { getSpaceMeta } from '../spaces/schema-validation.js';
import { convertedStateOf } from './converted-sweep.js';
import type { SpaceBackfillResult } from '../util/space-backfill-pass.js';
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

/** A `null` test an operator makes beside a number: `$eq`/`$ne` with `null`, or `$in`/`$nin` over numbers and at least one `null`. */
function nullTest(op: string, v: unknown): boolean {
  if (op === '$eq' || op === '$ne') return v === null;
  return (op === '$in' || op === '$nin') && Array.isArray(v) && v.includes(null) && v.every(x => x === null || isNumber(x));
}

/**
 * A comparison on a quantity as read: the numeric part (read on the converted value), the `null` tests beside it (read on the stored property:
 * `raw` is ANDed, each `inOrNull` list is the numbers of an `$in` that also holds a `null`, ORed with "holds none"), the operators as written
 * (`plain`, for a record of a type that marks nothing), the pass-through part and the unit.
 */
type Comparison = { numeric: Doc; raw: Doc; inOrNull: number[][]; plain: Doc; pass: Doc; unit: string | undefined };

/**
 * The value of a `properties.<q>` key read as a numeric comparison; `'mixed'` when it holds a number beside an operator that is neither a number, a
 * `null` test nor pass-through (a stored number would be compared where the usual unit is meant); or `undefined` when it holds no number (a string,
 * a regex, `null` alone, a sub-document), which leaves it whole on the raw path.
 */
function readComparison(v: unknown): Comparison | 'mixed' | undefined {
  if (isNumber(v)) return { numeric: { $eq: v }, raw: {}, inOrNull: [], plain: { $eq: v }, pass: {}, unit: undefined };
  if (!isPlain(v)) return undefined;
  const numeric: Doc = {};
  const raw: Doc = {};
  const inOrNull: number[][] = [];
  const plain: Doc = {};
  const pass: Doc = {};
  let unit: string | undefined;
  let hasNumber = false;
  let other = false;
  for (const [op, x] of Object.entries(v)) {
    if (op === UNIT && typeof x === 'string') unit = x;
    else if (NUMERIC_OPS.has(op) && numericOperand(op, x)) { numeric[op] = x; plain[op] = x; hasNumber = true; }
    else if (NUMERIC_OPS.has(op) && nullTest(op, x)) {
      plain[op] = x;
      const numbers = Array.isArray(x) ? x.filter(isNumber) : [];
      if (op === '$eq' || op === '$ne') raw[op] = null;
      else if (op === '$nin') { raw['$ne'] = null; if (numbers.length > 0) numeric[op] = numbers; }
      else if (numbers.length > 0) inOrNull.push(numbers);
      else raw[op] = [null];
      hasNumber ||= numbers.length > 0;
    }
    else if (op === '$not' && isNumericComparison(x)) { numeric[op] = x; plain[op] = x; hasNumber = true; }
    else if (PASS_THROUGH_OPS.has(op)) pass[op] = x;
    else {
      // A list that holds a number beside something else ($in: [0.5, 'x']) is a number compared with a sibling that cannot be converted.
      if (NUMERIC_OPS.has(op) && Array.isArray(x) && x.some(isNumber)) hasNumber = true;
      other = true;
    }
  }
  if (!hasNumber) return undefined;
  return other ? 'mixed' : { numeric, raw, inOrNull, plain, pass, unit };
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
      // A `$unit` as the KEY of a clause qualifies no number: it would reach the store as an unknown operator.
      if (key === UNIT) return MISPLACED_UNIT;
      if (key === '$and' || key === '$or' || key === '$nor') {
        if (Array.isArray(val)) for (const clause of val) { const e = walk(clause); if (e) return e; }
        continue;
      }
      if (key.startsWith(PROPERTIES) && isPlain(val) && UNIT in val) {
        const bad = unitCodeRefusal(val[UNIT]);
        if (bad) return bad;
        const cmp = readComparison(val);
        if (cmp === undefined) {
          return `\`$unit\` qualifies a number: '${peerText(key)}' carries it beside no numeric comparison ($eq, $ne, $gt, $gte, $lt, $lte, $in, $nin, `
            + 'or $not over one of those). ' + MISPLACED_UNIT;
        }
        if (cmp === 'mixed') return `\`$unit\` qualifies a number: '${peerText(key)}' holds a number beside an operator that is no numeric comparison or null test. ` + MISPLACED_UNIT;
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

/**
 * The quantity marks of `kind` in `meta`: property → (type → usual unit). An edge's types are its labels, as `convertedOf` keys them. With `types`
 * only those types' marks (a sort whose filter chose its types).
 */
function marksOf(meta: SpaceMeta | undefined, kind: KnowledgeType | undefined, types?: ReadonlySet<string>): Map<string, Map<string, string>> {
  const marks = new Map<string, Map<string, string>>();
  if (!kind) return marks;
  for (const [type, schema] of Object.entries(meta?.typeSchemas?.[kind] ?? {})) {
    if (types && !types.has(type)) continue;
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
  // A `null` (a null test beside a number) has no unit and is kept as it is.
  const one = (x: number | null) => (x === null ? null : ucumConvert(x, unit, to));
  const out: Doc = {};
  for (const [op, x] of Object.entries(numeric)) {
    if (op === '$not') out[op] = convertOps(x as Doc, unit, to);
    else out[op] = Array.isArray(x) ? (x as (number | null)[]).map(one) : one(x as number | null);
  }
  return out;
}

/** A caller's quantity ask refused: thrown inside the walk and by the composers, answered by the doors as the caller's error. */
export class QuantityRefusal extends Error {}

/** `weight is a quantity in kg (Parcel) and in g (Bead)`: the types' usual units, in the words the filter and the sort refuse with. */
function quantityInUnits(property: string, pairs: Iterable<readonly [type: string, unit: string]>): string {
  return `${peerText(property)} is a quantity in ${[...pairs].map(([type, unit]) => `${peerText(unit)} (${peerText(type)})`).join(' and in ')}`;
}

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
    if (cmp === 'mixed') {
      if (!byType || byType.size === 0) return undefined;
      throw new QuantityRefusal(`${peerText(property)} is a quantity: its comparison holds a number beside an operator that is neither a numeric `
        + 'comparison nor a null test, and a stored number would be compared where its usual unit is meant. Compare it with $eq, $ne, $gt, $gte, $lt, $lte, '
        + '$in, $nin or $not over those, with a null test beside them ($ne: null, $in: [0.5, null]), and $exists or $type.');
    }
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
      throw new QuantityRefusal(`${quantityInUnits(property, byType)}; say which unit the number is in with `
        + '`$unit` (Mongo form) or `unit` (operator form).');
    }
    const passOf = (): Doc => (Object.keys(cmp.pass).length > 0 ? { [key]: cmp.pass } : {});
    const converted = `${CONVERTED}.${property}`;
    const branches: Doc[] = [];
    for (const [unit, types] of byUnit) {
      let ops: Doc;
      let lists: number[][];
      try {
        ops = convertOps(cmp.numeric, cmp.unit, unit);
        lists = cmp.inOrNull.map(nums => convertOps({ $in: nums }, cmp.unit, unit)['$in'] as number[]);
      } catch (err) {
        if (err instanceof UcumRefused) throw new QuantityRefusal(err.sentence);
        throw err;
      }
      // The `null` tests read the STORED property: a record whose unit does not convert has a value and no converted value.
      const tests: Doc[] = [
        ...(Object.keys(cmp.raw).length > 0 ? [{ [key]: cmp.raw }] : []),
        ...lists.map(nums => ({ $or: [{ [converted]: { $in: nums } }, { [key]: { $eq: null } }] })),
      ];
      branches.push({
        [typeKey]: { $in: types },
        ...(Object.keys(ops).length > 0 ? { [converted]: ops } : {}),
        ...passOf(),
        ...(tests.length > 0 ? { $and: tests } : {}),
      });
    }
    // An unmarked number has no unit to compare with, so a comparison that names one leaves every record of another type out.
    if (cmp.unit === undefined) branches.push({ [typeKey]: { $nin: [...byType.keys()] }, [key]: { ...cmp.plain, ...cmp.pass } });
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
 * Wait until the converted values of `spaceIds` are current, one deadline over all of them: a space owed a restamp that is RUNNING is waited for
 * (the passes run side by side, so the call waits once, at most {@link CONVERTED_WAIT_MS}); a space owed one with none running is answered at once.
 * **It never starts a restamp** (`convertedStateOf`): a read that could would let a token holding only `read` cause a write into the space.
 * @throws ConvertedValuesBuilding when a space has no restamp running, or one has not finished in time: a read never answers from stale values.
 */
export async function convertedValuesCurrent(spaceIds: Iterable<string>): Promise<void> {
  const owed = new Map<string, Promise<SpaceBackfillResult>>();
  for (const id of spaceIds) {
    const state = convertedStateOf(id);
    if (state.current) continue;
    if (!state.running) throw new ConvertedValuesBuilding(id);
    owed.set(id, state.running);
  }
  if (owed.size === 0) return;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), CONVERTED_WAIT_MS); });
  try {
    const done = await Promise.race([Promise.all(owed.values()), late]);
    const ids = [...owed.keys()];
    const unfinished = done === undefined ? ids[0] : ids.find((_, i) => !done[i]!.finished);
    if (unfinished !== undefined) throw new ConvertedValuesBuilding(unfinished);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether a rewritten predicate reads `_converted` anywhere (an all-unmarked rewrite matches nothing and needs no gate). */
function containsConverted(doc: unknown): boolean {
  if (Array.isArray(doc)) return doc.some(containsConverted);
  if (!isPlain(doc)) return false;
  return Object.entries(doc).some(([k, v]) => k.startsWith(`${CONVERTED}.`) || containsConverted(v));
}

/** The sentence for a `$unit` on a property no member of the call marks: a typo is a refusal, not an empty page. */
function unmarkedUnitRefusal(properties: Iterable<string>): string {
  const names = [...new Set(properties)].map(p => peerText(p));
  return `${names.join(', ')} ${names.length === 1 ? 'is' : 'are'} not a quantity in any space this call reads; \`$unit\` applies to a property `
    + 'a type marks as a quantity.';
}

/** Refuse the properties a `$unit` named that none of `total` members' kinds marks (`unmarkedIn`: property → how many members' kinds did not). */
function refuseUnmarkedEverywhere(unmarkedIn: ReadonlyMap<string, number>, total: number): void {
  const unmarked = [...unmarkedIn].filter(([, n]) => n === total).map(([p]) => p);
  if (unmarked.length > 0) throw new QuantityRefusal(unmarkedUnitRefusal(unmarked));
}

/**
 * The predicate each member of a call reads with, for the records of `collection` (a brain collection part: `entities`, `edges`, ...): the
 * rewrite of THAT member's predicate (`predicates`, by member: a type reads by each member's own hierarchy, Q-771) under its own marks, then
 * ONE staleness gate over every member the answer reads converted values of (a predicate that names a marked quantity there, or a sort by
 * `sortQuantity` where it is marked). The forgettable parts (the gate and the refusal of a `$unit` no member marks) are inside, so no door
 * can compose a rewritten predicate without them. A member `predicates` does not hold is refused, never read with another's predicate.
 */
export async function quantityPredicatesFor(spaceIds: readonly string[], collection: string, predicates: ReadonlyMap<string, Doc>, sortQuantity?: string):
  Promise<ReadonlyMap<string, Doc>> {
  const kind = kindOfCollection(collection);
  const out = new Map<string, Doc>();
  const unmarkedIn = new Map<string, number>();
  const gated: string[] = [];
  for (const id of spaceIds) {
    const meta = getSpaceMeta(id);
    const predicate = predicates.get(id);
    if (predicate === undefined) throw new TypeError(`quantityPredicatesFor: no predicate for member '${id}'`);
    const r = quantityPredicate(meta, kind, predicate);
    if ('error' in r) throw new QuantityRefusal(r.error);
    out.set(id, r.predicate);
    for (const p of r.unmarked) unmarkedIn.set(p, (unmarkedIn.get(p) ?? 0) + 1);
    if ((r.predicate !== predicate && containsConverted(r.predicate)) || (sortQuantity !== undefined && marksOf(meta, kind).has(sortQuantity))) gated.push(id);
  }
  refuseUnmarkedEverywhere(unmarkedIn, spaceIds.length);
  await convertedValuesCurrent(gated);
  return out;
}

/**
 * The types a predicate names, when it chooses them: a top-level `type` (an edge's `label`) given as a string, `$eq` or `$in`, alone or inside a
 * top-level `$and`; `undefined` when it does not (no key, `$ne`, `$regex`, `$or`). Of several `$and` clauses that name types the first is
 * read: the answer is then a superset of the types the record can be, which only makes the sort's refusal stricter, never wrong.
 */
export function typesNamedBy(predicate: Doc, kind: KnowledgeType | undefined): ReadonlySet<string> | undefined {
  const key = kind === 'edge' ? 'label' : 'type';
  const v = predicate[key];
  if (typeof v === 'string') return new Set([v]);
  if (isPlain(v)) {
    const only = Object.keys(v).length === 1;
    if (only && typeof v['$eq'] === 'string') return new Set([v['$eq']]);
    if (only && Array.isArray(v['$in']) && v['$in'].length > 0 && v['$in'].every(x => typeof x === 'string')) return new Set(v['$in'] as string[]);
  }
  const clauses = predicate['$and'];
  if (Array.isArray(clauses)) {
    for (const clause of clauses) {
      const named = isPlain(clause) ? typesNamedBy(clause, kind) : undefined;
      if (named) return named;
    }
  }
  return undefined;
}

/**
 * The types a call's predicates name, one per member ({@link typesNamedBy} of each): their union, or `undefined` when any member's predicate
 * does not choose its types. A type reads per member (Q-771), so the sort's refusal reads every member's reading, never one.
 */
export function typesNamedByAll(predicates: Iterable<Doc>, kind: KnowledgeType | undefined): ReadonlySet<string> | undefined {
  const out = new Set<string>();
  for (const predicate of predicates) {
    const named = typesNamedBy(predicate, kind);
    if (!named) return undefined;
    for (const t of named) out.add(t);
  }
  return out;
}

/**
 * The quantities of `kind` that can be sorted by across `metas` (one per member of a call), each mapped to `null`, or to the refusal sentence
 * when the marking types disagree on the usual unit, across the types of one space or across the members: `_converted` holds each record's value
 * in ITS type's usual unit, so 0.7 kg and 600 g would be ordered as 0.7 and 600. The filter refuses the same ambiguity in the same words.
 * With `types` (what the filter names, {@link typesNamedBy}) only those types' marks decide: the rows the sort reads are of those types alone.
 * A member that does not mark the quantity holds no converted value, so its rows sort as missing, after the rows of a member that does.
 */
export function sortableQuantitiesOf(metas: Iterable<SpaceMeta | undefined>, kind: KnowledgeType | undefined, types?: ReadonlySet<string>): ReadonlyMap<string, string | null> {
  const seen = new Map<string, Map<string, readonly [type: string, unit: string]>>();
  for (const meta of metas) {
    for (const [property, byType] of marksOf(meta, kind, types)) {
      let pairs = seen.get(property);
      if (!pairs) { pairs = new Map(); seen.set(property, pairs); }
      for (const [type, unit] of byType) pairs.set(`${unit}\u0000${type}`, [type, unit]);
    }
  }
  const out = new Map<string, string | null>();
  for (const [property, pairs] of seen) {
    const disagree = new Set([...pairs.values()].map(([, unit]) => unit)).size > 1;
    out.set(property, disagree
      ? `${quantityInUnits(property, pairs.values())}, so its values do not order together; sort by a property every type marks in one usual unit.`
      : null);
  }
  return out;
}

/** {@link sortableQuantitiesOf} for the spaces of a call and a brain collection part: what `parseSortParam` admits as `properties.<q>`. */
export function quantitySortables(spaceIds: readonly string[], collection: string, types?: ReadonlySet<string>): ReadonlyMap<string, string | null> {
  return sortableQuantitiesOf(spaceIds.map(id => getSpaceMeta(id)), kindOfCollection(collection), types);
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
  if ('error' in operands) throw new QuantityRefusal(operands.error);
  const perSpace = new Map<string, RecallFilter | undefined>();
  const unmarkedIn = new Map<string, number>();
  const gated: string[] = [];
  let pairs = 0;
  let changed = false;
  for (const id of spaceIds) {
    const meta = getSpaceMeta(id);
    const byKind: Record<string, Doc> = {};
    let reads = false;
    for (const kind of RECORD_TYPES) {
      pairs++;
      const r = quantityPredicate(meta, kind === 'file' ? undefined : kind, mongo);
      if ('error' in r) throw new QuantityRefusal(r.error);
      for (const p of r.unmarked) unmarkedIn.set(p, (unmarkedIn.get(p) ?? 0) + 1);
      if (r.predicate === mongo) continue;
      byKind[kind] = r.predicate;
      changed = true;
      reads ||= containsConverted(r.predicate);
    }
    if (reads) gated.push(id);
    perSpace.set(id, Object.keys(byKind).length > 0 ? { __raw: mongo, __byKind: byKind } : filter);
  }
  refuseUnmarkedEverywhere(unmarkedIn, pairs);
  await convertedValuesCurrent(gated);
  return changed ? perSpace : filter;
}
