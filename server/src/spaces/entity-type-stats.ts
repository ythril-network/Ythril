/**
 * Per-type statistics of a space's entities, built once for both doors (Q-1050, Q-1051): how many records a type holds, how many fill each of
 * its fields, and which record is the newest and which was changed last. `GET /api/spaces/:id/entity-types/:type/stats` and MCP
 * `entity_type_stats` both send {@link entityTypeStatsAnswer}'s body, and both refuse a pass the store stopped with {@link typeStatsRefusal}.
 *
 * ## What it prevents
 *
 * - **A count that is a guess.** Each field's fill is counted exactly over the records it read, and when a bound cut the read short the
 *   answer says which bound and how far it got (`truncated`): never a sample presented as a total.
 * - **Two answers to one question.** A member is answered on its own and never summed with another, because one type name in two spaces
 *   means two things; the same rule as the meta's actual schema.
 * - **An unchosen version counted as a record.** A fork row (`forkOf` set) is neither counted nor named as newest (`CHOSEN_VERSION_ROWS`).
 * - **A key read as a path or an operator.** Every key is read literally (`$getField` with `$literal`), so `dims.width` is that key and
 *   `$price` is a key, and a declared lookup asks `Object.hasOwn`, so a type named `__proto__` or `constructor` is a type and nothing else.
 * - **A read that hangs a request.** Every pass carries `maxTimeMS`, and the key pass and the fill pass share one deadline (the fill pass is
 *   given what the key pass left), so the longest wait is `maxTimeMS`, not two of them. A pass the store stops is {@link TypeStatsBusy},
 *   answered `503 type_stats_busy` in our words on both doors, never the store's own text, and said once per window in the log. The fill pass
 *   reads at most `floor(fillWork / keys)` records, so its cost is bounded whatever the type's size or field count; the count reads at most
 *   one past `scanCap` records, and each end one record through its index.
 * - **A caller told what the schema alone says.** The answer takes the caller's `rights` and decides per member whether the schema is
 *   readable (`mayReadArea`); no door can pass a guard it forgot, and no option makes a caller read more. For a member whose schema the caller
 *   cannot read the fields are the keys its records use and nothing else: no declared key nobody fills, no declared key past the key sample, no
 *   `declared` flag. A rights-less call reads no schema.
 * - **Paying twice for one answer.** An answer is held per member, type, bounds and schema decision until an entity of that member is written
 *   (`readAtStamp`): the declared keys it was built from are part of the key, because a schema edit writes no record.
 *
 * ## The passes, per member, in parallel
 *
 *  1. The whole type: the count, to at most one past `scanCap` (past the cap it sets `truncated.scan`), and the newest and last changed
 *     record, each one sorted read of an index ({@link typeEndQuery}; ties to the lower `_id`), so both ends are exact whatever the cap. Grouping
 *     the type to find its ends took 0.9 to 2.3 s on 200k entities (bundle-429 measurement); the indexed read takes one key.
 *  2. The keys and the fill ({@link keysAndFill}): the declared keys of the type (where the caller reads the schema), then the keys the first
 *     `keySample` records use, by name; at most `fieldCap` in all; then one `$group` over the first `floor(fillWork / keys)` records.
 */
import type { Document } from 'mongodb';
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { spaceStamp, readAtStamp, type Stamped } from '../db/space-generation.js';
import { isMaxTimeExpired } from '../db/max-time.js';
import { LruMap } from '../util/lru-map.js';
import { log, peerText } from '../util/log.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../util/warn-once.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import { declaredEntityTypes, ER_ENTITY_SCAN_LIMIT } from '../brain/er-model.js';
import { listReadMaxMs } from '../brain/tag-filter.js';
import { mayReadArea } from '../auth/reachable-spaces.js';
import type { TokenRights } from '../config/rights-shape.js';

