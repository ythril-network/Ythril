/**
 * The clean-up of a database test ends in its bound, also when the store takes a login and never answers it.
 *
 * ## What it prevents
 *
 * `closeTestMongo` dropped the database and closed the client without a bound. A pool logs in on two connections at a time and the driver waits
 * for a login without a limit, so after a store froze during two logins neither the drop nor the close ever got a connection. The one case of
 * such a file had passed, and the file ran on until the runner ended it a quarter of an hour later.
 *
 * ## How the store is made to do that
 *
 * A relay in front of the test Mongo keeps back the second step of every login. An idle connection is closed after a millisecond
 * (`maxIdleTimeMS`), so each command of the clean-up has to log in anew.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/the-clean-up-of-a-test-database-ends-in-its-bound-db.test.js
 * (requires a prior `npm run build` in server/)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { closeTestMongo, mongoSkipReason, openFixtureMongo, openTestMongo, TEST_MONGO_HOST, TEST_MONGO_PORT } from './_mongo-harness.mjs';
import { startTcpRelay } from './_tcp-relay.mjs';
import { settleWithin } from './_write-faults.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { holdsWithin } from '../_shared/wait-for.mjs';
import { socketsTo } from '../_shared/process-sockets.mjs';

const skip = await mongoSkipReason();

const SUITE = 'cleanupbound';
const DB = `ythril_harness_${SUITE}`;
/** What the clean-up is given for the drop, and again for the close. */
const BOUND_MS = 1_000;
/** Far past both bounds together, so a slow machine is not read as a clean-up that never ends. */
const NEVER_ENDS_MS = 20_000;

/** The lines of `said` that tell of a database that was not dropped. */
const notDropped = (said) => said.filter((line) => line.includes('was not dropped'));

/** Runs `act` and answers what it returned beside the warnings printed meanwhile. */
async function withWarnings(act) {
  const said = [];
  const real = console.warn;
  console.warn = (...parts) => { said.push(parts.join(' ')); };
  try { return { result: await act(), said }; } finally { console.warn = real; }
}

/** The records of the suite's database, as `fixture` reads them. */
const idsReadBy = async (fixture) => (await fixture.col('kept').find({}).toArray()).map((d) => d._id);

/** The records of the suite's database, read past the relay by a client opened for it. */
async function storedIds() {
  const fixture = await openFixtureMongo(SUITE);
  try { return await idsReadBy(fixture); } finally { await fixture.close(); }
}

describe('the clean-up of a test database ends in its bound', { skip }, () => {
  it('a store that takes logins and never answers them: it ends, names the database, and closes every connection to that store and no other', async () => {
    let keepBack = false;
    let keptBack = 0;
    const relay = await startTcpRelay({
      host: TEST_MONGO_HOST,
      port: TEST_MONGO_PORT,
      clientToServer: (forward) => (chunk) => {
        if (keepBack && chunk.includes('saslContinue')) { keptBack += 1; return; }
        forward(chunk);
      },
    });
    // A second client of this process, on the test Mongo's own port and not on the relay's.
    const second = await openFixtureMongo(SUITE);
    let closedOfSecond = 0;
    second.getMongo().on('connectionClosed', () => { closedOfSecond += 1; });
    let cleanUp;
    try {
      const mongo = await openTestMongo(SUITE, { port: relay.port, query: '&maxIdleTimeMS=1' });
      await mongo.col('kept').insertOne({ _id: 'left' });
      assert.deepEqual(await idsReadBy(second), ['left'], 'fixture: the second client reads another database');
      keepBack = true;
      await elapse(20, 'ttl elapses: the connection of the insert has to be idle for longer than maxIdleTimeMS');

      const { result, said } = await withWarnings(() => {
        cleanUp = settleWithin(closeTestMongo({ boundMs: BOUND_MS }), NEVER_ENDS_MS);
        return cleanUp;
      });

      assert.ok(keptBack >= 1, 'fixture: no login was kept back, so the store answered the clean-up');
      assert.ok(result.settled, `the clean-up still ran after ${NEVER_ENDS_MS} ms, given ${BOUND_MS} ms for the drop and as much for the close`);
      assert.equal(result.ok, true, `the clean-up failed: ${result.error?.stack}`);
      assert.equal(notDropped(said).length, 1, `the database it left is not told once: ${JSON.stringify(said)}`);
      assert.ok(notDropped(said)[0].includes(DB), `the line does not name the database: ${notDropped(said)[0]}`);
      await holdsWithin(() => socketsTo(relay.port).length === 0, 5_000, 50, { what: 'every socket to the store to be released' });
      assert.deepEqual(socketsTo(relay.port).map((s) => s.remotePort), [], 'a connection stayed open, so this process would never exit');
      // Read first: the driver notices a lost idle connection when it is taken for the next command.
      assert.deepEqual(await idsReadBy(second), ['left'], 'the second client reads nothing any more, or the database was dropped after all');
      assert.equal(closedOfSecond, 0, 'the forced end closed a connection of the second client');
    } finally {
      await second.close();
      // The relay's end ends the logins it kept back, so a clean-up without a bound ends here and not with the runner's limit.
      await relay.close();
      await (await cleanUp)?.rest;
    }

    await openTestMongo(SUITE);
    try { assert.deepEqual(await storedIds(), [], 'the next opening of the suite kept what the last one left'); } finally { await closeTestMongo(); }
  });

  it('a store that answers: the database is dropped, and nothing is said', async () => {
    const mongo = await openTestMongo(SUITE);
    await mongo.col('kept').insertOne({ _id: 'gone' });
    const { said } = await withWarnings(() => closeTestMongo({ boundMs: BOUND_MS }));
    assert.deepEqual(notDropped(said), []);
    assert.deepEqual(await storedIds(), []);
  });
});
