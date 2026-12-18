/**
 * The verdict for a member whose triple index is ready costs one command of the store, and a write acknowledged before a query started is
 * in that query's answer whatever the index says (bundle-378, Q-976 S2, contract row 2).
 *
 * ## The rule
 *
 * The quad source asks `indexVerdict` once per member and query. It read the state row, then counted the rows above `appliedPos` in each
 * record collection and the tombstones, then the journal: nine round trips for every query, about half of the cheapest query's time. The
 * verdict for a ready member now sends ONE command: the state row with, in the same command, whether any record row, tombstone or journal
 * row stands above it.
 *
 * ## The barrier (the guard the cut must keep)
 *
 * The state row alone cannot keep it: a write whose follower did not run (the lease held elsewhere) and an unpositioned write until its
 * journal row is cleared leave the state row as it was. So each case below holds the follower's lease for another owner, makes the write,
 * and asks for the verdict and the answer: the member is read from its records and the answer holds the write. Under a held transaction (an
 * unpositioned write in the transaction's session, journaled at its commit) and under two overlapping positioned writes.
 *
 * ## Seen red
 *
 * On d97660409 the verdict sends nine commands (the state row, seven counts of the record collections and tombstones, the journal count).
 * The barrier cases hold there: they are the guarantee the cut must not lose.
 *
 * Q-961 fix r14: on 68d4a458c the verdict takes no caller's signal (`the verdict still waits for the follower after its caller went away`) and
 * no space can be pinned to its index (`the engine pins a space's reads to its index for the specs (pinIndexReads)`).
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-triple-index-verdict-reads-the-store-once-db.test.js
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openSparqlDoors, rdfMeta, rowTexts } from './_sparql-doors.mjs';
import { landAll, followUntilReady, holdLease, entityDoc } from './_triple-index-read.mjs';
import { rebuildModule } from './_triple-index-rebuild.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const S = 'tixv-verdict';
const LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';

let d, admin, read;

/** The labels the space answers now, through the SPARQL door. */
async function labels() {
  const r = await d.sparqlPost(admin.key, S, `SELECT ?n WHERE { ?e <${LABEL}> ?n }`);
  assert.equal(r.status, 200, r.text.slice(0, 300));
  return rowTexts(r.body).join(' | ');
}

/** The verdict a query starting now gets for the space, with `ms` left to it and the caller's `signal`. */
async function verdict(signal, ms = 30_000) {
  const config = await import('../../server/dist/config/loader.js');
  const meta = (await import('../../server/dist/rdf/rdf-space-state.js')).rdfSpaceState(config.getConfig(), S, undefined, () => '');
  assert.ok(meta.ok, 'the space reads as RDF');
  return read.indexVerdict(S, meta.meta, Date.now() + ms, signal);
}

/** Give the lease back and run the follower until the index is ready again. */
async function release() {
  await d.col(`${S}_rdf_state`).deleteOne({ _id: 'lease' });
  await followUntilReady(d, S);
}