/**
 * The record-field reads the fill pass may make per member (records times keys). Set from bundle-429's measured runs on 200k entities: the
 * planned 1 500 000 ran past the 3 s `maxTimeMS` at 50 keys; with the ends and the count on indexes the fill pass is most of the answer, and
 * 750 000 still passed 1 s at 10 keys (75 000 records read) on a shared 4-CPU host, so the cap is two thirds of that.
 */
export const FILL_WORK = 500_000;
/** At most this many fields are counted, declared keys first. */
export const FIELD_CAP = 50;
/** The records whose keys are read to find the keys no schema declares. */
export const KEY_SAMPLE = 1000;
/** The longest type name either door takes. */
export const TYPE_NAME_MAX = 200;
/** The code both doors answer a pass the store stopped with. A constant, never a literal at a site. */
export const TYPE_STATS_BUSY = 'type_stats_busy';

/** One end of the type: the newest or the last changed record. Exact: each is read from an index, whatever the scan cap. */
export interface TypeStatsEnd { id: string; name: string | null; at: string | null }
/**
 * One field: its key, how many of the records read fill it, and whether the schema declares it. `declared` is present only where the caller
 * reads the member's schema: for any other caller it is the schema speaking, so it is left out.
 */
export interface TypeStatsField { name: string; declared?: boolean; filled: number }
/** What bit, or null when nothing did. */
export interface TypeStatsTruncated { scan?: 'entities'; limit?: number; fields?: number; fill?: { scanned: number; of: number } }
/** One member's answer. */
export interface TypeStatsMember {
  spaceId: string;
  type: string;
  count: number;
  /** The records the fill pass read, never more than `count`. */
  scanned: number;
  fields: TypeStatsField[];
  /** The records the key pass read to find the keys no schema declares. */
  fieldsSampled: number;
  newest: TypeStatsEnd | null;
  lastChanged: TypeStatsEnd | null;
  truncated: TypeStatsTruncated | null;
}
/** The body both doors send (a type alias, so a tool can carry it as its structured answer). */
export type TypeStatsAnswer = { spaceId: string; members: TypeStatsMember[] };

/** The bounds, passed in only by a test or a measurement; a door passes none. */
export interface TypeStatsOptions {
  fillWork?: number;
  scanCap?: number;
  maxTimeMS?: number;
  keySample?: number;
  fieldCap?: number;
}
/** {@link TypeStatsOptions} with every default applied. */
interface Limits { fillWork: number; scanCap: number; maxTimeMS: number; keySample: number; fieldCap: number }

/** Seconds a caller waits before asking again: the busy answer's `Retry-After`, a little over the `maxTimeMS` the pass was stopped at. */
const TYPE_STATS_RETRY_AFTER_SECONDS = 3;
/** The status of the busy answer: the store is up but could not finish in time, so the caller asks again. */
const TYPE_STATS_BUSY_STATUS = 503;

/** A pass the store stopped at its `maxTimeMS`. The sentence is ours: the store's text never reaches a caller. */
export class TypeStatsBusy extends Error {
  override readonly name = 'TypeStatsBusy';
  readonly code = TYPE_STATS_BUSY;
  readonly status = TYPE_STATS_BUSY_STATUS;
  readonly retryAfterSeconds = TYPE_STATS_RETRY_AFTER_SECONDS;
  constructor() {
    super('Counting this type took longer than a request may; try again in a moment.');
  }
}

/**
 * The answer both doors give {@link TypeStatsBusy}: its status and body, and the wait for the door's `Retry-After` (`sendRetryAfter`), or
 * `undefined` for any other error.
 */
export function typeStatsRefusal(err: unknown): { status: typeof TYPE_STATS_BUSY_STATUS; body: { error: string; code: typeof TYPE_STATS_BUSY; retryable: true }; retryAfterSeconds: number } | undefined {
  if (!(err instanceof TypeStatsBusy)) return undefined;
  return { status: err.status, body: { error: err.message, code: err.code, retryable: true }, retryAfterSeconds: err.retryAfterSeconds };
}

