/**
 * A stalled-read fixture stalls the read the code under test makes — or it THROWS (`Q-358`, bundle-53 G25).
 *
 * ## The defect it closes
 *
 * `withStalledReads` makes a view whose read sleeps once per source document. Its docblock said every source document costs a read one
 * sleep *whatever the reader's filter*, and that is false: the server applies the reader's filter before the view's own stage wherever it
 * can (an `_id`, an indexed prefix), so a document the filter excludes never reaches the stall. Three groups met it from the outside, each
 * by finding that a bound test passed over a read that never hung — a reader asking for `{ _id: 'run' }` over seeds named
 * `__stall_seed_n` stalled nothing, and the guard (which read with `{}`) said the view stalled.
 *
 * ## What is held
 *
 * - the guard reads with the READER's filter (`readerFilter`), so a filter that matches nothing the fixture stalls throws, naming it, and
 *   the callback never runs;
 * - `readerFilter` is REQUIRED (bundle-53 G25b): it used to default to `{}`, so a caller that left it out was checked as a reader that asks
 *   for everything, and the guard that exists for this defect was the part a caller could forget. A call without it throws, naming the
 *   view, before anything is seeded; a reader that really asks for everything states `readerFilter: {}`;
 * - `seed` stalls over documents the reader's filter DOES match, and `collapseTo` stalls a reader that names one document;
 * - what the fixture put in the source is removed afterwards, and the view is put back as an ordinary collection, whether it threw or not.
 *
 * Each throw is seen against the exact fixture that used to pass (the default seeds with `{ _id: 'run' }`), so the guard is not asserted
 * only where it was always going to pass.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-stalled-read-guard-sees-the-readers-filter-db.test.js   (after `npm run build:server`)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason, openTestMongo, closeTestMongo } from './_mongo-harness.mjs';
import * as writeFaults from './_write-faults.mjs';
import * as stalledReads from './_stalled-reads.mjs';

const faults = { ...writeFaults, ...stalledReads };

const skip = await mongoSkipReason();
const MS = 600;

let mongo;
let db;

/** How long one read of `name` with `filter` takes, ms, and what it found. */
async function timedFind(name, filter) {
  const started = Date.now();
  const rows = await db.collection(name).find(filter).toArray();
  return { ms: Date.now() - started, rows };
}

const kindOf = (name) => async () => (await db.listCollections({ name }).toArray())[0]?.type;

