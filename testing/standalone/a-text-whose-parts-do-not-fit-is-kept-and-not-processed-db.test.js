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
 *
 * Run: node --test testing/standalone/a-text-whose-parts-do-not-fit-is-kept-and-not-processed-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { mongoSkipReason } from './_mongo-harness.mjs';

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
/** Each paragraph fills one part (`DEFAULT_MAX_BODY_LENGTH`, 2,000 characters), so there are as many parts as were counted while it waited. */
const PLAIN = { rel: 'plain.md', mime: 'text/markdown', format: 'md', text: `${'word '.repeat(398)}\n\n`.repeat(20) };

describe('a document whose parts do not fit its space', { skip, timeout: 240_000 }, () => {
  let d, worker, queue, measure;
  before(async () => {
    d = await openMediaJobDoor({ suite: 'text_parts_room' });
    worker = await import('../../server/dist/files/media/worker.js');
    queue = await import('../../server/dist/files/media/job-queue.js');
    ({ measureSpaceFigure: measure } = await import('../../server/dist/spaces/space-figure.js'));
  });
  after(async () => { await d?.close(); });

  const limit = (bytes) => d.loader.mutateConfig((cfg) => { cfg.spaces.find((s) => s.id === d.space).maxGiB = bytes / GiB; });
  const holdsNow = async () => { const { files, brain } = await measure(d.space); return files + brain; };
  const row = (id) => d.door.coll(d.space, 'files').findOne({ _id: id });
  const partsOf = (id) => d.door.coll(d.space, 'files').countDocuments({ parentFileId: id });
  /** Store the document as an upload leaves it, set the limit once it waits, and let the worker run. */
  const process_ = ({ rel, mime, format, text }, room) => d.runJob({
    rel, mime, mediaType: 'text', source: Buffer.from(text),
    beforeWorker: async () => {
      await d.door.coll(d.space, 'media_jobs').updateOne({ _id: rel }, { $set: { resolvedFormat: format } });
      limit(await room());
    },
  });

  for (const doc of SECTIONS) {
    it(`${doc.rel}: is kept, nothing is stored beside it, and it is processed when there is room`, async () => {
      let allowed;
      const { job, abs } = await process_(doc, async () => (allowed = await holdsNow() + 20 * KiB));
      assert.equal(job.status, 'failed', `the job: ${JSON.stringify(job)}`);
      assert.match(job.lastError, /has no room for this/);
      assert.equal((await row(doc.rel)).embeddingStatus, 'failed');
      assert.equal(await partsOf(doc.rel), 0, 'parts were stored');
      assert.equal(fs.existsSync(path.join(d.dataRoot, 'files', d.space, '_converted')), false, 'the converted text was stored');
      assert.equal(fs.readFileSync(abs, 'utf8'), doc.text, 'the file is not what was sent');
      assert.ok(await holdsNow() <= allowed, `${await holdsNow()} bytes in a space of ${allowed}`);

      limit(await holdsNow() + 1000 * KiB);
      await queue.retryJob(d.space, doc.rel);
      const again = await runWorkerUntil({ worker, jobOf: d.jobOf, space: d.space, id: doc.rel });
      assert.equal(again.job.status, 'complete', `the job: ${JSON.stringify(again.job)}`);
      assert.ok(await partsOf(doc.rel) > 3 * (SIZE / 2000), `${await partsOf(doc.rel)} parts: the text is not cut at its headings, so it shows nothing`);
    });
  }

  it('a text that is cut as its size says is processed, also when the space was filled meanwhile', async () => {
    const { job } = await process_(PLAIN, async () => 1);
    assert.equal(job.status, 'complete', `the job: ${JSON.stringify(job)}`);
    assert.equal(await partsOf(PLAIN.rel), 20);
  });
});
