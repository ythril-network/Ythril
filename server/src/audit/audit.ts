/**
 * Audit log — append-only, immutable access log stored in a dedicated MongoDB
 * collection (`audit_log`).
 *
 * Responsibilities:
 *  - Initialise the collection and TTL / query indexes.
 *  - Insert audit entries (fire-and-forget to avoid slowing requests).
 *  - Query entries with filtering and pagination.
 */

import { v4 as uuidv4 } from 'uuid';
import { getDb } from '../db/mongo.js';
import { ensureExpiryIndex } from '../db/expiry-index.js';
import { getConfig } from '../config/loader.js';
import { log, currentRequestId, peerText } from '../util/log.js';
import type { AuditLogEntry } from './entry.js';
import { explicitChanges, type AuditChange } from './audit-changes.js';
import type { Collection, Filter, Sort } from 'mongodb';
import { LruMap } from '../util/lru-map.js';
import { startInBackground, trackInBackground, type BackgroundKey } from '../util/background-work.js';

/**
 * The audit collection, EXPORTED so nothing has to spell it a second time.
 *
 * `change-retention.ts` had its own copy and spelled it `_audit_log`. Nothing has ever written to that
 * name, so its sweep ran on an empty collection every ten minutes for fourteen releases and reported
 * nothing, because `updateMany` on a collection that does not exist returns `modifiedCount: 0` and the
 * sweep only logs when the count is above zero. A silence indistinguishable from success.
 */
export const AUDIT_COLLECTION = 'audit_log';
const COLLECTION = AUDIT_COLLECTION;
const DEFAULT_RETENTION_DAYS = 90;

function col(): Collection<AuditLogEntry> {
  return getDb().collection<AuditLogEntry>(COLLECTION);
}

// ── Initialisation ─────────────────────────────────────────────────────────

/** Create the audit_log collection, TTL index, and query indexes. */
export async function initAuditCollection(): Promise<void> {
  const db = getDb();
  const existing = await db.listCollections({ name: COLLECTION }).toArray();
  if (existing.length === 0) {
    await db.createCollection(COLLECTION);
    log.debug(`Created collection ${COLLECTION}`);
  }

  const c = col();

  // TTL index — entries expire at the exact _expireAt BSON Date.
  // _expireAt is computed per entry at write time (now + retentionDays) so
  // each entry carries its own absolute expiry.  expireAfterSeconds: 0 means
  // "expire at the Date stored in the field" — no additional offset.
  // This also makes retention config changes forward-only: lowering retention
  // won't retroactively shorten existing entries' lifetimes.

  // Drop legacy string-based TTL index if present (it had no effect).
  try { await c.dropIndex('ttl_timestamp'); } catch { /* not present */ }

  // Ensure TTL index with expireAfterSeconds: 0, corrected in place (collMod) when one exists with another
  // value rather than dropped and recreated — see `db/expiry-index.ts`.
  await ensureExpiryIndex(COLLECTION, '_expireAt', 0, 'ttl_expireAt');

  // Query indexes
  await c.createIndex({ tokenId: 1, timestamp: -1 });
  await c.createIndex({ oidcSubject: 1, timestamp: -1 });
  await c.createIndex({ spaceId: 1, timestamp: -1 });
  await c.createIndex({ operation: 1, timestamp: -1 });
  await c.createIndex({ status: 1, timestamp: -1 });
  await c.createIndex({ ip: 1, timestamp: -1 });

  // Bare timestamp descending index — covers the most common admin query
  // ("show latest N entries" without any field filter).
  await c.createIndex({ timestamp: -1 });
}

// ── Write ──────────────────────────────────────────────────────────────────