/** Member answers held, least recently read dropped first. Each is built for one schema decision, which is part of its key. */
const TYPE_STATS_CACHE_ENTRIES = 512;
const held = new LruMap<string, Stamped<TypeStatsMember>>(TYPE_STATS_CACHE_ENTRIES);

/** A property value counts as unfilled when it is one of these (or missing). */
const UNFILLED: readonly unknown[] = [null, '', []];

interface EndRow { id: string; name?: unknown; at?: unknown }
const endOf = (row: EndRow | null | undefined): TypeStatsEnd | null => row
  ? { id: String(row.id), name: typeof row.name === 'string' ? row.name : null, at: atOf(row.at) }
  : null;
const atOf = (v: unknown): string | null => v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null;

/** What one pass of one member says about itself when the store stops it. */
interface Pass { memberId: string; typeName: string; name: string; maxTimeMS: number }

/** A stopped pass is said once per window and key, a busy type being asked again and again by the caller told to ask again. */
const stoppedSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/** Run one read of the store, a pass it stopped at its `maxTimeMS` answered as {@link TypeStatsBusy} and said in the log (the type as text from outside). */
async function bounded<T>(pass: Pass, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (!isMaxTimeExpired(err)) throw err;
    stoppedSaid(JSON.stringify([pass.memberId, pass.typeName, pass.name]), () => log.warn(
      `Type statistics of ${peerText(pass.typeName)} in space ${peerText(pass.memberId)}: the ${peerText(pass.name)} pass was stopped at its maxTimeMS of ${pass.maxTimeMS} ms; answered 503 ${TYPE_STATS_BUSY}`));
    throw new TypeStatsBusy();
  }
}

/** Run one aggregation of a member's entities through {@link bounded}. */
const aggregate = <T extends Document>(pass: Pass, pipeline: object[]): Promise<T[]> =>
  bounded(pass, () => col(spaceCollection(pass.memberId, 'entities')).aggregate<T>(pipeline, { maxTimeMS: pass.maxTimeMS }).toArray());

/** The two ends of a type: the field each is the latest of. */
export type TypeEndField = 'createdAt' | 'updatedAt';
/**
 * The query of one end of `typeName`: its chosen rows, latest `field` first, the lower `_id` winning a tie. Served by the `{ type, field, _id }`
 * indexes of `spaces/space-indexes.ts` (`TYPE_END_INDEXES`), so `limit(1)` reads one index key and one record whatever the type's size; without
 * them the store sorts the whole type. `a-type-stats-ends-ride-an-index-db` holds the plan.
 */
export function typeEndQuery(typeName: string, field: TypeEndField): { filter: Document; sort: Record<string, 1 | -1> } {
  const sort: Record<string, 1 | -1> = { [field]: -1 };
  sort['_id'] = 1;
  return { filter: { type: typeName, ...CHOSEN_VERSION_ROWS }, sort };
}

/**
 * The two counts the chosen rows of `typeName` are counted from: every row of the type, and its fork rows. `forkOf` is in no type index, so
 * counting `{ type, forkOf: null }` read every record of the type (410-669 ms of the 1 s budget at 200k records, bundle-429's measure); `all` is
 * answered from the `{ type, pos, _id }` index alone and `forks` from `forkOf_1`, which holds only the few rows that name another.
 * `a-type-stats-ends-ride-an-index-db` holds the plan.
 */
export function typeCountQueries(typeName: string): { all: Document; forks: Document } {
  return { all: { type: typeName }, forks: { type: typeName, forkOf: { $ne: null } } };
}

/** The declared keys of `typeName` in `memberId`, in the schema's order. */
function declaredKeysOf(memberId: string, typeName: string): string[] {
  const declared = declaredEntityTypes(memberId);
  const def = Object.hasOwn(declared, typeName) ? declared[typeName] : undefined;
  return def?.propertySchemas ? Object.keys(def.propertySchemas) : [];
}

/** What the keys pass and the fill pass found: the keys counted, the records each read, and each key's fill. */
interface KeysAndFill { keys: string[]; capped: boolean; sampled: number; seen: number; filled: number[] }

