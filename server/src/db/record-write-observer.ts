/**
 * Every write this process makes to a space's RECORD collection, observed at the one door all of them use.
 *
 * ## Why this exists (Q-165)
 *
 * A space's search indexes now exist only while their collection holds a record: mongot keeps one change-stream
 * cursor per index over the shared oplog, and half the collections on a measured instance were empty and still
 * paid for one. Creating an index on a collection's first record and dropping it when the last one goes needs to
 * know about EVERY write — and a space's records are written from the REST and MCP doors, sync ingest, bulk,
 * import, the conversion pipeline, the media embedders, merges, re-keys, the TTL sweep and the space wipe. A call
 * placed at each of those is the shape this repo has paid for most: the site nobody remembered is the one whose
 * first record lands in a collection with no index, and recall misses it for good once the fresh-write window
 * closes, with nothing reporting it.
 *
 * **So the forgettable part is not at the call sites at all.** Every one of them reaches a collection through
 * `getDb()` (directly or through `col()`), and `getDb()` hands out a database whose record collections report
 * each write they complete. A new write path cannot skip it without also skipping `getDb()`, and
 * `a-record-write-reaches-the-index-presence-observer.test.js` refuses a second door onto the database.
 *
 * ## Why a wrapper and not the driver's command monitoring
 *
 * `monitorCommands` sees every command too, and it was measured before this was written: with it on, the
 * driver materialises every reply as a plain object for the `commandSucceeded` event — including every cursor
 * batch it would otherwise parse lazily. That is a second deserialisation of every read the product makes,
 * paid to observe the writes. The wrapper touches writes only and costs a closure per write.
 *
 * ## What is reported, and WHEN
 *
 * AFTER the write settles, success or failure alike — an unordered `insertMany` that throws on one duplicate
 * has still inserted the rest. The listener's concurrency rule depends on "after": a write reported here has
 * committed, so anything that read the collection before the report either saw the record or reads again
 * (see `spaces/search-index-presence.ts`).
 *
 * **Inside a transaction, the report waits for the session to END.** A write in a transaction resolves before
 * it commits, and a reader outside the transaction does not see it — so reporting it at once would let the
 * listener check an apparently empty collection, conclude it needs no index, and be right until the commit a
 * moment later. Both transactions in this codebase end their session in a `finally`.
 *
 * ## One question
 *
 * It answers *"which record collections did this process just write to or delete from"*. It does not decide
 * what to do about it — that is the listener's question, and a db-layer module that knew about search indexes
 * would make every reader of a collection depend on the index lifecycle.
 *
 * The same door also keeps a write JOURNAL when one is registered ({@link RecordWriteJournal}, bundle-273): asked before a
 * write and told after it, so the rows naming what a write may change exist before the change does. What the rows
 * mean is the journal's question (`rdf/triple-index/journal.ts`), not this file's.
 */
import type { Collection, Db } from 'mongodb';
import {
  BOUNDED_OPTIONS_ARGUMENT, BOUNDED_DB_OPTIONS_ARGUMENT, PLAIN_WRITE_METHODS, PLAIN_DB_WRITE_METHODS, RETURNS_CURSOR, callBounded,
  type CollectionTarget, type ServerOperations,
} from './write-bound.js';
import { parseSpaceCollection } from './space-collection.js';
import { startInBackground } from '../util/background-work.js';

/** What a method does to the set of records in its collection. */
export interface MethodEffect {
  /** May have added (or modified) a record: the collection may now hold one it did not. */
  write?: true;
  /** May have removed a record: the collection may now be empty. */
  delete?: true;
  /** The collection itself was dropped or renamed away: whatever was known about it is void. */
  forget?: true;
}

/**
 * Every method on the driver's `Collection`, classified — and `read` is a classification, not an omission.
 *
 * The gate reads `Collection.prototype` and fails on a method missing from this table, so a driver upgrade that
 * adds a write method is refused on the day it lands rather than becoming a door this observer does not watch.
 * An unclassified method is treated as a WRITE AND A DELETE at runtime for the same reason: an unknown effect is
 * reported as the widest one, never as none.
 *
 * `aggregate` is a read: a `$merge`/`$out` stage would write ANOTHER collection, none exists in this codebase,
 * and the gate refuses one in source.
 */