describe('the triple index verdict reads the store once', { skip }, () => {
  before(async () => {
    d = await openSparqlDoors({ suite: 'b378-tixv', spaces: [{ id: S, meta: rdfMeta(S) }], monitorCommands: true });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: S }]);
    admin = await d.mint('tixv-admin', {}, { admin: true });
    read = await import('../../server/dist/rdf/triple-index/read.js');
    await landAll(d, S, [['entities', entityDoc(S, 'v0', 'Seed zero', 'thing')]]);
    assert.equal((await (await rebuildModule()).rebuildTripleIndex(S)).outcome, 'built');
    await followUntilReady(d, S);
  });
  after(async () => { await d?.close(); });

  it('the verdict for a ready member sends one command', async () => {
    let v;
    const commands = await d.door.commandsDuring(async () => { v = await verdict(); });
    assert.equal(v.read, 'index', `the member is read from its index: ${JSON.stringify(v)}`);
    // S15: on an idle store the change stream certifies the query's read time only past one more oplog entry, so a wait that is not answered within
    // TICK_AFTER_MS writes one tick, shared by every waiter, into the instance-wide tick collection (`commit-stream.ts` `untilCertified`, `tick`). It is
    // no read of the space: the verdict still reads the store once, and writes at most that one tick.
    const { TICK_COLLECTION } = await import('../../server/dist/rdf/triple-index/commit-stream.js');
    const ticks = commands.filter(c => c === `update ${TICK_COLLECTION}`);
    const reads = commands.filter(c => c !== `update ${TICK_COLLECTION}`);
    assert.ok(ticks.length <= 1, `the verdict writes at most one tick: ${ticks.length} (${commands.join('; ')})`);
    assert.equal(reads.length, 1, `the verdict for a ready member is one command of the store: ${reads.length} sent (${commands.join('; ')})`);
    assert.match(reads[0], /_rdf_state$/, `the one command reads the state row: ${reads[0]}`);
  });

  it('a positioned write the follower did not apply is read from the records', async () => {
    await holdLease(d, S);
    try {
      await landAll(d, S, [['entities', entityDoc(S, 'v1', 'Lagging one', 'thing')]]);
      const v = await verdict();
      assert.deepEqual(v, { read: 'records', why: 'lagging' }, 'an acknowledged write above appliedPos sends the member to its records');
      assert.match(await labels(), /Lagging one/, 'the answer holds the acknowledged write');
    } finally { await release(); }
    assert.equal((await verdict()).read, 'index', 'once applied, the member is read from its index again');
    assert.match(await labels(), /Lagging one/, 'the index answers the write once applied');
  });

  it('a write in a held transaction, acknowledged at its commit, is read from the records until applied', async () => {
    const { inHeldTransaction } = await import('../../server/dist/brain/held-transaction.js');
    await holdLease(d, S);
    try {
      await inHeldTransaction(S, 'test.held', async (session) => {
        await d.col(d.spaceCollection(S, 'entities')).updateOne({ _id: 'v0' }, { $set: { name: 'Held rename' } }, { session });
      });
      const v = await verdict();
      assert.equal(v.read, 'records', `a committed write the index has not applied sends the member to its records: ${JSON.stringify(v)}`);
      assert.match(await labels(), /Held rename/, 'the answer holds the committed write');
    } finally { await release(); }
    assert.match(await labels(), /Held rename/, 'the index answers the write once applied');
  });

  // Q-961 fix r14, F3: Full run 48982774239 shard 1, `a SPARQL query is bounded`: two finds of the big space's state row after its client went
  // away. The verdict took no signal: a query whose caller left while it waited for the follower's catch-up (a quarter of the time it had left)
  // kept waiting, then looked again at the store for nobody.
  it('a verdict whose caller goes away stops waiting for the follower at once and reads the store no more', async () => {
    const { pauseFollower } = await import('./_star-path.mjs');
    const paused = await pauseFollower(S);
    try {
      await landAll(d, S, [['entities', entityDoc(S, 'g1', 'Gone caller', 'thing')]]);
      await paused.reached;
      const ctl = new AbortController();
      let settled = null;
      // Two minutes left: the catch-up wait is a quarter of them, so a verdict that does not hear the caller leave waits half a minute more.
      const pending = verdict(ctl.signal, 120_000).then((v) => { settled = v; });
      await elapse(2_500, 'absence window: the verdict, past its first look, waits for the held follower and does not settle');
      assert.equal(settled, null, 'the verdict waits for the held follower (the case under test stands)');
      const late = await d.door.commandsDuring(async () => {
        ctl.abort();
        await waitFor(() => settled !== null, 2_000, 20, () => 'the verdict still waits for the follower after its caller went away');
      });
      await pending;
      assert.deepEqual(settled, { read: 'records', why: 'lagging' }, 'a verdict whose caller left answers what its first look found');
      assert.deepEqual(late.filter(c => c.includes(`${S}_`)), [], 'the verdict read the space\'s store after its caller went away');
    } finally {
      paused.open();
      await release();
    }
  });

  // Q-961 fix r14, F1 and F2: the star door's specs write into the index alone, and compare the star path's answer with the existing engine's.
  // Full run 48982774239 shards 1 and 4: on a loaded host the verdict was `lagging` for every ask of a minute (each ask waited its second of
  // certification, then a quarter of its time for the follower), and the existing engine read the records, which hold none of those writes.
  it('a space pinned to its index is read from it whatever the barrier says, until the pin ends', async () => {
    assert.equal(typeof read.pinIndexReads, 'function', 'the engine pins a space\'s reads to its index for the specs (pinIndexReads)');
    await holdLease(d, S);
    try {
      await landAll(d, S, [['entities', entityDoc(S, 'p1', 'Pinned lag', 'thing')]]);
      assert.deepEqual(await verdict(), { read: 'records', why: 'lagging' }, 'unpinned, the write the index lacks sends the member to its records');
      const unpin = read.pinIndexReads(S);
      try {
        const state = await d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
        assert.deepEqual(await verdict(), { read: 'index', buildId: state.buildId, writes: state.writes }, 'pinned, the member is read from its index at the counter it stands at');
        assert.doesNotMatch(await labels(), /Pinned lag/, 'pinned, the door answers from the index, which lacks the write');
      } finally { unpin(); }
      assert.deepEqual(await verdict(), { read: 'records', why: 'lagging' }, 'the pin ended: the member is read from its records again');
      assert.match(await labels(), /Pinned lag/, 'unpinned, the answer holds the acknowledged write');
    } finally { await release(); }
  });

  it('two overlapping writes, both acknowledged, are both in the answer', async () => {
    await holdLease(d, S);
    try {
      await Promise.all([
        landAll(d, S, [['entities', entityDoc(S, 'v2', 'Overlap two', 'thing')]]),
        landAll(d, S, [['entities', entityDoc(S, 'v3', 'Overlap three', 'thing')]]),
      ]);
      assert.equal((await verdict()).read, 'records', 'two writes the index has not applied send the member to its records');
      const seen = await labels();
      assert.match(seen, /Overlap two/);
      assert.match(seen, /Overlap three/);
    } finally { await release(); }
    const seen = await labels();
    assert.match(seen, /Overlap two/, 'the index answers the first write once applied');
    assert.match(seen, /Overlap three/, 'the index answers the second write once applied');
  });
});
