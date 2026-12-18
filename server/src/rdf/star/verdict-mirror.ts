/**
 * What the star path's door reads of the store for a space, held between queries while the store has taken no write to the space
 * (Q-961, slices S7 and S9a): the index verdict, and the records that hold a query's source addresses.
 *
 * ## The questions it answers
 *
 * "Is the verdict this process read last for this space still the index's, without reading the state row and the barrier again?" The
 * verdict (`triple-index/read.ts` `indexVerdict`) is one aggregate over the state row, the highest position of every record collection and
 * the tombstones, and the journal: about 2.5 to 4.2 ms of a star query's 5 to 7 ms at BSBM 1 000 (S6). {@link starVerdict} answers the held
 * verdict instead when no write can have changed what that aggregate reads.
 *
 * "Which records of this space hold these source addresses, without one find per record kind?" {@link heldHoldersReader} answers the
 * holders read last for an address (none included) under the same rule, and reads only the addresses it holds nothing for.
 *
 * ## How a write is learnt of: the replica set's oplog
 *
 * Every write any client makes to the database lands in the oplog (`local.oplog.rs`): this process's, another process's, a restore, the
 * 5.6 rollback tool, a write typed into a shell. No process can learn of another's write without asking the store, so a round trip stays;
 * what is saved is the barrier aggregate and the holders' finds. What is held for a space carries the oplog position read BEFORE any of it
 * was read; a query reads the oplog entries after that position (oldest first, at most {@link ENTRIES_READ}) and uses what is held only
 * when none of them can touch the space: an entry on a collection of the space (`<spaceId>_...`), a transaction whose operations name one,
 * or a command it cannot read (a drop, a rename, a transaction it cannot see into) is a write. Entries of other collections (an audit row,
 * another space) move the held position forward and keep what is held.
 *
 * The oplog shows an entry only once every entry before it is committed, so an entry read is never followed by an earlier one appearing:
 * moving the position to the last entry read skips nothing. A write acknowledged before the query started is in the oplog the query
 * reads, so the barrier (such a write is in the answer) holds for every writer, whether or not this process saw it.
 *
 * ## One judgement per space per query ({@link storeJudgement})
 *
 * A query judges each space once, with one oplog read: the entries after the held position (a write among them starts a new hold at the
 * last entry read, which is the newest the oplog showed), or, when nothing is held, the newest entry. The holders and the verdict share
 * that judgement, so a query never reads the oplog twice for one space. A full page, an unreadable oplog or a failed read holds nothing
 * for the space until the next query starts a hold again.
 *
 * A store whose oplog cannot be read (not a replica set member, no right to read `local`) holds nothing: every query reads the verdict
 * and the holders, as before S7. Only a verdict that said `index` is held, and everything is held with the space's form key, compared each
 * query (a meta change writes no record).
 *
 * ## What it prevents
 *
 * - **A fast answer that misses a write.** The oplog position is read before the verdict and the holders it is held with: a write that
 *   lands between the two is in the read (it landed before it) or after the held position (the next query reads it and reads again).
 * - **A held verdict over a replaced index.** A swap, a stale mark or a batch of another form in this process drops what the space holds at
 *   once (`triple-index/index-replaced.ts`).
 * - **Holders held past a write.** A write to the space, a failed read or a full page drops the space's holders with its verdict: a new hold
 *   is a new object, and a holder entry counts only while the hold it was read under is the space's.
 * - **Memory grown by a query's addresses.** The held holders weigh at most `sparql.heldHoldersBytes` (default 256 MiB, estimated as
 *   {@link ENTRY_COST} bytes of an entry's own, {@link BYTES_PER_CHAR} bytes a character and {@link HOLDER_COST} bytes a holder) over all
 *   spaces, the least recently used dropped first; a changed value takes effect on the next ask ({@link holdersHeld}).
 */
import type { Document } from 'mongodb';
import type { SpaceMeta } from '@ythril-network/schema';
import { getConfig } from '../../config/loader.js';
import { sparqlLimits } from '../../config/sparql-limits.js';
import { getDb, getMongo } from '../../db/mongo.js';
import { LruMap } from '../../util/lru-map.js';
import { indexVerdict, type IndexVerdict } from '../triple-index/read.js';
import { formKeyOf } from '../triple-index/store.js';
import { onTripleIndexReplaced } from '../triple-index/index-replaced.js';
import type { SourceHolder } from '../source-address.js';
import { holdersOrRefusal } from '../source-address-door-read.js';
import type { CanonicalMember, HoldersReader } from '../source-address-canonical.js';

