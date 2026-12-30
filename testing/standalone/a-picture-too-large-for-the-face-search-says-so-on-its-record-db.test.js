/**
 * A picture that is too large to be searched for faces: what does its record say, and how often is it tried?
 *
 * ## The rule (Q-1031)
 *
 *  - The job does the rest of its work and ends `complete` after one run. The same bytes would be refused again, so nothing tries again by itself.
 *  - The file's record says in `mediaJobError` that the picture was not searched for faces, with its size and the limit. A log line alone is not
 *    seen by the person whose photo has no faces.
 *  - What stands there is about the last run. The next run takes it off when it starts, whoever queued it: a retry, or a link that was changed. So
 *    it goes when the picture is searched, a run that ends for another reason leaves only that one, and a run that dies half way leaves nothing old.
 *    A run that cannot take it off is tried again. The same holds for the error of a picture whose job had failed.
 *
 * A whole job over a real file and a real worker; only the vision endpoint is a stub. The limit is set by the test, so the picture is small. It is an
 * AVIF beside a JPEG of the same size, because the limit is about the memory a format needs and not about the size of the picture.
 *
 * Run: node --test testing/standalone/a-picture-too-large-for-the-face-search-says-so-on-its-record-db.test.js
 * (requires a prior `npm run build:server` and the test MongoDB; YTHRIL_TEST_MONGO_PORT names a non-default one)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import sharp from 'sharp';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openMediaJobDoor } from './_media-job-door.mjs';
import { runWorkerUntil } from './_media-worker-run.mjs';
import { driverWriteFailures, failWrites } from './_write-faults.mjs';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { waitFor } from '../_shared/wait-for.mjs';

const skip = await mongoSkipReason();

const CAPTION = 'a red rectangle';
/** What reading 60 x 40 pixels of three values takes as an ordinary JPEG. */
const ONCE = 60 * 40 * 3;
const LONG_AGO = '2026-01-01T00:00:00.000Z';
const REFUSED = /^Not searched for faces: .*60 x 40 pixels.*limit/;

