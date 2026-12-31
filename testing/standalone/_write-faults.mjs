/**
 * Make a write fail, or make it WAIT, against the real store — the question "what does the code do when a write
 * does not go through", answered once for every -db test that asks it.
 *
 * ## Why a module
 *
 * Three faults were written by hand, each more than twice: a write PARKED behind a gate the test opens
 * (`a-pull-never-passes-an-uncommitted-seq-db`, `a-converge-that-loses-a-race-is-replanned-db`,
 * `a-stray-filemeta-collection-is-merged-db`), a collection turned into a VIEW so every write to it fails at the
 * command level (`a-tombstone-moves-the-counter-db`, `a-push-write-failure-keeps-what-it-must-db`,
 * `a-stray-filemeta-collection-is-merged-db`), and a VALIDATOR on the counter collection refusing a seq above a
 * ceiling (`a-tombstone-moves-the-counter-db`, `a-push-write-failure-keeps-what-it-must-db`). Bundle-30's tests
 * needed all three again, plus the one none of them can give.
 *
 * ## The fault none of the copies could give: a write the DRIVER is waiting on
 *
 * A parked write is a JavaScript promise that never reaches the driver, so no driver bound (`timeoutMS`,
 * `maxTimeMS`, a session's `defaultTimeoutMS`) can ever end it — a test of "a hung write is ended by its bound"
 * built on a park passes or fails for reasons that have nothing to do with the bound. `holdDocumentLock` holds a
 * REAL lock instead: another session opens a transaction, writes the document, and leaves it uncommitted. A plain
 * write to that document then waits inside the server for as long as the transaction lives, and a write inside a
 * transaction fails with `WriteConflict` and is retried by `withTransaction` for as long as ITS budget lasts —
 * the stall measured by the bundle-30 design probe (P1), on this store, and the only kind a bound can end.
 *
 * ## The guard a hand-written copy drops
 *
 * **A lock that locked nothing.** An update whose filter matches no document takes no lock, and the write the
 * test meant to stall runs free — so a test of "the stall is ended by the bound" passes having stalled nothing.
 * `holdDocumentLock` THROWS when its write did not modify exactly one document. The same for a ceiling or a view
 * that was not installed: each is checked against the store before it is handed back.
 *
 * ## What it does not do
 *
 * It does not build error objects (one exception, stated where it is: `loseNextCommitReply`). Every other fault
 * here is a condition of the real store, so the error the code under test sees is whatever the driver produces
 * for it — which is the thing a classifier is being tested against. `driverWriteFailures` hands those errors
 * back themselves, for a test that has to inject one where the real store cannot be made to fail.
 *
 * ## `setWriteBoundForTest`
 *
 * The bundle-30 plan (§A1) gives the write bound a test-settable value so a bound test runs in a couple of seconds
 * rather than the production 45. The seam is `db/write-bound.ts`'s export `setWriteBoundForTest(bounds | null)`;
 * this module only resolves it and says plainly when it does not exist, so a test can report that reason AND go
 * on to show the stall the bound is for.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ASYNC_MUTATORS } from './_document-mutators.mjs';
import { holdsWithin } from '../_shared/wait-for.mjs';
import { drainWrites } from './_active-operations.mjs';
import { startTcpRelay } from './_tcp-relay.mjs';

// ── A real lock ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Make `collName` exist, so a transaction's insert into it locks an id instead of creating the collection.
 *
 * ## What it prevents
 *
 * A transaction that inserts into a collection that is not there creates the collection INSIDE the transaction, and what a
 * transaction created is invisible to every other session until it commits: the plain insert of the same id creates the
 * collection itself and lands at once, with the lock still held. An insert lock over an absent collection therefore stalls
 * nothing — the "lock that locked nothing" below, reached by the one door `filter` cannot reach — and whatever a test then
 * "proved" about the stall it saw was a race against how long that insert took (a full -db batch, a database dropped on
 * entry: `the write behind the lock was never active`).
 */
async function ensureCollection(mongo, collName) {
  try {
    await mongo.getDb().createCollection(collName);
  } catch (err) {
    if (err?.codeName !== 'NamespaceExists' && err?.code !== 48) throw err;
  }
}

