/**
 * Every apply of a space's triple index to its live collections announces, once and only after its transaction committed, the write counter
 * value that transaction wrote, the final state of every quad row it touched, and the term rows it inserted (Q-961 S13a, design s13 §3a, case
 * e8).
 *
 * ## Why
 *
 * The star snapshot (`rdf/star/`) keeps up with writes by taking each committed change from this event instead of loading the whole index
 * again (S13). An event emitted before the commit, twice, from a rebuild's own collections, or without its counter would hand the snapshot
 * a state the index never held. So, held here against the real store:
 *
 * - a committed apply announces once, after commit: its counter is the state row's after the apply, read by a listener at the moment it is
 *   told; each touched quad row's `s, p, o, nK, nF` equals the stored row, a row that reached zero is `deleted` and gone from the store;
 *   the term rows are the ones the apply inserted, as stored;
 * - an apply that changed nothing (another follower's lease, another form) or whose transaction was aborted announces nothing; one the
 *   bounded runner retried announces once, with the rows of the attempt that committed;
 * - a rebuild's writes to its own collections announce no rows; its status write announces its counter value with no rows;
 * - an empty batch, which raises the counter too, announces an empty event with its counter;
 * - the events of one space carry every counter value in order, none skipped.
 *
 * ## Seen red
 *
 * On 6fcb9c8aa `rdf/triple-index/applied.js` does not exist: no apply announces anything.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/an-index-apply-announces-what-it-committed-once-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';
import { landAll, followUntilReady, entityDoc } from './_triple-index-read.mjs';
import { rebuildModule } from './_triple-index-rebuild.mjs';

const skip = await mongoSkipReason();
const S = 'tixa-announce';
const OWNER = 'tixa-owner';
const iri = (name) => `Ihttps://tixa.example/${name}`;
const lit = (value) => `L${JSON.stringify([value, '', ''])}`;

let d, store, applied, mongo;
/** Every event heard for this space, each with the state row a read issued at the moment it was heard found. */
const heard = [];
const state = () => d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
const quadRows = () => d.col(`${S}_rdf_quads`);
const termRows = () => d.col(`${S}_rdf_terms`);
const idOf = async (key) => (await termRows().findOne({ k: key }))._id;

/** The events heard while `fn` runs, after the reads issued at each event have answered. */
async function heardDuring(fn) {
  const from = heard.length;
  const value = await fn();
  const events = heard.slice(from);
  for (const e of events) e.stateThen = await e.stateRead;
  return { value, events };
}

/** The batch fields of the index as it stands, under this spec's lease. */
async function batch(changes, extra = {}) {
  const { formKey, appliedPos } = await state();
  return { formKey, owner: OWNER, changes, appliedPos, ...extra };
}

/** Each announced quad row equals the stored row of its ids, or is `deleted` and absent. */
async function assertRowsAsStored(event) {
  for (const q of event.quads) {
    const row = await quadRows().findOne({ s: q.s, p: q.p, o: q.o });
    if (q.deleted) assert.equal(row, null, `a row announced deleted is gone: ${JSON.stringify(q)}`);
    else {
      assert.ok(row, `an announced row is stored: ${JSON.stringify(q)}`);
      assert.deepEqual({ s: q.s, p: q.p, o: q.o, nK: q.nK, nF: q.nF }, { s: row.s, p: row.p, o: row.o, nK: row.nK, nF: row.nF });
    }
  }
}