/**
 * The second half of one member's answer: which keys to count, then how many records fill each.
 *
 * The keys: `declaredKeys` (empty where the caller may not read the schema), then the keys the first `keySample` records use, sorted, at most
 * `fieldCap` in all. The fill, after it because it needs the keys: one `$group` over the first `min(scanCap, floor(fillWork / keys))`
 * records, each key filled when its value is not null, '' or []. The keys pass has the whole `deadline`; the fill pass what is left of it.
 *
 * `properties` is read in place: a stage that first narrowed it to an object doubled the pass (bundle-429 measurement), and a record whose
 * `properties` is missing or a scalar reads every key as unfilled (`$getField` of a non-object is null; `a-type-stats-answer-fill-and-newest-db`).
 */
async function keysAndFill(pass: Omit<Pass, 'name' | 'maxTimeMS'>, declaredKeys: readonly string[], limits: Limits, deadline: number): Promise<KeysAndFill> {
  const match = { $match: { type: pass.typeName, ...CHOSEN_VERSION_ROWS } };
  const [found] = await aggregate<{ n: number; keys: string[] }>({ ...pass, name: 'keys', maxTimeMS: limits.maxTimeMS }, [
    match, { $limit: limits.keySample },
    { $project: { k: { $map: { input: { $cond: [{ $eq: [{ $type: '$properties' }, 'object'] }, { $objectToArray: '$properties' }, []] }, in: '$$this.k' } } } },
    { $group: { _id: null, n: { $sum: 1 }, keys: { $addToSet: '$k' } } },
    { $project: { n: 1, keys: { $reduce: { input: '$keys', initialValue: [], in: { $setUnion: ['$$value', '$$this'] } } } } },
  ]);
  const declared = new Set(declaredKeys);
  const used = (found?.keys ?? []).filter(k => !declared.has(k)).sort();
  const all = [...declaredKeys, ...used];
  const keys = all.slice(0, limits.fieldCap);
  const sampled = found?.n ?? 0;
  const capped = all.length > limits.fieldCap;
  if (keys.length === 0) return { keys, capped, sampled, seen: 0, filled: [] };
  const take = Math.min(limits.scanCap, Math.floor(limits.fillWork / keys.length));
  const sums: Record<string, unknown> = { seen: { $sum: 1 } };
  keys.forEach((k, i) => {
    sums[`f${i}`] = { $sum: { $cond: [{ $in: [{ $ifNull: [{ $getField: { field: { $literal: k }, input: '$properties' } }, null] }, UNFILLED] }, 0, 1] } };
  });
  // At least 1 ms, so a deadline the key pass used up is the store's refusal, said and answered as any other.
  const [row] = take > 0 ? await aggregate<Record<string, number>>({ ...pass, name: 'fill', maxTimeMS: Math.max(1, deadline - Date.now()) }, [
    match, { $limit: take }, { $group: { _id: null, ...sums } },
  ]) : [];
  return { keys, capped, sampled, seen: row?.['seen'] ?? 0, filled: keys.map((_, i) => row?.[`f${i}`] ?? 0) };
}

