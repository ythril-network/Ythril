/**
 * The index barrier never passes a row it cannot tie to a write it knows, and a query's answer holds every acknowledged write and sees a
 * write whole or not at all (Q-961, fix round of S13h1 and S13h2; findings 1 to 5 of the review; design s13h sections 1, 2 and 7;
 * `server/src/rdf/triple-index/follow.ts`, `read.ts`, `quad-source.ts`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer. A write committed and not yet acknowledged may be missing from an index answer, and is seen
 * whole or not at all.
 *
 * ## The cases (one per finding)
 *
 * 1. **An apply that never ended.** An apply commits part of a held write, then fails after its commit (its answer is lost), so the ledger
 *    never hears that it ended. The next apply marks the same positions again and is held at its commit. A query then sees none or all of
 *    the write, never the part the first apply committed.
 * 2. **A row of another process inside a block this process holds.** The row is acknowledged and nothing applied it; its position falls
 *    in the block of a write of this process held in flight. The answer holds it.
 * 3. **A build another process swapped in.** This process applied a write above `appliedPos` at a counter at most W; another process then
 *    swapped in a build whose fill missed it. The answer holds the acknowledged write.
 * 4. **One query's deadline is not another's failure.** Two verdicts share one barrier command whose rows do not pass; the first asker's
 *    deadline ends the lag count it starts. The second verdict is answered.
 * 5. **No torn read on the fallback.** A write held in flight with the star path off: the existing engine reads pattern by pattern, and
 *    the write's follower applies it between two of its finds. The answer holds both statements of the write or neither.
 *
 * Finding 6 (a joiner's own deadline) and finding 7 (the share spec's two surviving mutations) are cases of
 * `a-star-queries-share-one-barrier-read-per-space-db.test.js`.
 *
 * ## The second fix round (findings 1 to 4 of the second review; finding 5 is a case of the share spec)
 *
 * 1b. **An apply that never ended stays unknown.** One apply covers the whole write, commits and loses its answer; the write's own apply is
 *    held. The verdict reads the records: no later apply may take the place of the one that never ended (fails when `lost` is removed).
 * 6. **A row that moved between the barrier command and the naming of its rows.** X is acknowledged and unapplied at p1; the barrier command
 *    reads p1; X is updated (its row moves to p2) before the rows at p1 are named. The answer holds X.
 * 7. **A plain index verdict.** Nothing stands above `appliedPos` at the barrier; a write lands and its follower applies it between two
 *    finds of the existing engine. The answer holds both statements of the write or neither.
 * 8. **A position another record took.** X applied at p at counter c1; the follower then applies Y at p at c2; a barrier reads W with
 *    c1 <= W < c2. The row of Y does not pass.
 * 9. **A row of another process that states the version of a held write.** Its position and version equal the held write's, its record
 *    id does not. The row does not pass; a row of the held write's own record does.
 *
 * 10. **An unrelated apply during a plain index read** (S13h fix 3, finding 1). The follower applies a write that states nothing the query
 *    asks for, between two finds. The answer is the index's, read again over the index; no space of the query is read from its records.
 * 11. **Two parts, one position** (S13h fix 3, suspicion 1). A held write's row in one part passes; a foreign acknowledged row of another
 *    part stands at the same position and moves before the rows are named. The answer holds it.
 * 12. **A swap between the two stamp checks** (S13h fix 4, fourth review finding 1). A write is applied between two finds of a plain index
 *    read (the write counter moves, the build stays); a rebuild's swap commits after the read's first look at the index state and before
 *    its second. The answer is not the first run's, which holds one of the write's two statements.
 * 13. **A foreign tombstone at a position this process applied the record at** (finding 2). X applied here at p; another process deletes
 *    X and its tombstone takes p from its own clock. The tombstone's row, whose `_id` is X's, does not pass; X's own record row does.
 * 14. **A rerun reads a verdict of its own** (finding 4). A star query falls back with a verdict handed to the engine, read at the counter
 *    W1 (its barrier command is held); a write is applied before the command answers, so the first run pins W1 and the index is at W2: the
 *    rerun reads the index at W2, so the query runs twice over the index, no third time (fails when the rerun is handed the first run's
 *    verdict: its pin is stale, every rerun finds the counter moved, and the query ends in the records).
 * 15. **A change with no part** (S13h fix 5, fifth review finding 2). An apply is handed a change that names no part (a caller the types
 *    refuse, from JavaScript): it is applied at a position the barrier cannot name, so it was dropped from the ledger and the write it
 *    belonged to passed as "none of it in the index". The ledger marks everything stamped so far unknown instead, and the row does not pass.
 * 16. **Liveness after a restart** (S13h fix 10). This process's ledger has heard of no apply since it started. A space nobody writes to is
 *    answered from the index at once, and so is a write of this process in flight above `appliedPos` at the counter a quiet read stated;
 *    a counter above the last one the ledger knows is still read from the records.
 * 7 also reads which predicate each of the first two finds of the quad rows serves (S13h fix 3, suspicion 2): the write lands before the
 * second find only tears the read when the second find is the label branch.
 *
 * ## Seen red
 *
 * On a6c4d899b (the head after S13h3): see the fix round's return; each case's first failing line is kept there.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-index-answer-holds-every-acknowledged-write-and-a-write-whole-or-not-at-all-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { raceDeadline } from '../_shared/sleep.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { rdfMeta } from './_sparql-doors.mjs';
import { entityDoc, edgeDoc, followUntilReady } from './_triple-index-read.mjs';
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent, answered, rowsOf, pauseFollower, landHeld, holdBarrier, termKeys, metricsText, sampleOf, rawCollection } from './_star-path.mjs';
import { inOwnRequest } from './_own-request.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s13h-fix';
/** A query's time: each catch-up wait is a quarter of what is left, so about a second. */
const TIMEOUT_MS = 4_000;
let sp;