describe('a picture that is too large to be searched for faces', { skip }, () => {
  let vision, door, picture, queue, worker;
  let captions = 0;
  const caption = (res, content = CAPTION) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: { content } }));
  };
  /** What the vision endpoint does with a request. */
  let answer = caption;

  before(async () => {
    vision = await listenOnLoopback(http.createServer((req, res) => {
      req.resume();
      req.on('end', () => { captions++; answer(res); });
    }));
    door = await openMediaJobDoor({ suite: 'facelimit', faces: true, visionUrl: vision.url });
    picture = await import('../../server/dist/files/media/face-picture.js');
    queue = await import('../../server/dist/files/media/job-queue.js');
    worker = await import('../../server/dist/files/media/worker.js');
  });
  after(async () => { await door?.close(); await vision?.close(); });
  afterEach(() => { picture.setFacePictureLimitsForTest(null); captions = 0; answer = caption; });

  const pictureAs = (format) => sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 200, g: 20, b: 20 } } }).toFormat(format).toBuffer();
  const row = (id) => door.door.coll(door.space, 'files').findOne({ _id: id });
  const captionOf = async (id) => (await row(`${id}#media-chunk0`))?.content;
  const jobs = () => door.door.coll(door.space, 'media_jobs');
  const said = async (id) => { const { embeddingStatus, mediaJobError } = await row(id); return [embeddingStatus, mediaJobError]; };

  /** A picture whose first run was refused for its size. The limit is off again. */
  async function refused(id) {
    picture.setFacePictureLimitsForTest({ bytes: ONCE });
    await door.runJob({ rel: id, mime: 'image/avif', mediaType: 'image', source: await pictureAs('avif') });
    assert.match((await row(id)).mediaJobError ?? 'no reason', REFUSED, 'the first run left no reason, so the case shows nothing');
    picture.setFacePictureLimitsForTest(null);
  }
  /** As a change of the picture's links does it: this door does not know whether anything changed, and touches no record. */
  const queueAgain = (id) => queue.enqueueMediaJob(door.space, id, 'image/avif', 'image');
  const run = async (id, whileRunning) => (await runWorkerUntil({ worker, jobOf: door.jobOf, space: door.space, id, whileRunning })).job;
  /** The one run the job still has fails: the model has no words for the picture. */
  async function failing(id) {
    await queueAgain(id);
    await jobs().updateOne({ _id: id }, { $set: { attempts: 2 } });
    answer = (res) => caption(res, '');
    assert.equal((await run(id)).status, 'failed', 'fixture: the job did not fail');
    answer = caption;
  }

  it('the job ends complete after one run, with the caption stored and the reason on the record', async () => {
    picture.setFacePictureLimitsForTest({ bytes: ONCE });
    const { job } = await door.runJob({ rel: 'photos/large.avif', mime: 'image/avif', mediaType: 'image', source: await pictureAs('avif') });
    const [embeddingStatus, reason] = await said('photos/large.avif');
    assert.deepEqual([job.status, job.attempts, captions], ['complete', 1, 1], 'the job is not done, or it was tried more than once');
    assert.equal(embeddingStatus, 'complete');
    assert.match(reason ?? 'no reason', REFUSED);
    assert.equal(await captionOf('photos/large.avif'), CAPTION, 'the rest of the analysis was not done');

    const same = await door.runJob({ rel: 'photos/same-size.jpg', mime: 'image/jpeg', mediaType: 'image', source: await pictureAs('jpeg') });
    assert.equal(same.job.status, 'complete');
    assert.equal((await row('photos/same-size.jpg')).mediaJobError, undefined, 'a JPEG of the same size is within the limit');
  });

  it('a later run that searches the picture takes the reason off the record, whoever queued it', async () => {
    for (const [who, queued] of [
      ['a-retry', async (id) => assert.equal(await queue.retryJob(door.space, id), 'ok')],
      ['a-changed-link', queueAgain],
    ]) {
      const id = `photos/${who}.avif`;
      await refused(id);
      await queued(id);
      assert.equal((await run(id)).status, 'complete');
      assert.deepEqual(await said(id), ['complete', undefined], who);
    }
  });

  it('a later run that fails leaves its own reason and nothing of the old one', async () => {
    const id = 'photos/fails-later.avif';
    await refused(id);
    await failing(id);
    const [embeddingStatus, reason] = await said(id);
    assert.equal(embeddingStatus, 'failed');
    assert.match(reason ?? 'no reason', /caption/);
    assert.doesNotMatch(reason, /faces/);
  });

  it('a run that does its work takes the error of the failed one before it off the record', async () => {
    const id = 'photos/failed-before.avif';
    await refused(id);
    await failing(id);
    await queueAgain(id);
    assert.equal((await run(id)).status, 'complete');
    assert.deepEqual(await said(id), ['complete', undefined]);
  });

  it('a run that cannot take the old reason off is tried again, and the reason goes then', async () => {
    const id = 'photos/start-fails.avif';
    await refused(id);
    await queueAgain(id);
    const files = door.door.coll(door.space, 'files');
    const { storeGone } = await driverWriteFailures('ythril_harness_facelimit');
    const faults = failWrites(Object.getPrototypeOf(files), ['updateMany']);
    let first;
    try {
      faults.fail('updateMany', files.collectionName, storeGone.single);   // the first write of the run about its file
      const until = (job) => job?.attempts === 1 && job.status !== 'processing';
      first = (await runWorkerUntil({ worker, jobOf: door.jobOf, space: door.space, id, until })).job;
      assert.equal(faults.fired('updateMany', files.collectionName), 1, 'fixture: the write at the start of the run did not fail');
    } finally { faults.restore(); }
    assert.equal(first.status, 'pending', `the run went on to its end, and the record says ${JSON.stringify(await said(id))}`);
    await jobs().updateOne({ _id: id }, { $set: { claimableAfter: null } });
    queue.markSpaceMayHaveWork(door.space);
    assert.equal((await run(id)).status, 'complete');
    assert.deepEqual(await said(id), ['complete', undefined]);
  });

  it('a run that dies half way leaves no old reason, and the run that takes the job up says what it did itself', async () => {
    for (const [ends, limits, outcome] of [['searched', null, /^nothing$/], ['refused-again', { bytes: ONCE }, REFUSED]]) {
      const id = `photos/dies-then-${ends}.avif`;
      await refused(id);
      picture.setFacePictureLimitsForTest(limits);
      await queueAgain(id);
      const called = Promise.withResolvers();
      answer = (res) => { answer = caption; called.resolve(res); };
      let half;
      const job = await run(id, async () => {
        const res = await called.promise;
        half = await said(id);
        const { claimToken } = await door.jobOf(id);
        // No word from the run for long enough: the sweep gives its job to the next one. In a loop, because a beat of the run may still be on its way.
        await waitFor(async () => {
          await jobs().updateOne({ _id: id, claimToken }, { $set: { progressAt: LONG_AGO } });
          await queue.resetStalledJobs([door.space], 60_000);
          return (await door.jobOf(id)).claimToken !== claimToken;
        }, 10_000, 50, 'the job of the dead run was not given to another one');
        caption(res);
      });
      assert.equal(job.status, 'complete');
      assert.deepEqual(half, ['processing', undefined], `${ends}: the record of a picture whose run is on its way still says what an older run did`);
      const [embeddingStatus, reason] = await said(id);
      assert.equal(embeddingStatus, 'complete', ends);
      assert.match(reason ?? 'nothing', outcome, ends);
    }
  });
});