export const COLLECTION_METHOD_EFFECT: Readonly<Record<string, MethodEffect | 'read'>> = {
  insertOne: { write: true },
  insertMany: { write: true },
  updateOne: { write: true },
  updateMany: { write: true },
  replaceOne: { write: true },
  findOneAndUpdate: { write: true },
  findOneAndReplace: { write: true },
  bulkWrite: { write: true, delete: true },
  initializeOrderedBulkOp: { write: true, delete: true },
  initializeUnorderedBulkOp: { write: true, delete: true },
  deleteOne: { delete: true },
  deleteMany: { delete: true },
  findOneAndDelete: { delete: true },
  drop: { forget: true },
  rename: { forget: true },
  findOne: 'read', find: 'read', aggregate: 'read', count: 'read', countDocuments: 'read',
  estimatedDocumentCount: 'read', distinct: 'read', watch: 'read', options: 'read', isCapped: 'read',
  createIndex: 'read', createIndexes: 'read', dropIndex: 'read', dropIndexes: 'read', listIndexes: 'read',
  indexExists: 'read', indexInformation: 'read', indexes: 'read',
  listSearchIndexes: 'read', createSearchIndex: 'read', createSearchIndexes: 'read', dropSearchIndex: 'read',
  updateSearchIndex: 'read',
};

const UNKNOWN_EFFECT: MethodEffect = { write: true, delete: true };

/**
 * Every method on the driver's `Db`, classified as it does or does not change what the database holds. The gate
 * (`a-db-level-call-is-bounded-in-a-scope`) reads `Db.prototype` and fails on a method missing here, so a driver upgrade that
 * adds one is refused on the day it lands — as `COLLECTION_METHOD_EFFECT` does for a collection's. This table answers a
 * narrower question: the write bound's (`db/write-bound.ts`), not the search-index lifecycle's, so it is `'read'` or `'write'`
 * and the listener hears nothing of a Db-level call.
 */
export const DB_METHOD_EFFECT: Readonly<Record<string, 'read' | 'write'>> = {
  collection: 'read', collections: 'read', listCollections: 'read', aggregate: 'read', watch: 'read', stats: 'read',
  profilingLevel: 'read', indexInformation: 'read', admin: 'read', runCursorCommand: 'read',
  createCollection: 'write', command: 'write', renameCollection: 'write', dropCollection: 'write', dropDatabase: 'write',
  createIndex: 'write', removeUser: 'write', setProfilingLevel: 'write',
};

/**
 * The classified `Db` methods that are NOT bounded, each with the reason — "unboundable, and why" is part of the table, so a
 * method added to the Db classification without a bound has to say what it is. A reason is a sentence; it is never "not yet".
 * `createIndex` and `indexInformation` are the Db's side of the stated rule that index calls stay unbounded: an index build scales
 * with the data in the collection, so no single figure is right for every collection (`write-bound.ts`).
 */
export const UNBOUNDED_DB_METHODS: Readonly<Record<string, string>> = {
  collection: 'it returns a handle and sends nothing; the handle\'s own calls carry the bound, through the collection table',
  admin: 'it returns a handle and sends nothing',
  collections: 'it lists and opens every collection in one call and nothing in the server uses it; listCollections is the bounded form',
  createCollection: 'a one-off metadata change (boot, space creation, restore, a store opened on first use), not repeated work of a housekeeping unit',
  command: 'an arbitrary command: what it does is stated by the caller (collMod, collStats, dbStats), so no table row can bound it',
  runCursorCommand: 'an arbitrary cursor command: what it does is stated by the caller, and nothing in the server issues one',
  aggregate: 'a database-level pipeline (currentOp, session listing) that nothing in the server issues',
  stats: 'the driver\'s dbStats wrapper, which nothing in the server issues (the quota reads dbStats through command)',
  renameCollection: 'moves a whole collection, applied whole or not at all: only the triple index rebuild\'s swap calls it, and a bound that ended it would leave the index half swapped (a space is moved by renaming its collections one by one)',
  dropDatabase: 'drops the whole database: a restore or a test teardown, for which no per-operation figure is right',
  createIndex: 'an index build scales with the data in the collection, so no one figure is right for every collection',
  indexInformation: 'a listing of a collection\'s indexes, unbounded with the index calls for the same reason (write-bound.ts)',
  watch: 'a change stream is long-lived by design: a per-operation bound would end it',
  removeUser: 'a server administration call that nothing in this codebase issues',
  setProfilingLevel: 'a server administration call that nothing in this codebase issues',
  profilingLevel: 'a server administration call that nothing in this codebase issues',
};