/** One member's answer: the whole-type pass and {@link keysAndFill}, in parallel, from the declared keys the caller may know. */
async function readMember(memberId: string, typeName: string, declaredKeys: readonly string[], schemaReadable: boolean, limits: Limits): Promise<TypeStatsMember> {
  const { scanCap, maxTimeMS } = limits;
  const deadline = Date.now() + maxTimeMS;
  const pass = { memberId, typeName };
  const rows = col<Document>(spaceCollection(memberId, 'entities'));
  const end = async (field: TypeEndField, name: string): Promise<EndRow | undefined> => {
    const { filter, sort } = typeEndQuery(typeName, field);
    const [row] = await bounded({ ...pass, name, maxTimeMS }, () => rows.find(filter, { projection: { _id: 1, name: 1, [field]: 1 }, sort, limit: 1, maxTimeMS }).toArray());
    return row ? { id: String(row._id), name: row['name'], at: row[field] } : undefined;
  };
  // One past the cap: a type larger than `scanCap` is counted to the cap and said (`truncated.scan`), never counted to its end. The forks are
  // counted first, so the index count can reach one past the cap of chosen rows (`typeCountQueries`).
  const countChosen = async (): Promise<number> => {
    const { all, forks } = typeCountQueries(typeName);
    const forked = await rows.countDocuments(forks, { maxTimeMS });
    return (await rows.countDocuments(all, { limit: scanCap + 1 + forked, maxTimeMS })) - forked;
  };
  const [[counted, newest, lastChanged], fill] = await Promise.all([
    Promise.all([
      bounded({ ...pass, name: 'count', maxTimeMS }, countChosen),
      end('createdAt', 'newest'), end('updatedAt', 'last changed'),
    ]),
    keysAndFill(pass, declaredKeys, limits, deadline),
  ]);
  const count = Math.min(counted, scanCap);
  // The passes are not one snapshot: a write between them can leave the fill reading more records than the count saw.
  const scanned = Math.min(fill.keys.length === 0 ? count : fill.seen, count);
  const truncated: TypeStatsTruncated = {
    ...(counted > scanCap ? { scan: 'entities' as const, limit: scanCap } : {}),
    ...(fill.capped ? { fields: limits.fieldCap } : {}),
    ...(scanned < count ? { fill: { scanned, of: count } } : {}),
  };
  const declared = new Set(declaredKeys);
  return {
    spaceId: memberId,
    type: typeName,
    count,
    scanned,
    fields: fill.keys.map((name, i) => ({ name, ...(schemaReadable ? { declared: declared.has(name) } : {}), filled: Math.min(fill.filled[i] ?? 0, scanned) })),
    fieldsSampled: fill.sampled,
    newest: count > 0 ? endOf(newest) : null,
    lastChanged: count > 0 ? endOf(lastChanged) : null,
    truncated: Object.keys(truncated).length > 0 ? truncated : null,
  };
}

/**
 * The statistics of the entities stored under exactly `typeName` (never its sub-types) in each of `memberIds`, one entry per member and
 * never summed, as `rights` may know them: a member whose schema `rights` cannot read is answered from its records alone. Throws
 * {@link TypeStatsBusy} when the store stopped a pass, and any other failure as it is: one failed member fails the answer.
 */
export async function entityTypeStatsAnswer(
  spaceId: string, memberIds: readonly string[], typeName: string, rights: TokenRights | null | undefined, opts: TypeStatsOptions = {},
): Promise<TypeStatsAnswer> {
  const limits: Limits = {
    fillWork: opts.fillWork ?? FILL_WORK,
    scanCap: opts.scanCap ?? ER_ENTITY_SCAN_LIMIT,
    // The key and fill passes read every record of the type, so the answer takes the deadline of a read that scans every record.
    maxTimeMS: listReadMaxMs(true),
    keySample: opts.keySample ?? KEY_SAMPLE,
    fieldCap: opts.fieldCap ?? FIELD_CAP,
  };
  // A test shortens the deadline to see the busy answer; nothing else passes one.
  if (opts.maxTimeMS !== undefined) limits.maxTimeMS = opts.maxTimeMS;
  const members = await Promise.all(memberIds.map(async mid => {
    const schemaReadable = mayReadArea(rights, mid, 'schema');
    const declaredKeys = schemaReadable ? declaredKeysOf(mid, typeName) : [];
    const key = JSON.stringify([mid, typeName, limits, schemaReadable, declaredKeys]);
    const { value } = await readAtStamp(held, key, () => spaceStamp(mid, ['entities']),
      () => readMember(mid, typeName, declaredKeys, schemaReadable, limits));
    // A copy: what is held is shared by every caller, and no caller may change it for the next.
    return structuredClone(value);
  }));
  return { spaceId, members };
}
