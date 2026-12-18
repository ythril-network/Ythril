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
 *    once, before any query asks; the next query is answered by the existing engine.
 *
 * ## Seen red
 *
 * On effb5986b (no star path): every rule fails at its first wait for a current snapshot, the import of `server/dist/rdf/star/engine.js`
 * (ERR_MODULE_NOT_FOUND). Mutation (seen red once it exists): the counter check left out of the path, so a snapshot behind it answers
 * (rules 1 and 2: the write is not in the answer).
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
import { setStarPath, answeredByStar, untilSnapshotCurrent, answered, rowsOf, writesOf, starEngine } from './_star-path.mjs';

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

  it('a snapshot behind the write counter is not used: the existing engine answers, and the snapshot is brought current', async () => {
    const { heldStarSnapshot } = await starEngine();
    const held = await untilSnapshotCurrent(sp.d, S, ask);
    await write('entities', { name: 'behind one', type: 'thing' });
    assert.ok(await writesOf(sp.d, S) > held.seq, 'the write raised the counter past the snapshot\'s');
    const r = await answered(sp.d, sp.readKey, S, labelled('behind one'));
    assert.equal(answeredByStar(r), false, `a snapshot behind the counter answered: ${r.headers['server-timing']}`);
    assert.equal(rowsOf(r).length, 1, 'the existing engine\'s answer holds the write');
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

  it('a stale mark, a swap and a change of form each drop the snapshot at once', async () => {
    const { heldStarSnapshot } = await starEngine();
    const { markTripleIndexStale } = await import('../../server/dist/rdf/triple-index/stale-mark.js');

    await untilSnapshotCurrent(sp.d, S, ask);
    await markTripleIndexStale(S);
    assert.equal(heldStarSnapshot(S), undefined, 'a stale mark drops the snapshot');
    const stale = await answered(sp.d, sp.readKey, S, labelled('behind one'));
    assert.equal(answeredByStar(stale), false, 'a stale index is answered by the existing engine');
    assert.equal(rowsOf(stale).length, 1);

    await (await rebuild()).swap();
    await followUntilReady(sp.d, S);
    await untilSnapshotCurrent(sp.d, S, ask);
    const next = await rebuild();
    assert.notEqual(heldStarSnapshot(S), undefined, 'a build that has not swapped leaves the snapshot');
    await next.swap();
    assert.equal(heldStarSnapshot(S), undefined, 'a swap drops the snapshot');
    await followUntilReady(sp.d, S);

    await untilSnapshotCurrent(sp.d, S, ask);
    sp.d.loader.mutateConfig((cfg) => {
      const space = cfg.spaces.find(x => x.id === S);
      space.meta = { ...space.meta, typeSchemas: { entity: { person: { propertySchemas: { nick: { type: 'string' } } } } } };
    });
    await write('entities', { name: 'after the form', type: 'thing' });
    assert.equal(heldStarSnapshot(S), undefined, 'a change of form drops the snapshot');
    const formed = await answered(sp.d, sp.readKey, S, labelled('after the form'));
    assert.equal(answeredByStar(formed), false, 'an index of another form is answered by the existing engine');
    assert.equal(rowsOf(formed).length, 1);
  });
});