/**
 * Hold a document lock with another session's open, uncommitted transaction until `release()`.
 *
 * @param {object} mongo  the server's `db/mongo.js` module (as `openTestMongo` / `openPushDoor().mongo` hand it)
 * @param {string} collName
 * @param {object} o
 * @param {object} [o.filter]  lock an EXISTING document by updating it (the update adds a field nothing reads)
 * @param {object} [o.insert]  lock an id that does not exist yet, by inserting it uncommitted: an insert or an
 *   upsert of the same `_id` waits behind it
 * @returns {Promise<{ release: (o?: { drainMs?: number }) => Promise<void> }>} `release` aborts the transaction, THEN
 *   waits until the server has no write alive on `collName` and THROWS (naming it) when it does not within `drainMs`;
 *   safe to call twice
 *
 * ## `release` resolves when the SERVER has gone quiet, not when the lock has
 *
 * A write that waited behind the lock does not end the moment the lock goes: inside the server it retries a write
 * conflict, sleeping between attempts, and lands up to ~100 ms later. A caller that moved on at the abort then raced
 * that write — in main's CI run 37231507558 the late fork landed after the next case's wipe and the case after it
 * failed with `E11000` on its own lock (`Q-372`). So `release` drains (`_active-operations.mjs`), and a drain that
 * does not finish THROWS rather than hand back a clean-looking collection over a live write. The lock is let go
 * first either way: a throwing drain must not leave the transaction holding.
 */
export async function holdDocumentLock(mongo, collName, { filter, insert } = {}) {
  assert.ok(!!filter !== !!insert, 'holdDocumentLock takes exactly one of filter or insert');
  if (insert) await ensureCollection(mongo, collName);
  const session = mongo.getMongo().startSession();
  session.startTransaction();
  const coll = mongo.getDb().collection(collName);
  let released = false;
  const letGo = async () => {
    if (released) return;
    released = true;
    try { await session.abortTransaction(); } catch { /* already ended */ }
    await session.endSession();
  };
  const release = async ({ drainMs } = {}) => {
    await letGo();
    await drainWrites(mongo, [collName], { drainMs });
  };
  try {
    if (insert) {
      await coll.insertOne(insert, { session });
    } else {
      const r = await coll.updateOne(filter, { $set: { _lockedForTest: randomUUID() } }, { session });
      if (r.modifiedCount !== 1) {
        throw new Error(`holdDocumentLock: ${JSON.stringify(filter)} on ${collName} modified ${r.modifiedCount} document(s). `
          + 'A lock on nothing stalls nothing, and the write it was meant to hold would run free.');
      }
    }
  } catch (err) {
    await letGo();
    throw err;
  }
  return { release };
}

/**
 * Hold the lock on one space's counter row (`ythril_counters`). Every seq allocation of that space — the `$inc`
 * in `versionsFor` (`util/version-stamp.ts`), which runs outside any hold for a record write and inside the floor of a transaction — and every counter raise then waits.
 * The row is created first when the space has none, since a missing row cannot be locked.
 */
export async function holdCounterLock(mongo, spaceId) {
  await mongo.getDb().collection('ythril_counters').updateOne({ _id: spaceId }, { $setOnInsert: { seq: 0 } }, { upsert: true });
  return holdDocumentLock(mongo, 'ythril_counters', { filter: { _id: spaceId } });
}

/**
 * Wait for `promise` for at most `ms`, without abandoning it: `{ settled, elapsedMs, ok, value, error }`, and
 * `rest` resolves once it has settled whichever way (a caller releases its stall, then awaits `rest`).
 */
export async function settleWithin(promise, ms) {
  const started = Date.now();
  const outcome = promise.then(value => ({ ok: true, value }), error => ({ ok: false, error }));
  let timer;
  const raced = await Promise.race([outcome, new Promise(r => { timer = setTimeout(() => r(null), ms); })]);
  clearTimeout(timer);
  if (raced === null) return { settled: false, elapsedMs: Date.now() - started, rest: outcome };
  return { settled: true, elapsedMs: Date.now() - started, ...raced, rest: outcome };
}

/** Poll `predicate` until it is true or `ms` passes; true when it held. For "the stall has been reached". */
export const eventually = (predicate, ms, everyMs = 10) => holdsWithin(predicate, ms, everyMs);

// ── The write bound's test seam ──────────────────────────────────────────────────────────────────────────────

/**
 * Set the write bound for this process: `{ writeTimeoutMs, holdDeadlineMs }`; returns the restore. THROWS when the
 * server has no such seam — with a message that says so, so the caller can report it as the reason it is red.
 */