describe('an index apply announces what it committed, once', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'q961-tixa', spaces: [{ id: S, meta: rdfMeta(S) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    store = await import('../../server/dist/rdf/triple-index/store.js');
    mongo = await import('../../server/dist/db/mongo.js');
    applied = await import('../../server/dist/rdf/triple-index/applied.js').catch(() => null);
    await landAll(d, S, [['entities', entityDoc(S, 'a0', 'Announced zero', 'thing')]]);
    assert.equal((await (await rebuildModule()).rebuildTripleIndex(S)).outcome, 'built');
    await followUntilReady(d, S);
    applied?.onTripleIndexApplied((event) => {
      if (event.spaceId === S) heard.push({ ...event, stateRead: state() });
    });
  });
  after(async () => { await d?.close(); });

  const holdLease = () => d.col(`${S}_rdf_state`).updateOne({ _id: 'lease' }, { $set: { owner: OWNER, until: Date.now() + 600_000 } }, { upsert: true });
  const dropLease = () => d.col(`${S}_rdf_state`).deleteOne({ _id: 'lease' });

  it('a committed apply announces once, after commit, its counter, the final rows it touched and the terms it inserted', async () => {
    assert.ok(applied, 'rdf/triple-index/applied.js exists: an apply announces what it committed');
    await holdLease();
    try {
      const first = [[iri('s1'), iri('p1'), iri('o1')], [iri('s1'), iri('p2'), lit('tixa one')]];
      const one = await heardDuring(async () => store.applyTripleIndexBatch(S, await batch([{ kind: 'entity', id: 'tixa-r1', pos: 0, statements: first }])));
      assert.equal(one.value, 'applied');
      assert.equal(one.events.length, 1, 'one apply, one event');
      const [e1] = one.events;
      assert.equal(e1.writes, (await state()).writes, 'the event carries the counter the state row holds after the apply');
      assert.equal(e1.stateThen.writes, e1.writes, 'a read issued when the event is heard already sees the commit: it is announced after commit');
      const ids = { s1: await idOf(iri('s1')), p1: await idOf(iri('p1')), o1: await idOf(iri('o1')), p2: await idOf(iri('p2')), l1: await idOf(lit('tixa one')) };
      assert.deepEqual(e1.quads.map(q => `${q.s},${q.p},${q.o},${q.nK},${q.nF},${Boolean(q.deleted)}`).sort(),
        [`${ids.s1},${ids.p1},${ids.o1},1,0,false`, `${ids.s1},${ids.p2},${ids.l1},1,0,false`].sort());
      await assertRowsAsStored(e1);
      const stored = await termRows().find({ _id: { $in: Object.values(ids) } }).toArray();
      assert.deepEqual([...e1.terms].sort((a, b) => a._id - b._id), stored.sort((a, b) => a._id - b._id), 'the inserted term rows, as stored');

      // The knowledge record drops one statement and a file record states the other: one row deleted, one counted in both layers.
      const two = await heardDuring(async () => store.applyTripleIndexBatch(S, await batch([
        { kind: 'entity', id: 'tixa-r1', pos: 0, statements: [first[0]] },
        { kind: 'file', id: 'tixa-f1', pos: 0, statements: [first[0]] },
      ])));
      assert.equal(two.value, 'applied');
      assert.equal(two.events.length, 1);
      const [e2] = two.events;
      assert.equal(e2.writes, e1.writes + 1);
      assert.deepEqual(e2.quads.map(q => `${q.s},${q.p},${q.o},${q.nK},${q.nF},${Boolean(q.deleted)}`).sort(),
        [`${ids.s1},${ids.p1},${ids.o1},1,1,false`, `${ids.s1},${ids.p2},${ids.l1},0,0,true`].sort());
      await assertRowsAsStored(e2);
      assert.deepEqual(e2.terms, [], 'no term was inserted');
    } finally { await dropLease(); }
  });

  it('an apply that changed nothing or was aborted announces nothing; a retried one announces once, with the rows that committed', async () => {
    assert.ok(applied, 'rdf/triple-index/applied.js exists: an apply announces what it committed');
    await holdLease();
    try {
      const lost = await heardDuring(async () => store.applyTripleIndexBatch(S, await batch([], { owner: 'another-owner' })));
      assert.equal(lost.value, 'lease-lost');
      assert.equal(lost.events.length, 0, 'an apply that lost its lease announces nothing');
      assert.equal(await store.claimTripleIndexBuild(S, 'feedfacefeedface', 60_000), true);
      try {
        const aborted = await heardDuring(async () => store.applyTripleIndexBatch(S, await batch([
          { kind: 'entity', id: 'tixa-r9', pos: 0, statements: [[iri('s9'), iri('p9'), iri('o9')]] }], { clearJournal: ['tixa-row'] })));
        assert.equal(aborted.value, 'building');
        assert.equal(aborted.events.length, 0, 'an aborted apply transaction announces nothing');
      } finally { await store.releaseTripleIndexBuild(S, 'feedfacefeedface'); }
      assert.equal(await termRows().countDocuments({ k: iri('s9') }), 0, 'the aborted apply wrote nothing');

      // Another transaction holds an uncommitted write on the row the apply moves: the apply meets a write conflict and is run again until
      // that one commits; the attempt that commits reads the row with the other's +5 in it.
      const [s1, p1, o1] = [await idOf(iri('s1')), await idOf(iri('p1')), await idOf(iri('o1'))];
      const before = await quadRows().findOne({ s: s1, p: p1, o: o1 });
      const session = mongo.getMongo().startSession();
      let settled = false;
      try {
        session.startTransaction();
        await mongo.getDb().collection(`${S}_rdf_quads`).updateOne({ _id: before._id }, { $inc: { nK: 5 } }, { session });
        const run = heardDuring(async () => store.applyTripleIndexBatch(S, await batch([
          { kind: 'entity', id: 'tixa-r2', pos: 0, statements: [[iri('s1'), iri('p1'), iri('o1')]] }])));
        run.then(() => { settled = true; }, () => { settled = true; });
        // waits-differently: a window that must elapse in full before the apply is asserted unsettled (retrying behind the other write); an
        // apply that met no conflict settles in a few ms, so 400 ms tells the two apart.
        await new Promise(resolve => setTimeout(resolve, 400));
        assert.equal(settled, false, 'the apply waits on the other transaction\'s write, retrying');
        await session.commitTransaction();
        const retried = await run;
        assert.equal(retried.value, 'applied');
        assert.equal(retried.events.length, 1, 'a retried apply announces once');
        const [row] = retried.events[0].quads;
        assert.deepEqual({ s: row.s, p: row.p, o: row.o, nK: row.nK, nF: row.nF }, { s: s1, p: p1, o: o1, nK: before.nK + 6, nF: before.nF },
          'the rows of the attempt that committed');
        await assertRowsAsStored(retried.events[0]);
      } finally {
        if (session.inTransaction()) await session.abortTransaction().catch(() => {});
        await session.endSession();
        await quadRows().updateOne({ s: s1, p: p1, o: o1 }, { $inc: { nK: -5 } });
      }

      const staled = await heardDuring(async () => store.applyTripleIndexBatch(S, await batch([], { formKey: 'another-form' })));
      assert.equal(staled.value, 'stale');
      assert.equal(staled.events.length, 0, 'an apply that met another form applies nothing and announces nothing');
    } finally {
      await dropLease();
      assert.equal((await (await rebuildModule()).rebuildTripleIndex(S)).outcome, 'built');
    }
  });

  it('a rebuild announces no rows; its status write announces its counter with none', async () => {
    assert.ok(applied, 'rdf/triple-index/applied.js exists: an apply announces what it committed');
    await landAll(d, S, [['entities', entityDoc(S, 'a1', 'Announced one', 'thing')]]);
    // The stream wakes the follower for this write, and since S15 fix r3 its run waits for the writes in flight first: run it to the end here, or its apply
    // of the entity's rows lands inside the rebuild's window and is heard as the rebuild's.
    await followUntilReady(d, S);
    const built = await heardDuring(async () => (await rebuildModule()).rebuildTripleIndex(S));
    assert.equal(built.value.outcome, 'built');
    assert.ok(built.events.length >= 1, 'the status write that raised the counter announced it');
    for (const e of built.events) {
      assert.deepEqual([e.quads, e.terms], [[], []], 'a rebuild\'s writes to its own collections announce no rows');
    }
    assert.equal(built.events.at(-1).writes, (await state()).writes, 'the last event carries the counter the state row holds');
  });

  it('an empty batch announces an empty event with its counter', async () => {
    assert.ok(applied, 'rdf/triple-index/applied.js exists: an apply announces what it committed');
    await holdLease();
    try {
      const w0 = (await state()).writes;
      const empty = await heardDuring(async () => store.applyTripleIndexBatch(S, await batch([])));
      assert.equal(empty.value, 'applied');
      assert.equal(empty.events.length, 1);
      assert.deepEqual({ writes: empty.events[0].writes, quads: empty.events[0].quads, terms: empty.events[0].terms }, { writes: w0 + 1, quads: [], terms: [] });
    } finally { await dropLease(); }
  });

  it('the events of one space carry every counter value in order', async () => {
    assert.ok(applied, 'rdf/triple-index/applied.js exists: an apply announces what it committed');
    await holdLease();
    try {
      const w0 = (await state()).writes;
      const seq = await heardDuring(async () => {
        for (let i = 0; i < 6; i++) {
          const changes = i % 2 === 0 ? [] : [{ kind: 'entity', id: `tixa-q${i}`, pos: 0, statements: [[iri(`q${i}`), iri('p1'), lit(`q ${i}`)]] }];
          assert.equal(await store.applyTripleIndexBatch(S, await batch(changes)), 'applied');
        }
      });
      assert.deepEqual(seq.events.map(e => e.writes), [1, 2, 3, 4, 5, 6].map(k => w0 + k), 'one event per apply, every counter value, in order');
    } finally { await dropLease(); }
  });
});
