/**
 * The index barrier never passes a row it cannot tie to a write it knows, and a query's answer holds every acknowledged write and sees a
 * write whole or not at all (Q-961, fix round of S13h1 and S13h2; findings 1 to 5 of the review; design s13h sections 1, 2 and 7;
 * `server/src/rdf/triple-index/in-flight.ts`, `read.ts`, `quad-source.ts`).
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
import { setStarPath, setSparql, answeredByStar, untilSnapshotCurrent, answered, rowsOf, pauseFollower, landHeld, holdBarrier, termKeys, metricsText, sampleOf } from './_star-path.mjs';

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

  it('(1) an apply that committed part of a held write and never ended: the next apply\'s rows do not pass, the answer holds none or all of the write', async () => {
    const N = 4;
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const docs = tagged('one', N);
    const entities = sp.d.col(sp.d.spaceCollection(S, 'entities'));
    // The first apply (inside the write, half the rows in) commits and loses its answer; the second (the write's own follower) is held at its commit.
    const commits = await scriptCommits('lose-answer', 'hold');
    let write;
    try {
      write = stream.withLandingStamp(S, docs.map(([, doc]) => stream.localRow(1, doc._id, null)), async (patches) => {
        const rows = docs.map(([, doc], i) => ({ ...doc, ...patches[i] }));
        await entities.insertMany(rows.slice(0, N / 2));
        await followTripleIndexNow(S).then(() => assert.fail('the first apply lost its commit answer'), () => undefined);
        await entities.insertMany(rows.slice(N / 2));
      }, 'q961.s13h.fix');
      await raceDeadline(commits.reached, 30_000, 'race timeout: the second apply reaches its commit', () => assert.fail('the second apply never reached its commit'));
      const r = await answered(sp.d, sp.readKey, S, byTag('one'));
      const ids = idsOf(r);
      assert.ok(ids.length === 0 || ids.length === N, `the answer holds none or all ${N} records of the write, not ${ids.length}: ${ids.join(', ')} (${r.headers['server-timing']})`);
    } finally {
      commits.open();
      await write;
      commits.stop();
    }
  });

  it('(1b) an apply that covered the whole write, committed and never ended keeps its positions unknown: the verdict reads the records while the write\'s own apply is held', async () => {
    const N = 4;
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    const { indexVerdict } = await import('../../server/dist/rdf/triple-index/read.js');
    const docs = tagged('onebee', N);
    const entities = sp.d.col(sp.d.spaceCollection(S, 'entities'));
    const commits = await scriptCommits('lose-answer', 'hold');
    let write;
    try {
      write = stream.withLandingStamp(S, docs.map(([, doc]) => stream.localRow(1, doc._id, null)), async (patches) => {
        await entities.insertMany(docs.map(([, doc], i) => ({ ...doc, ...patches[i] })));
        await followTripleIndexNow(S).then(() => assert.fail('the first apply lost its commit answer'), () => undefined);
      }, 'q961.s13h.fix');
      await raceDeadline(commits.reached, 30_000, 'race timeout: the second apply reaches its commit', () => assert.fail('the second apply never reached its commit'));
      const verdict = await indexVerdict(S, rdfMeta(S), Date.now() + TIMEOUT_MS);
      assert.equal(verdict.read, 'records', `the positions of an apply that never ended are unknown, so the verdict reads the records: ${JSON.stringify(verdict)}`);
    } finally {
      commits.open();
      await write;
      commits.stop();
    }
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
      await stream.withLandingStamp(S, [stream.localRow(was.seq + 1, was._id)], ([patch]) => entities.updateOne({ _id: 's13hfix-six-0' }, { $set: { ...patch } }), 'q961.s13h.fix');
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
    try {
      // The record that lands states nothing the query asks for: the first run's rows are the answer's rows, whatever the follower does.
      Collection.prototype.find = function find(filter, ...rest) {
        const cursor = base.call(this, filter, ...rest);
        if (this.collectionName !== quads || ++quadFinds !== 2) return cursor;
        const next = cursor.next.bind(cursor);
        const toArray = cursor.toArray.bind(cursor);
        const afterWrite = async () => {
          write ??= landHeld(sp.d, S, [['entities', entityDoc(S, 's13hfix-ten-unrelated', 'S13hfix ten unrelated', 'product', { productPropertyTextual1: 'unrelated' })]]);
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
      update = stream.withLandingStamp(S, [stream.localRow(2, 's13hfix-eleven-x')], async ([patch]) => {
        await entities.updateOne({ _id: 's13hfix-eleven-x' }, { $set: { ...patch } });
        moved.open();
      }, 'q961.s13h.fix3');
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
    let write;
    try {
      // Before the second find of the index's quad rows a write lands and its follower applies it (the counter moves, the build stays): the
      // first find read the index without the write, the second reads it with the write, so the first run's answer holds one of its two
      // statements. Then the first look at the index state after the read (the swap check, in the old code) answers what it holds, and a
      // rebuild swaps in a new build before the next look (the write check): no look can see both the moved counter and the new build.
      Collection.prototype.find = function patchedFind(filter, ...rest) {
        const cursor = find.call(this, filter, ...rest);
        if (this.collectionName !== quads || ++quadFinds !== 2) return cursor;
        const next = cursor.next.bind(cursor);
        const toArray = cursor.toArray.bind(cursor);
        const afterWrite = async () => { write ??= landHeld(sp.d, S, tagged('twelve', 1)).then(() => { armed = true; }); await write; };
        cursor.next = async () => { await afterWrite(); return next(); };
        cursor.toArray = async () => { await afterWrite(); return toArray(); };
        return cursor;
      };
      Collection.prototype.findOne = async function patchedFindOne(filter, ...rest) {
        const found = await findOne.call(this, filter, ...rest);
        if (armed && this.collectionName === state && filter?._id === 'state') {
          armed = false;
          swapped = true;
          await rebuildTripleIndex(S);
        }
        return found;
      };
      const text = `SELECT ?s ?b WHERE { { ?s <${sp.iri.textual1}> "twelve" BIND("textual" AS ?b) } UNION { ?s <${RDFS_LABEL}> "S13hfix twelve 0" BIND("label" AS ?b) } }`;
      const r = await answered(sp.d, sp.readKey, S, text);
      const mine = rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-twelve-0'));
      assert.ok(quadFinds >= 2 && swapped, `the write landed between two finds (${quadFinds}) and the swap committed after the first state look`);
      assert.notEqual((await sp.d.col(state).findOne({ _id: 'state' })).buildId, buildBefore, 'a rebuild swapped in another build');
      assert.equal(rowsOf(r).filter(([s]) => s.endsWith('/s13hfix-twelve-shown')).length, 2, 'the record that was there states both values');
      assert.ok(mine.length === 0 || mine.length === 2, `the answer holds both statements of the write or neither, not ${mine.length}: the first run's answer was returned though a swap and a write moved the index under it (${r.headers['server-timing']})`);
    } finally {
      Collection.prototype.find = find;
      Collection.prototype.findOne = findOne;
      await write;
      setStarPath(sp.d, 'on');
    }
  });

  it('(13) a tombstone of another process at the position this process applied the same record at does not pass (fourth review, finding 2)', async () => {
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    ledger.followInFlightWrites();
    const L = 'q961-s13h-fix-ledger-13';
    const P = 1_000;
    // The index was read quiet at counter 4 (a ledger's counters start at such a read: `in-flight.ts` `noteQuiet`).
    await ledger.judgedAbove(L, async () => ({ appliedPos: 0, writes: 4, buildId: 'b', by: 'process-before', positions: [], rows: [] }), r => r);
    // X is applied here at P, counter 5. Another process then deletes X: its tombstone has X's _id and takes P from that process's own clock.
    ledger.applyingPositions(L, [{ pos: P, id: 'X', part: 'entities' }]).ended({ counter: 5, buildId: 'b' }, 0);
    const read = (part) => async () => ({ appliedPos: 0, writes: 5, buildId: 'b', by: ledger.INDEX_WRITER, positions: [{ part, pos: P }], rows: [{ part, pos: P, id: 'X', at: null }] });
    const tomb = await ledger.judgedAbove(L, read('tombstones'), r => r);
    assert.equal(tomb.passed, false, 'the tombstone of X is no record row of X: nothing applied it, so the index at 5 still holds X and the answer would hold a deleted record');
    const own = await ledger.judgedAbove(L, read('entities'), r => r);
    assert.equal(own.passed, true, 'the record row of X at P is the one this process applied at counter 5, at most W: it passes');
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
      barrier.release();
      const r = await query;
      assert.equal(answeredByStar(r), false, 'the existing engine answers');
      const now = await fellBack();
      const counted = REASONS.filter(reason => now[reason] > was[reason]);
      assert.equal(counted.length, 1, `the star door fell back once, with a verdict it read and handed to the engine: counted ${JSON.stringify(counted)} (${r.headers['server-timing']})`);
      assert.equal(await readsFrom('records') - records, 0, 'no space was read from its records');
      assert.equal(await readsFrom('index') - index, 2, `the query ran twice over the index: the first run with the handed verdict, the rerun with a verdict read after the write (a rerun handed the first verdict pins a stale counter and runs a third time): ${r.headers['server-timing']}`);
    } finally {
      barrier.stop();
      await query?.catch(() => undefined);
    }
  });

  it('(8) a position another record took: the row of Y at the position X was applied at, applied at a later counter than W, does not pass', async () => {
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    ledger.followInFlightWrites();
    const L = 'q961-s13h-fix-ledger-8';
    const P = 1_000;
    await ledger.judgedAbove(L, async () => ({ appliedPos: 0, writes: 4, buildId: 'b', by: 'process-before', positions: [], rows: [] }), r => r);
    // X is applied at position P at counter 5; Y (another process's row) is then applied at P at counter 6: the index holds Y from 6 on.
    ledger.applyingPositions(L, [{ pos: P, id: 'X', part: 'entities' }]).ended({ counter: 5, buildId: 'b' }, 0);
    ledger.applyingPositions(L, [{ pos: P, id: 'Y', part: 'entities' }]).ended({ counter: 6, buildId: 'b' }, 0);
    // The barrier read W = 5 and the row of Y above appliedPos: the index at 5 does not hold Y.
    const { passed } = await ledger.judgedAbove(L, async () => ({ appliedPos: 0, writes: 5, buildId: 'b', by: ledger.INDEX_WRITER, positions: [{ part: 'entities', pos: P }], rows: [{ part: 'entities', pos: P, id: 'Y', at: null }] }), r => r);
    assert.equal(passed, false, 'the row of Y is not in the index at counter 5 (X was applied there at 5, Y at 6), so it does not pass');
  });

  it('(9) a row of another process that states the version of a held write is not part of it, a row of the write\'s own record is', async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    ledger.followInFlightWrites();
    const VERSION = 7_777;
    // The earlier cases of this file left writes, and a block (a write dropped before its follower applied it), in this space's ledger: this case reads from its own.
    ledger.forgetInFlightLedger(S);
    // A read of a state another process wrote, with the follower above everything stamped so far, then an apply of this process: a verdict passes only for
    // a state this process's applies account for (`in-flight.ts` `ownApplyAccountsFor`), and a write stamped below where the follower is not known to stand is blocked.
    await ledger.judgedAbove(S, async () => ({ appliedPos: Number.MAX_SAFE_INTEGER, writes: 0, buildId: 'b', by: 'process-before', positions: [], rows: [] }), r => r);
    await stream.withLandingStamp(S, [stream.localRow(VERSION, 'ours', null)], async ([patch]) => {
      ledger.applyingPositions(S, [{ pos: 1, id: 'filler', part: 'entities' }]).ended({ counter: 1, buildId: 'b' }, 0);
      const read = (id) => ({ appliedPos: 0, writes: 1, buildId: 'b', by: ledger.INDEX_WRITER, positions: [{ part: 'entities', pos: patch.pos }], rows: [{ part: 'entities', pos: patch.pos, id, at: VERSION }] });
      const own = await ledger.judgedAbove(S, async () => read('ours'), r => r);
      assert.equal(own.passed, true, 'the row of the held write\'s own record passes: it is in the index or not at all');
      const foreign = await ledger.judgedAbove(S, async () => read('theirs'), r => r);
      assert.equal(foreign.passed, false, 'a row of another record at the same position and version is no part of the held write: nothing applied it, so it does not pass');
    }, 'q961.s13h.fix');
  });

  it('(15) an apply of a record at a position, with a change that names no part, is no apply the ledger can tie: the write\'s row does not pass (fifth review, finding 2)', async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    ledger.followInFlightWrites();
    const VERSION = 5_151;
    // The index was read at counter 4 with the follower above everything stamped (so the refusal below is the missing part's, not an unknown state); the write's record is applied at its position at counter 5, by a caller that says no part (a caller the types refuse, from JavaScript).
    await ledger.judgedAbove(S, async () => ({ appliedPos: Number.MAX_SAFE_INTEGER, writes: 4, buildId: 'b', by: 'process-before', positions: [], rows: [] }), r => r);
    await stream.withLandingStamp(S, [stream.localRow(VERSION, 'ours-15', null)], async ([patch]) => {
      ledger.applyingPositions(S, [{ pos: patch.pos, id: 'ours-15' }]).ended({ counter: 5, buildId: 'b' }, 0);
      const read = async () => ({ appliedPos: 0, writes: 5, buildId: 'b', by: ledger.INDEX_WRITER, positions: [{ part: 'entities', pos: patch.pos }], rows: [{ part: 'entities', pos: patch.pos, id: 'ours-15', at: VERSION }] });
      const { passed } = await ledger.judgedAbove(S, read, r => r);
      assert.equal(passed, false, 'an apply that names no part is applied at a position nobody can name: the held write may be in the index in part, so its row must not pass as "none of it"');
    }, 'q961.s13h.fix5');
  });

  it('(16) after a restart the star path answers again: a space nobody writes to at once, and a write in flight before this process applied anything (S13h fix 10)', async () => {
    const stream = await import('../../server/dist/sync/record-position-stream.js');
    const ledger = await import('../../server/dist/rdf/triple-index/in-flight.js');
    ledger.followInFlightWrites();
    const L = 'q961-s13h-fix10-liveness';
    ledger.forgetInFlightLedger(L);
    const VERSION = 6_161;
    // A restart: this process's ledger of the space has heard of no write, no apply and no counter. The index stands whole at counter 7.
    const quiet = await ledger.judgedAbove(L, async () => ({ appliedPos: Number.MAX_SAFE_INTEGER, writes: 7, buildId: 'b', by: 'process-before', positions: [], rows: [] }), r => r);
    assert.equal(quiet.passed, true, 'nothing stands above appliedPos: the verdict has nothing to judge and the read is the index\'s');
    // A write of this process commits and is not acknowledged; the follower has not applied it. The index at 7 holds none of it, which the answer may lack.
    await stream.withLandingStamp(L, [stream.localRow(VERSION, 'ours-16', null)], async ([patch]) => {
      const row = { part: 'entities', pos: patch.pos, id: 'ours-16', at: VERSION };
      const read = { appliedPos: 0, writes: 7, buildId: 'b', by: 'process-before', positions: [{ part: 'entities', pos: patch.pos }], rows: [row] };
      const { passed } = await ledger.judgedAbove(L, async () => read, r => r);
      assert.equal(passed, true, 'a restart with no apply since must not send every read to the records: the counter 7 index was read whole with nothing above appliedPos');
      // The same row at a counter this process has no part in is read from the records: the index at 8 may hold a part of it (another process applied).
      const later = await ledger.judgedAbove(L, async () => ({ ...read, writes: 8 }), r => r);
      assert.equal(later.passed, false, 'a counter above the last one this process knows is no counter it can judge');
    }, 'q961.s13h.fix10');
    ledger.forgetInFlightLedger(L);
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
    const held = gate();
    let stamped;
    const aHeld = new Promise((resolve) => { stamped = resolve; });
    // A holds its stamp, so appliedPos stays below B; B is acknowledged and applied by this process's follower at a counter at most W.
    const a = landHeld(sp.d, S, tagged('three-a', 1), async (step) => { if (step === 'before') { stamped(); await held.shut; } });
    try {
      await aHeld;
      await landHeld(sp.d, S, tagged('three-b', 1));
      const state = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
      const b = await sp.d.col(sp.d.spaceCollection(S, 'entities')).findOne({ _id: 's13hfix-three-b-0' });
      assert.ok(b.pos > state.appliedPos, `B (${b.pos}) stands above appliedPos (${state.appliedPos})`);
      // Another process swaps in a build whose fill missed B: its statements are gone from the index, the build is another, the counter rose.
      const record = await sp.d.col(`${S}_rdf_records`).findOne({ _id: 'entity:s13hfix-three-b-0' });
      assert.ok(record, 'this process applied B');
      const ids = [];
      const buf = Buffer.from(record.q.buffer);
      for (let at = 0; at + 12 <= buf.length; at += 12) ids.push(buf.subarray(at, at + 12));
      const { Binary } = await import('mongodb');
      await sp.d.col(`${S}_rdf_quads`).deleteMany({ _id: { $in: ids.map(i => new Binary(i)) } });
      await sp.d.col(`${S}_rdf_records`).deleteOne({ _id: 'entity:s13hfix-three-b-0' });
      await sp.d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $set: { buildId: 'another-process-build' }, $inc: { writes: 1 } });
      const r = await answered(sp.d, sp.readKey, S, byTag('three-b'));
      assert.deepEqual(idsOf(r), ['s13hfix-three-b-0'], `the answer holds the acknowledged write (${r.headers['server-timing']})`);
    } finally {
      held.open();
      await a;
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