export interface AuditEntryInput {
  /**
   * The `X-Request-Id` of the request that produced this entry, so the audit log and the server log can be
   * joined on one value.
   *
   * ABSENT means "written before this field existed", never "no request". Every entry has a request behind it —
   * that is what the audit log is — so an absent id is a fact about the RECORD's age and the UI has to say so
   * rather than showing a blank that reads as "none".
   */
  requestId?: string | null;
  tokenId?: string | null;
  tokenLabel?: string | null;
  authMethod?: 'pat' | 'oidc' | null;
  oidcSubject?: string | null;
  ip: string;
  method: string;
  path: string;
  spaceId?: string | null;
  operation: string;
  status: number;
  entryId?: string | null;
  durationMs: number;
  /**
   * The spaces a read through a personal view actually read (Q-531): such a row has `spaceId: null` and names the MEMBERS, never the view.
   */
  spaces?: string[];
  /** A personal view's lifecycle: who owned it and how many members it had, never its name or its members. */
  view?: { ownerKey: string; memberCount: number };
  /** Allowlisted field changes — see `audit-changes.ts`. Omitted when the operation has no allowlist. */
  changes?: AuditChange[];
  /**
   * Set once a record-edit entry's `changes` have aged out and been unset (see `change-retention.ts`).
   *
   * Distinguishes "this operation records no changes" from "it did, and they have expired" — without
   * it, an absent `changes` quietly implies nothing was ever captured.
   */
  changesRedacted?: boolean;
}

/** The key an audit insert is held under as background work: the space the entry names, else the instance. */
const auditKeyOf = (input: AuditEntryInput): BackgroundKey => input.spaceId ?? null;

/** Insert one built entry. Never rejects: a failure is said once, at warn, here and nowhere else. */
function insertAuditRow(record: AuditLogEntry): Promise<void> {
  return col().insertOne(record as any)
    .then(() => undefined, (err: unknown) => { log.warn(`Audit log write failed: ${peerText(err)}`); })
    .finally(() => {
      // A row has landed: a total counted before it is a count of a log that is gone (Q-754 D2: entries that held two rows the cached
      // total did not, `total: 5` beside 7 entries).
      _totalCache.clear();
    });
}

/**
 * Write an audit log entry behind the caller: what almost every writer wants. Never throws, never awaited. The entry is built NOW, so its
 * time and request id are the caller's, and its insert is held as background work of kind `audit-row` under the entry's space
 * (`util/background-work.ts`).
 *
 * The inserts run concurrently on the pool, so the store does NOT receive them in the order they were written: an entry written after
 * another can land first. A reader that must know every entry written so far has landed (a test counting what a step audited) waits for
 * the `audit-row` work to settle; a "barrier" entry written last and waited for proves nothing about the ones before it (Full run
 * 39078417297: a wipe's entry landed after the barrier and was counted in the next row instead).
 */
export function logAuditEntryInBackground(input: AuditEntryInput): void {
  const record = auditEntryOf(input);
  startInBackground('audit-row', auditKeyOf(input), () => insertAuditRow(record));
}

/**
 * Insert an audit log entry and answer once it landed, for the one writer that must not answer its request before its row is durable (a
 * personal view's lifecycle, whose row an operator reads straight after the act). Never throws, and the promise never rejects. Held as
 * background work of kind `audit-row` too, so a wait for the audit inserts sees it beside the ones written behind their callers.
 * Everyone else writes through {@link logAuditEntryInBackground}.
 */
export function logAuditEntry(input: AuditEntryInput): Promise<void> {
  return trackInBackground('audit-row', auditKeyOf(input), insertAuditRow(auditEntryOf(input)));
}

/**
 * The record {@link logAuditEntry} inserts, built and not written: for the one writer whose row belongs in ANOTHER database than this
 * process's (a migrate's completion, written into the database the instance continues with). Every guard of the record - its expiry,
 * its request id - is here, so that writer cannot leave one out.
 */
export function auditEntryOf(input: AuditEntryInput): AuditLogEntry {
  let retentionDays = DEFAULT_RETENTION_DAYS;
  try { retentionDays = getConfig().audit?.retentionDays ?? DEFAULT_RETENTION_DAYS; } catch { /* pre-setup */ }

  const entry: AuditLogEntry = {
    _id: uuidv4(),
    timestamp: new Date().toISOString(),
    _expireAt: new Date(Date.now() + retentionDays * 86_400_000),
    tokenId: input.tokenId ?? null,
    tokenLabel: input.tokenLabel ?? null,
    authMethod: input.authMethod ?? null,
    oidcSubject: input.oidcSubject ?? null,
    ip: input.ip,
    method: input.method,
    path: input.path,
    spaceId: input.spaceId ?? null,
    operation: input.operation,
    status: input.status,
    entryId: input.entryId ?? null,
    durationMs: input.durationMs,
    /*
     * Never absent on an entry written today: an absent key is how a reader tells an entry written before the
     * field existed. So the id is the one the caller captured, else the live request's, else — for work no
     * request asked for (a sweep, the config file watcher) — one of its own, `internal-<uuid>`. The guard sits
     * HERE, in the one writer every entry goes through, so no caller can leave it out (Q-219: the config-reload
     * writer did, after `logInternalAudit` had fixed the others).
     */
    requestId: input.requestId || currentRequestId() || `internal-${uuidv4()}`,
    ...(input.spaces ? { spaces: input.spaces } : {}),
    ...(input.view ? { view: input.view } : {}),
    // Omitted entirely when there is nothing allowlisted to say, so an entry never carries an empty array
    // that reads as "we looked and nothing changed" when in fact we never looked.
    ...(input.changes && input.changes.length > 0 ? { changes: input.changes } : {}),
  };
  return entry;
}

