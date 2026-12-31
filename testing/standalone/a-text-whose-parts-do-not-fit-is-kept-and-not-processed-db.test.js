/**
 * What a document becomes when it is processed is asked for once it is read, and a document that has no room for it stays as a file (Q-982).
 *
 * ## The rule
 *
 * An upload is asked for the parts of its text by the size of the file, before anybody has read it. How many parts a text makes is known only once it is
 * cut: each heading begins one, so a text of many short sections makes ten times as many as its size says. So the worker asks again, before it stores
 * the first part, for the parts it has made and the files that come with them (the converted text, the pictures).
 *
 *  - **No room:** nothing of the document is stored beside it, the space stays within its limit, and the job ends at once, with the limit in its error: a
 *    retry reads the same text. The file itself is kept, and processed when somebody asks for it again after there is room.
 *  - **Room:** what the space counted for the waiting text is replaced by what it became. A text whose parts were foreseen is never refused for them,
 *    also in a space that was filled meanwhile.
 *  - **Processed again:** what the document becomes takes the place of what was made of it, in one step. Until then the old parts stand with their vectors,
 *    and it is at no moment without any. So a document that is refused, cannot be read this time, gets no vectors since the model is away, or cannot be
 *    stored, can be found as before, and the run after it still asks for nothing but the difference. What it was counts once. What was made of other bytes
 *    at the same path goes first: a file that was replaced is not found by its old text.
 *  - **The record of the file** names the parts that are stored, whatever became of the run.
 *  - **A run whose file was written again meanwhile** writes no converted text and no picture over those of the run after it.
 *
 * Run: node --test testing/standalone/a-text-whose-parts-do-not-fit-is-kept-and-not-processed-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { elapse } from '../_shared/sleep.mjs';
import { isLeaseLost, revoke, seedClaim } from './_media-claim.mjs';
import { metricSeries } from './_metric-series.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { clearActEntries, seedActEntry } from './_space-act-harness.mjs';

const PICTURE = Buffer.alloc(64 * 1024, 7);
/** The service that reads a PDF: one line and `pictures` pictures, whatever it is sent. */
const reader = { fails: false, pictures: 1 };
const readerServer = http.createServer((req, res) => {
  req.resume().on('end', () => {
    res.writeHead(reader.fails ? 500 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify([
      { type: 'NarrativeText', text: 'The one line of this document.' },
      ...Array.from({ length: reader.pictures }, () => ({ type: 'Image', metadata: { image_base64: PICTURE.toString('base64'), image_mime_type: 'image/png' } })),
    ]));
  });
});
/**
 * The model that makes the vectors, for the cases whose space has some. `onCall` gets what was sent, runs while a run waits for its answer, and may give it
 * another status.
 */
const ANSWERS = 200, REFUSES = 400, IS_AWAY = 503;
/** How often a call is sent to a model that is away (`EMBED_RETRY_DELAYS_MS`, `brain/embedding.ts`). */
const TRIES = 3;
const model = { status: ANSWERS, onCall: async () => undefined };
const modelServer = http.createServer((req, res) => {
  let sent = '';
  req.setEncoding('utf8').on('data', (piece) => { sent += piece; }).on('end', async () => {
    const status = await model.onCall(sent) ?? model.status;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] }));
  });
});
/** Run `work` while each call of the model does `onCall`. */
async function whileModel(onCall, work) {
  model.onCall = onCall;
  try { return await work(); } finally { model.onCall = async () => undefined; }
}
for (const server of [readerServer, modelServer]) {
  await listenOnLoopback(server);
  // Without a database nothing here runs, and nothing closes it.
  server.unref();
}
process.env['CONVERSION_SIDECAR_URL'] = `http://127.0.0.1:${readerServer.address().port}`;
process.env['EMBEDDING_URL'] = `http://127.0.0.1:${modelServer.address().port}`;
// Before the loader is read: with a vector of the usual size the vectors would be all that counts, and these spaces make none.
process.env['EMBEDDING_DIMENSIONS'] = '4';
const { openMediaJobDoor } = await import('./_media-job-door.mjs');
const { runWorkerUntil } = await import('./_media-worker-run.mjs');

