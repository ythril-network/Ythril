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
 * - **A read that hangs a request.** Every pass carries `maxTimeMS`; a pass the store stops is {@link TypeStatsBusy}, answered `503
 *   type_stats_busy` in our words on both doors, never the store's own text. The fill pass reads at most `floor(fillWork / keys)` records,
 *   so its cost is bounded whatever the type's size or field count; the whole-type pass reads at most `scanCap` records.
 * - **A field list that tells a caller what it may not read.** A declared key nobody fills is the schema speaking, so it is listed only
 *   where the caller reads the member's schema (`schemaReadable`); a filled key is the records speaking and is always listed.
 * - **Paying twice for one answer.** An answer is held per member, type and bounds until an entity of that member is written
 *   (`readAtStamp`): the declared keys are part of the key, because a schema edit writes no record.
 *
 * ## The passes, per member, in parallel
 *
 *  1. The whole type: the count, and the newest and last changed record (`$top`, ties to the lower `_id`), over at most `scanCap` records,
 *     with an existence check one past the cap that sets `truncated.scan` and marks both ends `partial`.
 *  2. The keys: the declared keys of the type, then the keys the first `KEY_SAMPLE` records use, by name; at most `FIELD_CAP` in all.
 *  3. The fill, after 2: one `$group` over the first `floor(fillWork / keys)` records, a key filled when its value is not null, '' or [].
 */
import type { Document } from 'mongodb';
import { col } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { spaceStamp, readAtStamp, type Stamped } from '../db/space-generation.js';
import { isMaxTimeExpired } from '../db/max-time.js';
import { LruMap } from '../util/lru-map.js';
import { CHOSEN_VERSION_ROWS } from '../brain/chosen-versions.js';
import { declaredEntityTypes, ER_ENTITY_SCAN_LIMIT } from '../brain/er-model.js';
import { PROPERTIES_SCAN_MAX_MS } from '../brain/tag-filter.js';

/**
 * The record-field reads the fill pass may make per member (records times keys). Set from the measured run of bundle-429 (200 000 entities, 2
 * CPUs): the planned 1 500 000 ran past the 3 s `maxTimeMS` at 50 keys and 1 000 000 once at 10 keys; this answered in 0.8 to 1.8 s at both.
 */
export const FILL_WORK = 750_000;
/** At most this many fields are counted, declared keys first. */
export const FIELD_CAP = 50;
/** The records whose keys are read to find the keys no schema declares. */
export const KEY_SAMPLE = 1000;
/** The longest type name either door takes. */
export const TYPE_NAME_MAX = 200;
/** The code both doors answer a pass the store stopped with. A constant, never a literal at a site. */
export const TYPE_STATS_BUSY = 'type_stats_busy';

/** One end of the type: the newest or the last changed record. `partial` when the scan cap bit, so a later record may exist. */
export interface TypeStatsEnd { id: string; name: string | null; at: string | null; partial?: true }
/** One field: its key, whether the schema declares it, and how many of the records read fill it. */
export interface TypeStatsField { name: string; declared: boolean; filled: number }
/** What bit, or null when nothing did. */
export interface TypeStatsTruncated { scan?: 'entities'; limit?: number; fields?: number; fill?: { scanned: number; of: number } }
/** One member's answer. */
export interface TypeStatsMember {
  spaceId: string;
  type: string;
  count: number;
  /** The records the fill pass read. */
  scanned: number;
  fields: TypeStatsField[];
  /** The records whose keys were read for the keys no schema declares. */
  fieldsSampled: number;
  newest: TypeStatsEnd | null;
  lastChanged: TypeStatsEnd | null;
  truncated: TypeStatsTruncated | null;
}
/** The body both doors send (a type alias, so a tool can carry it as its structured answer). */
export type TypeStatsAnswer = { spaceId: string; members: TypeStatsMember[] };

