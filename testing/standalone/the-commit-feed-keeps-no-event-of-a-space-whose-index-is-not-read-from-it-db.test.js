/**
 * The change stream's feed holds no event of a space whose index nothing applies events to: an index no rebuild wrote, a stale one, one built for another
 * form, one whose applied time another process moved (Q-961 S15 fix round, review findings F4 and F7; `server/src/rdf/triple-index/follow.ts` `followOnce`,
 * `commit-stream.ts`, `commit-feed.ts`).
 *
 * ## The rule
 *
 * Every record event of every space enters the feed; the follower drops the events of a space it applied. A run that returned early (no index built, the
 * index stale, another form, another process's lease) dropped none, so the feed grew to its bound (200 000 events a space, about 20 MB) for every space the
 * process did not apply to. A run that returns early now forgets what the index does not need: up to the stream's certified time when no apply will use the
 * events (an index to be built, rebuilt or left stale: it replays from the store's history when it starts again), and up to the stored applied time when
 * another process applied them.
 *
 * ## The cases (each writes a record the stream reads, runs the follower, and asks what the feed still holds of the space)
 *
 * 1. an index no rebuild wrote (no build id); 2. a stale index; 3. an index of another form; 4. a lease another process holds, the applied time moved past the
 * write by that process (it applied the write).
 * RDF off, and a space the configuration no longer has, are forgotten by the run the events wake (`follow.ts` `followOnce`, the first line), which the last case
 * keeps: a deleted space's events do not stay.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/the-commit-feed-keeps-no-event-of-a-space-whose-index-is-not-read-from-it-db.test.js
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { followUntilReady, bendState, holdLease, restore } from './_triple-index-read.mjs';
import { rawCollection } from './_star-path.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();
const S = 'q961-s15fix-feed';
let sp;
let was = null;

const commitStreamModule = () => import('../../server/dist/rdf/triple-index/commit-stream.js');
const clusterTimeModule = () => import('../../server/dist/rdf/triple-index/cluster-time.js');
const factDoc = (space, id) => ({ _id: id, spaceId: space, seq: 1, fact: `S15 fix feed ${id}`, tags: [], entityIds: [], createdAt: '2026-03-04T05:06:07.000Z', updatedAt: '2026-03-04T05:06:07.000Z',
  author: { instanceId: 'tix-author', instanceLabel: 'Tix' } });
let written = 0;

/** Write one record of `space` the stream reads, wait until the stream certified it, and run the space's follower (its failure is a run's own). */
async function writeAndFollow(space) {
  const { commitStream, clusterTimeNow } = await commitStreamModule();
  const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
  await rawCollection(sp.d, `${space}_facts`).insertOne(factDoc(space, `s15fix-feed-${++written}`));
  const stream = await commitStream();
  assert.equal(await stream.untilCertified(await clusterTimeNow(), Date.now() + 5_000, space), true);
  await followTripleIndexNow(space).catch(() => undefined);
  return stream;
}

describe('the commit feed keeps no event of a space whose index is not read from it', { skip }, () => {
  before(async () => { sp = await openStarSpace('q961-s15fix-feed', S); });
  after(async () => { await sp?.d.close(); });
  afterEach(async () => {
    if (was !== null) { await restore(sp.d, S, was); was = null; }
    await followUntilReady(sp.d, S);
  });

  it('(1) an index no rebuild wrote: the feed holds nothing of the space', async () => {
    was = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    await sp.d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $unset: { buildId: '' } });
    const stream = await writeAndFollow(S);
    assert.equal(stream.feed.oldestPending(S), null, 'the feed still holds the write of an index no rebuild wrote');
  });

  it('(2) a stale index: the feed holds nothing of the space', async () => {
    was = await bendState(sp.d, S, { status: 'stale' });
    const stream = await writeAndFollow(S);
    assert.equal(stream.feed.oldestPending(S), null, 'the feed still holds the write of a stale index');
  });

  it('(3) an index of another form: the feed holds nothing of the space', async () => {
    was = await bendState(sp.d, S, { formKey: 'another-form' });
    const stream = await writeAndFollow(S);
    assert.equal(stream.feed.oldestPending(S), null, 'the feed still holds the write of an index of another form');
  });

  it('(4) a lease another process holds, the applied time moved past the write by that process: the feed drops what it applied', async () => {
    const { commitStream, clusterTimeNow } = await commitStreamModule();
    const { timestampOf } = await clusterTimeModule();
    was = await sp.d.col(`${S}_rdf_state`).findOne({ _id: 'state' });
    await holdLease(sp.d, S);
    await rawCollection(sp.d, `${S}_facts`).insertOne(factDoc(S, `s15fix-feed-${++written}`));
    const stream = await commitStream();
    const at = await clusterTimeNow();
    assert.equal(await stream.untilCertified(at, Date.now() + 5_000, S), true);
    // The other process applied the write: it moved the stored applied time to a time at or after it.
    await sp.d.col(`${S}_rdf_state`).updateOne({ _id: 'state' }, { $set: { appliedTs: timestampOf(stream.certified) } });
    const { followTripleIndexNow } = await import('../../server/dist/rdf/triple-index/follow.js');
    await followTripleIndexNow(S).catch(() => undefined);
    assert.equal(stream.feed.oldestPending(S), null, 'the feed still holds a write another process applied');
  });

  it('(5) a space the configuration does not have: its events are not kept', async () => {
    const ghost = 'q961-s15fix-ghost-feed';
    const { commitStream, clusterTimeNow } = await commitStreamModule();
    await rawCollection(sp.d, `${ghost}_facts`).insertOne(factDoc(ghost, 'ghost-1'));
    const stream = await commitStream();
    assert.equal(await stream.untilCertified(await clusterTimeNow(), Date.now() + 5_000, ghost), true);
    await waitFor(() => stream.feed.oldestPending(ghost) === null, 5_000, 20, 'the feed still holds the events of a space the configuration does not have');
  });
});
