/**
 * A transaction of two records is seen whole or not at all, by the index and by every answer, while the follower is held and while a later write takes
 * the first record's row again (Q-961 S13h fix 6, seventh review finding 3; restated for the change-stream follower, S15;
 * `server/src/rdf/triple-index/follow.ts` `followCommits`, `formsAt`, `read.ts` `verdictNow`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer. A write committed and not yet acknowledged may be missing from an index answer, and is seen whole or not at
 * all.
 *
 * ## What this guarded, and what it guards now
 *
 * Before S15 the follower read each collection by position at its own moment, so one batch could apply the fact of a write and not the entity, and a later
 * write could take the entity's row away so no row of the write was left to judge. The follower now applies every record that changed in a commit range,
 * read at one snapshot of the range's end time, so the records of one commit time are applied together; the barrier passes only when the stream has read past
 * the read time and no event of the space stands between the applied time and it. The cases keep the scenario (a write of an entity and a fact, a later write
 * on the same rows, the follower held in the middle of its run) and assert what the owner's rule says:
 *
 * 1. **W2 and W3.** W2 is one transaction that updates the entity X and inserts the fact Y; W3 then updates X again. The follower's first run is held at its
 *    read of the forms. Asked with the star path on and off while it is held, X as W2 wrote it and Y are both in the answer or neither; once the follower is
 *    let go and has applied, the index holds X as W2 wrote it and Y, and both answers hold both.
 * 2. **W3 takes both rows.** The same, and W3 updates Y too.
 *
 * The case fails when the follower applies the records of one kind of a batch and not another (the entity and not the fact): the answer after the apply then
 * holds one row of the write and not the other. The part held back (the barrier reading none of the write's rows) is the model checker's
 * (`the-in-flight-ledger-passes-no-answer-that-shows-a-write-in-part-under-random-interleavings`), which also catches a batch cut inside a commit time.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-held-write-the-follower-applied-in-part-is-seen-whole-or-not-at-all-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady } from './_triple-index-read.mjs';
import { setStarPath, setSparql, untilSnapshotCurrent, answeredByStar, answered, rowsOf, landHeld, rawCollection, recordStatements } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s13h6-part';
/** A query's time: each catch-up wait is a quarter of what is left, so about a second. */
const TIMEOUT_MS = 4_000;
let sp;
let textIri;

const ask = () => sp.d.sparqlPost(sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "nobody at all" }`);
const current = () => untilSnapshotCurrent(sp.d, S, ask);

/** The entity `id` stating `textual1 = tag`, as `['entities', doc]`. */
const entity = (tag, id) => ['entities', entityDoc(S, id, `S13h6 ${id}`, 'product', { productPropertyTextual1: tag })];
/** The fact `id` stating `text`, as a stored row. */
const factDoc = (id, text) => ({ _id: id, spaceId: S, seq: 1, fact: text, tags: [], entityIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-04T05:06:07.000Z',
  author: { instanceId: 'tix-author', instanceLabel: 'Tix' } });
const idsOf = (r) => rowsOf(r).map(([s]) => s.slice(s.lastIndexOf('/') + 1)).sort();

/** A promise and its resolver. */
function gate() {
  let open;
  const shut = new Promise((resolve) => { open = resolve; });
  return { shut, open };
}

/**
 * Hold the follower's first read of the forms of the space's entities (a read of the records by id inside a session: `follow.ts` `formsAt`): the patch is
 * process-wide (the doors run in this process), `reached` resolves when the follower met it, `open()` lets it go and `restore()` always does, in a `finally`.
 */
async function holdFollower() {
  const { Collection } = await import('mongodb');
  const original = Collection.prototype.find;
  const entities = sp.d.spaceCollection(S, 'entities');
  const shut = gate();
  const reached = gate();
  let held = false;
  Collection.prototype.find = function find(filter, options, ...rest) {
    const cursor = original.call(this, filter, options, ...rest);
    const session = options?.session;
    if (held || this.collectionName !== entities || session === undefined || filter?._id?.$in === undefined || !(session.snapshotEnabled === true || session.snapshotTime !== undefined)) return cursor;
    held = true;
    const toArray = cursor.toArray.bind(cursor);
    cursor.toArray = async () => { reached.open(); await shut.shut; return toArray(); };
    return cursor;
  };
  return { reached: reached.shut, open: shut.open, restore() { Collection.prototype.find = original; shut.open(); } };
}

/** The answers of `door` to X as W2 wrote it and to Y: whether each is in. */
async function seen(door, newTag, text, X, Y) {
  setStarPath(sp.d, door);
  const x = await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${sp.iri.textual1}> "${newTag}" }`);
  const y = await answered(sp.d, sp.readKey, S, `SELECT ?s WHERE { ?s <${textIri}> "${text}" }`);
  return { x: idsOf(x).includes(X), y: idsOf(y).includes(Y), star: answeredByStar(x) && answeredByStar(y), timing: `${x.headers['server-timing']}; ${y.headers['server-timing']}` };
}