export async function setWriteBoundForTest(bounds) {
  const mod = await import('../../server/dist/db/write-bound.js').catch(err => ({ __missing: err }));
  if (mod.__missing || typeof mod.setWriteBoundForTest !== 'function') {
    throw new Error('server/dist/db/write-bound.js exports no setWriteBoundForTest — the write bound has no test seam '
      + `(${mod.__missing ? 'the module does not exist' : 'the export is missing'}), so no bound can be set to a value a test can wait out`);
  }
  mod.setWriteBoundForTest(bounds);
  return () => mod.setWriteBoundForTest(null);
}

/** Whether a {@link withWriteBound} is running: the bound it set is put back to the product's own, never to an outer one. */
let boundHeldByACase = false;

/**
 * Run `fn` with the write bound set to `bounds` (`setWriteBoundForTest`), and put the product's own bound back when it ends, whatever
 * happened. THROWS when another `withWriteBound` is running.
 *
 * ## What it prevents
 *
 * A bound set for a whole file is set for every case in it, and only the cases that assert something about the bound need it. The
 * scanners' file set `housekeepingOpMs` to 1000 ms for all of them, so on a loaded shard an ORDINARY read of a healthy space ran past
 * the 1 s bound and stopped a pass whose case planted a failure and nothing else: the case went red with no defect in what it tests.
 * A case that needs the short bound wraps its own body in this; every other case runs at the product's own bound. The restore is the
 * one `finally` here, so a case cannot leave its bound set for the next. It refuses to nest because the restore puts back the product's
 * bound, not the enclosing one: an inner call would end the outer's bound early without a word.
 *
 * @template T
 * @param {{ writeTimeoutMs?: number, holdDeadlineMs?: number, housekeepingOpMs?: number }} bounds
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withWriteBound(bounds, fn) {
  assert.ok(!boundHeldByACase, 'withWriteBound: a bound is already set by an enclosing withWriteBound; the inner restore would put the product\'s own bound back under the outer one');
  // The flag is taken before the first await: two calls started in one tick must not both pass the check above.
  boundHeldByACase = true;
  let restore;
  try {
    restore = await setWriteBoundForTest(bounds);
    return await fn();
  } finally {
    boundHeldByACase = false;
    restore?.();
  }
}

// ── A collection that refuses ────────────────────────────────────────────────────────────────────────────────

/**
 * A validator on `collName` while `fn` runs, removed after it whatever happened. Real store refusals (code 121),
 * so the error shape is the driver's.
 */
export async function withValidator(db, collName, validator, fn) {
  const exists = (await db.listCollections({ name: collName }).toArray()).length > 0;
  if (!exists) await db.createCollection(collName);
  await db.command({ collMod: collName, validator, validationLevel: 'strict', validationAction: 'error' });
  try { return await fn(); } finally {
    await db.command({ collMod: collName, validator: {} });
  }
}

/** The counter collection refuses a seq above `ceiling` for `spaceId` while `fn` runs: every bump past it fails. */
export async function withCounterCeiling(db, spaceId, ceiling, fn) {
  return withValidator(db, 'ythril_counters', { $or: [{ _id: { $ne: spaceId } }, { seq: { $lte: ceiling } }] }, fn);
}

/**
 * `name` is a VIEW on `viewOn` while `fn` runs: every write to it fails at the command level, with no
 * per-document shape, and a read of it reads `viewOn`. Put back as an empty ordinary collection afterwards —
 * with whatever indexes `restore` recreates, since a dropped collection loses its own.
 *
 * `pipeline` is what the view is MADE of (default none: a plain view). Two uses, both measured against this store:
 *
 * - **A view whose READS fail** (P2): `[{ $addFields: { _x: { $toInt: '$field' } } }]` over a source document whose `field`
 *   is a string. The stage sits on the SOURCE and the reader's filter on the view, so the read throws only when a source
 *   document that matches the reader's filter reaches the stage; a filter that excludes the bad document reads clean.
 *   Seed the bad document and make the reader's filter match it, or the fault you armed never fires.
 * - **A view whose reads STALL** is `withStalledReads` (`_stalled-reads.mjs`), not a pipeline written here: only one stage form is interruptible by
 *   `maxTimeMS` and that function holds it, with the guard that says so.
 */
export async function withCollectionAsView(db, name, viewOn, fn, { restore, pipeline = [] } = {}) {
  await db.collection(name).drop().catch(() => {});
  await db.createCollection(name, { viewOn, pipeline });
  try { return await fn(); } finally {
    await db.collection(name).drop();
    await db.createCollection(name);
    if (restore) await restore();
  }
}

