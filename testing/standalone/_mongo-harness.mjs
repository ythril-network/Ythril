/**
 * Database-level test harness — run a standalone test against a REAL MongoDB.
 *
 * ## Why this exists
 *
 * Standalone tests could not reach a database. The test stack published no Mongo port and nothing
 * connected to one, so every query rule in the codebase was only ever checked against hand-built
 * document fixtures and a minimal JS matcher. That checks *the rule as the author imagined it*, not
 * that MongoDB agrees — and those two things genuinely differ. The canonical example, live in this
 * repo: `{ progressAt: null }` matches documents where the field is **missing** in MongoDB, but a JS
 * matcher written the obvious way (`doc.progressAt === null`) does not. A fixture test cannot see
 * that; a database test cannot miss it.
 *
 * It is the same failure shape as the 204-null-body bug — a stand-in that passed while the real path
 * was broken. `_AUDIT-ANGLES.md §10` names it: "a mock that would pass even if the real code is
 * broken".
 *
 * ## What it connects to
 *
 * `ythril-mongo-a` from `testing/docker-compose.test.yml`, published on **127.0.0.1:27117**. Bring it
 * up with `npm run test:up`. CI already has the stack running when it invokes `test:standalone`, so
 * these tests execute there on every run.
 *
 * ## What it does NOT do
 *
 * It does not stub, wrap or re-implement the data layer. `withMongo()` points the server's own
 * `getMongoUri()` at the test database and calls the server's own `connectMongo()`, so the code under
 * test is the real `col()` / `asFilter()` / `asUpdate()` — production's Mongo layer, against
 * production's driver, against a real server. A harness that faked any of that would reintroduce the
 * exact gap it was built to close.
 *
 * Each caller gets its own database (`ythril_harness_<suite>`), dropped on entry and exit, so the
 * harness can never see or corrupt the data the integration/sync suites are using on the same server.
 *
 * ## It never lets the local model download (Q-583)
 *
 * A recall, a write, a merge or a file embed in a database test reaches the local model loader. On a cold cache that
 * starts a download of about 274 MB inside the test's own timeout, which fails a test on a slow link for reasons that
 * have nothing to do with what it tests. So this module, at import and before anything it exports can run, sets the
 * model offline AND points the cache at a path that holds no model and is never created: offline alone, with a warm
 * default cache, would still run real inference. A test that needs ranking uses the stub embedder (`EMBEDDING_URL`).
 * Every database test imports this module, so no test can forget the guard, and
 * `a-database-test-never-downloads-a-model.test.js` forbids a second copy of it.
 *
 * The harness is also imported by `testing/sync/setup.js`, `_shared/reindex-run-seed.mjs` and the bench scripts. They
 * get 'unavailable' from the local model too, which is what they want: a script that measures real inference must
 * not import this module.
 */

import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { absentInputReason } from '../_shared/absent-input.mjs';
import { socketsTo } from '../_shared/process-sockets.mjs';
import { TEST_MONGO_HOST, TEST_MONGO_PORT } from '../_shared/test-mongo-address.mjs';

process.env['YTHRIL_MODELS_OFFLINE'] = '1';
process.env['MODEL_CACHE_DIR'] = path.join(os.tmpdir(), 'ythril-test-no-model-cache');

/** Host/port of the published test Mongo (`_shared/test-mongo-address.mjs`, so a pure test can read it too). */
export { TEST_MONGO_HOST, TEST_MONGO_PORT };

/**
 * `user:password` for the test Mongo. Set `YTHRIL_TEST_MONGO_CREDS=` (empty) to run the DB-backed files against a
 * developer's own mongod that has no users — together with the host/port overrides above. The default is the
 * test stack's, so CI and `npm run test:up` need nothing set.
 */
const CREDS = process.env['YTHRIL_TEST_MONGO_CREDS'] ?? 'ythril:ythril-test-pw';

/**
 * Connection URI for a dedicated harness database. `port` names a relay standing in front of the test Mongo
 * (`_delayed-write-relay.mjs`); the default is the stack's own. `query` is extra URI options, as an operator would put
 * them in `MONGO_URI` (`'&timeoutMS=300'`): the way a test makes a client whose DEFAULTS differ from the harness's.
 */
export function testMongoUri(dbName, { port = TEST_MONGO_PORT, query = '' } = {}) {
  return `mongodb://${CREDS ? `${CREDS}@` : ''}${TEST_MONGO_HOST}:${port}/${dbName}` +
    `?directConnection=true${CREDS ? '&authSource=admin' : ''}${query}`;
}

