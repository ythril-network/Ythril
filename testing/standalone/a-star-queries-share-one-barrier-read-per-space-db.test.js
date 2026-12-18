/**
 * Queries of one space share their barrier reads: at most one barrier command per space is in flight, and a query joins only a command that
 * started after it did (Q-961, slice S13h2; design s13h section 1, option C; `server/src/rdf/triple-index/read.ts`).
 *
 * ## The rules
 *
 * 1. **N concurrent verdicts make at most two barrier commands.** While one command is slow, the queries that arrive wait for the next one
 *    and share it: the first query's command, and one more for all the others. (S13g, 16 readers at 5 writes a second: every reader sent
 *    its own command, 40 822 `sparql_busy` refusals.) Each verdict is at the counter that holds the write acknowledged before the queries
 *    started. The readers ask `indexVerdict`, as every query does: the door runs two queries at once (`util/slots.ts`), too few to show it.
 * 2. **A query never joins a command that started before it.** A command A starts and has read the store; a write is acknowledged after A
 *    started; query Q starts after that write. Q does not take A's answer, which does not hold the write: it takes the command that starts
 *    after A, and the star path answers Q at that command's counter, with the write in the answer. (A query that took A's answer would
 *    answer without a write acknowledged before it started.)
 *
 * The barrier commands are counted, and held, by `holdBarrier` (`_star-path.mjs`): the aggregate over the state row that reads the
 * barrier. A command held has read the store and returns after the hold, so the answer it carries is the store as it was when it started.
 * The queries are given a short window to arrive at the door while a command is held (`ARRIVES_MS`); a window too short could only make a
 * wrong join pass, never fail a right one.
 *
 * ## Seen red
 *
 * On 3289dee0c (S13h1: each query sends its own command): case 1 counts one command per query. Case 2 passes there (no query joins any
 * command); it fails on a barrier that lets a query join the command that is running.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-star-queries-share-one-barrier-read-per-space-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { elapse, raceDeadline } from '../_shared/sleep.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { followUntilReady, entityDoc } from './_triple-index-read.mjs';
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent, answered, rowsOf, holdBarrier, landHeld, writesOf, pauseFollower } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s13h2-share';
/** The queries sent at once in case 1. */
const READERS = 8;
/** How long a held command is held while the queries reach the door: far more than the requests take on one machine. */
const ARRIVES_MS = 600;
let sp;
/**
 * The meta the server forms the index under: the door (`rdf-members.ts`) and the follower (`follow.ts` `formMetaOf`) both ask
 * `rdfSpaceState`, which since bundle-277 adds the RDF fixed definitions to the space's settings. The plain fixture meta forms another key,
 * so a verdict asked with it reads `other-form`.
 */
let formMetaOf;
const serverMeta = () => formMetaOf(S);

/** A star query as the reader: what the waits send, so a path that loads on demand starts its load. */
const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
const current = () => untilSnapshotCurrent(sp.d, S, ask);

/** One new entity of case `tag`, stating `textual1 = tag`, as `[collection, doc]`. */
const tagged = (tag) => [['entities', entityDoc(S, `s13h2-${tag}`, `S13h2 ${tag}`, 'product', { productPropertyTextual1: tag })]];
/** The star query that answers the subject of case `tag`. */
const byTag = (tag) => `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "${tag}" }`;
/** The record ids an answer names, sorted. */
const idsOf = (r) => rowsOf(r).map(([s]) => s.slice(s.lastIndexOf('/') + 1)).sort();
/** The window a held command stays held while the other queries reach the door: the held command simulates a store that took long. */
const arrive = () => elapse(ARRIVES_MS, 'simulated latency: a barrier command is held while the other queries reach the door');

/**
 * Count the counts of the rows above a position in `collection` (`lagOf` counts `{ pos: { $gt } }` once per part): how many times the lag
 * behind the index was computed. `stop()` restores the driver (always call it in a `finally`; the patch is process-wide).
 */
async function countLagReads(collection) {
  const { Collection } = await import('mongodb');
  const original = Collection.prototype.countDocuments;
  let reads = 0;
  Collection.prototype.countDocuments = function countDocuments(filter, ...rest) {
    if (this.collectionName === collection && filter?.pos?.$gt !== undefined) reads++;
    return original.call(this, filter, ...rest);
  };
  return { reads: () => reads, stop: () => { Collection.prototype.countDocuments = original; } };
}