export type RecordWriteListener = (collectionName: string, effect: MethodEffect) => void;

/**
 * What a write journal hands back from {@link RecordWriteJournal.before}: whatever it needs to finish the rows it wrote. Opaque here.
 */
export type JournalTicket = object;

/**
 * A journal kept BESIDE a write at this door (bundle-273, Q-764 S2: the triple index's `rdf/triple-index/journal.ts`). Unlike a listener,
 * which hears a write after it settled, a journal is asked BEFORE it runs, and the write waits for its answer: a row that names what the
 * write may change has to exist before the change does, or a crash between the two leaves a change nothing names.
 *
 *  - `before` answers `null` (synchronously, so the write starts in the same tick) when the write needs no row, or a promise of the ticket
 *    of the rows it wrote. A promise that rejects fails the write unsent: a write the journal cannot name is not made.
 *  - `after` is told once the write settled, success or failure alike (`failure`: the error the write failed with): at once outside a transaction (the write
 *    answers after the promise it returns), and when the session ENDS inside one, as the listener is.
 *
 * One journal per process ({@link setRecordWriteJournal}); `wants` names the collections it keeps. The db layer knows nothing of what the
 * rows mean: that is the journal's question.
 */
export interface RecordWriteJournal {
  wants(collectionName: string): boolean;
  before(collectionName: string, method: string, args: readonly unknown[]): Promise<JournalTicket | null> | null;
  after(ticket: JournalTicket, failure?: { readonly err: unknown }): Promise<void> | void;
}

let journal: RecordWriteJournal | null = null;

/** Register the process's write journal (`null` removes it). Every collection handed out after this asks it. */
export function setRecordWriteJournal(given: RecordWriteJournal | null): void {
  journal = given;
}

/** The bulk-op builders: they write at `execute`, with operations added after the builder was handed out, so the journal is asked there. */
const BULK_BUILDERS: ReadonlySet<string> = new Set(['initializeOrderedBulkOp', 'initializeUnorderedBulkOp']);

/**
 * The collection name a listener receives when EVERY collection changed at once — `reportDatabaseReplaced()` in
 * `db/mongo.ts`, after a writer the observer cannot see. Not a valid collection name, so it cannot collide.
 */
export const EVERY_COLLECTION = '*';

interface SessionLike { inTransaction(): boolean; once(event: 'ended', fn: () => void): unknown }

/**
 * The reports a session owes once it ENDS, keyed by the session — and the one `'ended'` listener that pays them.
 *
 * ONE listener per session, not one per write (`Q-311`). It used to be `session.once('ended', …)` per write, so a
 * merge of a hub — thousands of writes in one transaction — hung thousands of listeners on one session: Node's
 * `MaxListenersExceededWarning` past ten, and a closure per write held until the end. The reports themselves are
 * unchanged: every write is still reported once, after the session ends, in the order it was made.
 */
const owedAtEnd = new WeakMap<SessionLike, Array<() => void>>();

function reportWhenEnded(session: SessionLike, report: () => void): void {
  const owed = owedAtEnd.get(session);
  if (owed) { owed.push(report); return; }
  const list = [report];
  owedAtEnd.set(session, list);
  session.once('ended', () => {
    owedAtEnd.delete(session);
    for (const r of list) r();
  });
}

function transactionSessionOf(args: unknown[]): SessionLike | null {
  for (const a of args) {
    const s = (a as { session?: unknown } | null)?.session as Partial<SessionLike> | undefined;
    if (s && typeof s.inTransaction === 'function' && typeof s.once === 'function' && s.inTransaction()) {
      return s as SessionLike;
    }
  }
  return null;
}

