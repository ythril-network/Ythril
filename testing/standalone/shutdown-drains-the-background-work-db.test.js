/**
 * Shutdown waits, bounded, for the background work the server started, before it closes the database (Q-1096, bundle-446).
 *
 * ## The defect
 *
 * Work the server started and did not wait for (an audit row, a snapshot, a sweep) had no handle, so `runShutdown` could not wait for it:
 * `closeMongo` ran under it, and the write it was making failed against a closed client, or never happened.
 *
 * ## The rules
 *
 * 1. **A job still running is waited for.** `runShutdown` holds the database open while a job started through `util/background-work.ts` runs,
 *    and closes it only once the job has ended.
 * 2. **The wait is bounded.** A job that does not end within the shutdown's background budget (3 s) is named in one warning, kind, key and
 *    age, and left: the database closing ends it, and the shutdown goes on to exit.
 * 3. **In the order of the sequence.** The wait comes after the HTTP drain and the triple index wait, before the final webhook flush; the
 *    sync-cycle wait reads the same module by its kind.
 *
 * ## Seen red
 *
 * Before the module: `server/dist/util/background-work.js` does not exist, so every case fails naming it, and the sequence calls no
 * `backgroundSettledWithin`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/shutdown-drains-the-background-work-db.test.js
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import { settleWithin } from './_write-faults.mjs';
import { logLinesDuring } from './_log-lines.mjs';
import { readShutdownSequence } from './_shutdown-sequence.mjs';

// The sequence's own waits are read when it runs; the readiness grace is not the subject here.
process.env['SHUTDOWN_READY_GRACE_MS'] = '0';

const skip = await mongoSkipReason();
const SPACE = 'b446-down';
/** The shutdown's bound on background work, as the sequence states it. */
const BACKGROUND_WAIT_MS = 3_000;

let mongo, bg, missing, runShutdown, lifecycle;

const need = () => assert.ok(bg?.startInBackground, `server/dist/util/background-work.js cannot be loaded: ${missing?.message ?? 'no module'}`);

/** Is the server's database connection open? (`closeMongo` drops the client.) */
const dbOpen = () => { try { mongo.getMongo(); return true; } catch { return false; } };

/** One shutdown, driven: its promise, and the spy `exit`. The server is a stub with nothing connected. */
function beginTheShutdown() {
  const exits = [];
  const server = { close(cb) { cb?.(); }, closeAllConnections() { /* nothing is connected */ } };
  const down = runShutdown({ signal: 'SIGTERM', server, exit: (code) => { exits.push(code); } });
  return { down, exits };
}

/** A promise the case settles by hand. */
function held() {
  let release;
  const promise = new Promise((resolve) => { release = resolve; });
  return { promise, release };
}

describe('shutdown drains the background work', { skip }, () => {
  before(async () => {
    mongo = await openTestMongo('b446-bgdrain');
    bg = await import('../../server/dist/util/background-work.js').catch((err) => { missing = err; return null; });
    ({ runShutdown } = await import('../../server/dist/shutdown.js'));
    lifecycle = await import('../../server/dist/lifecycle.js');
  });
  afterEach(async () => {
    lifecycle.resetLifecycleForTests();
    if (!dbOpen()) { mongo._resetDbName?.(); await mongo.connectMongo(); }
  });
  after(async () => { await closeTestMongo(); });

  it('1. a job still running holds the database open, and the database closes only after it ended', async () => {
    need();
    const job = held();
    let openAtItsEnd = null;
    bg.startInBackground('audit-row', SPACE, async () => {
      await job.promise;
      openAtItsEnd = dbOpen();
      await mongo.col('probe').insertOne({ _id: 'written-at-the-end' });
    });
    const { down, exits } = beginTheShutdown();
    const early = await settleWithin(down, 1_000);
    assert.equal(early.settled, false, 'the shutdown ended while a background job still ran');
    assert.equal(dbOpen(), true, 'the database closed under a running job');
    assert.deepEqual(exits, []);
    job.release();
    const end = await settleWithin(down, 15_000);
    assert.ok(end.settled, 'the shutdown never ended after the job did');
    assert.equal(openAtItsEnd, true, 'the job ended against a closed database');
    assert.deepEqual(exits, [0]);
    assert.equal(dbOpen(), false, 'the shutdown closes the database after the wait');
    mongo._resetDbName?.();
    await mongo.connectMongo();
    assert.equal(await mongo.col('probe').countDocuments({ _id: 'written-at-the-end' }), 1, 'the job\'s write landed');
  });

  it('2. a job that does not end is named once, with its kind, key and age, and the shutdown goes on after the bound', async () => {
    need();
    const job = held();
    bg.startInBackground('kg-snapshot', SPACE, () => job.promise);
    const started = Date.now();
    const { lines, result } = await logLinesDuring(async () => {
      const { down, exits } = beginTheShutdown();
      const end = await settleWithin(down, BACKGROUND_WAIT_MS + 15_000);
      return { end, exits, ms: Date.now() - started };
    });
    job.release();
    assert.ok(result.end.settled, 'the shutdown waited past its bound for a job that never ends');
    assert.deepEqual(result.exits, [0]);
    assert.ok(result.ms >= BACKGROUND_WAIT_MS - 50, `the shutdown gave up after ${result.ms}ms, before its ${BACKGROUND_WAIT_MS}ms bound`);
    const named = lines.filter(l => /background job\(s\) still running/.test(l));
    assert.equal(named.length, 1, `one line names what was left: ${JSON.stringify(lines.filter(l => /Shutdown/.test(l)))}`);
    assert.match(named[0], new RegExp(`Shutdown: 1 background job\\(s\\) still running after ${BACKGROUND_WAIT_MS}ms: kg-snapshot of '${SPACE}' \\(\\d+ ?ms\\)`));
    assert.match(named[0], /ended by the database closing/);
  });

  it('3. the wait sits after the HTTP drain and the triple index wait, before the final webhook flush; sync cycles are read by their kind', () => {
    const { src, body } = readShutdownSequence('.');
    const at = (text, from = 0) => { const i = body.indexOf(text, from); assert.ok(i > -1, `the shutdown sequence has no \`${text}\``); return i; };
    const drained = at('server.close(');
    const rebuilds = at('awaitTripleIndexRebuilds(');
    const background = at('backgroundSettledWithin({}');
    const finalFlush = body.lastIndexOf('drainFirstDeliveries(');
    const closed = at('await closeMongo()');
    assert.ok(drained < background && rebuilds < background, 'the background wait comes after the HTTP drain and the triple index wait');
    assert.ok(background < finalFlush && background < closed, 'and before the final webhook flush and the close');
    assert.match(src, /backgroundSettledWithin\(\{ kind: 'sync-cycle' \}/, 'the sync-cycle wait reads the module by its kind');
  });
});