/** The most spaces something is held for. */
const SPACES_HELD = 10_000;
/** The most oplog entries one query reads after the held position; a full page counts as a write to the space. */
export const ENTRIES_READ = 200;
/** The longest an oplog read may take. */
const OPLOG_READ_MS = 1_000;
/**
 * What an address's held holders weigh, in bytes, estimated: a JavaScript string costs about {@link BYTES_PER_CHAR} bytes a character (the
 * key and each holder's id), each holder {@link HOLDER_COST} bytes beyond its id (the object, its kind and the array slot) and each entry
 * {@link ENTRY_COST} bytes beyond its strings (the entry in the map and in its weight table, the record and the array). Estimated from the
 * shapes V8 allocates, not measured: the bound it serves, `sparql.heldHoldersBytes`, is an operator's budget, not a hard heap limit.
 */
const BYTES_PER_CHAR = 2;
const HOLDER_COST = 48;
const ENTRY_COST = 160;

/** What is held for a space: the oplog position read before any of it, the form key, the index verdict and the holders' generation. */
interface Hold { pos: unknown; formKey: string; verdict: Extract<IndexVerdict, { read: 'index' }> | null }
/** One address's holders (empty: nobody holds it), read under `hold`; `bytes` is what it weighs ({@link ENTRY_COST}). */
interface HeldHolders { hold: Hold; holders: SourceHolder[]; bytes: number }

const held = new LruMap<string, Hold>(SPACES_HELD);

/** The held holders, built for `bytes` of `sparql.heldHoldersBytes` ({@link holdersHeld}). */
let holdersMap: LruMap<string, HeldHolders> | undefined;
let holdersMapBytes = 0;

/**
 * The map of held holders, as big as `sparql.heldHoldersBytes` is now (read live, so a reload takes effect on the next ask). The memory is
 * the one bound, over all spaces: a count per space times the {@link SPACES_HELD} spaces would bound nothing, and a fixed count of
 * addresses dropped held holders of a large instance long before memory was short. The map's count limit is derived from the bytes, never
 * the limit that binds: an entry weighs at least {@link ENTRY_COST} bytes, so `bytes / ENTRY_COST` entries cannot fit anyway.
 * A changed value rebuilds the map, dropping what it held: the next asks read the store again, only speed is lost.
 */
function holdersHeld(): LruMap<string, HeldHolders> {
  const bytes = sparqlLimits(getConfig()).heldHoldersBytes;
  if (holdersMap === undefined || bytes !== holdersMapBytes) {
    holdersMap = new LruMap<string, HeldHolders>(Math.max(1, Math.floor(bytes / ENTRY_COST)), undefined, { weigh: h => h.bytes, maxWeight: bytes });
    holdersMapBytes = bytes;
  }
  return holdersMap;
}
onTripleIndexReplaced(spaceId => { held.delete(spaceId); });

/** Drop `hold` when it is still the space's (a newer hold is another query's and stays). */
function drop(spaceId: string, hold: Hold | null): void {
  if (hold !== null && held.peek(spaceId) === hold) held.delete(spaceId);
}

/** Set once the oplog could not be read: nothing is held from then on in this process. */
let oplogUnreadable = false;

const oplog = () => getMongo().db('local').collection<Document>('oplog.rs');

/** The position of the newest oplog entry, or `null` when the oplog cannot be read. */
async function oplogNow(): Promise<unknown> {
  if (oplogUnreadable) return null;
  try {
    const top = await oplog().find({}, { sort: { $natural: -1 }, limit: 1, projection: { ts: 1 }, maxTimeMS: OPLOG_READ_MS }).toArray();
    return top[0]?.['ts'] ?? null;
  } catch {
    oplogUnreadable = true;
    return null;
  }
}

/** Whether oplog entry `e` may have written a collection of the space whose collections start with `prefix` (`<db>.<spaceId>_`). */
function touches(e: Document, prefix: string, db: string): boolean {
  if (e['op'] === 'n') return false;
  const ns = typeof e['ns'] === 'string' ? e['ns'] : '';
  if (e['op'] !== 'c') return ns.startsWith(prefix);
  const inner = (e['o'] as Document | undefined)?.['applyOps'];
  if (Array.isArray(inner)) return inner.some(x => typeof x?.ns !== 'string' || x.ns.startsWith(prefix));
  // Any other command of this database (a drop, a rename, a transaction it does not spell out) is taken as a write.
  return ns.startsWith(`${db}.`) || ns.startsWith('admin.');
}

/** The entries after `pos`: the newest position read and whether one touches the space, or `null` for a failed read or a full page. */
async function entriesSince(pos: unknown, spaceId: string): Promise<{ pos: unknown; touched: boolean } | null> {
  const db = getDb().databaseName;
  const prefix = `${db}.${spaceId}_`;
  let entries: Document[];
  try {
    entries = await oplog().find({ ts: { $gt: pos } }, { sort: { $natural: 1 }, limit: ENTRIES_READ, projection: { ts: 1, op: 1, ns: 1, 'o.applyOps.ns': 1 }, maxTimeMS: OPLOG_READ_MS }).toArray();
  } catch {
    return null;
  }
  if (entries.length >= ENTRIES_READ) return null;
  return { pos: entries.length === 0 ? pos : entries[entries.length - 1]!['ts'], touched: entries.some(e => touches(e, prefix, db)) };
}