/**
 * The bound's argument table is checked against this one at load (bundle-30 I6, C4), because the two tables answer
 * different questions about one method list and could drift apart silently: a method bounded but never classified is
 * a driver method this file does not know, and a method that writes but is not bounded is a write a seq hold cannot
 * end. The bulk-op BUILDERS are the stated exception — their write happens at `execute`, which an argument index
 * cannot express (`write-bound.ts`). `drop` and `rename` forget a collection and are not issued inside a hold.
 */
{
  const UNBOUNDABLE = new Set(['initializeOrderedBulkOp', 'initializeUnorderedBulkOp', 'drop', 'rename']);
  const unclassified = Object.keys(BOUNDED_OPTIONS_ARGUMENT).filter(m => !(m in COLLECTION_METHOD_EFFECT));
  const unbounded = Object.entries(COLLECTION_METHOD_EFFECT)
    .filter(([m, e]) => e !== 'read' && !UNBOUNDABLE.has(m) && BOUNDED_OPTIONS_ARGUMENT[m] === undefined).map(([m]) => m);
  const cursorUnbounded = [...RETURNS_CURSOR].filter(m => BOUNDED_OPTIONS_ARGUMENT[m] === undefined && BOUNDED_DB_OPTIONS_ARGUMENT[m] === undefined);
  // A write's backstop ends the SERVER operation before the caller is answered (`write-bound.ts`); a read's only ends the
  // driver call. A write missing from `PLAIN_WRITE_METHODS` would be answered while it is still alive on the server, and
  // could land after the answer (`Q-372`); a read inside it would be held to a write's kill for nothing.
  const writesWithoutServerFirstBound = Object.entries(COLLECTION_METHOD_EFFECT)
    .filter(([m, e]) => e !== 'read' && BOUNDED_OPTIONS_ARGUMENT[m] !== undefined && !PLAIN_WRITE_METHODS.has(m)).map(([m]) => m);
  const readsBoundedAsWrites = [...PLAIN_WRITE_METHODS].filter(m => COLLECTION_METHOD_EFFECT[m] === 'read' || COLLECTION_METHOD_EFFECT[m] === undefined);
  // The Db level, held the same way against `DB_METHOD_EFFECT`: a bounded Db method is classified, a classified one is bounded
  // or says why it is not (never both), a bounded one that writes is server-first, and nothing server-first is a read.
  const dbBoundedUnclassified = Object.keys(BOUNDED_DB_OPTIONS_ARGUMENT).filter(m => !(m in DB_METHOD_EFFECT));
  const dbNeitherBoundedNorExplained = Object.keys(DB_METHOD_EFFECT)
    .filter(m => (BOUNDED_DB_OPTIONS_ARGUMENT[m] === undefined) === (UNBOUNDED_DB_METHODS[m] === undefined));
  const dbReasonForAnUnclassifiedMethod = Object.keys(UNBOUNDED_DB_METHODS).filter(m => !(m in DB_METHOD_EFFECT));
  const dbWritesWithoutServerFirstBound = Object.entries(DB_METHOD_EFFECT)
    .filter(([m, e]) => e === 'write' && BOUNDED_DB_OPTIONS_ARGUMENT[m] !== undefined && !PLAIN_DB_WRITE_METHODS.has(m)).map(([m]) => m);
  const dbServerFirstOnAMethodThatDoesNotWrite = [...PLAIN_DB_WRITE_METHODS].filter(m => DB_METHOD_EFFECT[m] !== 'write' || BOUNDED_DB_OPTIONS_ARGUMENT[m] === undefined);
  const inBothLevels = Object.keys(BOUNDED_DB_OPTIONS_ARGUMENT).filter(m => BOUNDED_OPTIONS_ARGUMENT[m] !== undefined);
  if (unclassified.length > 0 || unbounded.length > 0 || cursorUnbounded.length > 0
    || writesWithoutServerFirstBound.length > 0 || readsBoundedAsWrites.length > 0
    || dbBoundedUnclassified.length > 0 || dbNeitherBoundedNorExplained.length > 0 || dbReasonForAnUnclassifiedMethod.length > 0
    || dbWritesWithoutServerFirstBound.length > 0 || dbServerFirstOnAMethodThatDoesNotWrite.length > 0 || inBothLevels.length > 0) {
    throw new Error(`the write bound's method table disagrees with COLLECTION_METHOD_EFFECT: bounded but unclassified `
      + `[${unclassified}], writing but unbounded [${unbounded}], cursor methods unbounded [${cursorUnbounded}], `
      + `writing but without the server-first bound [${writesWithoutServerFirstBound}], `
      + `server-first bound on a method that does not write [${readsBoundedAsWrites}]; and with DB_METHOD_EFFECT: `
      + `Db methods bounded but unclassified [${dbBoundedUnclassified}], bounded AND explained as unbounded or neither [${dbNeitherBoundedNorExplained}], `
      + `explained but unclassified [${dbReasonForAnUnclassifiedMethod}], writing but without the server-first bound [${dbWritesWithoutServerFirstBound}], `
      + `server-first on a Db method that is not a bounded write [${dbServerFirstOnAMethodThatDoesNotWrite}], `
      + `named at both levels [${inBothLevels}]`);
  }
}