/** A star query as the reader: what the waits send, so a path that loads on demand starts its load. */
const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "nobody at all" }`);
const current = () => untilSnapshotCurrent(sp.d, S, ask);

/** `n` new entities of case `tag`, each stating `textual1 = tag`, as `[collection, doc]`. */
const tagged = (tag, n) => Array.from({ length: n }, (_, i) => ['entities', entityDoc(S, `s13hfix-${tag}-${i}`, `S13hfix ${tag} ${i}`, 'product',
  { productPropertyTextual1: tag })]);
/** The query that answers the subjects of case `tag`. */
const byTag = (tag) => `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "${tag}" }`;
/** The record ids an answer of {@link byTag} names, sorted. */
const idsOf = (r) => rowsOf(r).map(([s]) => s.slice(s.lastIndexOf('/') + 1)).sort();

/** A promise and its resolver: a gate a held write waits on. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

/**
 * Script the next commits of the follower's transactions, in order: `'lose-answer'` commits and then fails as a commit does whose answer
 * was lost on the wire, `'hold'` waits at the commit until `open()`. `reached` resolves when a held commit is waiting. The patch is
 * process-wide (the doors run in this process): always `stop()` in a `finally`.
 */
async function scriptCommits(...plan) {
  const { ClientSession } = await import('mongodb');
  const original = ClientSession.prototype.commitTransaction;
  const steps = [...plan];
  const held = gate();
  const waiting = gate();
  ClientSession.prototype.commitTransaction = async function commitTransaction(...args) {
    const step = steps.shift();
    if (step === undefined) return original.apply(this, args);
    if (step === 'lose-answer') {
      await original.apply(this, args);
      throw new Error('the commit landed and its answer was lost (spec)');
    }
    waiting.open();
    await held.shut;
    return original.apply(this, args);
  };
  return { reached: waiting.shut, open: () => held.open(), stop: () => { ClientSession.prototype.commitTransaction = original; held.open(); } };
}

describe('the index barrier holds every acknowledged write in its answer and sees a write whole or not at all', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s13hfix', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await current(); });

  // Restated for the change-stream follower (S15). It guarded: an apply that committed part of a held write and lost its answer left the next apply's rows passing
  // as the rest of the write. A write is now whole through the store's own transaction: a transaction of N records shows none of itself while it is open and
  // all of it once committed, to the follower (one commit time) and to every answer, also while an apply of another record commits and loses its answer and the
  // next apply is held at its commit. The case fails when the follower applies the records of a transaction in separate commits, or an answer shows part of one.
  it('(1) a transaction of N records, with an apply of another record while it is open and the follower held after its commit: the answer holds none or all of the write', async () => {
    const N = 4;
    const docs = tagged('one', N);
    const entities = rawCollection(sp.d, sp.d.spaceCollection(S, 'entities'));
    const client = sp.d.door.mongo.getMongo();
    const session = client.startSession();
    // An apply of another record runs while the transaction is open, and the follower is held at the commit of the apply that follows the transaction.
    const paused = await pauseFollower(S);
    try {
      session.startTransaction();
      await entities.insertMany(docs.map(([, doc]) => ({ ...doc, pos: 1, posAtSeq: 1 })).slice(0, N / 2), { session });
      await landHeld(sp.d, S, tagged('one-other', 1));
      const open = idsOf(await answered(sp.d, sp.readKey, S, byTag('one')));
      assert.deepEqual(open, [], 'nothing of the open transaction is answered');
      await entities.insertMany(docs.map(([, doc]) => ({ ...doc, pos: 1, posAtSeq: 1 })).slice(N / 2), { session });
      await session.commitTransaction();
      const r = await answered(sp.d, sp.readKey, S, byTag('one'));
      const ids = idsOf(r);
      assert.ok(ids.length === 0 || ids.length === N, `the answer holds none or all ${N} records of the write, not ${ids.length}: ${ids.join(', ')} (${r.headers['server-timing']})`);
    } finally {
      paused.open();
      await session.endSession();
    }
    await followUntilReady(sp.d, S);
    assert.equal(idsOf(await answered(sp.d, sp.readKey, S, byTag('one'))).length, N, 'once applied, every record of the write is answered');
  });

  // Restated for the change-stream follower (S15). It guarded: an apply that committed and lost its answer left the ledger not knowing which positions the index
  // held, so the verdict read the records while the write's own apply was held. The index's applied time is stored in the apply's own transaction, so a lost
  // answer loses nothing: the next verdict reads what the store says. The case fails when the verdict or the answer after a lost commit answer takes the apply for
  // not made (the index then lacks the write the verdict passed) or for made when it was not (the answer lacks the acknowledged write).
  it('(1b) an apply that committed and lost its answer: the next verdict reads the applied time the apply stored, and the answer holds every record of the write', async () => {
    const N = 4;
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
    const docs = tagged('onebee', N);
    const commits = await scriptCommits('lose-answer');
    try {
      await landHeld(sp.d, S, docs);
      // The first apply of the write (the stream's wake or this one) commits and loses its answer; the run that follows finds the stored applied time.
      await followTripleIndexNow(S).catch(() => undefined);
      await followUntilReady(sp.d, S);
      // The meta the server forms the index under (`formMetaOf`, as the follower asks it), not the plain fixture meta.
      const { formMetaOf } = await import('../../server/dist/rdf/triple-index/follow.js');
      const verdict = await indexVerdict(S, formMetaOf(S), Date.now() + TIMEOUT_MS);
      assert.equal(verdict.read, 'index', `the apply that lost its answer stored its applied time, so the verdict reads the index: ${JSON.stringify(verdict)}`);
      const r = await answered(sp.d, sp.readKey, S, byTag('onebee'));
      assert.equal(idsOf(r).length, N, `the answer holds every record of the write: ${idsOf(r).join(', ')} (${r.headers['server-timing']})`);
    } finally { commits.stop(); }
  });

  it('(6) a row that moved between the barrier command and the naming of its rows: X acknowledged and unapplied at p1, updated to p2 meanwhile, the answer holds X', async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const entities = sp.d.col(sp.d.spaceCollection(S, 'entities'));
    const failing = await pauseFollower(S, { fail: true });
    const barrier = await holdBarrier(S);
    let query;
    try {
      // X is acknowledged (its follower failed): its row stands above appliedPos and nothing applied it.
      await landHeld(sp.d, S, tagged('six', 1));
      query = answered(sp.d, sp.readKey, S, byTag('six'));
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the query starts a barrier command', () => assert.fail('no barrier command started'));
      // The command has read p1. X is updated now: a new position and version, the same statements. Its row at p1 is gone.
      const was = await entities.findOne({ _id: 's13hfix-six-0' });
      await inOwnRequest(() => stream.withLandingStamp(S, [stream.localRow(was.seq + 1)], ([patch]) => entities.updateOne({ _id: 's13hfix-six-0' }, { $set: { ...patch } }), 'q961.s13h.fix'));
      barrier.release();
      const r = await query;
      assert.deepEqual(idsOf(r), ['s13hfix-six-0'], `the answer holds the acknowledged X (${r.headers['server-timing']})`);
    } finally {
      barrier.stop();
      failing.open();
      await query?.catch(() => undefined);
    }
  });

  it('(7) a plain index verdict: a write lands and its follower applies it between two finds of the existing engine, the answer holds both statements of it or neither', async () => {
    const { Collection } = await import('mongodb');
    setStarPath(sp.d, 'off');
    const [[, shown]] = tagged('seven', 1);
    await landHeld(sp.d, S, [['entities', { ...shown, _id: 's13hfix-seven-shown' }]]);
    await followUntilReady(sp.d, S);
    const quads = `${S}_rdf_quads`;
    const base = Collection.prototype.find;
    let quadFinds = 0;
    /** The filter of each find of the index's quad rows, in the order they ran (third review: which pattern each one serves is read, not assumed). */
    const quadFilters = [];
    let write;
    try {
      // Nothing stands above appliedPos when the query starts. Before the second find of the index's quad rows, a write lands and its
      // follower applies it: the first find read the index without the write, the next reads it with the write.
      Collection.prototype.find = function find(filter, ...rest) {
        const cursor = base.call(this, filter, ...rest);
        if (this.collectionName === quads) quadFilters.push(JSON.stringify(filter));
        if (this.collectionName !== quads || ++quadFinds !== 2) return cursor;
        const next = cursor.next.bind(cursor);
        const toArray = cursor.toArray.bind(cursor);
        const afterWrite = async () => { write ??= landHeld(sp.d, S, tagged('seven', 1)); await write; };
        cursor.next = async () => { await afterWrite(); return next(); };
        cursor.toArray = async () => { await afterWrite(); return toArray(); };
        return cursor;
      };
      const text = `SELECT ?s ?b WHERE { { ?s <${sp.iri.textual1}> "seven" BIND("textual" AS ?b) } UNION { ?s <${RDFS_LABEL}> "S13hfix seven 0" BIND("label" AS ?b) } }`;
      const r = await answered(sp.d, sp.readKey, S, text);
      const mine = rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-seven-0'));
      assert.equal(rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-seven-shown')).length, 2, 'the record that was there states both values');
      assert.ok(quadFinds >= 2, `the query read the index's quad rows twice (${quadFinds}), so the write landed between two finds`);
      // Third review, suspicion 2: the write lands before the SECOND find, so the mutation this case guards (the write counter no longer
      // asked again) is only caught when the first find serves one branch of the UNION and the second the other. Which predicate each
      // of the first two finds asked for is read from its filter, so a plan that runs them differently fails here, not silently.
      const { keyOf } = await termKeys(sp.d, S);
      const idsOf = (iri) => [...keyOf].filter(([, key]) => String(key).includes(iri)).map(([id]) => id);
      const predicateOf = (filter) => { const id = /"p":(\d+)/.exec(filter ?? '')?.[1]; return id === undefined ? undefined : Number(id); };
      const [first, second] = [predicateOf(quadFilters[0]), predicateOf(quadFilters[1])];
      const serves = (id, iri) => id !== undefined && idsOf(iri).includes(id);
      assert.ok((serves(first, sp.iri.textual1) && serves(second, RDFS_LABEL)) || (serves(first, RDFS_LABEL) && serves(second, sp.iri.textual1)),
        `the first two finds of the quad rows serve the two branches of the UNION, one each, so the write that lands before the second tears the read: finds ${quadFilters.join(' | ')}; textual1 ids ${idsOf(sp.iri.textual1)}, label ids ${idsOf(RDFS_LABEL)}`);
      assert.ok(mine.length === 0 || mine.length === 2, `the answer holds both statements of the write or neither, not ${mine.length}: ${JSON.stringify(rowsOf(r))} (${r.headers['server-timing']})`);
    } finally {
      Collection.prototype.find = base;
      await write;
      setStarPath(sp.d, 'on');
    }
  });

  it('(10) a plain index answer during which the follower applies a write to an unrelated record is answered from the index again, never from the records (third review, finding 1)', async () => {
    const { Collection } = await import('mongodb');
    setStarPath(sp.d, 'off');
    const [[, shown]] = tagged('ten', 1);
    await landHeld(sp.d, S, [['entities', { ...shown, _id: 's13hfix-ten-shown' }]]);
    await followUntilReady(sp.d, S);
    const quads = `${S}_rdf_quads`;
    const base = Collection.prototype.find;
    /** The spaces a query read from the records, by the series every query counts them in. */
    const readsFrom = async (source) => sampleOf(await metricsText(), 'ythril_rdf_index_reads_total', { source }) ?? 0;
    let quadFinds = 0;
    let write;
    // The write and the follower run in this test's context, not the query's: the hook below runs inside the SPARQL POST's write request (the REST
    // middleware's), and a write made there joins that request, whose open marker holds the follower below it until the query has answered (S15 fix r3).
    // A writer is another request; bound here, the write is one.
    const { AsyncResource } = await import('node:async_hooks');
    const writeOutsideTheQuery = AsyncResource.bind(async () => {
      await landHeld(sp.d, S, [['entities', entityDoc(S, 's13hfix-ten-unrelated', 'S13hfix ten unrelated', 'product', { productPropertyTextual1: 'unrelated' })]]);
      // The write's acknowledgement does not wait for its follower (S15): the apply happens here, during the read, as under steady writes.
      await followUntilReady(sp.d, S);
    });
    try {
      // The record that lands states nothing the query asks for: the first run's rows are the answer's rows, whatever the follower does.
      Collection.prototype.find = function find(filter, ...rest) {
        const cursor = base.call(this, filter, ...rest);
        if (this.collectionName !== quads || ++quadFinds !== 2) return cursor;
        const next = cursor.next.bind(cursor);
        const toArray = cursor.toArray.bind(cursor);
        const afterWrite = async () => {
          write ??= writeOutsideTheQuery();
          await write;
        };
        cursor.next = async () => { await afterWrite(); return next(); };
        cursor.toArray = async () => { await afterWrite(); return toArray(); };
        return cursor;
      };
      const text = `SELECT ?s ?b WHERE { { ?s <${sp.iri.textual1}> "ten" BIND("textual" AS ?b) } UNION { ?s <${RDFS_LABEL}> "S13hfix ten 0" BIND("label" AS ?b) } }`;
      const fromRecords = await readsFrom('records');
      const fromIndex = await readsFrom('index');
      const r = await answered(sp.d, sp.readKey, S, text);
      assert.ok(quadFinds >= 2, `the query read the index's quad rows twice (${quadFinds}), so the write was applied during the read`);
      assert.equal(rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-ten-shown')).length, 2, 'the record that was there states both values');
      assert.equal(rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-ten-unrelated')).length, 0, 'the unrelated record is no part of the answer');
      assert.equal(await readsFrom('records') - fromRecords, 0,
        `an apply of an unrelated record during an index read sends the query to the records (${await readsFrom('records') - fromRecords} read of them): under steady writes every plain index query reads twice (${r.headers['server-timing']})`);
      assert.ok(await readsFrom('index') - fromIndex >= 2, 'the query ran again over the index, whose write counter it pinned again');
    } finally {
      Collection.prototype.find = base;
      await write;
      setStarPath(sp.d, 'on');
    }
  });

  it('(11) a record row and a row of another part at one position, the record row moved before the rows were named: the verdict does not pass (third review, suspicion 1)', async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const entities = sp.d.col(sp.d.spaceCollection(S, 'entities'));
    const paused = await pauseFollower(S);
    const barrier = await holdBarrier(S);
    let write;
    let update;
    let query;
    try {
      // W, a write of this process held in flight, is one edge at position p. Its row passes: the index holds none of it.
      write = landHeld(sp.d, S, [['edges', edgeDoc(S, 's13hfix-eleven-e', 's13hfix-eleven-a', 's13hfix-eleven-b', 'related')]]);
      await paused.reached;
      const edge = await sp.d.col(sp.d.spaceCollection(S, 'edges')).findOne({ _id: 's13hfix-eleven-e' });
      // X, a row of another process (acknowledged, nothing applied it), stands in another part at the same position.
      const [[, x]] = tagged('eleven', 1);
      await entities.insertOne({ ...x, _id: 's13hfix-eleven-x', pos: edge.pos, posAtSeq: edge.posAtSeq + 1000 });
      query = answered(sp.d, sp.readKey, S, byTag('eleven'));
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the query starts a barrier command', () => assert.fail('no barrier command started'));
      // The command has read both rows at p. X is updated: its row moves to another position before the rows at p are named.
      // The update answers only after its follower ran, and the follower waits for W: its row is moved, its answer is not awaited here.
      const moved = gate();
      update = inOwnRequest(() => stream.withLandingStamp(S, [stream.localRow(2)], async ([patch]) => {
        await entities.updateOne({ _id: 's13hfix-eleven-x' }, { $set: { ...patch } });
        moved.open();
      }, 'q961.s13h.fix3'));
      await raceDeadline(moved.shut, 30_000, 'race timeout: the row of X moves', () => assert.fail('the row of X never moved'));
      barrier.release();
      const r = await query;
      assert.deepEqual(idsOf(r), ['s13hfix-eleven-x'], `the answer holds the acknowledged X, whose row at p nobody judged: W's edge row named at p is not X's (${r.headers['server-timing']})`);
    } finally {
      barrier.stop();
      paused.open();
      await write;
      await update;
      await query?.catch(() => undefined);
    }
  });

  it('(12) a write applied during a plain index read and a rebuild swap committing between the read\'s two stamp checks: the answer is not the first run\'s (fourth review, finding 1)', async () => {
    const { Collection } = await import('mongodb');
    const { rebuildTripleIndex } = await import('../../server/dist/rdf/triple-index/rebuild.js');
    setStarPath(sp.d, 'off');
    const [[, shown]] = tagged('twelve', 1);
    await landHeld(sp.d, S, [['entities', { ...shown, _id: 's13hfix-twelve-shown' }]]);
    await followUntilReady(sp.d, S);
    const quads = `${S}_rdf_quads`;
    const state = `${S}_rdf_state`;
    const buildBefore = (await sp.d.col(state).findOne({ _id: 'state' })).buildId;
    const find = Collection.prototype.find;
    const findOne = Collection.prototype.findOne;
    let quadFinds = 0;
    let armed = false;
    let swapped = false;
    let rebuilt;
    let who;
    let write;
    try {
      // The write is armed only once its request ended and the follower ran after it: the end of a write request's marker wakes the follower, which looks at the
      // index state itself, and the swap must come at the reader's own look at it, not at that one.
      // Before the second find of the index's quad rows a write lands and its follower applies it (the counter moves, the build stays): the
      // first find read the index without the write, the second reads it with the write, so the first run's answer holds one of its two
      // statements. Then the first look at the index state after the read (the swap check, in the old code) answers what it holds, and a
      // rebuild swaps in a new build before the next look (the write check): no look can see both the moved counter and the new build.
      Collection.prototype.find = function patchedFind(filter, ...rest) {
        const cursor = find.call(this, filter, ...rest);
        if (this.collectionName !== quads || ++quadFinds !== 2) return cursor;
        const next = cursor.next.bind(cursor);
        const toArray = cursor.toArray.bind(cursor);
        const afterWrite = async () => { write ??= landHeld(sp.d, S, tagged('twelve', 1)).then(() => followUntilReady(sp.d, S)).then(() => { armed = true; }); await write; };
        cursor.next = async () => { await afterWrite(); return next(); };
        cursor.toArray = async () => { await afterWrite(); return toArray(); };
        return cursor;
      };
      Collection.prototype.findOne = async function patchedFindOne(filter, ...rest) {
        const found = await findOne.call(this, filter, ...rest);
        if (armed && this.collectionName === state && filter?._id === 'state') {
          // The reader's own look (its stamp checks), not a follower run's: the end of the write's request wakes the follower, and its look at the state comes first.
          const look = (new Error().stack ?? '').split('\n').slice(2, 7).join(' | ');
          if (look.includes('/rdf/triple-index/follow.js')) return found;
          armed = false;
          swapped = true;
          who = look;
          rebuilt = await rebuildTripleIndex(S).catch((err) => ({ threw: String(err?.stack ?? err).slice(0, 600) }));
        }
        return found;
      };
      const text = `SELECT ?s ?b WHERE { { ?s <${sp.iri.textual1}> "twelve" BIND("textual" AS ?b) } UNION { ?s <${RDFS_LABEL}> "S13hfix twelve 0" BIND("label" AS ?b) } }`;
      const r = await answered(sp.d, sp.readKey, S, text);
      const mine = rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-twelve-0'));
      assert.ok(quadFinds >= 2 && swapped, `the write landed between two finds (${quadFinds}) and the swap committed after the first state look`);
      assert.notEqual((await sp.d.col(state).findOne({ _id: 'state' })).buildId, buildBefore, `a rebuild swapped in another build (the rebuild's outcome: ${JSON.stringify(rebuilt)}; the look at the state row that started it: ${who})`);
      assert.equal(rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-twelve-shown')).length, 2, 'the record that was there states both values');
      assert.ok(mine.length === 0 || mine.length === 2, `the answer holds both statements of the write or neither, not ${mine.length}: the first run's answer was returned though a swap and a write moved the index under it (${r.headers['server-timing']})`);
    } finally {
      Collection.prototype.find = find;
      Collection.prototype.findOne = findOne;
      await write;
      setStarPath(sp.d, 'on');
    }
  });

  it('(14) a star query that falls back with a verdict handed to the engine reads the index again with a verdict of its own after a write moved it (fourth review, finding 4)', async () => {
    const { tripleIndexReplaced } = await import('../../server/dist/rdf/triple-index/index-replaced.js');
    const [[, shown]] = tagged('fourteen', 1);
    await landHeld(sp.d, S, [['entities', { ...shown, _id: 's13hfix-fourteen-shown' }]]);
    await followUntilReady(sp.d, S);
    const readsFrom = async (source) => sampleOf(await metricsText(), 'ythril_rdf_index_reads_total', { source }) ?? 0;
    /** The fallbacks the star door counted, by reason, now: every reason but `refused` (no verdict read) hands its verdict to the engine. */
    const REASONS = ['none', 'behind', 'ahead', 'older', 'index:lagging', 'index:journal', 'index:catching-up', 'index:stale', 'index:other-form', 'index:absent', 'index:unbuilt'];
    const fellBack = async () => {
      const text = await metricsText();
      return Object.fromEntries(REASONS.map(reason => [reason, sampleOf(text, 'ythril_sparql_star_fallbacks_total', { reason }) ?? 0]));
    };
    const barrier = await holdBarrier(S);
    let query;
    try {
      // The snapshot is dropped, so the star door finds none: it falls back with the verdict it read (an index verdict at the counter W1).
      tripleIndexReplaced(S);
      const index = await readsFrom('index');
      const records = await readsFrom('records');
      const was = await fellBack();
      // A star: one subject, two patterns (the star door plans it; a UNION is refused before any verdict is read).
      const text = `SELECT ?s ?l WHERE { ?s <${sp.iri.textual1}> "fourteen" . ?s <${RDFS_LABEL}> ?l }`;
      query = answered(sp.d, sp.readKey, S, text);
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the query starts a barrier command', () => assert.fail('no barrier command started'));
      // The command has read W1. A write that states nothing the query asks for is applied now (the counter is W2) and the command answers:
      // the verdict the star door hands the engine is the stale one, so the engine's first run pins W1 and its end check finds W2.
      await landHeld(sp.d, S, [['entities', entityDoc(S, 's13hfix-fourteen-unrelated', 'S13hfix fourteen unrelated', 'product', { productPropertyTextual1: 'unrelated' })]]);
      // Applied now, while the command is held (the acknowledgement does not wait for the follower, S15): the counter is W2.
      await followUntilReady(sp.d, S);
      barrier.release();
      const r = await query;
      assert.equal(answeredByStar(r), false, 'the existing engine answers');
      const now = await fellBack();
      const counted = REASONS.filter(reason => now[reason] > was[reason]);
      assert.equal(counted.length, 1, `the star door fell back once, with a verdict it read and handed to the engine: counted ${JSON.stringify(counted)} (${r.headers['server-timing']})`);
      assert.equal(await readsFrom('records') - records, 0, 'no space was read from its records');
      // S15: the verdict the command read stands at the applied time W1; the write was applied meanwhile, so the feed no longer vouches for that state and the
      // verdict is judged again (the catch-up's second look) at the state now: one run over the index at W2. Before S15 the engine ran at W1, found W2 and ran again (2).
      // The case fails when the query reads the records, runs a third time (a rerun handed a stale verdict), or answers from the stale state.
      const indexRuns = await readsFrom('index') - index;
      assert.ok(indexRuns >= 1 && indexRuns <= 2, `the query ran over the index once or twice, never a third time: ${indexRuns} (${r.headers['server-timing']})`);
    } finally {
      barrier.stop();
      await query?.catch(() => undefined);
    }
  });

  it('(2) a row of another process whose position falls in a block this process holds is not taken for that write: the answer holds it', async () => {
    const paused = await pauseFollower(S);
    let write;
    try {
      write = landHeld(sp.d, S, tagged('two', 2));
      await paused.reached;
      const entities = sp.d.col(sp.d.spaceCollection(S, 'entities'));
      const own = await entities.find({ _id: /^s13hfix-two-/ }).sort({ pos: 1 }).toArray();
      assert.equal(own.length, 2, 'the held write landed its two rows');
      // Another process's acknowledged write: one position of the held block, a version of its own.
      const foreign = entityDoc(S, 's13hfix-two-foreign', 'S13hfix two foreign', 'product', { productPropertyTextual1: 'two' });
      await entities.insertOne({ ...foreign, pos: own[1].pos, posAtSeq: own[1].posAtSeq + 1000 });
      const r = await answered(sp.d, sp.readKey, S, byTag('two'));
      assert.ok(idsOf(r).includes('s13hfix-two-foreign'), `the answer holds the acknowledged row of the other process: ${idsOf(r).join(', ')} (${r.headers['server-timing']})`);
    } finally { paused.open(); }
    await write;
  });

  it('(3) a build another process swapped in that missed a write this process applied: the answer holds the acknowledged write', async () => {
    try {
      // The time the other process's build started at: before B (S15: a swap writes the time its fill started at, `rebuild.ts` `swapTripleIndexBuild`).
      const { clusterTimeNow } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
      const { timestampOf } = await import('../../server/dist/rdf/triple-index/cluster-time.js');
      const buildStart = await clusterTimeNow();
      // B is acknowledged and applied by this process's follower. A write held open in a request would cut the follower back below B, so the state of a build
      // whose fill ended below B is the swap's own: it names `appliedPos` below B, as a fill that read the space before B does.
      await landHeld(sp.d, S, tagged('three-b', 1));
      await followUntilReady(sp.d, S);
      const b = await sp.d.col(sp.d.spaceCollection(S, 'entities')).findOne({ _id: 's13hfix-three-b-0' });
      // Another process swaps in a build whose fill missed B: its statements are gone from the index, the build is another, the counter rose.
      const record = await sp.d.col(`${S}_rdf_records`).findOne({ _id: 'entity:s13hfix-three-b-0' });
      assert.ok(record, 'this process applied B');
      const ids = [];
      const buf = Buffer.from(record.q.buffer);
      for (let at = 0; at + 12 <= buf.length; at += 12) ids.push(buf.subarray(at, at + 12));
      const { Binary } = await import('mongodb');
      await sp.d.col(`${S}_rdf_quads`).deleteMany({ _id: { $in: ids.map(i => new Binary(i)) } });
      await sp.d.col(`${S}_rdf_records`).deleteOne({ _id: 'entity:s13hfix-three-b-0' });
      await sp.d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $set: { buildId: 'another-process-build', appliedTs: timestampOf(buildStart), appliedPos: b.pos - 1, status: 'catching-up' }, $inc: { writes: 1 } });
      const r = await answered(sp.d, sp.readKey, S, byTag('three-b'));
      assert.deepEqual(idsOf(r), ['s13hfix-three-b-0'], `the answer holds the acknowledged write (${r.headers['server-timing']})`);
    } finally {
      const { rebuildTripleIndex } = await import('../../server/dist/rdf/triple-index/rebuild.js');
      await rebuildTripleIndex(S);
    }
  });

  it('(4) two verdicts share a barrier command whose rows do not pass: the first one\'s short deadline ends its lag count, the second is answered', async () => {
    const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
    const { Collection } = await import('mongodb');
    const SHORT_MS = 800;
    // The store ends a count whose limit is under a second, as one that takes longer does: the first query's count, not the second's.
    const original = Collection.prototype.countDocuments;
    Collection.prototype.countDocuments = function countDocuments(filter, options, ...rest) {
      if (this.collectionName.startsWith(`${S}_`) && filter?.pos?.$gt !== undefined && (options?.maxTimeMS ?? Infinity) < 1_000) {
        return Promise.reject(Object.assign(new Error('operation exceeded time limit (spec)'), { code: 50 }));
      }
      return original.call(this, filter, options, ...rest);
    };
    const failing = await pauseFollower(S, { fail: true });
    const barrier = await holdBarrier(S);
    try {
      // The write answered and its follower failed: its row is above appliedPos and nothing applied it.
      await landHeld(sp.d, S, tagged('four', 1));
      const running = indexVerdict(S, rdfMeta(S), Date.now() + 60_000);
      await raceDeadline(barrier.reached, 30_000, 'race timeout: the first verdict starts a barrier command', () => assert.fail('no barrier command started'));
      // Both arrive while command 1 runs, so both take command 2; the first of them has the short deadline and counts the lag.
      const short = indexVerdict(S, rdfMeta(S), Date.now() + SHORT_MS).then((verdict) => ({ verdict }), (error) => ({ error }));
      const other = indexVerdict(S, rdfMeta(S), Date.now() + 60_000).then((verdict) => ({ verdict }), (error) => ({ error }));
      barrier.release();
      await running;
      const [first, second] = await Promise.all([short, other]);
      assert.ok(first.verdict !== undefined || first.error !== undefined, 'the first query is answered or fails with its own deadline');
      assert.equal(second.verdict?.read, 'records', `the second query is answered, not failed with the first one's deadline: ${second.error}`);
    } finally {
      barrier.stop();
      failing.open();
      Collection.prototype.countDocuments = original;
    }
  });

  it('(5) with the star path off, a write held in flight is read whole or not at all by the existing engine, though its follower applies it between two finds', async () => {
    const { Collection } = await import('mongodb');
    setStarPath(sp.d, 'off');
    // The index's dictionary holds the two values before the held write: another record of the space states them, so the engine reads the
    // quad rows of both patterns (a value the dictionary lacks is no read at all).
    const [[, shown]] = tagged('five', 1);
    await landHeld(sp.d, S, [['entities', { ...shown, _id: 's13hfix-five-shown' }]]);
    const paused = await pauseFollower(S);
    const quads = `${S}_rdf_quads`;
    const base = Collection.prototype.find;
    let quadFinds = 0;
    let write;
    try {
      write = landHeld(sp.d, S, tagged('five', 1));
      await paused.reached;
      // Before the second find of the index's quad rows, the follower is let go and the write answers: the first find read the index
      // without the write, the next reads it with the write.
      Collection.prototype.find = function find(filter, ...rest) {
        const cursor = base.call(this, filter, ...rest);
        if (this.collectionName !== quads || ++quadFinds !== 2) return cursor;
        // The second find's first read waits for the write to answer: its follower applies the write, then the find reads.
        const next = cursor.next.bind(cursor);
        const toArray = cursor.toArray.bind(cursor);
        let letGo = false;
        const afterWrite = async () => { if (!letGo) { letGo = true; paused.open(); await write; } };
        cursor.next = async () => { await afterWrite(); return next(); };
        cursor.toArray = async () => { await afterWrite(); return toArray(); };
        return cursor;
      };
      const text = `SELECT ?s ?b WHERE { { ?s <${sp.iri.textual1}> "five" BIND("textual" AS ?b) } UNION { ?s <${RDFS_LABEL}> "S13hfix five 0" BIND("label" AS ?b) } }`;
      const r = await answered(sp.d, sp.readKey, S, text);
      const mine = rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-five-0'));
      assert.equal(rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-five-shown')).length, 2, 'the record that was there states both values');
      assert.ok(mine.length === 0 || mine.length === 2, `the answer holds both statements of the write or neither, not ${mine.length}: ${JSON.stringify(rowsOf(r))} (${r.headers['server-timing']})`);
    } finally {
      Collection.prototype.find = base;
      paused.open();
      await write;
      setStarPath(sp.d, 'on');
    }
  });
});