// ── A write parked behind a gate ─────────────────────────────────────────────────────────────────────────────

/** The write methods a park wraps: every document-changing one that returns a promise (`_document-mutators.mjs`). */
const WRITE_METHODS = ASYNC_MUTATORS;

/** The seq a write carries — the LOWEST, for a block — or undefined. */
export function seqCarriedBy(method, args) {
  if (method === 'insertOne') return args[0]?.seq;
  if (method === 'replaceOne' || method === 'findOneAndReplace') return args[1]?.seq;
  if (method === 'updateOne' || method === 'findOneAndUpdate') return args[1]?.$set?.seq;
  const seqs = method === 'insertMany' ? (args[0] ?? []).map(d => d?.seq)
    : method === 'bulkWrite' ? (args[0] ?? []).map(op =>
      op.insertOne?.document?.seq ?? op.replaceOne?.replacement?.seq ?? op.updateOne?.update?.$set?.seq)
    : [];
  const numbers = seqs.filter(s => typeof s === 'number');
  return numbers.length > 0 ? Math.min(...numbers) : undefined;
}

/**
 * Park writes on `Collection.prototype` behind gates the test opens. A JavaScript park: the write has not reached
 * the driver, so no driver bound can end it — use `holdDocumentLock` for that question.
 *
 * Installed over whatever is on the prototype now, so a park installed after `openPushDoor` (which patches
 * `updateOne`/`findOneAndUpdate` to observe the counter) must be `restore()`d BEFORE the door closes, or the
 * door's restore puts back the park and this one puts back a stale door.
 */
export function parkWrites(proto) {
  const originals = {};
  let armed = [];
  for (const m of WRITE_METHODS) {
    const orig = proto[m];
    originals[m] = orig;
    proto[m] = async function parked(...args) {
      const a = armed.find(x => x.left > 0 && this.collectionName === x.name && x.when(m, args));
      if (a) {
        a.left -= 1;
        a.reached({ method: m, seq: seqCarriedBy(m, args) });
        await a.gate;
      }
      return orig.apply(this, args);
    };
  }
  return {
    /** Park the next `count` writes to `name` that `when(method, args)` admits; `reached` names the first. */
    arm(name, { count = 1, when = () => true } = {}) {
      let reached, release;
      const reachedP = new Promise(r => { reached = r; });
      const gate = new Promise(r => { release = r; });
      armed.push({ name, left: count, when, reached, gate });
      return { reached: reachedP, release };
    },
    restore() {
      armed = [];
      for (const [m, f] of Object.entries(originals)) proto[m] = f;
    },
  };
}

// ── What the driver raises when a write fails, in each shape it has ──────────────────────────────────────────

/** The server's code for a write concern that cannot be met by the members that exist (`UnsatisfiableWriteConcern`). */
const UNSATISFIABLE_WRITE_CONCERN = 100;

/**
 * Return `err` when it is the driver's unsatisfiable-write-concern error (code 100) in the given shape, else THROW naming
 * the replica-set precondition. `single` is a `MongoWriteConcernError` (`err.code`); `bulk` is a `MongoBulkWriteError`
 * whose code lives on `err.result.getWriteConcernError()` - the wrapper's own `codeName` is empty (probe P5).
 *
 * ## What it prevents
 *
 * **A fixture that hands back a different error than the one it names.** `w: 5` is unsatisfiable (code 100, the write
 * APPLIES and its concern cannot be met) on a replica set. A standalone mongod refuses the command itself instead: code 2,
 * `BadValue`, "cannot use 'w' > 1 when a host is not replicated", nothing applied. Both are errors, so the "did not fail"
 * guard passes both - and every test of "an unsatisfiable write concern answers like THIS" would then be a test of the
 * refusal, passing or failing for the wrong reason on whichever store image the machine happens to run.
 *
 * @param {unknown} err
 * @param {'single' | 'bulk'} shape
 */