/** The bounds, passed in only by a test or a measurement; a door passes `schemaReadable` alone. */
export interface TypeStatsOptions {
  fillWork?: number;
  scanCap?: number;
  maxTimeMS?: number;
  /** May the caller read this member's schema? Absent: yes. */
  schemaReadable?: (memberId: string) => boolean;
}

/** A pass the store stopped at its `maxTimeMS`. The sentence is ours: the store's text never reaches a caller. */
export class TypeStatsBusy extends Error {
  override readonly name = 'TypeStatsBusy';
  readonly code = TYPE_STATS_BUSY;
  readonly status = 503;
  constructor() {
    super('Counting this type took longer than a request may; try again in a moment.');
  }
}

/** The answer both doors give {@link TypeStatsBusy}: its status and body, or `undefined` for any other error. */
export function typeStatsRefusal(err: unknown): { status: 503; body: { error: string; code: typeof TYPE_STATS_BUSY; retryable: true } } | undefined {
  if (!(err instanceof TypeStatsBusy)) return undefined;
  return { status: err.status, body: { error: err.message, code: err.code, retryable: true } };
}

/** Member answers held, least recently read dropped first; each before the caller's schema filter. */
const TYPE_STATS_CACHE_ENTRIES = 512;
const held = new LruMap<string, Stamped<TypeStatsMember>>(TYPE_STATS_CACHE_ENTRIES);

/** A property value counts as unfilled when it is one of these (or missing). */
const UNFILLED: readonly unknown[] = [null, '', []];

interface EndRow { id: string; name?: unknown; at?: unknown }
const endOf = (row: EndRow | null | undefined, partial: boolean): TypeStatsEnd | null => row
  ? { id: String(row.id), name: typeof row.name === 'string' ? row.name : null, at: atOf(row.at), ...(partial ? { partial: true as const } : {}) }
  : null;
const atOf = (v: unknown): string | null => v instanceof Date ? v.toISOString() : typeof v === 'string' ? v : null;

/** Run one aggregation of a member's entities, a stopped pass answered as {@link TypeStatsBusy}. */
async function aggregate<T extends Document>(memberId: string, pipeline: object[], maxTimeMS: number): Promise<T[]> {
  try {
    return await col(spaceCollection(memberId, 'entities')).aggregate<T>(pipeline, { maxTimeMS }).toArray();
  } catch (err) {
    if (isMaxTimeExpired(err)) throw new TypeStatsBusy();
    throw err;
  }
}

/** The declared keys of `typeName` in `memberId`, in the schema's order. */
function declaredKeysOf(memberId: string, typeName: string): string[] {
  const declared = declaredEntityTypes(memberId);
  const def = Object.hasOwn(declared, typeName) ? declared[typeName] : undefined;
  return def?.propertySchemas ? Object.keys(def.propertySchemas) : [];
}

