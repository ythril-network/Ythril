/**
 * The star path's index verdict, held between queries while the store has taken no write to the space (Q-961, slice S7).
 *
 * ## The question it answers
 *
 * "Is the verdict this process read last for this space still the index's, without reading the state row and the barrier again?" The
 * verdict (`triple-index/read.ts` `indexVerdict`) is one aggregate over the state row, the highest position of every record collection and
 * the tombstones, and the journal: about 2.5 to 4.2 ms of a star query's 5 to 7 ms at BSBM 1 000 (S6). {@link starVerdict} answers the held
 * verdict instead when no write can have changed what that aggregate reads.
 *
 * ## How a write is learnt of: the replica set's oplog
 *
 * Every write any client makes to the database lands in the oplog (`local.oplog.rs`): this process's, another process's, a restore, the
 * 5.6 rollback tool, a write typed into a shell. No process can learn of another's write without asking the store, so a round trip stays;
 * what is saved is the barrier aggregate. A held verdict carries the oplog position read BEFORE it was read; a query reads the oplog
 * entries after that position (oldest first, at most {@link ENTRIES_READ}) and answers the held verdict only when none of them can touch
 * the space: an entry on a collection of the space (`<spaceId>_...`), a transaction whose operations name one, or a command it cannot
 * read (a drop, a rename, a transaction it cannot see into) is a write, and the verdict is read again. Entries of other collections (an
 * audit row, another space) move the held position forward and keep the verdict. A full page is read as a write.
 *
 * The oplog shows an entry only once every entry before it is committed, so an entry read is never followed by an earlier one appearing:
 * moving the position to the last entry read skips nothing. A write acknowledged before the query started is in the oplog the query
 * reads, so the barrier (such a write is in the answer) holds for every writer, whether or not this process saw it.
 *
 * A store whose oplog cannot be read (not a replica set member, no right to read `local`) holds nothing: every query reads the verdict, as
 * before S7. Only a verdict that said `index` is held, with the space's form key, compared each query (a meta change writes no record).
 *
 * ## What it prevents
 *
 * - **A fast answer that misses a write.** The oplog position is read before the verdict it is held with.
 * - **A held verdict over a replaced index.** A swap, a stale mark or a batch of another form in this process drops it at once
 *   (`triple-index/index-replaced.ts`).
 */
import type { Document } from 'mongodb';
import type { SpaceMeta } from '@ythril-network/schema';
import { getDb, getMongo } from '../../db/mongo.js';
import { LruMap } from '../../util/lru-map.js';
import { indexVerdict, type IndexVerdict } from '../triple-index/read.js';
import { formKeyOf } from '../triple-index/store.js';
import { onTripleIndexReplaced } from '../triple-index/index-replaced.js';

/** The most spaces a verdict is held for. */
const SPACES_HELD = 10_000;
/** The most oplog entries one query reads after the held position; a full page counts as a write to the space. */
export const ENTRIES_READ = 200;
/** The longest an oplog read may take. */
const OPLOG_READ_MS = 1_000;

interface Held { pos: unknown; formKey: string; verdict: Extract<IndexVerdict, { read: 'index' }> }

const held = new LruMap<string, Held>(SPACES_HELD);
onTripleIndexReplaced(spaceId => { held.delete(spaceId); });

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

/** The newest position read after `pos` when no entry after it touches the space, else `null`. */
async function untouchedSince(pos: unknown, spaceId: string): Promise<unknown> {
  const db = getDb().databaseName;
  const prefix = `${db}.${spaceId}_`;
  let entries: Document[];
  try {
    entries = await oplog().find({ ts: { $gt: pos } }, { sort: { $natural: 1 }, limit: ENTRIES_READ, projection: { ts: 1, op: 1, ns: 1, 'o.applyOps.ns': 1 }, maxTimeMS: OPLOG_READ_MS }).toArray();
  } catch {
    return null;
  }
  if (entries.length >= ENTRIES_READ || entries.some(e => touches(e, prefix, db))) return null;
  return entries.length === 0 ? pos : entries[entries.length - 1]!['ts'];
}

/**
 * The verdict a star query over `spaceId` (of form `meta`) gets now: the held one while no write could have touched the space since it was
 * read (the module docblock), else `indexVerdict`'s, held when it says `index`.
 */
export async function starVerdict(spaceId: string, meta: SpaceMeta, deadline: number): Promise<IndexVerdict> {
  const formKey = formKeyOf(meta);
  const hit = held.get(spaceId);
  if (hit !== undefined && hit.formKey === formKey) {
    const pos = await untouchedSince(hit.pos, spaceId);
    if (pos !== null) { hit.pos = pos; return hit.verdict; }
  }
  const pos = await oplogNow();
  const verdict = await indexVerdict(spaceId, meta, deadline);
  if (pos !== null && verdict.read === 'index') held.set(spaceId, { pos, formKey, verdict });
  else held.delete(spaceId);
  return verdict;
}