export function assertUnsatisfiableWriteConcern(err, shape) {
  const code = shape === 'bulk' ? err?.result?.getWriteConcernError?.()?.code : err?.code;
  if (code !== UNSATISFIABLE_WRITE_CONCERN) {
    throw new Error(`driverWriteFailures: the ${shape} w: 5 write failed with code ${code} (${err?.name ?? typeof err}: ${err?.message ?? err}), `
      + `not ${UNSATISFIABLE_WRITE_CONCERN} (UnsatisfiableWriteConcern). The test store must be a REPLICA SET: a standalone mongod refuses `
      + 'w > 1 outright (code 2, BadValue) and applies nothing, which is not the error this fixture stands for.');
  }
  return err;
}

/**
 * Every shape the installed driver gives a failed write, produced by the DRIVER against the real store — for a
 * classifier, or a door, tested against what it will actually be handed (bundle-30 I14, verify-drive-4 D1).
 *
 * ## Why the driver has to produce them
 *
 * Once a client is connected, the driver wraps a failure during a bulk write — `insertMany` and `bulkWrite` are
 * both bulk writes — as `new MongoBulkWriteError(thrownError, result)` (`bulk/common.js`). The wrapper is a
 * `MongoServerError` by class, with no code, no `cause`, and the thrown error's text; whether it carries labels
 * depends on the error it wrapped. A store paused during a file delete reached the classifier in exactly that
 * shape, was answered `400` with the driver's host and port, and the delete went on without its tombstone. Every
 * error a test had built by hand was the INNER error, which the classifier already knew — so the gates passed.
 *
 * ## How the store goes away
 *
 * Through a TCP relay this function owns: the client connects through it, the healthy shapes are produced, then
 * the relay stops listening and resets every connection. The client's monitor marks the server unknown, and a
 * write then fails selecting a server — the condition the drive saw — with no label on it. Nothing else shares
 * the relay, so no other test's connection is touched.
 *
 * ## The guard a hand-written copy drops
 *
 * **An operation that did not fail.** Each shape is produced by a call expected to throw; one that succeeded (a
 * store that is not a replica set accepts no `w: 5`, a relay that was not torn down lets the write through)
 * would leave `undefined` where an error belongs, and a classifier handed `undefined` answers like it was handed
 * nothing at all. So this THROWS when any expected failure did not happen, naming it. **And an error of the wrong
 * kind** is the same defect: the `w: 5` pair must be code 100 on a replica set, and a store that refuses `w > 1`
 * outright (code 2) throws here naming that precondition (`assertUnsatisfiableWriteConcern`).
 *
 * @param {string} dbName  a database the caller already holds (its harness database); a collection in it is used
 * @returns {Promise<{ address: string, storeGone: { bulk: Error, single: Error }, writeConcern: { bulk: Error,
 *   single: Error }, refused: { duplicateKey: Error }, driverSide: { bulk: Error } }>} `address` is the relay's
 *   `host:port`, which the driver's text names and no answer may
 */
export async function driverWriteFailures(dbName) {
  const { MongoClient } = await import('mongodb');
  const { closeWithinBound, testMongoUri, TEST_MONGO_HOST, TEST_MONGO_PORT } = await import('./_mongo-harness.mjs');
  const relay = await startTcpRelay({ host: TEST_MONGO_HOST, port: TEST_MONGO_PORT });
  const { address } = relay;
  const uri = testMongoUri(dbName).replace(`${TEST_MONGO_HOST}:${TEST_MONGO_PORT}`, address);
  // Short, so a failed selection is reached in under a second; the shapes do not depend on the durations.
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 800, heartbeatFrequencyMS: 500, connectTimeoutMS: 500 });
  const failed = async (what, op) => {
    try { await op(); } catch (err) { return err; }
    throw new Error(`driverWriteFailures: ${what} did not fail, so there is no driver error to hand back`);
  };
  try {
    await client.connect();
    const coll = client.db(dbName).collection('_driver_write_failures');
    await coll.deleteMany({});
    await coll.insertOne({ _id: 'taken' });
    const ended = client.startSession();
    await ended.endSession();
    const healthy = {
      duplicateKey: await failed('a duplicate _id in insertMany', () => coll.insertMany([{ _id: 'taken' }])),
      // More members than a single-node replica set has: the write applies, its concern cannot be met.
      wcBulk: assertUnsatisfiableWriteConcern(
        await failed('insertMany with w: 5', () => coll.insertMany([{ _id: 'wc-bulk' }], { writeConcern: { w: 5, wtimeoutMS: 200 } })), 'bulk'),
      wcSingle: assertUnsatisfiableWriteConcern(
        await failed('insertOne with w: 5', () => coll.insertOne({ _id: 'wc-one' }, { writeConcern: { w: 5, wtimeoutMS: 200 } })), 'single'),
      // A driver-side refusal raised inside the bulk write's operation, so the driver wraps it like a transport one.
      expired: await failed('insertMany on an ended session', () => coll.insertMany([{ _id: 'late' }], { session: ended })),
    };
    await relay.close();
    const unknown = await eventually(() => [...(client.topology?.description.servers.values() ?? [])]
      .every(s => s.type === 'Unknown'), 10_000, 50);
    if (!unknown) throw new Error('driverWriteFailures: the client never noticed the store had gone — no outage to produce errors in');
    const storeGone = {
      bulk: await failed('insertMany with the store gone', () => coll.insertMany([{ _id: 'a' }, { _id: 'b' }])),
      single: await failed('deleteOne with the store gone', () => coll.deleteOne({ _id: 'a' })),
    };
    return {
      address, storeGone,
      writeConcern: { bulk: healthy.wcBulk, single: healthy.wcSingle },
      refused: { duplicateKey: healthy.duplicateKey },
      driverSide: { bulk: healthy.expired },
    };
  } finally {
    await relay.close();
    await closeWithinBound(client).catch(() => {});
  }
}