/** A space judged for one query: the hold to read and keep through (`null`: hold nothing), and whether what it holds still stands. */
export interface Judged { hold: Hold | null; quiet: boolean }
/** One query's judgement of each space it reads ({@link storeJudgement}). */
export type StoreJudgement = (spaceId: string, meta: SpaceMeta) => Promise<Judged>;

/** Judge `spaceId` now, with one oplog read (the module docblock). */
async function judge(spaceId: string, meta: SpaceMeta): Promise<Judged> {
  const formKey = formKeyOf(meta);
  const hit = held.get(spaceId);
  let pos: unknown;
  if (hit !== undefined && hit.formKey === formKey) {
    const seen = await entriesSince(hit.pos, spaceId);
    if (seen === null) { drop(spaceId, hit); return { hold: null, quiet: false }; }
    if (!seen.touched) { hit.pos = seen.pos; return { hold: hit, quiet: true }; }
    pos = seen.pos;
  } else {
    pos = await oplogNow();
  }
  if (pos === null) { held.delete(spaceId); return { hold: null, quiet: false }; }
  const hold: Hold = { pos, formKey, verdict: null };
  held.set(spaceId, hold);
  return { hold, quiet: false };
}

/** A new query's judgement: each space judged once, on first ask, and the same answer to every later ask of the query. */
export function storeJudgement(): StoreJudgement {
  const judged = new Map<string, Promise<Judged>>();
  return (spaceId, meta) => {
    let j = judged.get(spaceId);
    if (j === undefined) { j = judge(spaceId, meta); judged.set(spaceId, j); }
    return j;
  };
}

/**
 * The verdict a star query over `spaceId` (of form `meta`) gets now: the held one while no write could have touched the space since it was
 * read (the module docblock), else `indexVerdict`'s, held when it says `index`. `judged` is the query's judgement, shared with its holders;
 * without it the verdict judges alone.
 */
export async function starVerdict(spaceId: string, meta: SpaceMeta, deadline: number, judged: StoreJudgement = storeJudgement()): Promise<IndexVerdict> {
  const { hold, quiet } = await judged(spaceId, meta);
  if (quiet && hold?.verdict) return hold.verdict;
  let verdict: IndexVerdict;
  try {
    verdict = await indexVerdict(spaceId, meta, deadline);
  } catch (err) {
    drop(spaceId, hold);
    throw err;
  }
  // S13h1: a verdict that passed writes still in flight is this query's alone (`read.ts` `inFlight`): one may answer without a store write.
  if (hold !== null && held.peek(spaceId) === hold) hold.verdict = verdict.read === 'index' && verdict.inFlight !== true ? verdict : null;
  return verdict;
}

const holdersKey = (spaceId: string, formKey: string, address: string): string => `${spaceId}\u0000${formKey}\u0000${address}`;

/**
 * The holders reader of `canonicalSourceAddresses` for a query judged by `judged`: an address's holders held under the space's current hold
 * while the store took no write to the space, else read with `holdersOrRefusal` (only the addresses held for nothing) and held. The
 * judgement, and so the oplog position, comes BEFORE the read, never after (the module docblock). A failed read drops the space's hold.
 */
export function heldHoldersReader(judged: StoreJudgement): HoldersReader {
  return async (member: CanonicalMember, addresses: readonly string[], opts: { deadline?: number }) => {
    const { hold, quiet } = await judged(member.space, member.meta);
    const holdersOfSpace = holdersHeld();
    const out = new Map<string, SourceHolder[]>();
    const missing: string[] = [];
    for (const a of addresses) {
      const h = quiet && hold !== null ? holdersOfSpace.get(holdersKey(member.space, hold.formKey, a)) : undefined;
      if (h === undefined || h.hold !== hold) missing.push(a);
      else if (h.holders.length > 0) out.set(a, h.holders);
    }
    if (missing.length === 0) return out;
    let read: Map<string, SourceHolder[]>;
    try {
      read = await holdersOrRefusal(member.space, missing, opts);
    } catch (err) {
      drop(member.space, hold);
      throw err;
    }
    const keep = hold !== null && held.peek(member.space) === hold;
    for (const a of missing) {
      const holders = read.get(a) ?? [];
      if (holders.length > 0) out.set(a, holders);
      if (!keep) continue;
      const key = holdersKey(member.space, hold.formKey, a);
      holdersOfSpace.set(key, { hold, holders, bytes: ENTRY_COST + BYTES_PER_CHAR * key.length + holders.reduce((n, h) => n + BYTES_PER_CHAR * h.id.length + HOLDER_COST, 0) });
    }
    return out;
  };
}
