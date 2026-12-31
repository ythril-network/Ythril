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
 * What becomes of its parts when it is processed again: `a-document-that-is-processed-again-takes-the-place-of-what-it-was-db.test.js`, and of their
 * vectors: `a-text-keeps-its-vectors-until-the-new-ones-are-stored-db.test.js`.
 *
 * Run: node --test testing/standalone/a-text-whose-parts-do-not-fit-is-kept-and-not-processed-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { KiB, openTextPartsRoom, PICTURE, PLAIN, SECTIONS, SIZE } from './_text-parts-room.mjs';

const skip = await mongoSkipReason();

describe('a document whose parts do not fit its space', { skip, timeout: 240_000 }, () => {
  let room, limit, holdsNow, row, partsOf, inTree, process_, processAgain;
  before(async () => {
    room = await openTextPartsRoom({ suite: 'text_parts_room' });
    ({ limit, holdsNow, row, partsOf, inTree, process_, processAgain } = room);
  });
  after(async () => { await room?.close(); });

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
});
