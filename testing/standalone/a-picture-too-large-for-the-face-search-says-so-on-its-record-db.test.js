/**
 * A picture that is too large to be searched for faces: what does its record say, and how often is it tried?
 *
 * ## The rule (Q-1031)
 *
 *  - The job does the rest of its work and ends `complete` after one run. The same bytes would be refused again, so nothing tries again by itself.
 *  - The file's record says in `mediaJobError` that the picture was not searched for faces, with its size and the limit. A log line alone is not
 *    seen by the person whose photo has no faces.
 *  - A later run that searches the picture takes the reason off the record.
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
import { listenOnLoopback } from '../_shared/local-server.mjs';

const skip = await mongoSkipReason();

const CAPTION = 'a red rectangle';
/** What reading 60 x 40 pixels of three values takes as an ordinary JPEG. */
const ONCE = 60 * 40 * 3;

describe('a picture that is too large to be searched for faces', { skip }, () => {
  let vision, door, picture, queue, worker;
  let captions = 0;

  before(async () => {
    vision = await listenOnLoopback(http.createServer((req, res) => {
      req.resume();
      req.on('end', () => {
        captions++;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: { content: CAPTION } }));
      });
    }));
    door = await openMediaJobDoor({ suite: 'facelimit', faces: true, visionUrl: vision.url });
    picture = await import('../../server/dist/files/media/face-picture.js');
    queue = await import('../../server/dist/files/media/job-queue.js');
    worker = await import('../../server/dist/files/media/worker.js');
  });
  after(async () => { await door?.close(); await vision?.close(); });
  afterEach(() => { picture.setFacePictureLimitsForTest(null); captions = 0; });

  const pictureAs = (format) => sharp({ create: { width: 60, height: 40, channels: 3, background: { r: 200, g: 20, b: 20 } } }).toFormat(format).toBuffer();
  const row = (id) => door.door.coll(door.space, 'files').findOne({ _id: id });
  const captionOf = async (id) => (await row(`${id}#media-chunk0`))?.content;

  it('the job ends complete after one run, with the caption stored and the reason on the record', async () => {
    picture.setFacePictureLimitsForTest({ bytes: ONCE });
    const { job } = await door.runJob({ rel: 'photos/large.avif', mime: 'image/avif', mediaType: 'image', source: await pictureAs('avif') });
    const { embeddingStatus, mediaJobError } = await row('photos/large.avif');
    assert.deepEqual([job.status, job.attempts, captions], ['complete', 1, 1], 'the job is not done, or it was tried more than once');
    assert.equal(embeddingStatus, 'complete');
    assert.match(mediaJobError ?? 'no reason', /^Not searched for faces: .*60 x 40 pixels.*limit/);
    assert.equal(await captionOf('photos/large.avif'), CAPTION, 'the rest of the analysis was not done');

    const same = await door.runJob({ rel: 'photos/same-size.jpg', mime: 'image/jpeg', mediaType: 'image', source: await pictureAs('jpeg') });
    assert.equal(same.job.status, 'complete');
    assert.equal((await row('photos/same-size.jpg')).mediaJobError, undefined, 'a JPEG of the same size is within the limit');
  });

  it('a later run that searches the picture takes the reason off the record', async () => {
    const id = 'photos/later.avif';
    picture.setFacePictureLimitsForTest({ bytes: ONCE });
    await door.runJob({ rel: id, mime: 'image/avif', mediaType: 'image', source: await pictureAs('avif') });
    assert.ok((await row(id)).mediaJobError, 'the first run left no reason, so the case shows nothing');

    picture.setFacePictureLimitsForTest(null);
    assert.equal(await queue.retryJob(door.space, id), 'ok');
    const { job } = await runWorkerUntil({ worker, jobOf: door.jobOf, space: door.space, id });
    assert.equal(job.status, 'complete');
    const { embeddingStatus, mediaJobError } = await row(id);
    assert.deepEqual([embeddingStatus, mediaJobError], ['complete', undefined]);
  });
});