/**
 * Wrap `db` so the collections `isObserved` names report each write to `listener` — and so EVERY collection's
 * operations carry the write bound while a bound scope is active (`db/write-bound.ts`, `Q-213`).
 *
 * ## Why the bound is composed here
 *
 * This proxy is the one door every collection is reached through, and a seq hold must bound EVERY operation issued
 * inside it — the counter `$inc`, the tombstones, the embed jobs, not only the record collections this observer
 * reports on. A second wrapper would be a second door, which the gate refuses; so the door gained a second
 * duty, and each duty stays in its own module: what a bound IS, and which argument carries it, is
 * `write-bound.ts`'s; this file only applies it. Outside a scope `callBounded` calls with the arguments
 * unchanged, so an unobserved collection pays a closure per method call and nothing else.
 */
export function observeRecordWrites(db: Db, isObserved: (name: string) => boolean, listener: RecordWriteListener): Db {
  // What a plain write's backstop ends the server's operation with (`Q-380`): the database's own `Admin`, one for every call
  // this door bounds. A `Db` that has none (a test's fake) states `undefined`, and the backstop's line says so.
  const serverOperations: ServerOperations | undefined = typeof db.admin === 'function' ? db.admin() : undefined;
  return new Proxy(db, {
    get(target, prop, receiver) {
      // The Db's own bounded calls (`listCollections`, `dropCollection`): the same bound, at the same door, through the Db
      // table. Everything else a Db has is the driver's own, unchanged.
      if (typeof prop === 'string' && BOUNDED_DB_OPTIONS_ARGUMENT[prop] !== undefined) {
        const method = Reflect.get(target, prop, receiver) as (...a: unknown[]) => unknown;
        return (...given: unknown[]) => {
          try {
            return callBounded(prop, given, (a) => method.apply(target, a), { database: target.databaseName, serverOperations });
          } catch (err) {
            // A hold whose time is spent refuses the call unsent: THROWN for the call that returns a cursor, as a collection's
            // `find` does, and a rejection for the one that returns a promise.
            if (RETURNS_CURSOR.has(prop)) throw err;
            return Promise.reject(err);
          }
        };
      }
      if (prop !== 'collection') return Reflect.get(target, prop, receiver);
      return (name: string, options?: object) =>
        observeCollection(target.collection(name, options as never), name, isObserved(name) ? listener : null,
          { collection: name, serverOperations }, journal !== null && journal.wants(name) ? journal : null);
    },
  });
}

