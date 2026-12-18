/**
 * The star path answers a query from a space's star snapshot only while the snapshot is at the index's write counter now, and reads the
 * layers the caller's rights give (Q-961, slice S2, contract rows 1, 2, 3 and 7; `server/src/rdf/star/engine.ts`).
 *
 * ## The rules
 *
 * 1. **The barrier (row 7).** With `sparql.starPath` `on`, a write acknowledged before a query starts is in its answer: an entity, an edge
 *    and a fact, twenty times each, the query sent the moment the write's answer arrived. Once the snapshot is brought current, the star
 *    path answers again (its `star` phase), with every one of those writes.
 * 2. **A snapshot behind the counter is not used (row 1).** A write raises the counter past the snapshot's; the next query is answered by
 *    the existing engine (no `star` phase) and holds the write; the snapshot is brought current in the background, and the star path then
 *    answers with the write.
 * 3. **Rights (row 3).** A caller without the files right reads the K layer only on the star path: a predicate only file records state
 *    answers no row to it, and the rows the existing engine answers to a caller with the right.
 * 4. **What drops the snapshot (row 2).** A stale mark, a rebuild's swap and a change of the space's form each drop the held snapshot at
 *    once, before any query asks; the next query is answered by the existing engine. A change of form is met by the follower, which a write's
 *    acknowledgement no longer waits for (S15): the case runs it after the write. Rules 2 and 4 read the counter and the snapshot after a follower run
 *    for the same reason. Their snapshot checks are booleans: a failed `assert.equal` on the snapshot prints its typed arrays and the file died with no report.
 *
 * ## Seen red
 *
 * On effb5986b (no star path): every rule fails at its first wait for a current snapshot, the import of `server/dist/rdf/star/engine.js`
 * (ERR_MODULE_NOT_FOUND). Mutation (seen red once it exists): the counter check left out of the path, so a snapshot behind it answers
 * (rules 1 and 2: the write is not in the answer).
 *
 * S13b1, writes over terms the snapshot holds (rule 2 since then: such a write is answered from the snapshot and its overlay at exactly
 * the verdict's counter; a write naming a new subject or term still falls back): fifty writes, each followed by a read the star path
 * answers from the overlay as the engine answers it, fails on 9277ad55b at `read 0 (write counter 89): the star path answers` (no `star`
 * phase). A counter no event named, then a gap, a new subject and a new term fails on 9277ad55b at `a counter no event named starts no
 * load: the event may yet come` (the snapshot behind the counter starts a load at once).
 *
 * S13b2, new subjects and terms (rule 2 since then: a snapshot behind the counter never answers alone; a door's new entity is answered from
 * the snapshot and its overlay): rule 2 fails on 25e570e03 at `the star path answers from the snapshot and its overlay` (no `star` phase);
 * the narrowed gap case at `a subject the snapshot lacks: the star path answers from the snapshot and its overlay`.
 *
 * S13c, a load while writes land: the snapshot dropped while writes land back to back is loaded again under them and answers from its
 * load and its overlay as the engine answers; on 5d355e083 it fails at `no snapshot loaded while writes landed answered: held none, 393
 * writes, star false` (every load the counter moved under was refused).
 *
 * S13d, the fold: writes past 8 192 statements fold the held snapshot in the background (no read waits, the folded snapshot holds the
 * same build at a counter the writes reached), and each read after it answers from the folded snapshot and its overlay as the engine
 * does; on 7886be650 it fails at `the engine counts the folds it ran (starFolds)`.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-star-path-answers-only-from-a-snapshot-at-the-index-write-counter-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace, RDFS_LABEL } from './_star-evaluator.mjs';
import { followUntilReady } from './_triple-index-read.mjs';
import { rebuildModule } from './_triple-index-rebuild.mjs';
import { setStarPath, answeredByStar, untilSnapshotCurrent, answered, rowsOf, writesOf, starEngine, applyRecords, rewriteRecord, recordStatements } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-path-current';
const TIMES = 20;
const SCHEMA_TEXT = 'http://schema.org/text';
let sp, admin;

const labelled = (name) => `SELECT ?s WHERE { ?s <${RDFS_LABEL}> "${name}" }`;
/** Ask a star query as the reader: what the waits send, so a path that loads on demand starts its load. */
const ask = () => sp.d.sparqlPost(sp.readKey, S, labelled('nobody at all'));