describe('a stalled-read fixture stalls the reader\'s read, or throws', { skip }, () => {
  before(async () => { mongo = await openTestMongo('stallfilter'); db = mongo.getDb(); });
  after(async () => { await closeTestMongo(); });

  it('a reader asking for one _id over the default seeds is refused, naming the filter, and the callback never runs', async () => {
    let ran = false;
    await assert.rejects(
      () => faults.withStalledReads(db, 'sf_view_a', 'sf_src_a', { ms: MS, readerFilter: { _id: 'run' } }, async () => { ran = true; }),
      /reader's filter \{"_id":"run"\}/);
    assert.equal(ran, false, 'the callback ran over a stall the reader\'s own read never meets');
    assert.equal(await db.collection('sf_src_a').countDocuments({}), 0, 'the seeds were left in the source after the throw');
    assert.equal(await kindOf('sf_view_a')(), 'collection', 'the view was not put back as an ordinary collection after the throw');
  });

  it('the same reader is stalled with `collapseTo`: the view answers the one document, after the whole stall', async () => {
    const found = await faults.withStalledReads(db, 'sf_view_b', 'sf_src_b', { ms: MS, readerFilter: { _id: 'run' }, collapseTo: { _id: 'run', f: 1 } }, async () => {
      const read = await timedFind('sf_view_b', { _id: 'run' });
      assert.ok(read.ms >= MS, `the reader's own read took ${read.ms} ms, less than the ${MS} ms stall`);
      return read.rows;
    });
    assert.deepEqual(found, [{ _id: 'run', f: 1 }]);
    assert.equal(await db.collection('sf_src_b').countDocuments({}), 0);
  });

  it('a reader that filters on a field is refused over the default seeds, and stalled over seeds it matches', async () => {
    await assert.rejects(
      () => faults.withStalledReads(db, 'sf_view_c', 'sf_src_c', { ms: MS, readerFilter: { kind: 'x' } }, async () => {}),
      /reader's filter \{"kind":"x"\}/);
    const seed = [{ _id: 'c1', kind: 'x' }, { _id: 'c2', kind: 'x' }, { _id: 'c3', kind: 'x' }];
    const read = await faults.withStalledReads(db, 'sf_view_c', 'sf_src_c', { ms: MS, readerFilter: { kind: 'x' }, seed },
      () => timedFind('sf_view_c', { kind: 'x' }));
    assert.ok(read.ms >= MS, `the reader's own read took ${read.ms} ms, less than the ${MS} ms stall`);
    assert.equal(read.rows.length, 3);
    assert.equal(await db.collection('sf_src_c').countDocuments({}), 0, 'the seeds this fixture was given were not removed');
  });

  it('a seed of one document is refused: the server interrupts a read between documents, so one cannot be ended by maxTimeMS', async () => {
    await assert.rejects(
      () => faults.withStalledReads(db, 'sf_view_d', 'sf_src_d', { ms: MS, readerFilter: {}, seed: [{ _id: 'only' }] }, async () => {}),
      /at least 2 documents/);
  });

  it('a reader that asks for everything says so (`readerFilter: {}`), and is stalled over the default seeds', async () => {
    const read = await faults.withStalledReads(db, 'sf_view_e', 'sf_src_e', { ms: MS, readerFilter: {} }, () => timedFind('sf_view_e', {}));
    assert.ok(read.ms >= MS, `the read took ${read.ms} ms, less than the ${MS} ms stall`);
  });

  it('several views stall together and each is guarded: the callback runs once, over every stall, and every seed is removed', async () => {
    let runs = 0;
    const reads = await faults.withStalledReadsMany(db, [
      { name: 'sf_many_a', viewOn: 'sf_many_src_a', ms: MS, readerFilter: {} },
      { name: 'sf_many_b', viewOn: 'sf_many_src_b', ms: MS, readerFilter: {} },
    ], async () => { runs += 1; return Promise.all([timedFind('sf_many_a', {}), timedFind('sf_many_b', {})]); });
    assert.equal(runs, 1);
    for (const read of reads) assert.ok(read.ms >= MS, `a view of the list did not stall: its read took ${read.ms} ms, less than the ${MS} ms stall`);
    assert.equal(await db.collection('sf_many_src_a').countDocuments({}) + await db.collection('sf_many_src_b').countDocuments({}), 0);
    assert.equal(await kindOf('sf_many_a')(), 'collection', 'the first view was not put back');
    assert.equal(await kindOf('sf_many_b')(), 'collection', 'the second view was not put back');
  });

  it('a list with one view that stalls nothing is refused naming it, the callback never runs, and nothing it seeded is left', async () => {
    let ran = false;
    await assert.rejects(
      () => faults.withStalledReadsMany(db, [
        { name: 'sf_many_c', viewOn: 'sf_many_src_c', ms: MS, readerFilter: {} },
        // The default seeds with a reader that names one _id: the server applies the filter before the stall, so this view stalls nothing.
        { name: 'sf_many_d', viewOn: 'sf_many_src_d', ms: MS, readerFilter: { _id: 'run' } },
      ], async () => { ran = true; }),
      /sf_many_d/);
    assert.equal(ran, false, 'the callback ran over a list in which one view stalled nothing');
    assert.equal(await db.collection('sf_many_src_c').countDocuments({}) + await db.collection('sf_many_src_d').countDocuments({}), 0, 'a seed of the list was left behind');
    assert.equal(await kindOf('sf_many_c')(), 'collection');
    assert.equal(await kindOf('sf_many_d')(), 'collection');
  });

  it('an empty list, two views over one source and two specs naming one view are each refused before anything is made', async () => {
    await assert.rejects(() => faults.withStalledReadsMany(db, [], async () => {}), /at least one view/);
    await assert.rejects(() => faults.withStalledReadsMany(db, [
      { name: 'sf_many_e', viewOn: 'sf_many_src_e', ms: MS, readerFilter: {} },
      { name: 'sf_many_f', viewOn: 'sf_many_src_e', ms: MS, readerFilter: {} },
    ], async () => {}), /one source collection/);
    await assert.rejects(() => faults.withStalledReadsMany(db, [
      { name: 'sf_many_g', viewOn: 'sf_many_src_g', ms: MS, readerFilter: {} },
      { name: 'sf_many_g', viewOn: 'sf_many_src_h', ms: MS, readerFilter: {} },
    ], async () => {}), /one view/);
    assert.equal(await db.collection('sf_many_src_e').countDocuments({}), 0);
  });

  it('a hung read\'s look is the product\'s worst path plus the headroom, not the stall less something: a pass that ends well after the bound is outside it', async () => {
    const bound = await import('../../server/dist/db/write-bound.js');
    const worst = 1000 + bound.SERVER_FIRST_MARGIN_MS + bound.KILL_WAIT_MS;
    const look = await faults.hungReadLookMs({ boundMs: 1000, stallMs: faults.HUNG_READ_STALL_MS });
    assert.equal(look, worst + 3000, 'the look is not the worst path and the 3 s of headroom');
    assert.ok(look < 5 * 1000, `a look of ${look} ms is not under what a 1000 ms bound applied five times over would take (${5 * 1000} ms): a pass that ends then would be inside it`);
    assert.ok(look < faults.HUNG_READ_STALL_MS, 'the look is not shorter than the stall: a pass that waited the stall out would be inside it');
    assert.equal(await faults.hungReadLookMs({ boundMs: 2000, stallMs: faults.HUNG_READ_STALL_MS }), 2000 + bound.SERVER_FIRST_MARGIN_MS + bound.KILL_WAIT_MS + 3000, 'the look does not follow the bound');
  });

  it('a stall that does not exceed the look by half a second, or a bound or stall that is not a positive number, is refused naming the figures', async () => {
    const bound = await import('../../server/dist/db/write-bound.js');
    const worst = 1000 + bound.SERVER_FIRST_MARGIN_MS + bound.KILL_WAIT_MS;
    for (const stallMs of [3000, worst + 3000, worst + 3000 + 499]) {
      await assert.rejects(() => faults.hungReadLookMs({ boundMs: 1000, stallMs }),
        (err) => err.message.includes(`${worst} ms`) && err.message.includes(`${stallMs} ms stall`) && /HUNG_READ_STALL_MS/.test(err.message), `a ${stallMs} ms stall was accepted`);
    }
    assert.equal(await faults.hungReadLookMs({ boundMs: 1000, stallMs: worst + 3000 + 500 }), worst + 3000, 'a stall half a second over the look is refused');
    await assert.rejects(() => faults.hungReadLookMs({ boundMs: 1000, stallMs: 0 }), /positive numbers/);
    await assert.rejects(() => faults.hungReadLookMs({ boundMs: undefined, stallMs: 8000 }), /positive numbers/);
  });

  it('two withWriteBound calls started together refuse the second, and the first still restores the product\'s bound', async () => {
    const bound = await import('../../server/dist/db/write-bound.js');
    const own = bound.housekeepingOpMs();
    const [first, second] = await Promise.allSettled([
      faults.withWriteBound({ housekeepingOpMs: 1500 }, async () => 'first'),
      faults.withWriteBound({ housekeepingOpMs: 2500 }, async () => 'second'),
    ]);
    assert.equal(first.status, 'fulfilled', `the first call was refused: ${first.reason}`);
    assert.equal(second.status, 'rejected', 'the second call, started in the same tick, was accepted: the in-use flag is set after an await');
    assert.match(String(second.reason?.message), /already set by an enclosing withWriteBound/);
    assert.equal(bound.housekeepingOpMs(), own, 'a refused second call left the bound set');
  });

  it('withWriteBound sets the bound for its body only, puts the product\'s own back whether the body returned or threw, and refuses to nest', async () => {
    const bound = await import('../../server/dist/db/write-bound.js');
    const own = bound.housekeepingOpMs();
    assert.notEqual(own, 1500, 'the product\'s own housekeeping bound is the figure this case sets: it would prove nothing');
    assert.equal(await faults.withWriteBound({ housekeepingOpMs: 1500 }, async () => bound.housekeepingOpMs()), 1500, 'the bound was not set inside the body');
    assert.equal(bound.housekeepingOpMs(), own, 'the bound was left set after the body returned');
    await assert.rejects(() => faults.withWriteBound({ housekeepingOpMs: 1500 }, async () => { throw new Error('the body failed'); }), /the body failed/);
    assert.equal(bound.housekeepingOpMs(), own, 'the bound was left set after the body threw');
    await assert.rejects(() => faults.withWriteBound({ housekeepingOpMs: 1500 }, () => faults.withWriteBound({ housekeepingOpMs: 2500 }, async () => {})),
      /already set by an enclosing withWriteBound/);
    assert.equal(bound.housekeepingOpMs(), own, 'a refused nesting left the bound set');
    assert.equal(await faults.withWriteBound({ housekeepingOpMs: 1500 }, async () => 'a later call works'), 'a later call works', 'the refusal left the guard held');
  });

  it('a call with NO readerFilter is refused, naming the collection it was for: the guard is not a thing a caller can leave out', async () => {
    let ran = false;
    await assert.rejects(
      () => faults.withStalledReads(db, 'sf_view_f', 'sf_src_f', { ms: MS }, async () => { ran = true; }),
      (err) => /readerFilter/.test(err.message) && /sf_view_f/.test(err.message),
      'a stall with no stated reader was accepted, or refused without saying which collection it was for');
    assert.equal(ran, false, 'the callback ran over a stall nobody checked the reader against');
    assert.equal(await db.collection('sf_src_f').countDocuments({}), 0, 'the refusal came after seeding: the source was left holding documents');
    assert.equal(await kindOf('sf_view_f')(), undefined, 'the refusal came after the view was made');
  });

  it('a readerFilter that is not a plain object is refused the same way (an absent filter must not be spelt as a different nothing)', async () => {
    for (const readerFilter of [null, undefined, 'run', ['run'], 0]) {
      let ran = false;
      await assert.rejects(
        () => faults.withStalledReads(db, 'sf_view_g', 'sf_src_g', { ms: MS, readerFilter }, async () => { ran = true; }),
        (err) => /readerFilter/.test(err.message) && /sf_view_g/.test(err.message),
        `readerFilter ${JSON.stringify(readerFilter)} was accepted`);
      assert.equal(ran, false);
    }
  });
});