// ── A write that fails the way the driver fails it ───────────────────────────────────────────────────────────

/**
 * Make chosen collection methods throw a chosen error — one `driverWriteFailures` produced, so the code under test is
 * handed exactly what the driver hands it in an outage — for the next calls on one collection.
 *
 * Three ways an outage reports a write, because they leave three different stores (bundle-30 I14, verify-drive-4 D2):
 * it failed (the default); it LANDED and was reported failed (`land`); it was reported failed and lands once the promise
 * `late` resolves, which is how a paused store applies what it had buffered once it comes back. The test resolves it at the step
 * its case names, never after a time: a write that landed 1.5 s later came before the retry it had to follow, on a loaded machine.
 *
 * ## The guard a hand-written copy drops
 *
 * **A fault on a method that was never wrapped.** Arming `deleteOne` on a patcher that only wrapped `insertMany`
 * fails nothing, and the test of "the delete answers 503" passes having injected no failure at all. `fail` THROWS for
 * a method this patcher did not install, and for an error that is not an `Error`.
 *
 * Installed over whatever is on the prototype now, so — as for `parkWrites` — `restore()` before the door closes.
 *
 * @param {object} proto  `Collection.prototype` (`Object.getPrototypeOf(mongo.col('x'))`)
 * @param {string[]} methods  the methods to wrap
 */
export function failWrites(proto, methods) {
  const originals = {};
  let armed = new Map();
  let firedCounts = new Map();
  for (const m of methods) {
    const orig = proto[m];
    originals[m] = orig;
    proto[m] = async function failing(...args) {
      const key = `${m} ${this.collectionName}`;
      const f = armed.get(key);
      if (!f || f.times <= 0) return orig.apply(this, args);
      f.times -= 1;
      firedCounts.set(key, (firedCounts.get(key) ?? 0) + 1);
      if (f.land) await orig.apply(this, args);
      if (f.late) void f.late.then(() => orig.apply(this, args)).catch(() => {});
      throw f.err;
    };
  }
  return {
    /** The next `times` calls of `method` on `collectionName` throw `err` (`land` / `late`: see above). */
    fail(method, collectionName, err, { times = 1, land = false, late } = {}) {
      assert.ok(methods.includes(method), `failWrites: ${method} is not wrapped (only ${methods.join(', ')}) — the fault would fail nothing`);
      assert.ok(err instanceof Error, `failWrites: the fault for ${method} is not an error: ${err}`);
      armed.set(`${method} ${collectionName}`, { err, times, land, late });
      firedCounts.delete(`${method} ${collectionName}`);
    },
    /**
     * How many times the fault armed for `method` on `collectionName` FIRED since it was armed (0 when it never was).
     *
     * ## What it prevents
     *
     * **A fault that was armed and never reached.** `fail` checks the method is wrapped, not that the code under test ever
     * calls it on that collection: a test of "a failure after the bytes moved leaves nothing half-done" over a fault the move
     * no longer goes through (a different method, another collection) passes having injected nothing. Assert it before `clear()`.
     */
    fired(method, collectionName) { return firedCounts.get(`${method} ${collectionName}`) ?? 0; },
    /** Disarm every fault and forget what fired; the wrappers stay. */
    clear() { armed = new Map(); firedCounts = new Map(); },
    restore() {
      armed = new Map();
      firedCounts = new Map();
      for (const [m, f] of Object.entries(originals)) proto[m] = f;
    },
  };
}