async function write(path, body) {
  const r = await sp.d.rest(admin.key, 'POST', `/api/brain/spaces/${S}/${path}`, body);
  assert.equal(r.status, 201, `POST ${path} answered ${r.status}: ${r.text.slice(0, 300)}`);
  return r.body._id ?? r.body.id;
}

/** Rebuild the index whole: begin, fill, swap, then follow until ready. */
async function rebuild() {
  const { beginTripleIndexBuild, fillTripleIndexBuild, swapTripleIndexBuild } = await rebuildModule();
  const build = await beginTripleIndexBuild(S);
  assert.ok(build, 'the build row was free');
  await fillTripleIndexBuild(build);
  return { swap: () => swapTripleIndexBuild(build) };
}

describe('the star path answers only from a snapshot at the index write counter', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-path-current', S);
    admin = await sp.d.mint('q961-path-current-admin', {}, { admin: true });
    setStarPath(sp.d, 'on');
  });
  after(async () => { await sp?.d.close(); });

  it('a write acknowledged before a query is in its answer, for an entity, an edge and a fact, twenty times each', async () => {
    const entityIri = (id) => sp.at('person-1').replace(/person-1$/, id);
    // An edge's ends are records the door wrote (an id the door made): the edges below all lead to this one.
    const toPerson = entityIri(await write('entities', { name: 'barrier target', type: 'person' }));
    await untilSnapshotCurrent(sp.d, S, ask);
    for (let i = 0; i < TIMES; i++) {
      const name = `barrier entity ${i}`;
      const id = await write('entities', { name, type: 'thing' });
      assert.deepEqual(rowsOf(await answered(sp.d, sp.readKey, S, labelled(name))), [[`uri:${entityIri(id)}`]], `entity ${i} is in the answer`);

      const from = await write('entities', { name: `barrier from ${i}`, type: 'thing' });
      await write('edges', { from, to: toPerson.slice(toPerson.lastIndexOf('/') + 1), label: 'knows' });
      const knowers = rowsOf(await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.knows}> <${toPerson}> }`)).map(r => r[0]);
      assert.ok(knowers.includes(`uri:${entityIri(from)}`), `edge ${i} is in the answer`);

      const fact = `barrier fact ${i}`;
      await write('facts', { fact });
      assert.equal(rowsOf(await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${SCHEMA_TEXT}> "${fact}" }`)).length, 1, `fact ${i} is in the answer`);
    }
    // Brought current, the star path answers again, and holds every write.
    await untilSnapshotCurrent(sp.d, S, ask);
    const all = await answered(sp.d, sp.readKey, S, `SELECT ?s ?l WHERE { ?s <${RDFS_LABEL}> ?l . FILTER (STRSTARTS(?l, "barrier entity ")) }`);
    assert.ok(answeredByStar(all), `the star path answers once its snapshot is current: ${all.headers['server-timing']}`);
    assert.equal(all.body.results.bindings.length, TIMES, 'every entity written is in the star path\'s answer');
  });

  it('a snapshot behind the write counter never answers alone: a new entity written through the door is answered from the snapshot and its overlay at the counter, and the snapshot is brought current', async () => {
    const { heldStarSnapshot, starOverlayAnswers } = await starEngine();
    const held = await untilSnapshotCurrent(sp.d, S, ask);
    await write('entities', { name: 'behind one', type: 'thing' });
    // A write's acknowledgement does not wait for its index apply (S15: the index follows the change stream), so the counter is raised by the follower, run here
    // as the stream's wake would run it; the read below meets a snapshot behind that counter, as the rule says.
    await followUntilReady(sp.d, S);
    assert.ok(await writesOf(sp.d, S) > held.seq, 'the write raised the counter past the snapshot\'s');
    const before = starOverlayAnswers();
    const r = await answered(sp.d, sp.readKey, S, labelled('behind one'));
    // S13b2: the door's write brings a new subject and new terms, which the overlay serves.
    assert.ok(answeredByStar(r), `the star path answers from the snapshot and its overlay: ${r.headers['server-timing']}`);
    assert.equal(starOverlayAnswers() - before, 1, 'answered from the overlay (starOverlayAnswers), never the snapshot alone');
    assert.equal(heldStarSnapshot(S) === held, true, 'the snapshot loaded before the write is still held');
    assert.equal(rowsOf(r).length, 1, 'the answer holds the write');
    const now = await untilSnapshotCurrent(sp.d, S, ask);
    assert.equal(now.seq, await writesOf(sp.d, S), 'the snapshot was brought to the counter');
    assert.equal(heldStarSnapshot(S), now);
    const again = await answered(sp.d, sp.readKey, S, labelled('behind one'));
    assert.ok(answeredByStar(again), `the current snapshot answers: ${again.headers['server-timing']}`);
    assert.equal(rowsOf(again).length, 1, 'and holds the write');
  });

  it('a caller without the files right reads the K layer only on the star path', async () => {
    await untilSnapshotCurrent(sp.d, S, ask);
    assert.ok(sp.fileRows.length > 0, 'the space holds statements only file records state');
    const fileP = sp.keyOf(sp.fileRows[0].p).slice(1);
    const text = `SELECT ?s ?o WHERE { ?s <${fileP}> ?o }`;
    const without = await answered(sp.d, sp.readKey, S, text);
    assert.ok(answeredByStar(without), `the star path answers the reader: ${without.headers['server-timing']}`);
    assert.deepEqual(rowsOf(without), [], 'no file statement for a caller without the files right');
    const withFiles = await answered(sp.d, sp.filesKey, S, text);
    assert.ok(answeredByStar(withFiles), `the star path answers the files reader: ${withFiles.headers['server-timing']}`);
    const want = sp.fileRows.filter(r => r.p === sp.fileRows[0].p).length;
    assert.equal(rowsOf(withFiles).length, want, 'every file statement of the predicate for a caller with the files right');
    setStarPath(sp.d, 'off');
    try {
      const theirs = await answered(sp.d, sp.filesKey, S, text);
      assert.deepEqual(rowsOf(withFiles).map(String).sort(), rowsOf(theirs).map(String).sort(), 'the rows the existing engine answers');
    } finally { setStarPath(sp.d, 'on'); }
  });

  it('S13b1: fifty writes over terms the snapshot holds, each followed by a read: every read is answered from the snapshot and its overlay at its counter, as the engine answers it', async () => {
    const { heldStarSnapshot, starOverlayAnswers } = await starEngine();
    const base = await untilSnapshotCurrent(sp.d, S, ask);
    const num1 = `I${sp.iri.num1}`;
    // The numbers the products state now: each write gives a product one of them, so no write adds a term.
    const values = [];
    for (let i = 0; i < 10; i++) values.push((await recordStatements(sp.d, S, 'entity', `prod-${i}`)).find(st => st[1] === num1)[2]);
    const text = `SELECT ?p ?v WHERE { ?p <${sp.iri.num1}> ?v . FILTER (?v > 200) }`;
    for (let n = 0; n < 50; n++) {
      const writes = await rewriteRecord(sp.d, S, 'entity', `prod-${n % 10}`, sts => sts.map(st => (st[1] === num1 ? [st[0], st[1], values[(n * 7 + 3) % values.length]] : st)));
      const before = starOverlayAnswers?.() ?? NaN;
      const ours = await answered(sp.d, sp.readKey, S, text);
      assert.ok(answeredByStar(ours), `read ${n} (write counter ${writes}): the star path answers: ${ours.headers['server-timing']}`);
      assert.equal((starOverlayAnswers?.() ?? NaN) - before, 1, `read ${n}: answered from the snapshot and its overlay (starOverlayAnswers)`);
      assert.equal(heldStarSnapshot(S) === base, true, `read ${n}: the snapshot loaded before the writes is still held`);
      setStarPath(sp.d, 'off');
      try {
        const theirs = await answered(sp.d, sp.readKey, S, text);
        assert.equal(await writesOf(sp.d, S), writes, `read ${n}: no write between the two answers`);
        assert.deepEqual(rowsOf(ours).map(String).sort(), rowsOf(theirs).map(String).sort(), `read ${n}: the rows the engine answers at counter ${writes}`);
      } finally { setStarPath(sp.d, 'on'); }
    }
  });

  it('S13b1, narrowed by S13b2: a counter no event named starts nothing; a gap closes the overlay (the read falls back, one load starts); a subject or a term the snapshot lacks is answered from the overlay', async () => {
    const { heldStarSnapshot, starSnapshotLoading } = await starEngine();
    const text = `SELECT ?p ?v WHERE { ?p <${sp.iri.num1}> ?v }`;
    const num1 = `I${sp.iri.num1}`;
    const other = (await recordStatements(sp.d, S, 'entity', 'prod-20')).find(st => st[1] === num1)[2];
    const touch = () => rewriteRecord(sp.d, S, 'entity', 'prod-21', sts => sts.map(st => (st[1] === num1 ? [st[0], st[1], other] : st)));
    /** A read the engine answers, the load it started (or `undefined`), and the snapshot current again after it. */
    const fallsBack = async (what) => {
      const r = await answered(sp.d, sp.readKey, S, text);
      assert.equal(answeredByStar(r), false, `${what}: the read falls back to the engine: ${r.headers['server-timing']}`);
      return starSnapshotLoading(S);
    };

    let base = await untilSnapshotCurrent(sp.d, S, ask);
    // The counter raised with no event (as another process would): the overlay's head is below the verdict's counter.
    await sp.d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $inc: { writes: 1 } });
    // Compared as a truth value: an assertion that prints a load's promise prints the whole snapshot it resolved to.
    assert.equal(await fallsBack('a counter no event named') === undefined, true, 'a counter no event named starts no load: the event may yet come');
    assert.equal(heldStarSnapshot(S) === base, true, 'the snapshot stays held');
    // The next event names the counter after it: a gap. The overlay closes and one load starts.
    await touch();
    const loading = await fallsBack('a gap');
    assert.equal(loading !== undefined, true, 'a gap starts a load');
    // Read again while that load runs (it may already have finished on a space this small): the same load, none beside it.
    if (starSnapshotLoading(S) !== undefined) {
      await answered(sp.d, sp.readKey, S, text);
      if (starSnapshotLoading(S) !== undefined) assert.equal(starSnapshotLoading(S) === loading, true, 'one load, shared');
    }
    base = await untilSnapshotCurrent(sp.d, S, ask);

    assert.equal(heldStarSnapshot(S) === base, true, 'the load after the gap is the snapshot held');

    // S13b2: a write whose statement names a subject the snapshot lacks (a term it holds only as a predicate), and one that adds a term,
    // are answered from the snapshot and its overlay: no fallback, no load.
    const { starOverlayAnswers } = await starEngine();
    const typeLabel = (await recordStatements(sp.d, S, 'entity', 'ptype-0')).find(st => st[1] === `I${RDFS_LABEL}`);
    assert.ok(typeLabel, 'the product type states a label');
    await touch();
    const served = async (what, query) => {
      const before = starOverlayAnswers();
      const r = await answered(sp.d, sp.readKey, S, query);
      assert.ok(answeredByStar(r), `${what}: the star path answers from the snapshot and its overlay: ${r.headers['server-timing']}`);
      assert.equal(starOverlayAnswers() - before, 1, `${what}: answered from the overlay (starOverlayAnswers)`);
      assert.equal(starSnapshotLoading(S) === undefined, true, `${what}: no load starts`);
      assert.equal(heldStarSnapshot(S) === base, true, `${what}: the snapshot loaded before it is still held`);
      setStarPath(sp.d, 'off');
      try {
        const theirs = await answered(sp.d, sp.readKey, S, query);
        assert.deepEqual(rowsOf(r).map(String).sort(), rowsOf(theirs).map(String).sort(), `${what}: the rows the engine answers`);
      } finally { setStarPath(sp.d, 'on'); }
      return r;
    };
    await served('a write over terms the snapshot holds', text);
    await applyRecords(sp.d, S, [{ kind: 'entity', id: 'q961-s13b1-subject', statements: [[`I${sp.iri.knows}`, `I${RDFS_LABEL}`, typeLabel[2]]] }]);
    const subject = await served('a subject the snapshot lacks', `SELECT ?s WHERE { ?s <${RDFS_LABEL}> ${typeLabel[2].startsWith('L') ? JSON.stringify(JSON.parse(typeLabel[2].slice(1))[0]) : `<${typeLabel[2].slice(1)}>`} }`);
    assert.ok(rowsOf(subject).some(r => r[0] === `uri:${sp.iri.knows}`), 'the new subject is in the answer');

    const added = 'q961 s13b1 a new term';
    await applyRecords(sp.d, S, [{ kind: 'entity', id: 'q961-s13b1-term', statements: [[`I${sp.at('prod-22')}`, `I${RDFS_LABEL}`, `L${JSON.stringify([added, '', ''])}`]] }]);
    const term = await served('a term the snapshot lacks', labelled(added));
    assert.deepEqual(rowsOf(term), [[`uri:${sp.at('prod-22')}`]], 'the new term is in the answer');
    await untilSnapshotCurrent(sp.d, S, ask);
  });

  it('S13c: a snapshot dropped while writes land is loaded again under them, and answers from its load and its overlay as the engine answers', async () => {
    const { heldStarSnapshot, starOverlayAnswers } = await starEngine();
    const { reloadWhileWriting } = await import('./_star-path.mjs');
    await untilSnapshotCurrent(sp.d, S, ask);
    const num1 = `I${sp.iri.num1}`;
    const values = [];
    for (let i = 0; i < 10; i++) values.push((await recordStatements(sp.d, S, 'entity', `prod-${i}`)).find(st => st[1] === num1)[2]);
    // The writes, back to back: a product's number changed to another product's, and a new entity with a new label (new subject, new term).
    const write = (n) => (n % 2 === 0
      ? rewriteRecord(sp.d, S, 'entity', `prod-${(n / 2) % 10}`, sts => sts.map(st => (st[1] === num1 ? [st[0], st[1], values[(n * 7 + 3) % values.length]] : st)))
      : applyRecords(sp.d, S, [{ kind: 'entity', id: `q961-s13c-${n}`, statements: [[`I${sp.at('prod-0').replace(/prod-0$/, `q961-s13c-${n}`)}`, `I${RDFS_LABEL}`, `L${JSON.stringify([`q961 s13c ${n}`, '', ''])}`]] }]));
    const numbers = `SELECT ?p ?v WHERE { ?p <${sp.iri.num1}> ?v . FILTER (?v > 200) }`;
    const labels = `SELECT ?s ?l WHERE { ?s <${RDFS_LABEL}> ?l . FILTER (STRSTARTS(?l, "q961 s13c ")) }`;
    const got = await reloadWhileWriting(sp.d, S, () => sp.d.sparqlPost(sp.readKey, S, numbers), write);
    assert.ok(got.writes >= 2, `writes landed while the snapshot was loaded again (${got.writes})`);
    // The writer has stopped: each read at the counter now, from the load and its overlay, against the engine at the same counter.
    for (const text of [numbers, labels]) {
      const writes = await writesOf(sp.d, S);
      const before = starOverlayAnswers();
      const ours = await answered(sp.d, sp.readKey, S, text);
      assert.ok(answeredByStar(ours), `the star path answers at ${writes}: ${ours.headers['server-timing']}`);
      assert.equal(starOverlayAnswers() - before, 1, 'from the snapshot loaded under the writes and its overlay (starOverlayAnswers)');
      assert.equal(heldStarSnapshot(S) === got.snapshot, true, 'the snapshot loaded under the writes is still held');
      setStarPath(sp.d, 'off');
      try {
        const theirs = await answered(sp.d, sp.readKey, S, text);
        assert.equal(await writesOf(sp.d, S), writes, 'no write between the two answers');
        assert.deepEqual(rowsOf(ours).map(String).sort(), rowsOf(theirs).map(String).sort(), `the rows the engine answers at counter ${writes}`);
      } finally { setStarPath(sp.d, 'on'); }
    }
    assert.ok(rowsOf(await answered(sp.d, sp.readKey, S, labels)).length >= 1, 'the new entities are in the answer');
  });

  it('S13d: writes past 8 192 statements fold the held snapshot in the background, and every read answers from the folded snapshot and its overlay as the engine does', async () => {
    const { heldStarSnapshot, starOverlayAnswers, starSnapshotLoading, starFolds } = await starEngine();
    const { waitForValue } = await import('../_shared/wait-for.mjs');
    assert.equal(typeof starFolds, 'function', 'the engine counts the folds it ran (starFolds)');
    const base = await untilSnapshotCurrent(sp.d, S, ask);
    const folds = starFolds();
    const num1 = `I${sp.iri.num1}`;
    const label = `I${RDFS_LABEL}`;
    const value = (await recordStatements(sp.d, S, 'entity', 'prod-0')).find(st => st[1] === num1)[2];
    const literal = (text) => `L${JSON.stringify([text, '', ''])}`;
    const product = (n) => `I${sp.at('prod-0').replace(/prod-0$/, `q961-s13d-${n}`)}`;
    // 9 600 statements in 16 applies of 100 new products, each a type, a number the space holds and four labels.
    for (let a = 0; a < 16; a++) {
      await applyRecords(sp.d, S, Array.from({ length: 100 }, (_, x) => {
        const n = a * 100 + x;
        const s = product(n);
        return { kind: 'entity', id: `q961-s13d-${n}`, statements: [[s, `I${sp.iri.productType}`, `I${sp.iri.types[n % 3]}`], [s, num1, value],
          ...[0, 1, 2, 3].map(j => [s, label, literal(`q961 s13d product ${n} ${j}`)])] };
      }));
    }
    let seen = 'nothing held';
    const folded = await waitForValue(async () => {
      await ask();
      const held = heldStarSnapshot(S);
      seen = held === undefined ? 'none' : `at ${held.seq}, folded from ${String(held.foldedFrom)}, ${starFolds() - folds} folds`;
      return starSnapshotLoading(S) === undefined && held !== undefined && held !== base && typeof held.foldedFrom === 'number' ? held : undefined;
    }, 60_000, 50, () => `no fold swapped a snapshot in: held ${seen}`);
    assert.ok(starFolds() > folds, 'the engine ran a fold');
    assert.equal(folded.buildId, base.buildId, 'the folded snapshot is of the build the snapshot was loaded from');
    assert.ok(folded.seq > base.seq, 'and stands at a counter the writes reached');
    // One write after the fold, so a read stands past the folded snapshot's counter and is answered by it and its overlay.
    await rewriteRecord(sp.d, S, 'entity', 'prod-1', sts => sts.map(st => (st[1] === num1 ? [st[0], st[1], value] : st)));
    const texts = [`SELECT ?p ?v WHERE { ?p <${sp.iri.num1}> ?v . FILTER (?v > 200) }`,
      `SELECT ?s ?l WHERE { ?s <${RDFS_LABEL}> ?l . FILTER (STRSTARTS(?l, "q961 s13d product 15")) }`,
      `SELECT ?s ?l WHERE { ?s <${sp.iri.productType}> <${sp.iri.types[1]}> . ?s <${RDFS_LABEL}> ?l } ORDER BY ?l LIMIT 7`];
    for (const text of texts) {
      const writes = await writesOf(sp.d, S);
      const before = starOverlayAnswers();
      const ours = await answered(sp.d, sp.readKey, S, text);
      assert.ok(answeredByStar(ours), `the star path answers at ${writes}: ${ours.headers['server-timing']}`);
      assert.equal(starOverlayAnswers() - before, 1, 'from the folded snapshot and its overlay (starOverlayAnswers)');
      assert.equal(heldStarSnapshot(S) === folded, true, 'the folded snapshot is still held');
      setStarPath(sp.d, 'off');
      try {
        const theirs = await answered(sp.d, sp.readKey, S, text);
        assert.equal(await writesOf(sp.d, S), writes, 'no write between the two answers');
        assert.deepEqual(rowsOf(ours).map(String).sort(), rowsOf(theirs).map(String).sort(), `the rows the engine answers at counter ${writes}`);
      } finally { setStarPath(sp.d, 'on'); }
    }
  });

  it('a stale mark, a swap and a change of form each drop the snapshot at once', async () => {
    const { heldStarSnapshot } = await starEngine();
    const { markTripleIndexStale } = await import('../../server/dist/rdf/triple-index/stale-mark.js');
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');

    await untilSnapshotCurrent(sp.d, S, ask);
    await markTripleIndexStale(S);
    // Asserted as a boolean: a failed `assert.equal` on the snapshot itself prints it (typed arrays of millions of entries) and the file dies with no report.
    assert.equal(heldStarSnapshot(S) === undefined, true, 'a stale mark drops the snapshot');
    const stale = await answered(sp.d, sp.readKey, S, labelled('behind one'));
    assert.equal(answeredByStar(stale), false, 'a stale index is answered by the existing engine');
    assert.equal(rowsOf(stale).length, 1);

    await (await rebuild()).swap();
    await followUntilReady(sp.d, S);
    await untilSnapshotCurrent(sp.d, S, ask);
    const next = await rebuild();
    assert.equal(heldStarSnapshot(S) !== undefined, true, 'a build that has not swapped leaves the snapshot');
    await next.swap();
    assert.equal(heldStarSnapshot(S) === undefined, true, 'a swap drops the snapshot');
    await followUntilReady(sp.d, S);

    await untilSnapshotCurrent(sp.d, S, ask);
    sp.d.loader.mutateConfig((cfg) => {
      const space = cfg.spaces.find(x => x.id === S);
      space.meta = { ...space.meta, typeSchemas: { entity: { person: { propertySchemas: { nick: { type: 'string' } } } } } };
    });
    await write('entities', { name: 'after the form', type: 'thing' });
    // The write's acknowledgement does not wait for its index apply (S15), so the follower that finds the index of another form (and marks it stale, dropping
    // the snapshot) is run here, as the stream's wake runs it: before S15 the write ran it and this line read the snapshot right after the answer.
    await followTripleIndexNow(S);
    assert.equal(heldStarSnapshot(S) === undefined, true, 'a change of form drops the snapshot');
    const formed = await answered(sp.d, sp.readKey, S, labelled('after the form'));
    assert.equal(answeredByStar(formed), false, 'an index of another form is answered by the existing engine');
    assert.equal(rowsOf(formed).length, 1);
  });
});