describe('queries of one space share their barrier reads', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s13h2', S);
    sp.otherKey = (await sp.d.mint('q961-s13h2-other', { [S]: sp.d.row({ knowledge: 'read' }) })).key;
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: 20_000 });
    ({ formMetaOf } = await import('../../server/dist/rdf/triple-index/follow.js'));
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await current(); });

  it(`(1) ${READERS} concurrent verdicts of one space make at most two barrier commands, each at the counter after the write acknowledged before them`, async () => {
    const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
    // The door lets two queries run at once (`util/slots.ts`), so the readers ask the verdict as every query does, `indexVerdict`.
    await landHeld(sp.d, S, tagged('share'));
    const counter = await writesOf(sp.d, S);
    const barrier = await holdBarrier(S);
    try {
      const verdicts = Array.from({ length: READERS }, () => indexVerdict(S, serverMeta(), Date.now() + 60_000));
      await arrive();
      barrier.release();
      for (const v of await Promise.all(verdicts)) {
        assert.equal(v.read, 'index', `the verdict reads the index: ${JSON.stringify(v)}`);
        assert.equal(v.writes, counter, 'at the counter that holds the acknowledged write');
      }
      assert.ok(barrier.commands() <= 2, `${READERS} concurrent verdicts sent ${barrier.commands()} barrier commands`);
    } finally { barrier.stop(); }
  });

  it(`(1b) the lag behind a barrier command is counted once for the ${READERS} verdicts that share it, not once per verdict`, async () => {
    const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
    // The write answered and its follower failed: its row stands above appliedPos and nothing applied it, so the rows do not pass the
    // barrier and each verdict needs the lag.
    const failing = await pauseFollower(S, { fail: true });
    const counted = await countLagReads(`${S}_entities`);
    const barrier = await holdBarrier(S);
    try {
      await landHeld(sp.d, S, tagged('share-lag'));
      const first = indexVerdict(S, serverMeta(), Date.now() + 60_000);
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the first verdict starts a barrier command', () => assert.fail('no barrier command started'));
      const verdicts = Array.from({ length: READERS - 1 }, () => indexVerdict(S, serverMeta(), Date.now() + 60_000));
      await arrive();
      barrier.release();
      for (const v of await Promise.all([first, ...verdicts])) assert.equal(v.read, 'records', `the rows are not passed, so the verdict reads the records: ${JSON.stringify(v)}`);
      assert.ok(barrier.commands() <= 2, `${READERS} verdicts sent ${barrier.commands()} barrier commands`);
      assert.ok(counted.reads() <= barrier.commands(), `${READERS} verdicts of ${barrier.commands()} barrier commands counted the lag ${counted.reads()} times: once per command at most`);
    } finally { barrier.stop(); counted.stop(); failing.open(); }
  });

  it('(1c) a shared command that fails fails its starter only: the queries that waited for it ask again and are answered', async () => {
    const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
    const barrier = await holdBarrier(S, { failAt: [2] });
    try {
      // Command 1 is held; the next three verdicts arrive while it runs and share command 2, which the store fails.
      const running = indexVerdict(S, serverMeta(), Date.now() + 60_000);
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the first verdict starts a barrier command', () => assert.fail('no barrier command started'));
      const sharing = Array.from({ length: 3 }, () => indexVerdict(S, serverMeta(), Date.now() + 60_000).then((verdict) => ({ verdict }), (error) => ({ error })));
      barrier.release();
      assert.equal((await running).read, 'index', 'the verdict of the held command is answered');
      const [starter, ...joiners] = await Promise.all(sharing);
      assert.ok(starter.error !== undefined, 'the query that started the failed command has its failure');
      for (const j of joiners) assert.equal(j.verdict?.read, 'index', `a query that waited for the failed command asks again and is answered, not failed with it: ${j.error}`);
    } finally { barrier.stop(); }
  });

  it('(2) a query that starts after a write acknowledged during a running command does not take that command\'s answer', async () => {
    await landHeld(sp.d, S, tagged('join-before'));
    const barrier = await holdBarrier(S);
    try {
      // Q1 starts command A, which reads the store and is held: its answer is the store before the next write.
      const first = answered(sp.d, sp.readKey, S, byTag('join-before'));
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the first query starts a barrier command', () => assert.fail('no barrier command started'));
      await landHeld(sp.d, S, tagged('join-after'));
      // Q2 (another caller: the door runs one query per caller) starts after the write answered, while A is still held.
      const second = answered(sp.d, sp.otherKey, S, byTag('join-after'));
      await arrive();
      barrier.release();
      const r = await second;
      assert.ok(answeredByStar(r), `the star path answers the second query at the counter of a command that started after the write: ${r.headers['server-timing']}`);
      assert.deepEqual(idsOf(r), ['s13h2-join-after'], 'its answer holds the write acknowledged before it started');
      assert.deepEqual(idsOf(await first), ['s13h2-join-before'], 'the first query answers');
      assert.equal(barrier.commands(), 2, 'the second query took the command after the running one');
    } finally { barrier.stop(); }
  });

  it('(3) a query with an earlier deadline than the command it waits for answers or fails within its own deadline, not behind a slow command', async () => {
    const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
    const SHORT_MS = 800;
    const barrier = await holdBarrier(S);
    try {
      // Command 1 is held (a store that takes long). The next verdict starts the command after it, with a long deadline; the verdict
      // that follows joins that command and has a deadline of 800 ms.
      const running = indexVerdict(S, serverMeta(), Date.now() + 60_000);
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the first verdict starts a barrier command', () => assert.fail('no barrier command started'));
      const long = indexVerdict(S, serverMeta(), Date.now() + 60_000);
      const short = indexVerdict(S, serverMeta(), Date.now() + SHORT_MS).then((verdict) => ({ verdict }), (error) => ({ error }));
      const settled = await raceDeadline(short, SHORT_MS + 2_200, 'race timeout: the verdict with a short deadline is still waiting behind the held command',
        () => assert.fail(`a verdict with a deadline in ${SHORT_MS} ms was still waiting ${SHORT_MS + 2_200} ms after its start, behind a command held for the long query`));
      assert.ok(settled.verdict !== undefined || settled.error?.code === 50, `it answered, or failed with the time limit of its own: ${settled.error}`);
      barrier.release();
      await Promise.all([running, long]);
    } finally { barrier.stop(); }
  });

  it('(3b) a query that joins another query\'s lag count answers or fails within its own deadline, not behind a count that takes long', async () => {
    const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
    const { Collection } = await import('mongodb');
    const SHORT_MS = 800;
    const SLOW_COUNT_MS = 6_000;
    // The write answered and its follower failed: its row stands above appliedPos and nothing applied it, so the rows do not pass and each
    // verdict needs the lag. The lag counts of the entities (the part the row stands in) take long, as a store under load does.
    const failing = await pauseFollower(S, { fail: true });
    const original = Collection.prototype.countDocuments;
    let slowed = 0;
    Collection.prototype.countDocuments = async function countDocuments(filter, ...rest) {
      if (this.collectionName === `${S}_entities` && filter?.pos?.$gt !== undefined) {
        slowed++;
        await elapse(SLOW_COUNT_MS, 'simulated latency: a lag count of the entities takes long');
      }
      return original.call(this, filter, ...rest);
    };
    const barrier = await holdBarrier(S);
    try {
      await landHeld(sp.d, S, tagged('share-join'));
      // Command 1 is held. The long query and then the short one arrive while it runs and share command 2: the long one counts the lag
      // (and its count is slow), the short one joins that count.
      const running = indexVerdict(S, serverMeta(), Date.now() + 60_000);
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the first verdict starts a barrier command', () => assert.fail('no barrier command started'));
      const long = indexVerdict(S, serverMeta(), Date.now() + 60_000);
      const short = indexVerdict(S, serverMeta(), Date.now() + SHORT_MS).then((verdict) => ({ verdict }), (error) => ({ error }));
      barrier.release();
      const settled = await raceDeadline(short, SHORT_MS + 2_200, 'race timeout: the verdict with a short deadline is still waiting for the lag count of the long one',
        () => assert.fail(`a verdict with a deadline in ${SHORT_MS} ms was still waiting ${SHORT_MS + 2_200} ms after its start, behind the lag count another query started`));
      assert.ok(slowed >= 1, 'a lag count was started, and the short query joined it or counted its own');
      assert.ok(settled.verdict !== undefined || settled.error?.code === 50, `it answered, or failed with the time limit of its own: ${settled.error}`);
      await Promise.all([running, long]);
    } finally { barrier.stop(); Collection.prototype.countDocuments = original; failing.open(); }
  });
});