// ── The store gone, for one collection ───────────────────────────────────────────────────────────────────────

/** The write methods a landing page can reach a collection through: what `injectStoreFault` wraps when a test names none. */
export const STORE_WRITE_METHODS = Object.freeze(['bulkWrite', 'replaceOne', 'insertOne', 'insertMany', 'updateOne', 'updateMany', 'findOneAndReplace', 'findOneAndUpdate']);

/**
 * Every call of `methods` on `collectionName` rejects with the driver's own connection error (`MongoNetworkError`) until `restore()`: this
 * instance's store failing for that collection, as a reset connection or a stepping-down primary does, while every other collection works.
 *
 * ## Why here (bundle-39)
 *
 * Two sync tests wrote it by hand (`both-doors-classify-a-members-turn-alike-db`, and the landing fault of `a-pulled-page-lands-by-the-receivers-rules-db`):
 * the question "what does a turn do when this instance's own store fails" is asked by more than one, so it lives once.
 *
 * ## The guard a hand-written copy drops
 *
 * **A fault nothing reached.** `fired()` counts the rejections; a test asserts it before trusting what the code did with them, or a turn that never
 * wrote to the collection passes as one that classified the fault right. And `restore()` puts back exactly what it wrapped.
 *
 * @param {object} proto  `Collection.prototype` (`Object.getPrototypeOf(mongo.col('x'))`)
 * @param {string[]} methods  the methods to fail
 * @param {string} collectionName  the collection whose calls fail
 * @returns {Promise<{ fired: () => number, restore: () => void }>}
 */
export async function injectStoreFault(proto, methods, collectionName) {
  const { MongoNetworkError } = await import('mongodb');
  const originals = Object.fromEntries(methods.map(m => [m, proto[m]]));
  for (const m of methods) assert.equal(typeof originals[m], 'function', `injectStoreFault: ${m} is not a collection method — the fault would fail nothing`);
  let fired = 0;
  for (const m of methods) {
    proto[m] = function faulty(...args) {
      if (this.collectionName === collectionName) { fired++; return Promise.reject(new MongoNetworkError('injected: connection reset')); }
      return originals[m].apply(this, args);
    };
  }
  return { fired: () => fired, restore: () => { Object.assign(proto, originals); } };
}

// ── A commit that lands and whose reply does not ─────────────────────────────────────────────────────────────

/**
 * The next `commitTransaction` COMMITS, and then the caller is told it failed — what `maxCommitTimeMS` firing
 * after the commit applied, or a reply lost on the wire, looks like from the caller's side.
 *
 * The one built error in this module, and why: no store condition produces "committed, and reported as failed"
 * on demand (`failCommand` fail points fail a command BEFORE it runs, and are not enabled on the test store).
 * The commit itself is real; only the reply is replaced, by the shape the driver gives a `MaxTimeMSExpired`
 * (`MongoServerError`, code 50) — which `withTransaction` does not retry, so it reaches the caller.
 *
 * @param opts `when(session)` picks the commit where a door makes several: asked inside each transaction that is about to commit, the first it says yes to
 *   is the one (a read with the session sees what the transaction wrote). `lands: false` is the twin a caller must tell apart: the same error over a
 *   transaction that stored nothing. `meanwhile` runs once the commit has ended and before its error is given: what another writer does in that moment.
 * @returns {{ fired: () => boolean, restore: () => void }}
 */
export async function loseNextCommitReply(mongo, { when = async () => true, lands = true, meanwhile = async () => {} } = {}) {
  const { MongoServerError } = await import('mongodb');
  const session = mongo.getMongo().startSession();
  const proto = Object.getPrototypeOf(session);
  await session.endSession();
  const original = proto.commitTransaction;
  let fired = false;
  proto.commitTransaction = async function lostReply(...args) {
    if (fired || !(await when(this)) || fired) return await original.apply(this, args);
    fired = true;
    await (lands ? original.apply(this, args) : this.abortTransaction());
    await meanwhile();
    throw new MongoServerError({ ok: 0, code: 50, codeName: 'MaxTimeMSExpired', errmsg: 'operation exceeded time limit' });
  };
  return { fired: () => fired, restore: () => { proto.commitTransaction = original; } };
}
