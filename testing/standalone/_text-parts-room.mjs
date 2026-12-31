/**
 * A space whose documents are processed by the real worker, for the tests that ask what a document becomes when there is or is not room for it, and what
 * stays of it when it is processed again (Q-982).
 *
 * ## Why this is a module
 *
 * Three files ask that: `a-text-whose-parts-do-not-fit-is-kept-and-not-processed-db` of a document that is processed for the first time,
 * `a-document-that-is-processed-again-takes-the-place-of-what-it-was-db` of one that was processed before, and
 * `a-text-keeps-its-vectors-until-the-new-ones-are-stored-db` of one in a space that makes vectors. Each runs in a process of its own, so each has these
 * services of its own.
 *
 * It takes the place of two services: the one that reads a PDF ({@link reader}) and the model that makes the vectors ({@link model}). The worker, the
 * queue and the database are the real ones. Both addresses are set before the server's loader is read, so a test imports this module at its top.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { listenOnLoopback } from '../_shared/local-server.mjs';

export const PICTURE = Buffer.alloc(64 * 1024, 7);
/** The service that reads a PDF: one line and `pictures` pictures, whatever it is sent. */
export const reader = { fails: false, pictures: 1 };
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
export const ANSWERS = 200, REFUSES = 400, IS_AWAY = 503;
/** How often a call is sent to a model that is away (`EMBED_RETRY_DELAYS_MS`, `brain/embedding.ts`). */
export const TRIES = 3;
export const model = { status: ANSWERS, onCall: async () => undefined };
const modelServer = http.createServer((req, res) => {
  let sent = '';
  req.setEncoding('utf8').on('data', (piece) => { sent += piece; }).on('end', async () => {
    const status = await model.onCall(sent) ?? model.status;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ embedding: [0.1, 0.2, 0.3, 0.4] }] }));
  });
});
/** Run `work` while each call of the model does `onCall`. */
export async function whileModel(onCall, work) {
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

export const KiB = 1024;
const GiB = 1024 ** 3;
export const SIZE = 40 * KiB;
const sentence = 'A section of a few words, which are enough to make a part of their own when a heading stands before them. '.repeat(2);
const repeated = (piece) => Array.from({ length: Math.ceil(SIZE / piece(100).length) }, (_, i) => piece(i)).join('');

/** One text of many short sections in each format the worker reads by itself, and one that is cut as its size says. */
export const SECTIONS = [
  { rel: 'sections.md', mime: 'text/markdown', format: 'md', text: repeated((i) => `### Heading ${i}\n\n${sentence}\n\n`) },
  { rel: 'sections.html', mime: 'text/html', format: 'html', text: `<html><body>${repeated((i) => `<h3>Heading ${i}</h3><p>${sentence}</p>`)}</body></html>` },
];
/** A few of them: each part is one call of the model. */
export const SHORT = { mime: 'text/html', format: 'html', text: `<html><body>${Array.from({ length: 12 }, (_, i) => `<h3>Heading ${i}</h3><p>${sentence}</p>`).join('')}</body></html>` };
/** Each paragraph fills one part (`DEFAULT_MAX_BODY_LENGTH`, 2,000 characters), so there are as many parts as were counted while it waited. */
export const PLAIN = { rel: 'plain.md', mime: 'text/markdown', format: 'md', text: `${'word '.repeat(398)}\n\n`.repeat(20) };

/** The driver's class whose methods a test replaces for a while. */
export const { Collection } = createRequire(path.resolve('server/package.json'))('mongodb');
export const sha256 = (text) => createHash('sha256').update(text).digest('hex');
/** The job failed once and is tried again by itself, or waits for the model. */
export const isTried = (job) => job?.status !== 'processing' && job?.attempts > 0;
export const waitsForModel = (job) => job?.status === 'pending' && job.outageFailures > 0;

/**
 * Open the space on the harness database of `suite`, and answer what a case asks of it. Call from `before()`, and its `close` from `after()`.
 *
 * @param {{ suite: string }} o
 */
export async function openTextPartsRoom({ suite }) {
  const d = await openMediaJobDoor({ suite, media: { documentProcessing: { mode: 'ocr' } } });
  const worker = await import('../../server/dist/files/media/worker.js');
  const queue = await import('../../server/dist/files/media/job-queue.js');
  const { measureSpaceFigure: measure } = await import('../../server/dist/spaces/space-figure.js');
  const { storedWithoutAsking } = await import('../../server/dist/quota/space-room.js');

  const limit = (bytes) => d.loader.mutateConfig((cfg) => { cfg.spaces.find((s) => s.id === d.space).maxGiB = bytes / GiB; });
  const holdsNow = async () => { const { files, brain } = await measure(d.space); return files + brain; };
  const row = (id) => d.door.coll(d.space, 'files').findOne({ _id: id });
  const partsOf = (id) => d.door.coll(d.space, 'files').countDocuments({ parentFileId: id });
  const inTree = (...at) => path.join(d.dataRoot, 'files', d.space, ...at);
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

  const close = async () => {
    await d.close();
    for (const server of [readerServer, modelServer]) {
      server.closeAllConnections();
      await new Promise((closed) => { server.close(closed); });
    }
  };
  return {
    d, limit, holdsNow, row, partsOf, inTree, process_, processAgain, nextTry, convertedText, pictures, madeOf, processedThenFull, close,
  };
}