async function readMember(memberId: string, typeName: string, declaredKeys: readonly string[], fillWork: number, scanCap: number, maxTimeMS: number): Promise<TypeStatsMember> {
  const match = { $match: { type: typeName, ...CHOSEN_VERSION_ROWS } };
  const end = (field: string) => ({ $top: { sortBy: { [field]: -1, _id: 1 }, output: { id: '$_id', name: '$name', at: `$${field}` } } });
  const whole = Promise.all([
    aggregate<{ n: number; newest: EndRow; lastChanged: EndRow }>(memberId, [
      match, { $limit: scanCap }, { $group: { _id: null, n: { $sum: 1 }, newest: end('createdAt'), lastChanged: end('updatedAt') } },
    ], maxTimeMS),
    aggregate<{ _id: unknown }>(memberId, [match, { $skip: scanCap }, { $limit: 1 }, { $project: { _id: 1 } }], maxTimeMS),
  ]);
  const keyed = (async () => {
    const [found] = await aggregate<{ keys: string[] }>(memberId, [
      match, { $limit: KEY_SAMPLE },
      { $project: { k: { $map: { input: { $cond: [{ $eq: [{ $type: '$properties' }, 'object'] }, { $objectToArray: '$properties' }, []] }, in: '$$this.k' } } } },
      { $unwind: '$k' }, { $group: { _id: null, keys: { $addToSet: '$k' } } },
    ], maxTimeMS);
    const declared = new Set(declaredKeys);
    const used = (found?.keys ?? []).filter(k => !declared.has(k)).sort();
    const all = [...declaredKeys, ...used];
    const keys = all.slice(0, FIELD_CAP);
    if (keys.length === 0) return { keys, capped: false, seen: 0, filled: [] as number[], limit: 0 };
    const limit = Math.min(scanCap, Math.floor(fillWork / keys.length));
    const sums: Record<string, unknown> = { seen: { $sum: 1 } };
    keys.forEach((k, i) => {
      sums[`f${i}`] = { $sum: { $cond: [{ $in: [{ $ifNull: [{ $getField: { field: { $literal: k }, input: '$properties' } }, null] }, UNFILLED] }, 0, 1] } };
    });
    // `properties` read in place: a stage that first narrowed it to an object doubled the pass (bundle-429 measurement). A record without it reads
    // every key as unfilled; a scalar `properties`, which no write door stores, would fail the pass and be answered as the fault it is.
    const [row] = limit > 0 ? await aggregate<Record<string, number>>(memberId, [
      match, { $limit: limit }, { $group: { _id: null, ...sums } },
    ], maxTimeMS) : [];
    return { keys, capped: all.length > FIELD_CAP, seen: row?.['seen'] ?? 0, filled: keys.map((_, i) => row?.[`f${i}`] ?? 0), limit };
  })();
  const [[[top], over], fill] = await Promise.all([whole, keyed]);
  const count = top?.n ?? 0;
  const scanBit = over.length > 0;
  const scanned = fill.keys.length === 0 ? count : fill.seen;
  const truncated: TypeStatsTruncated = {
    ...(scanBit ? { scan: 'entities' as const, limit: scanCap } : {}),
    ...(fill.capped ? { fields: FIELD_CAP } : {}),
    ...(scanned < count ? { fill: { scanned, of: count } } : {}),
  };
  const declared = new Set(declaredKeys);
  return {
    spaceId: memberId,
    type: typeName,
    count,
    scanned,
    fields: fill.keys.map((name, i) => ({ name, declared: declared.has(name), filled: fill.filled[i] ?? 0 })),
    fieldsSampled: KEY_SAMPLE,
    newest: count > 0 ? endOf(top?.newest, scanBit) : null,
    lastChanged: count > 0 ? endOf(top?.lastChanged, scanBit) : null,
    truncated: Object.keys(truncated).length > 0 ? truncated : null,
  };
}

/**
 * The statistics of the entities stored under exactly `typeName` (never its sub-types) in each of `memberIds`, one entry per member and
 * never summed. Throws {@link TypeStatsBusy} when the store stopped a pass, and any other failure as it is: one failed member fails the answer.
 */
export async function entityTypeStatsAnswer(spaceId: string, memberIds: readonly string[], typeName: string, opts: TypeStatsOptions = {}): Promise<TypeStatsAnswer> {
  const fillWork = opts.fillWork ?? FILL_WORK;
  const scanCap = opts.scanCap ?? ER_ENTITY_SCAN_LIMIT;
  const maxTimeMS = opts.maxTimeMS ?? PROPERTIES_SCAN_MAX_MS;
  const members = await Promise.all(memberIds.map(async mid => {
    const declaredKeys = declaredKeysOf(mid, typeName);
    const key = JSON.stringify([mid, typeName, fillWork, scanCap, declaredKeys]);
    const { value } = await readAtStamp(held, key, () => spaceStamp(mid, ['entities']),
      () => readMember(mid, typeName, declaredKeys, fillWork, scanCap, maxTimeMS));
    const schemaReadable = opts.schemaReadable ? opts.schemaReadable(mid) : true;
    return { ...value, fields: value.fields.filter(f => schemaReadable || !f.declared || f.filled > 0).map(f => ({ ...f })) };
  }));
  return { spaceId, members };
}
