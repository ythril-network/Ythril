/**
 * A flood of open-write markers that have all ended does not hold a space's index back (Q-961 S15 fix round 6, finding S1;
 * `server/src/rdf/triple-index/open-writes.ts` `timeWithNoWriteOpen`, `readMarkers`).
 *
 * ## The rule (ticket Q-961)
 *
 * Every acknowledged write is in every answer, and the star path answers it once the follower has applied it. A follower run cuts its end time back to just below
 * every marker whose span holds it. When no marker is open, the run reaches the stream's certified time, whatever the markers' number.
 *
 * ## The defect it prevents
 *
 * Writers at 50 a second, each write several tens of milliseconds long, overlap for good: no time stands between two writes, so the run ends where it began and
 * removes no marker (a marker is removed once the index's applied time stands past its end). After a minute of that there are more markers than one read takes
 * (`MARKERS_MAX`, 1 000). A read that hit the limit answered the applied time ("it cannot know the markers it did not read"), and the markers above it were not
 * removed either, so once the writers stopped the run still ended at the applied time until each marker was old enough to be taken as abandoned (twice the
 * longest write: 90 s). Every star query of the space was sent to the records for that long, and a writer at 20 a second that started right after, on the same
 * space, was held back as well (fix round 5's soak: `index:lagging` for 137 of 137 draws).
 *
 * ## The cases
 *
 * 1. **Ended markers beyond one read's limit cut nothing.** `MARKERS_MAX + 100` markers that all ended above the applied time, none open: the time a run may end at is
 *    the certified time it asked for.
 * 2. **One follower run applies a write that landed after the flood and removes the flood.** The same markers, and a record written after them: the index holds the record
 *    after a run, and the next run removes the markers.
 * 3. **An open marker among the flood still holds the run back** (control): the run ends below it.
 *
 * Run: a Mongo the harness accepts, npm run build:server, then
 *      node --test testing/standalone/a-flood-of-ended-write-markers-does-not-hold-the-index-back-db.test.js
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openStarSpace } from './_star-evaluator.mjs';
import { entityDoc, followUntilReady, landAll } from './_triple-index-read.mjs';
import { rawCollection } from './_star-path.mjs';

const skip = await mongoSkipReason();
const S = 'q961-r6-flood';
let sp;

const state = () => rawCollection(sp.d, `${S}_rdf_state`);
const modules = async () => ({
  stream: await import('../../server/dist/rdf/triple-index/commit-stream.js'),
  open: await import('../../server/dist/rdf/triple-index/open-writes.js'),
  follow: await import('../../server/dist/rdf/triple-index/follow.js'),
});
const clearMarkers = () => state().deleteMany({ _id: { $regex: '^open:' } });
const markerCount = () => state().countDocuments({ _id: { $regex: '^open:' } });

/** `n` markers whose spans stand between `from` and `from + 2`, all ended (`open`: the last one is not). */
async function plantMarkers(n, from, { open = false } = {}) {
  const { stream } = await modules();
  const docs = Array.from({ length: n }, (_, i) => ({
    _id: `open:flood-${i}`, ts: stream.timestampOf(from + 1n), ...(open && i === n - 1 ? {} : { ended: stream.timestampOf(from + 2n) }),
  }));
  await state().insertMany(docs);
}

describe('a flood of ended write markers does not hold the index back', { skip }, () => {
  before(async () => { sp = await openStarSpace('q961-r6-flood', S); });
  after(async () => { await sp?.d.close(); });
  beforeEach(async () => { await followUntilReady(sp.d, S); await clearMarkers(); });

  it('(1) more ended markers than one read takes cut nothing: the run may end at the time it asked for', async () => {
    const { stream, open } = await modules();
    const applied = stream.timeOf((await state().findOne({ _id: 'state' })).appliedTs);
    await plantMarkers((open.MARKER_PAGE ?? open.MARKERS_MAX) + 100, applied);
    const upTo = applied + 10n;
    const { at, cutBy } = await open.timeWithNoWriteOpen(S, upTo, applied);
    assert.equal(at, upTo, `the run ends at ${upTo}, not at the applied time ${applied}: it ended at ${at}`);
    assert.deepEqual(cutBy, [], 'no marker cut the run');
  });

  it('(2) a record written after the flood is in the index after one run, and the next run removes the flood', async () => {
    const { stream, open, follow } = await modules();
    const applied = stream.timeOf((await state().findOne({ _id: 'state' })).appliedTs);
    await plantMarkers((open.MARKER_PAGE ?? open.MARKERS_MAX) + 100, applied);
    await landAll(sp.d, S, [['entities', entityDoc(S, 'r6-flood-after', 'R6 flood after', 'product', { productPropertyTextual1: 'r6flood' })]]);
    await follow.followTripleIndexNow(S);
    const after = stream.timeOf((await state().findOne({ _id: 'state' })).appliedTs);
    assert.ok(after > applied + 2n, `the applied time moved past the flood's ends (${applied} -> ${after})`);
    assert.equal(await sp.d.col(`${S}_rdf_records`).countDocuments({ _id: 'entity:r6-flood-after' }), 1, 'the index holds the record written after the flood');
    await follow.followTripleIndexNow(S);
    assert.equal(await markerCount(), 0, 'the markers that ended below the applied time are removed');
  });

  it('(3) control: an open marker among the flood holds the run back', async () => {
    const { stream, open } = await modules();
    const applied = stream.timeOf((await state().findOne({ _id: 'state' })).appliedTs);
    await plantMarkers((open.MARKER_PAGE ?? open.MARKERS_MAX) + 100, applied, { open: true });
    const { at } = await open.timeWithNoWriteOpen(S, applied + 10n, applied);
    assert.equal(at, applied, 'the run ends at the applied time: the open marker\'s span holds every time above it');
  });
});