/** What {@link logInternalAudit} is told: the work, never a request. */
export interface InternalAuditInput {
  /** What kind of work it was, in the `method` column: `SWEEP`, `SYNC`, `CREATE`. */
  method: string;
  /** `internal:<what>`, so it never collides with a route path. */
  path: string;
  operation: string;
  spaceId?: string;
  startedAt?: number;
  /** The token the work was done for, when there is one (a creator grant names the token it widened). */
  tokenId?: string | null;
  /** The label of the token (or watcher) the work was done for, when there is one. */
  tokenLabel?: string | null;
  /** The record the work acted on, when it names one (an automerge names its survivor). */
  entryId?: string | null;
  /**
   * What the work changed, one allowlisted field at a time (`audit-changes.ts`): handed through {@link explicitChanges}, so a field the operation's
   * allowlist does not name is dropped here whoever wrote the list, and an operation with no allowlist records none.
   */
  changes?: AuditChange[];
  /** The address the work was asked from, for work a request or a watcher started. Absent means the server's own (`internal`). */
  ip?: string;
  /** The status the work ended with. Absent means 200. */
  status?: number;
}

/** The entry input of work the server did on its own; {@link logInternalAudit} writes it, {@link auditEntryOf} builds its record. */
export function internalAuditInput(input: InternalAuditInput): AuditEntryInput {
  const changes = input.changes ? explicitChanges(input.operation, input.changes) : [];
  return {
    ip: input.ip ?? 'internal',
    method: input.method,
    path: input.path,
    spaceId: input.spaceId,
    operation: input.operation,
    status: input.status ?? 200,
    durationMs: input.startedAt === undefined ? 0 : Date.now() - input.startedAt,
    tokenId: input.tokenId ?? null,
    tokenLabel: input.tokenLabel ?? null,
    entryId: input.entryId ?? null,
    ...(changes.length > 0 ? { changes } : {}),
  };
}

/**
 * Audit something the SERVER did on its own — a sweep, a heal, a grant — rather than a request it answered.
 *
 * One shape for every such entry, because each hand-written copy dropped a different part of it: the `durationMs`
 * of half of them was a literal `0`, and none carried a request id (which `logAuditEntry` now guarantees for every
 * entry). Here:
 *  - `ip` is `internal`, which no client address can be, so a reader filters them out (or in) by that alone;
 *  - `durationMs` is measured from `startedAt` when the caller has one.
 */
export function logInternalAudit(input: InternalAuditInput): void {
  logAuditEntryInBackground(internalAuditInput(input));
}

// ── Query ──────────────────────────────────────────────────────────────────

export interface AuditQueryParams {
  after?: string;
  before?: string;
  /**
   * Exact `X-Request-Id`. The whole point of storing it: an operator holding an id from a bug report asks for
   * one row rather than paging a filtered log looking for it.
   *
   * Exact match, not a prefix or a regex — a UUID is either the one you were given or it is not, and a partial
   * match here would return somebody else's request while looking like a helpful search.
   */
  requestId?: string;
  tokenId?: string;
  oidcSubject?: string;
  spaceId?: string;
  operation?: string;   // comma-separated list
  status?: number;
  ip?: string;
  limit?: number;
  offset?: number;
}

export interface AuditQueryResult {
  entries: AuditLogEntry[];
  total: number;
  hasMore: boolean;
}

