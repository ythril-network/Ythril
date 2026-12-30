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
 *  - **Processed again:** what the document becomes takes the place of what was made of it. That stays until the new parts are ready to be stored and have
 *    room, so a document that is refused, cannot be read this time, or gets no vectors since the model is away, can be found as before; and the run after
 *    it still asks for nothing but the difference. The room of what goes is kept for what comes. What was made of other bytes at the same path goes first:
 *    a file that was replaced is not found by its old text.
 *
 * Run: node --test testing/standalone/a-text-whose-parts-do-not-fit-is-kept-and-not-processed-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { listenOnLoopback } from '../_shared/local-server.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';

const PICTURE = Buffer.alloc(64 * 1024, 7);
/** The service that reads a PDF: one line and one picture, whatever it is sent. */
const reader = { fails: false };
const readerServer = http.createServer((req, res) => {
  req.resume().on('end', () => {
    res.writeHead(reader.fails ? 500 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify([
      { type: 'NarrativeText', text: 'The one line of this document.' },
      { type: 'Image', metadata: { image_base64: PICTURE.toString('base64'), image_mime_type: 'image/png' } },
    ]));
  });
});
/** The model that makes the vectors, for the cases whose space has some. `onCall` runs while a run waits for its answer. */
const ANSWERS = 200, REFUSES = 400, IS_AWAY = 503;
const model = { status: ANSWERS, onCall: async () => {} };
const modelServer = http.createServer((req, res) => {
  req.resume().on('end', async () => {
    await model.onCall();
    res.writeHead(model.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] }));
  });
});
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
  let d, worker, queue, measure, storedWithoutAsking, withRoom, conversionGrowth;
  before(async () => {
    d = await openMediaJobDoor({ suite: 'text_parts_room', media: { documentProcessing: { mode: 'ocr' } } });
    worker = await import('../../server/dist/files/media/worker.js');
    queue = await import('../../server/dist/files/media/job-queue.js');
    ({ measureSpaceFigure: measure } = await import('../../server/dist/spaces/space-figure.js'));
    ({ storedWithoutAsking, withRoom } = await import('../../server/dist/quota/space-room.js'));
    ({ conversionGrowth } = await import('../../server/dist/files/file-growth.js'));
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
  const process_ = ({ rel, mime, format, text }, room) => d.runJob({
    rel, mime, mediaType: 'text', source: Buffer.from(text),
    beforeWorker: async () => {
      await d.door.coll(d.space, 'media_jobs').updateOne({ _id: rel }, { $set: { resolvedFormat: format, sha256: sha256(text) } });
      // No door stored this document, so nobody asked for its room: without this the space still counts as free what it takes.
      storedWithoutAsking(d.space);
      limit(await room());
    },
  });
  const runUntil = async (id, until) => (await runWorkerUntil({ worker, jobOf: d.jobOf, space: d.space, id, ...(until ? { until } : {}) })).job;
  /** Somebody asks for the document to be processed again. */
  const processAgain = async (id, until) => {
    assert.equal(await queue.retryJob(d.space, id), 'ok');
    return runUntil(id, until);
  };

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
    /** What was made of it: how many parts, and is there a converted text? */
    const madeOf = async (rel) => ({ parts: await partsOf(rel), converted: fs.existsSync(inTree('_converted', `${rel}.md`)) });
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
      const job = await processAgain(doc.rel);
      assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
      assert.deepEqual(await madeOf(doc.rel), made);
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
        const job = await processAgain(doc.rel, (row) => row?.status !== 'processing' && row?.attempts > 0);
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
      assert.deepEqual(await madeOf(doc.rel), { parts: 0, converted: false }, 'the text of the file that was replaced can still be found');
    });

    it('the room of what was made of it is not given away before the new parts are stored', async () => {
      const doc = { ...SECTIONS[1], rel: 'between.html' };
      await processedThenFull(doc);
      assert.equal(await queue.retryJob(d.space, doc.rel), 'ok');
      limit(await holdsNow() + 4 * KiB);
      // Once the old parts are gone, somebody else saves half as much as they took.
      const somebodyElse = AsyncLocalStorage.snapshot();
      const { Collection } = createRequire(path.resolve('server/package.json'))('mongodb');
      const real = Collection.prototype.deleteMany;
      let answer;
      Collection.prototype.deleteMany = async function deleteMany(...args) {
        const done = await real.apply(this, args);
        if (answer === undefined && await partsOf(doc.rel) === 0) {
          answer = 'asked';
          answer = await somebodyElse(() => withRoom(d.space, { files: 60 * KiB }, async () => 'taken')).catch((err) => err.name);
        }
        return done;
      };
      let job;
      try { job = await runUntil(doc.rel); } finally { Collection.prototype.deleteMany = real; }
      assert.equal(answer, 'QuotaError', 'a save took the room the new parts need (nothing: the old parts were never gone)');
      assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
    });

    describe('and its parts have vectors', () => {
      const hasVectors = (yes) => d.loader.mutateConfig((cfg) => { cfg.spaces.find((s) => s.id === d.space).meta.suppressEmbeddings = !yes; });
      before(() => hasVectors(true));
      after(() => hasVectors(false));
      const files = () => d.door.coll(d.space, 'files');
      const vectorsOf = (rel) => files().countDocuments({ parentFileId: rel, 'embedding.0': { $exists: true } });

      it('while the model is away they keep those they have, and it is complete once the model answers', async () => {
        const doc = { ...SHORT, rel: 'model-away.html' };
        const { made } = await processedThenFull(doc);
        const vectors = await vectorsOf(doc.rel);
        assert.ok(vectors >= 12, `${vectors} vectors`);
        model.status = IS_AWAY;
        try {
          await processAgain(doc.rel, (job) => job?.status === 'pending' && job.outageFailures > 0);
        } finally { model.status = ANSWERS; }
        assert.deepEqual({ ...await madeOf(doc.rel), vectors: await vectorsOf(doc.rel) }, { ...made, vectors }, 'they were given up for parts without any');

        await d.door.coll(d.space, 'media_jobs').updateOne({ _id: doc.rel }, { $set: { claimableAfter: new Date(Date.now() - 1_000).toISOString() } });
        queue.markSpaceMayHaveWork(d.space);
        const job = await runUntil(doc.rel);
        assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
        assert.equal(await vectorsOf(doc.rel), vectors);
      });

      it('a model that refuses every new one leaves them as they are, and also what the record of the file says of them', async () => {
        const doc = { ...SHORT, rel: 'model-refuses.html' };
        await processedThenFull(doc);
        // As if it had been cut into fewer parts then, in a space that has room for more.
        await files().deleteMany({ parentFileId: doc.rel, chunkIndex: { $gte: 3 } });
        await files().updateOne({ _id: doc.rel }, { $set: { chunkCount: 3 } });
        limit(await holdsNow() + 1000 * KiB);
        const stateOf = async () => ({ ...await madeOf(doc.rel), vectors: await vectorsOf(doc.rel), chunkCount: (await row(doc.rel)).chunkCount });
        const before = await stateOf();
        model.status = REFUSES;
        try {
          const job = await processAgain(doc.rel, (job) => job?.status !== 'processing' && job?.attempts > 0);
          assert.match(job.lastError, /failed to embed/);
        } finally { model.status = ANSWERS; }
        assert.deepEqual(await stateOf(), before, 'they were given up for parts without any, or the record speaks of parts that are not stored');
      });

      it('it can be found as before while the new ones are made, so a run that ends there has taken nothing', async () => {
        const doc = { ...SHORT, rel: 'meanwhile.html' };
        const { made } = await processedThenFull(doc);
        const seen = new Set();
        model.onCall = async () => { seen.add(await partsOf(doc.rel)); };
        try {
          const job = await processAgain(doc.rel);
          assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
        } finally { model.onCall = async () => {}; }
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