/**
 * Fast reachability probe. `connectMongo()` waits 10s on server selection, which is a long time to
 * spend discovering that a developer simply has not run `npm run test:up`.
 */
export async function isTestMongoUp(timeoutMs = 1500) {
  return new Promise(resolve => {
    const sock = new net.Socket();
    const done = (ok) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(false));
    sock.once('error', () => done(false));
    sock.connect(TEST_MONGO_PORT, TEST_MONGO_HOST);
  });
}

/**
 * Reason to pass to `describe(..., { skip })`, or `false` when the database is available.
 *
 * **In CI this never skips — it throws.** A database test that silently turns into a no-op on the one
 * machine that gates merges is worse than no test at all: the suite still reports green, and the
 * coverage it claims does not exist. Locally, skipping with an actionable message is the right
 * behaviour; on CI, an unreachable database is a broken harness and must fail loudly.
 */
export async function mongoSkipReason() {
  if (await isTestMongoUp()) return false;
  const where = `${TEST_MONGO_HOST}:${TEST_MONGO_PORT}`;
  return absentInputReason(
    `needs the test MongoDB at ${where} — run \`npm run test:up\``,
    'The test stack must be up for standalone tests in CI. Check that testing/docker-compose.test.yml still '
    + 'publishes the ythril-mongo-a port.',
  );
}

/**
 * Seconds the test Mongo keeps a dropped collection open for snapshot reads (MongoDB's default is 300).
 * See `a-test-mongo-reaps-dropped-collections-promptly-db.test.js` for what the default cost.
 */
export const TEST_SNAPSHOT_HISTORY_SECONDS = 5;

/**
 * Make the test Mongo free dropped collections within seconds. The suites drop thousands of collections inside
 * MongoDB's default five-minute window, and each one holds its storage handles open until the window passes —
 * enough to take mongo-a to its memory cap. A runtime parameter, because the image fixes mongod's command line,
 * so it is lost on restart and set again by every caller. It THROWS rather than warning: a run that silently
 * keeps the default is the out-of-memory failure this exists to prevent, blamed on whichever test was unlucky.
 */