/**
 * The Mongo filter for a set of query parameters.
 *
 * Extracted so the paged query and the streaming export cannot drift: an export that silently interpreted
 * `operation=a,b` differently from the screen the operator built the filter on would be worse than no export,
 * because the difference is invisible in the result.
 */
export function buildAuditFilter(params: AuditQueryParams): Filter<AuditLogEntry> {
  const filter: Filter<AuditLogEntry> = {};

  if (params.after || params.before) {
    const ts: Record<string, string> = {};
    if (params.after) ts['$gte'] = params.after;
    if (params.before) ts['$lte'] = params.before;
    filter.timestamp = ts as Filter<AuditLogEntry>['timestamp'];
  }

  if (params.requestId) filter.requestId = params.requestId;
  if (params.tokenId) filter.tokenId = params.tokenId;
  if (params.oidcSubject) filter.oidcSubject = params.oidcSubject;
  if (params.spaceId) filter.spaceId = params.spaceId;
  if (params.ip) filter.ip = params.ip;
  if (params.status !== undefined) filter.status = params.status;

  if (params.operation) {
    const ops = params.operation.split(',').map(s => s.trim()).filter(Boolean);
    if (ops.length === 1) {
      filter.operation = ops[0];
    } else if (ops.length > 1) {
      filter.operation = { $in: ops } as Filter<AuditLogEntry>['operation'];
    }
  }

  return filter;
}

/**
 * Every matching entry, oldest first, as a cursor — for the NDJSON export.
 *
 * **Ascending**, unlike the paged query. The screen wants the newest thing first; a file wants to read like a
 * log, and appending a later export to an earlier one should produce something still in order.
 *
 * No `limit`: the paged endpoint caps at 1,000 rows because a browser table has to stop somewhere, and that cap
 * is exactly what made "give me the whole record" a paging script. The cursor streams, so an unbounded result
 * set costs bounded fact.
 */
export function streamAuditEntries(params: AuditQueryParams): AsyncIterable<AuditLogEntry> {
  return col()
    .find(buildAuditFilter(params))
    .sort({ timestamp: 1 } as Sort)
    .batchSize(500);
}

export async function queryAuditLog(params: AuditQueryParams): Promise<AuditQueryResult> {
  const filter = buildAuditFilter(params);

  const limit = Math.min(Math.max(params.limit ?? 100, 1), 1000);
  const offset = Math.max(params.offset ?? 0, 0);

  // Fetch ONE extra row to decide `hasMore` (P11).
  //
  // This used to run a full filtered countDocuments() on EVERY page load, purely so that
  // `hasMore` could be derived from `total`. The audit log is append-only and therefore only
  // ever grows, so that count gets steadily more expensive forever — and it was being paid on
  // every click of "next". The extra row answers the question exactly, for free.
  const rows = await col()
    .find(filter)
    .sort({ timestamp: -1 } as Sort)
    .skip(offset)
    .limit(limit + 1)
    .toArray();

  const hasMore = rows.length > limit;
  const entries = hasMore ? rows.slice(0, limit) : rows;

  // `total` is only used to render "showing N of M", so it does not need to be exact to the
  // millisecond — but it DID need a full scan. Cache it briefly per filter: paging through a
  // result set now counts once instead of once per page.
  // Never fewer than the page itself shows: a row that landed after the count was taken is in the entries and not in the total.
  const total = Math.max(await cachedTotal(filter), offset + entries.length + (hasMore ? 1 : 0));

  return { entries, total, hasMore };
}

// ── Cached totals ───────────────────────────────────────────────────────────
// Keyed by the serialised filter. Bounded so a caller cannot grow it without limit by
// sending endless distinct filters.
const TOTAL_TTL_MS = 30_000;
const TOTAL_CACHE_MAX = 64;
const _totalCache = new LruMap<string, { total: number; at: number }>(TOTAL_CACHE_MAX);

async function cachedTotal(filter: Filter<AuditLogEntry>): Promise<number> {
  const key = JSON.stringify(filter);
  const now = Date.now();

  const hit = _totalCache.get(key);
  if (hit && now - hit.at < TOTAL_TTL_MS) return hit.total;

  const total = await col().countDocuments(filter);

  // Bounded (`util/lru-map.ts`): the least recently used filter is dropped once the cache is full.
  _totalCache.set(key, { total, at: now });
  return total;
}