const skip = await mongoSkipReason();
const KiB = 1024, GiB = 1024 ** 3;
const SIZE = 40 * KiB;
const sentence = 'A section of a few words, which are enough to make a part of their own when a heading stands before them. '.repeat(2);
const repeated = (piece) => Array.from({ length: Math.ceil(SIZE / piece(100).length) }, (_, i) => piece(i)).join('');

/** One text of many short sections in each format the worker reads by itself, and one that is cut as its size says. */
const SECTIONS = [
  { rel: 'sections.md', mime: 'text/markdown', format: 'md', text: repeated((i) => `### Heading ${i}\n\n${sentence}\n\n`) },
  { rel: 'sections.html', mime: 'text/html', format: 'html', text: `<html><body>${repeated((i) => `<h3>Heading ${i}</h3><p>${sentence}</p>`)}</body></html>` },
];
/** A few of them: each part is one call of the model. */
const SHORT = { mime: 'text/html', format: 'html', text: `<html><body>${Array.from({ length: 12 }, (_, i) => `<h3>Heading ${i}</h3><p>${sentence}</p>`).join('')}</body></html>` };
/** Each paragraph fills one part (`DEFAULT_MAX_BODY_LENGTH`, 2,000 characters), so there are as many parts as were counted while it waited. */
const PLAIN = { rel: 'plain.md', mime: 'text/markdown', format: 'md', text: `${'word '.repeat(398)}\n\n`.repeat(20) };