/**
 * One case: X, then W2 (a transaction: X updated, the fact Y inserted) and W3 (X updated again, and Y with `w3Fact`) while the follower is held at its first
 * read of the forms, asked on and off while it is held and again once it applied.
 */
async function scenario({ tag, w3Fact }) {
  const X = `s13h6-${tag}-x`;
  const Y = `s13h6-${tag}-y`;
  const newTag = `${tag}-new`;
  const text = `S13h6 ${tag} fact`;
  await landHeld(sp.d, S, [entity(`${tag}-old`, X)]);
  await followUntilReady(sp.d, S);
  await current();
  const hold = await holdFollower();
  const client = sp.d.door.mongo.getMongo();
  const session = client.startSession();
  try {
    // W2: one transaction over two collections; its events share one commit time, and its commit wakes the follower, which stops at its first read.
    await session.withTransaction(async () => {
      await rawCollection(sp.d, sp.d.spaceCollection(S, 'entities')).updateOne({ _id: X }, { $set: { 'properties.productPropertyTextual1': newTag } }, { session });
      await rawCollection(sp.d, sp.d.spaceCollection(S, 'facts')).insertOne(factDoc(Y, text), { session });
    });
    await hold.reached;
    // W3 takes the rows again, after the follower chose the end time of its run.
    await rawCollection(sp.d, sp.d.spaceCollection(S, 'entities')).updateOne({ _id: X }, { $set: { 'properties.productPropertyTextual2': 'w3' } });
    if (w3Fact) await rawCollection(sp.d, sp.d.spaceCollection(S, 'facts')).updateOne({ _id: Y }, { $set: { tags: ['w3'] } });
    for (const door of ['on', 'off']) {
      const now = await seen(door, newTag, text, X, Y);
      assert.equal(now.x, now.y, `star path ${door}, follower held: the answer holds both rows of W2 (X as it wrote it, and Y) or neither, not X ${now.x} and Y ${now.y} (${now.timing})`);
    }
    hold.open();
    await followUntilReady(sp.d, S);
    // The loop above left the star path off (`seen` sets the door it asks): with it off no query loads a snapshot, and no wait for one can end (this case
    // once dropped that wait for it; its probe, 12 asks after the released follower, counted no fallback and no load). Switch it on, and the snapshot loads.
    setStarPath(sp.d, 'on');
    await current();
    const stated = JSON.stringify(await recordStatements(sp.d, S, 'entity', X));
    assert.ok(stated.includes(newTag), `the index holds X as W2 wrote it once the follower applied: ${stated}`);
    assert.ok(await sp.d.col(`${S}_rdf_records`).findOne({ _id: `fact:${Y}` }), 'the index holds Y of W2 once the follower applied');
    for (const door of ['on', 'off']) {
      const after = await seen(door, newTag, text, X, Y);
      assert.deepEqual([after.x, after.y], [true, true], `star path ${door}, follower applied: the answer holds X as W2 wrote it and Y (${after.timing})`);
      // The released follower leaves a snapshot the star path loads and answers from, with both rows (the wait above is for that snapshot).
      if (door === 'on') assert.equal(after.star, true, `the star path answers once the follower applied and its snapshot is current (${after.timing})`);
    }
  } finally {
    setStarPath(sp.d, 'on');
    hold.restore();
    await session.endSession();
  }
}

describe('a transaction of two records is seen whole or not at all while the follower is held and a later write takes its rows again', { skip }, () => {
  before(async () => {
    sp = await openStarSpace('q961-s13h6', S);
    setStarPath(sp.d, 'on');
    setSparql(sp.d, { timeoutMs: TIMEOUT_MS });
    const { stdIri } = await import('../../server/dist/rdf/literals.js');
    textIri = stdIri('schema', 'text').value;
  });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await current(); });

  it('(1) W2 updates an entity and inserts a fact in one transaction, W3 updates the entity again, the follower is held: the answer holds both rows of W2 or neither', async () => {
    await scenario({ tag: 'one', w3Fact: false });
  });

  it('(2) W3 takes the rows of both records again: the answer holds both rows of W2 or neither', async () => {
    await scenario({ tag: 'two', w3Fact: true });
  });
});