export async function tuneTestMongo() {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(testMongoUri('admin'), { serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    await client.db('admin').command({ setParameter: 1, minSnapshotHistoryWindowInSeconds: TEST_SNAPSHOT_HISTORY_SECONDS });
  } finally {
    await client.close();
  }
}

let _mongo = null;

/**
 * Connect the server's real Mongo layer to a dedicated harness database. Call from `before()`.
 *
 * `MONGO_URI` is set before importing `db/mongo.js` because `getMongoUri()` reads the environment
 * first — that is the documented override for infra-managed deployments, and reusing it here means
 * the harness needs no test-only branch inside production code.
 *
 * @param suite short slug — becomes the database name, so two suites never share state.
 * @param port  connect through a relay on this port instead of the stack's (`_delayed-write-relay.mjs`).
 * @param query extra URI options for the server's own client, `'&timeoutMS=300'` (see `testMongoUri`).
 * @returns the live `db/mongo.js` module namespace (`col`, `asFilter`, `asUpdate`, `getDb`, …).
 */
export async function openTestMongo(suite, { port, query } = {}) {
  process.env['MONGO_URI'] = testMongoUri(`ythril_harness_${suite}`, { port, query });

  const mongo = await import('../../server/dist/db/mongo.js');
  mongo._resetDbName?.();
  await mongo.connectMongo();
  // Held from the moment it is open, so `closeTestMongo` can close it whatever fails next: an open client keeps
  // the test process alive, and node's runner then waits on that file for ever instead of reporting it failed.
  _mongo = mongo;

  // Drop on ENTRY as well as exit: a previous run killed mid-test (Ctrl-C, CI timeout) would
  // otherwise leave documents behind and the next run would inherit them, which is how a
  // database-backed suite starts passing for the wrong reason.
  try {
    await tuneTestMongo();
    await mongo.getDb().dropDatabase();
  } catch (err) {
    await closeTestMongo();
    throw err;
  }
  return mongo;
}

/**
 * A client of the harness's own for a test's FIXTURE steps — seeding, wiping, holding a lock, reading what a case left — that
 * is not the server's client.
 *
 * ## What it prevents
 *
 * A test that makes the server's client carry an option on purpose (`'&timeoutMS=1500'`, an operator's `MONGO_URI`) makes every
 * fixture step that goes through `openTestMongo`'s module carry it too, and the option is the SUBJECT of the test, not of its
 * setup: on a loaded host a seed, a lock or a read died with `Timed out during socket read (1499ms)` and the case reported "a
 * repetition could not run" — about the machine, not the rule. This client has the driver's defaults, goes straight to the stack
 * (not through a relay that holds writes back) and answers to the harness database the server's client uses, so what the
 * server does and what the fixture sees are one database.
 *
 * It has the SURFACE the fixture helpers read (`getDb`, `getMongo`, `col`), so `holdDocumentLock`, `activeOperations` and
 * `snapshotSpaceInOneRead` take it where they take the server's module. The server's own module is still what runs the write
 * under test.
 *
 * @param suite the same slug the server's client was opened with (`openTestMongo`)
 * @returns {Promise<{ getMongo: () => object, getDb: () => object, col: (name: string) => object, close: () => Promise<void> }>}
 */
export async function openFixtureMongo(suite) {
  const { MongoClient } = await import('mongodb');
  const dbName = `ythril_harness_${suite}`;
  const client = new MongoClient(testMongoUri(dbName));
  await client.connect();
  const db = client.db(dbName);
  return { getMongo: () => client, getDb: () => db, col: (name) => db.collection(name), close: () => client.close() };
}

/** The longest a clean-up waits for the store to drop a test database, and then again for the client to close, ms. */
const CLEAN_UP_BOUND_MS = 30_000;

/**
 * Close `client` within `boundMs`, also when its store took a command and never answers.
 *
 * ## What it prevents
 *
 * A close sends the store a last command, for which it may have to log in anew. The driver bounds no login after its first greeting, a pool logs
 * in on two connections at a time and waits for one without a limit, and the argument of `close(true)` has no effect. So a client whose logins
 * lost their bytes, as a store that froze for a moment leaves them, never closed, and the test file ran until the runner's limit for a file.
 *
 * Past the bound the client is ended by hand: closing its topology refuses whoever waits for a connection and opens no new one, and a login under
 * way ends with its socket. The sockets are found by the port they lead to, so another client of this process on that port is cut off as well.
 *
 * @param {import('mongodb').MongoClient} client
 * @param {{ close?: () => Promise<void>, boundMs?: number }} [o]  `close` is what closes it when that is not the client's own `close()`
 */
export async function closeWithinBound(client, { close = () => client.close(), boundMs = CLEAN_UP_BOUND_MS } = {}) {
  const byHand = setTimeout(() => {
    client.topology?.close();
    for (const { port } of client.options.hosts) for (const socket of socketsTo(port)) socket.destroy();
  }, boundMs);
  try { await close(); } finally { clearTimeout(byHand); }
}

/** {@link closeWithinBound} for the client the server's own `db/mongo.js` holds; nothing to do when it holds none. */
export async function closeServerMongo(mongo, { boundMs } = {}) {
  const client = clientOf(mongo);
  if (client) await closeWithinBound(client, { close: () => mongo.closeMongo(), boundMs });
}

/** The client `db/mongo.js` holds, or null once it was closed (its `getMongo` throws then). */
function clientOf(mongo) {
  try { return mongo.getMongo(); } catch { return null; }
}

/**
 * Drop the harness database and disconnect. Call from `after()`.
 *
 * It ends, whatever the store does: the drop within `boundMs`, and the close within as much again, or at once where the drop found no way to the
 * store in all that time. A database it could not drop is named in one line, and the next `openTestMongo` of the same suite drops it on entry.
 *
 * It touches no timer. Until Q-625 it unref'd the timers the server's search-index poll created after a close, because the
 * poll asked the closed client once a second until its 60 s window ran out and held each restore-family file open that long
 * after its tests had passed (Q-623). The poll now ends at its next tick once its client is closed or replaced
 * (`isCurrentClient`, `db/mongo.ts`; pinned by `a-search-index-poll-ends-with-its-client-db`), so a test's timers are its own.
 */
export async function closeTestMongo({ boundMs = CLEAN_UP_BOUND_MS } = {}) {
  if (!_mongo) return;
  const drop = AbortSignal.timeout(boundMs);
  let unreached = false;
  if (clientOf(_mongo)) {
    const db = _mongo.getDb();
    try {
      // As a command, because only that takes a signal, which ends the wait for a connection as well as the wait for the answer.
      await db.command({ dropDatabase: 1 }, { signal: drop });
    } catch (err) {
      console.warn(`closeTestMongo: the test database '${db.databaseName}' was not dropped: ${err.message}`);
      unreached = drop.aborted;
    }
  }
  // Where the drop did not reach the store, the last command of a close would not either.
  await closeServerMongo(_mongo, { boundMs: unreached ? 0 : boundMs });
  _mongo = null;
}