describe('a document whose parts do not fit its space', { skip, timeout: 240_000 }, () => {
  let d, worker, queue, measure, storedWithoutAsking, withRoom, conversionGrowth, storeConversionResults, embedConcurrency;
  const { Collection } = createRequire(path.resolve('server/package.json'))('mongodb');
  before(async () => {
    d = await openMediaJobDoor({ suite: 'text_parts_room', media: { documentProcessing: { mode: 'ocr' } } });
    worker = await import('../../server/dist/files/media/worker.js');
    queue = await import('../../server/dist/files/media/job-queue.js');
    ({ measureSpaceFigure: measure } = await import('../../server/dist/spaces/space-figure.js'));
    ({ storedWithoutAsking, withRoom } = await import('../../server/dist/quota/space-room.js'));
    ({ conversionGrowth } = await import('../../server/dist/files/file-growth.js'));
    ({ storeConversionResults } = await import('../../server/dist/files/converters/pipeline.js'));
    ({ embedConcurrency } = await import('../../server/dist/files/converters/embed-concurrency.js'));
  });
  after(async () => {
    await d?.close();
    for (const server of [readerServer, modelServer]) {
      server.closeAllConnections();
      await new Promise((closed) => { server.close(closed); });
    }
  });

  const limit = (bytes) => d.loader.mutateConfig((cfg) => { cfg.spaces.find((s) => s.id === d.space).maxGiB = bytes / GiB; });
  const holdsNow = async () => { const { files, brain } = await measure(d.space); return files + brain; };
  const row = (id) => d.door.coll(d.space, 'files').findOne({ _id: id });
  const partsOf = (id) => d.door.coll(d.space, 'files').countDocuments({ parentFileId: id });
  const inTree = (...at) => path.join(d.dataRoot, 'files', d.space, ...at);
  const sha256 = (text) => createHash('sha256').update(text).digest('hex');
  /** Store the document as an upload leaves it, set the limit once it waits, and let the worker run. */
  const process_ = ({ rel, mime, format, text }, room, until) => d.runJob({
    rel, mime, mediaType: 'text', source: Buffer.from(text), ...(until ? { until } : {}),
    beforeWorker: async () => {
      await d.door.coll(d.space, 'media_jobs').updateOne({ _id: rel }, { $set: { resolvedFormat: format, sha256: sha256(text) } });
      // No door stored this document, so nobody asked for its room: without this the space still counts as free what it takes.
      storedWithoutAsking(d.space);
      limit(await room());
    },
  });
  /** Its next try, at once: no case here is about how long a job waits before it may run. */
  const nextTry = async (id, until) => {
    await d.door.coll(d.space, 'media_jobs').updateOne({ _id: id }, { $set: { claimableAfter: new Date(Date.now() - 1_000).toISOString() } });
    queue.markSpaceMayHaveWork(d.space);
    return (await runWorkerUntil({ worker, jobOf: d.jobOf, space: d.space, id, ...(until ? { until } : {}) })).job;
  };
  /** Somebody asks for the document to be processed again. */
  const processAgain = async (id, until) => {
    assert.equal(await queue.retryJob(d.space, id), 'ok');
    return nextTry(id, until);
  };
  /** The job failed once and is tried again by itself, or waits for the model. */
  const isTried = (job) => job?.status !== 'processing' && job?.attempts > 0;
  const waitsForModel = (job) => job?.status === 'pending' && job.outageFailures > 0;

  for (const doc of SECTIONS) {
    it(`${doc.rel}: is kept, nothing is stored beside it, and it is processed when there is room`, async () => {
      let allowed;
      const { job, abs } = await process_(doc, async () => (allowed = await holdsNow() + 20 * KiB));
      assert.equal(job.status, 'failed', `the job: ${JSON.stringify(job)}`);
      assert.match(job.lastError, /has no room for this/);
      assert.equal((await row(doc.rel)).embeddingStatus, 'failed');
      assert.equal(await partsOf(doc.rel), 0, 'parts were stored');
      assert.equal(fs.existsSync(inTree('_converted')), false, 'the converted text was stored');
      assert.equal(fs.readFileSync(abs, 'utf8'), doc.text, 'the file is not what was sent');
      assert.ok(await holdsNow() <= allowed, `${await holdsNow()} bytes in a space of ${allowed}`);

      limit(await holdsNow() + 1000 * KiB);
      const again = await processAgain(doc.rel);
      assert.equal(again.status, 'complete', `the job: ${JSON.stringify(again)}`);
      assert.ok(await partsOf(doc.rel) > 3 * (SIZE / 2000), `${await partsOf(doc.rel)} parts: the text is not cut at its headings, so it shows nothing`);
    });
  }

  it('a text that is cut as its size says is processed, also when the space was filled meanwhile', async () => {
    const { job } = await process_(PLAIN, async () => 1);
    assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
    assert.equal(await partsOf(PLAIN.rel), 20);
  });

  it('a PDF is asked for the pictures in it too', async () => {
    const pdf = { rel: 'picture.pdf', mime: 'application/pdf', format: 'pdf', text: 'a PDF of one line and one picture' };
    const { job } = await process_(pdf, async () => await holdsNow() + PICTURE.length / 2);
    assert.equal(job.status, 'failed', `the job: ${JSON.stringify(job)}`);
    assert.equal(await partsOf(pdf.rel), 0, 'parts were stored');
    assert.equal(fs.existsSync(inTree('_extracted', pdf.rel)), false, 'the picture was stored');

    limit(await holdsNow() + 1000 * KiB);
    const again = await processAgain(pdf.rel);
    assert.equal(again.status, 'complete', `the job: ${JSON.stringify(again)}`);
    assert.deepEqual(fs.readdirSync(inTree('_extracted', pdf.rel)).map((name) => fs.statSync(inTree('_extracted', pdf.rel, name)).size), [PICTURE.length]);
  });

  describe('when it is processed again', () => {
    const convertedText = (rel) => inTree('_converted', `${rel}.md`), pictures = (rel) => inTree('_extracted', rel);
    /** What was made of it: how many parts, is there a converted text, and which pictures? */
    const madeOf = async (rel) => ({
      parts: await partsOf(rel), converted: fs.existsSync(convertedText(rel)), pictures: fs.existsSync(pictures(rel)) ? fs.readdirSync(pictures(rel)) : [],
    });
    /** A document that was processed, in a space that is over its limit by now. */
    const processedThenFull = async (doc) => {
      const { job, abs } = await process_(doc, async () => await holdsNow() + 1000 * KiB);
      assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
      const made = await madeOf(doc.rel);
      assert.ok(made.parts > 0 && made.converted, `it was to have parts and a converted text, and has ${JSON.stringify(made)}`);
      limit(1);
      return { made, abs };
    };

    it('it takes the place of what it was, so a space that is full by now has room for it', async () => {
      const doc = { ...SECTIONS[1], rel: 'once-more.html' };
      const { made } = await processedThenFull(doc);
      // Earlier passages that the model refused as too long: to process the file again is what their jobs tell to do. An older version did not store the time.
      const embedJobs = d.door.coll(d.space, 'embed_jobs'), parts = [`${doc.rel}#chunk0`, `${doc.rel}#chunk1`], queuedAt = '2026-09-01T00:00:00.000Z';
      const failed = (part) => ({ _id: `file:${part}`, recordType: 'file', recordId: part, status: 'failed', attempts: 99, lastError: 'over the ceiling' });
      await embedJobs.insertMany([failed(parts[0]), { ...failed(parts[1]), queuedAt }]);
      const job = await processAgain(doc.rel);
      assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
      assert.deepEqual(await madeOf(doc.rel), made);
      assert.deepEqual(await embedJobs.find({ recordId: { $in: parts } }).toArray(), [], 'the failure of a part it replaced is still listed');
    });

    it('what was made of it stays when it becomes more than there is room for', async () => {
      const doc = { ...SECTIONS[1], rel: 'grown.html' };
      await processedThenFull(doc);
      // As if it had been cut into fewer parts then.
      await d.door.coll(d.space, 'files').deleteMany({ parentFileId: doc.rel, chunkIndex: { $gte: 3 } });
      const before = await madeOf(doc.rel);
      const job = await processAgain(doc.rel);
      assert.equal(job.status, 'failed', `the job: ${JSON.stringify(job)}`);
      assert.match(job.lastError, /has no room for this/);
      assert.deepEqual(await madeOf(doc.rel), before, 'its parts are gone, and nothing took their place');
    });

    it('what was made of it stays when it cannot be read this time', async () => {
      const doc = { rel: 'unreadable.pdf', mime: 'application/pdf', format: 'pdf', text: 'a PDF that is read once' };
      const { made } = await processedThenFull(doc);
      reader.fails = true;
      try {
        const job = await processAgain(doc.rel, isTried);
        assert.match(job.lastError, /HTTP 500/);
      } finally { reader.fails = false; }
      assert.deepEqual(await madeOf(doc.rel), made, 'its parts are gone, and nothing took their place');
    });

    it('nothing stays of other bytes that stood at its path before', async () => {
      const doc = { ...SECTIONS[1], rel: 'replaced.html' };
      const { abs } = await processedThenFull(doc);
      const text = doc.text.replaceAll('few words', 'new terms').repeat(2);
      await d.stored.pipeToStored(abs, [Buffer.from(text)]);
      await d.door.coll(d.space, 'files').updateOne({ _id: doc.rel }, { $set: { sizeBytes: text.length } });
      await d.door.coll(d.space, 'media_jobs').updateOne({ _id: doc.rel }, { $set: { sha256: sha256(text) } });
      const job = await processAgain(doc.rel);
      assert.equal(job.status, 'failed', `the job: ${JSON.stringify(job)}`);
      assert.deepEqual(await madeOf(doc.rel), { parts: 0, converted: false, pictures: [] }, 'the text of the file that was replaced can still be found');
      const { chunkCount, convertedFileId } = await row(doc.rel);
      assert.deepEqual({ chunkCount, convertedFileId }, { chunkCount: undefined, convertedFileId: undefined }, 'its record names parts that are gone');
    });

    it('what it was counts once, so what a member sends right after it finds the room that is free', async () => {
      const doc = { ...SECTIONS[1], rel: 'counted-once.html' };
      await processedThenFull(doc);
      limit(await holdsNow() + 10 * KiB);
      // By a figure begun after the first run: what that one was promised is stored, and no longer counted beside it.
      storedWithoutAsking(d.space);
      await withRoom(d.space, { files: 1 }, async () => {});
      const job = await processAgain(doc.rel);
      assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
      // The kept figure decides about what arrives, with what was promised since.
      const page = await withRoom(d.space, { files: 5 * KiB }, async () => 'taken', { arriving: true }).catch((err) => err.message);
      assert.equal(page, 'taken');
    });

    for (const [had, left] of [[1, 0], [2, 1]]) {
      it(`a picture that is no longer in it goes, with what was made of the picture and the job that was to make more: ${left} of ${had} stays`, async () => {
        const doc = { rel: `had-${had}-pictures.pdf`, mime: 'application/pdf', format: 'pdf', text: `a PDF that has ${had} pictures once` };
        const hashes = d.door.coll(d.space, 'file_hashes'), now = new Date().toISOString();
        reader.pictures = had;
        try {
          const { made } = await processedThenFull(doc);
          assert.equal(made.pictures.length, had, `fixture: ${made.pictures.join(', ')}`);
          const gone = `_extracted/${doc.rel}/${made.pictures[left]}`, stay = made.pictures.slice(0, left);
          await d.door.coll(d.space, 'files').insertOne({ _id: `${gone}#media-chunk0`, spaceId: d.space, path: `${gone}#media-chunk0`, tags: [], createdAt: now, updatedAt: now, sizeBytes: 7, parentFileId: gone, content: 'a caption' });
          await hashes.insertOne({ _id: gone, size: PICTURE.length, mtimeMs: 1, sha256: sha256('of the picture') });
          assert.ok(await d.jobOf(gone), 'fixture: the picture has no job');
          reader.pictures = left;
          const job = await processAgain(doc.rel);
          assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
          assert.deepEqual(await madeOf(doc.rel), { parts: made.parts - 1, converted: true, pictures: stay });
          assert.deepEqual([await row(gone), await row(`${gone}#media-chunk0`), await d.jobOf(gone), await hashes.findOne({ _id: gone })], [null, null, null, null],
            'its row, its caption, its job, its hash');
          for (const name of stay) assert.ok(await d.jobOf(`_extracted/${doc.rel}/${name}`), `${name} is not looked at again`);
        } finally { reader.pictures = 1; }
      });
    }

    /** Run `work`; each time jobs of `kind` are to be removed (`embed_jobs`: of the parts that went), `first` runs before that. */
    const whenJobsAreRetired = async (first, work, kind = 'embed_jobs') => {
      const real = Collection.prototype.deleteMany;
      let times = 0;
      Collection.prototype.deleteMany = async function deleteMany(...args) {
        if (this.collectionName === `${d.space}_${kind}`) { times++; await first(); }
        return real.apply(this, args);
      };
      try { return await work(); } finally {
        Collection.prototype.deleteMany = real;
        assert.ok(times > 0, 'fixture: no job was to be removed');
      }
    };

    it('a part that is queued once it is stored keeps that job, although the one it replaced had the same name', async () => {
      const { enqueueWriteEmbedJobs, EMBED_PRIORITY } = await import('../../server/dist/brain/embed-queue.js');
      const doc = { ...SHORT, rel: 'queued-at-once.html' }, part = `${doc.rel}#chunk0`;
      await processedThenFull(doc);
      const job = await whenJobsAreRetired(
        () => enqueueWriteEmbedJobs(d.space, [{ recordType: 'file', recordId: part }], { priority: EMBED_PRIORITY.write }), () => processAgain(doc.rel));
      assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
      assert.equal((await d.door.coll(d.space, 'embed_jobs').findOne({ _id: `file:${part}` }))?.status, 'pending', 'the new part gets no vector until somebody looks for parts without one');
    });

    it('its pictures are looked at also when the run fails once it has stored them: it may have been the last try', async () => {
      const doc = { rel: 'fails-late.pdf', mime: 'application/pdf', format: 'pdf', text: 'a PDF whose run fails late' };
      const { made } = await processedThenFull(doc);
      const job = await whenJobsAreRetired(() => { throw new Error('the store takes no deletion'); }, () => processAgain(doc.rel, isTried));
      assert.match(job.lastError, /the store takes no deletion/);
      assert.deepEqual(await madeOf(doc.rel), made);
      assert.ok(await d.jobOf(`_extracted/${doc.rel}/${made.pictures[0]}`), 'nobody looks at its picture');
    });

    it('but not when somebody empties the space meanwhile: a job for a picture would be left in it', async () => {
      const doc = { rel: 'emptied.pdf', mime: 'application/pdf', format: 'pdf', text: 'a PDF whose space is emptied' };
      const picture = `_extracted/${doc.rel}/${(await processedThenFull(doc)).made.pictures[0]}`;
      assert.ok(await d.jobOf(picture), 'fixture: the picture has no job');
      const claim = await seedClaim(d.space, doc.rel, { mediaType: 'text' });
      try {
        // The wipe registers once the run has stored its parts, right before the old jobs go.
        const ended = await whenJobsAreRetired(() => seedActEntry(d.loader, { localId: d.space }),
          () => storeConversionResults(d.space, doc.rel, [{ chunkIndex: 0, headingText: null, content: 'the one line' }], '# the one line',
            [{ index: 0, ext: 'png', base64: PICTURE.toString('base64'), caption: null }], { claim, replaces: true }).catch((err) => err), 'media_jobs');
        assert.equal(ended?.name, 'SpaceNotWritableError', `it ended with ${ended}`);
        assert.equal(await d.jobOf(picture), null);
      } finally {
        clearActEntries(d.loader);
        await revoke(d.space, doc.rel);
      }
    });

    describe('and its parts have vectors', () => {
      const hasVectors = (yes) => d.loader.mutateConfig((cfg) => { cfg.spaces.find((s) => s.id === d.space).meta.suppressEmbeddings = !yes; });
      before(() => hasVectors(true));
      after(() => hasVectors(false));
      const files = () => d.door.coll(d.space, 'files');
      const vectorsOf = (rel) => files().countDocuments({ parentFileId: rel, 'embedding.0': { $exists: true } });
      const stateOf = async (rel) => ({ ...await madeOf(rel), vectors: await vectorsOf(rel) });
      /** How many parts were counted as stored without a vector. */
      const countedWithout = async () => (await metricSeries('ythril_conversion_chunks_unembedded_total')).reduce((n, { value }) => n + value, 0);

      /** What can fail once its vectors are there. Each makes it fail for the document at `rel`, and answers how to end that. */
      const cannotWrite = (...at) => {
        const real = fsp.rename;
        fsp.rename = async (from, to) => {
          if (String(to).endsWith(path.join(...at))) throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' });
          return real.call(fsp, from, to);
        };
        return () => { fsp.rename = real; };
      };
      const FAILS = {
        'its parts cannot be stored': (rel) => {
          const real = Collection.prototype.insertMany;
          Collection.prototype.insertMany = async function insertMany(docs, ...rest) {
            if (docs.some((doc) => doc.parentFileId === rel)) throw new Error('the store takes no parts');
            return real.call(this, docs, ...rest);
          };
          return () => { Collection.prototype.insertMany = real; };
        },
        'its converted text cannot be written': (rel) => cannotWrite('_converted', `${rel}.md`),
        'its picture cannot be written': (rel) => cannotWrite('_extracted', rel, 'image-0.png'),
      };
      for (const [i, [what, makeFail]] of Object.entries(FAILS).entries()) {
        it(`${what}: it keeps all it has, and its next try asks for nothing but the difference`, async () => {
          const doc = { rel: `not-stored-${i}.pdf`, mime: 'application/pdf', format: 'pdf', text: `a PDF that is processed twice, ${i}` };
          await processedThenFull(doc);
          const before = await stateOf(doc.rel);
          assert.deepEqual([before.vectors, before.pictures.length], [1, 1], 'fixture: it has no vector or no picture');
          const works = makeFail(doc.rel);
          try {
            const job = await processAgain(doc.rel, isTried);
            assert.equal(job.status, 'pending', `the job: ${JSON.stringify(job)}`);
          } finally { works(); }
          assert.deepEqual(await stateOf(doc.rel), before, 'what it had is gone, and nothing took its place');
          const job = await nextTry(doc.rel);
          assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
          assert.deepEqual(await stateOf(doc.rel), before);
        });
      }

      it('a run whose file was written again while it waited for the model writes nothing over what the run after it made', async () => {
        const rel = 'written-again.pdf', now = new Date().toISOString();
        const bodyOf = (id) => ({ _id: id, spaceId: d.space, path: id, tags: [], createdAt: now, updatedAt: now, sizeBytes: 5 });
        const write = (at, text) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.writeFileSync(at, text); };
        write(inTree(rel), 'the new bytes');
        await files().insertOne({ ...bodyOf(rel), seq: 1 });
        const claim = await seedClaim(d.space, rel, { mediaType: 'text', sha256: sha256('the old bytes') });
        const beside = [convertedText(rel), path.join(pictures(rel), 'image-0.png')];
        let early;
        const lost = await whileModel(async () => {
          early = beside.filter((at) => fs.existsSync(at));
          await revoke(d.space, rel);
          await files().insertOne({ ...bodyOf(`_converted/${rel}.md`), parentFileId: rel });
          for (const at of beside) write(at, 'of the new run');
        }, () => storeConversionResults(d.space, rel, [{ chunkIndex: 0, headingText: null, content: 'the one line' }], '# of the old run',
          [{ index: 0, ext: 'png', base64: PICTURE.toString('base64'), caption: null }], { claim }).catch((err) => err));
        assert.ok(isLeaseLost(lost), `it ended with ${lost}`);
        assert.deepEqual(early, [], 'it wrote them before it had the vectors');
        assert.deepEqual(beside.map((at) => fs.readFileSync(at, 'utf8')), ['of the new run', 'of the new run']);
      });

      it('when it is stored without vectors, since the model is away, the record of the file names what is stored', async () => {
        const doc = { ...SHORT, rel: 'first-without.html' };
        model.status = IS_AWAY;
        try {
          await process_(doc, async () => await holdsNow() + 1000 * KiB, waitsForModel);
        } finally { model.status = ANSWERS; }
        const parts = await files().countDocuments({ parentFileId: doc.rel, chunkIndex: { $gte: 0 } });
        assert.ok(parts >= 12, `fixture: ${parts} parts`);
        const { chunkCount, convertedFileId } = await row(doc.rel);
        assert.deepEqual({ chunkCount, convertedFileId }, { chunkCount: parts, convertedFileId: `_converted/${doc.rel}.md` });
      });

      it('while the model is away they keep those they have, and it is complete once the model answers', async () => {
        const doc = { ...SHORT, rel: 'model-away.html' };
        const { made } = await processedThenFull(doc);
        const vectors = await vectorsOf(doc.rel);
        assert.ok(vectors >= 12, `${vectors} vectors`);
        model.status = IS_AWAY;
        try {
          await processAgain(doc.rel, waitsForModel);
        } finally { model.status = ANSWERS; }
        assert.deepEqual(await stateOf(doc.rel), { ...made, vectors }, 'they were given up for parts without any');

        const job = await nextTry(doc.rel);
        assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
        assert.equal(await vectorsOf(doc.rel), vectors);
      });

      it('and when the model goes away while they are made, they keep those they have, although some came', async () => {
        const doc = { ...SECTIONS[1], rel: 'cut-short.html' };
        await processedThenFull(doc);
        const before = await stateOf(doc.rel);
        const atOnce = embedConcurrency(d.loader.getEmbeddingConfig());
        assert.ok(before.vectors > 3 * atOnce, `fixture: ${before.vectors} parts, and ${atOnce} calls at one moment`);
        // As many parts as run at one moment are refused at every try, so the run sends no more. Those that it sent meanwhile are answered after that.
        const refused = new Set(), answered = new Set();
        let refusals = 0, isAway;
        const allRefused = new Promise((resolve) => { isAway = resolve; });
        await whileModel(async (part) => {
          if (refused.has(part) || refused.size < atOnce) {
            refused.add(part);
            if (++refusals === atOnce * TRIES) isAway();
            return IS_AWAY;
          }
          answered.add(part);
          await allRefused;
          await elapse(300, 'simulated latency: the run hears of the last refusal before this answer');
          return ANSWERS;
        }, () => processAgain(doc.rel, waitsForModel));
        assert.ok(answered.size > 0 && answered.size < atOnce, `fixture: ${answered.size} vectors came beside ${refused.size} refused parts`);
        assert.deepEqual(await stateOf(doc.rel), before, 'they were given up for a set of which most have no vector');
      });

      it('a model that refuses every new one leaves them as they are, and also what the record of the file says of them', async () => {
        const doc = { ...SHORT, rel: 'model-refuses.html' };
        await processedThenFull(doc);
        // As if it had been cut into fewer parts then, in a space that has room for more.
        await files().deleteMany({ parentFileId: doc.rel, chunkIndex: { $gte: 3 } });
        await files().updateOne({ _id: doc.rel }, { $set: { chunkCount: 3 } });
        limit(await holdsNow() + 1000 * KiB);
        const said = async () => ({ ...await stateOf(doc.rel), chunkCount: (await row(doc.rel)).chunkCount, countedWithout: await countedWithout() });
        const before = await said();
        model.status = REFUSES;
        try {
          const job = await processAgain(doc.rel, isTried);
          assert.match(job.lastError, /failed to embed/);
        } finally { model.status = ANSWERS; }
        assert.deepEqual(await said(), before, 'they were given up for parts without any, or the record or the counter speaks of parts that are not stored');
      });

      it('it can be found as before while the new ones are made, so a run that ends there has taken nothing', async () => {
        const doc = { ...SHORT, rel: 'meanwhile.html' };
        const { made } = await processedThenFull(doc);
        const seen = new Set();
        const job = await whileModel(async () => { seen.add(await partsOf(doc.rel)); }, () => processAgain(doc.rel));
        assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
        assert.deepEqual([...seen], [made.parts], 'how many parts it had whenever the model was asked');
      });

      it('and they were shorter, since another model made them: the difference is asked for', async () => {
        const doc = { ...SHORT, rel: 'other-model.html' };
        await processedThenFull(doc);
        const chunks = await files().find({ parentFileId: doc.rel, chunkIndex: { $gte: 0 } }).toArray();
        const adds = async () => {
          const { brain, replaced } = await conversionGrowth(d.space, doc.rel, 'html', { chunks, convertedMarkdown: null, extractedImages: [] });
          return brain - (await replaced()).brain;
        };
        const before = await adds();
        await files().updateMany({ parentFileId: doc.rel, chunkIndex: { $gte: 0 } }, { $set: { embedding: [0.1] } });
        // Three of the four numbers of each vector are new, and each number of a list takes 11 bytes in the database.
        assert.equal(await adds() - before, chunks.length * 3 * 11);
      });
    });
  });
});