function observeCollection<T extends object>(
  coll: Collection<T>, name: string, listener: RecordWriteListener | null, boundTarget: CollectionTarget, kept: RecordWriteJournal | null = null,
): Collection<T> {
  return new Proxy(coll, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof prop !== 'string' || typeof value !== 'function') return value;
      const bounded = BOUNDED_OPTIONS_ARGUMENT[prop] !== undefined;
      const classified = COLLECTION_METHOD_EFFECT[prop];
      const reports = listener !== null && classified !== 'read';
      const journaled = kept !== null && classified !== 'read';
      if (!bounded && !reports && !journaled) return value;
      const effect = classified === 'read' ? UNKNOWN_EFFECT : classified ?? UNKNOWN_EFFECT;
      const write = (...given: unknown[]): unknown => {
        const call = (a: unknown[]): unknown => (value as (...x: unknown[]) => unknown).apply(target, a);
        let out: unknown;
        if (bounded) {
          // A hold whose time is spent refuses the operation unsent; nothing was written, so nothing is reported.
          try { out = callBounded(prop, given, call, boundTarget); } catch (err) {
            if (RETURNS_CURSOR.has(prop)) throw err;
            return Promise.reject(err);
          }
        } else {
          out = call(given);
        }
        if (!reports || listener === null) return out;
        const heard = listener;
        const report = (): void => {
          const session = transactionSessionOf(given);
          if (session) reportWhenEnded(session, () => safely(heard, name, effect));
          else safely(heard, name, effect);
        };
        if (out && typeof (out as Promise<unknown>).then === 'function') {
          return (out as Promise<unknown>).then(r => { report(); return r; }, err => { report(); throw err; });
        }
        // A bulk-op builder: the write happens at `execute`, so that is what reports.
        const exec = (out as { execute?: (...a: unknown[]) => Promise<unknown> } | null)?.execute;
        if (typeof exec === 'function') {
          (out as { execute: unknown }).execute = (...a: unknown[]) =>
            exec.apply(out, a).then(r => { report(); return r; }, err => { report(); throw err; });
          return out;
        }
        report();
        return out;
      };
      if (!journaled || kept === null) return write;
      const keeper = kept;
      return (...given: unknown[]) => {
        if (BULK_BUILDERS.has(prop)) {
          // The builder is handed out at once; its write, and so the journal's question, is at `execute`.
          const out = write(...given) as { execute?: (...a: unknown[]) => Promise<unknown> } | null;
          const exec = out?.execute;
          if (out && typeof exec === 'function') {
            out.execute = (...a: unknown[]) => Promise.resolve(journaledWrite(keeper, name, prop, [], () => exec.apply(out, a)));
          }
          return out;
        }
        return journaledWrite(keeper, name, prop, given, () => write(...given));
      };
    },
  });
}

/**
 * Run `run` (a write of `method` with `given` on `name`) with its journal rows: written before it, finished after it settled (when the
 * session ends, inside a transaction). A write the journal needs no row for starts in the same tick. A failure to finish the rows after
 * the write is the journal's to log: the write stands, and the row stays outstanding (the follower clears it once it is old).
 */
function journaledWrite(keeper: RecordWriteJournal, name: string, method: string, given: readonly unknown[], run: () => unknown): unknown {
  const pending = keeper.before(name, method, given);
  if (pending === null) return run();
  return pending.then((ticket) => {
    // A write that throws before it returns its promise still finishes its rows and its marker (a marker no one ends is renewed for as long as the process runs).
    let out: unknown;
    try { out = run(); } catch (err) { out = Promise.reject(err); }
    if (ticket === null) return out;
    const session = transactionSessionOf(given as unknown[]);
    const finish = async (failure?: { err: unknown }): Promise<void> => {
      // In a transaction: started once its session ENDED, never inside it, as background work of kind `write-observer` under the
      // collection's space, so a shutdown and a test wait for it. The journal logs its own failure; the write stands either way.
      if (session) {
        reportWhenEnded(session, () => {
          startInBackground('write-observer', parseSpaceCollection(name)?.spaceId ?? null, async () => {
            try { await keeper.after(ticket); } catch { /* the journal's to log, as on the path outside a transaction below */ }
          });
        });
        return;
      }
      await Promise.resolve().then(() => keeper.after(ticket, failure)).catch(() => undefined);
    };
    return Promise.resolve(out).then(async (r) => { await finish(); return r; }, async (err: unknown) => { await finish({ err }); throw err; });
  });
}

/** A listener that throws must never turn a write that succeeded into one that failed. */
function safely(listener: RecordWriteListener, name: string, effect: MethodEffect): void {
  try { listener(name, effect); } catch { /* the listener logs its own failures */ }
}
