/**
 * What a document becomes when it is processed again takes the place of what was made of it, in one step (Q-982).
 *
 * ## The rule
 *
 *  - **Processed again:** a document that is refused for the room it needs, or cannot be read this time, can be found as before. What it was counts once.
 *    What was made of other bytes at the same path goes first: a file that was replaced is not found by its old text.
 *  - **The record of the file** names no part of bytes that are gone.
 *  - **Its pictures:** one that is no longer in it goes, with what was made of it and its job. One that stays is looked at again.
 *
 * Whether there is room for it the first time: `a-text-whose-parts-do-not-fit-is-kept-and-not-processed-db.test.js`. What stays of its vectors:
 * `a-text-keeps-its-vectors-until-the-new-ones-are-stored-db.test.js`.
 *
 * Run: node --test testing/standalone/a-document-that-is-processed-again-takes-the-place-of-what-it-was-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { revoke, seedClaim } from './_media-claim.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { clearActEntries, seedActEntry } from './_space-act-harness.mjs';
import { Collection, isTried, KiB, openTextPartsRoom, PICTURE, reader, SECTIONS, sha256, SHORT } from './_text-parts-room.mjs';

const skip = await mongoSkipReason();

describe('a document that is processed again', { skip, timeout: 240_000 }, () => {
  let room, d, limit, holdsNow, row, partsOf, inTree, process_, processAgain, madeOf, processedThenFull, storedWithoutAsking, withRoom, storeConversionResults;
  before(async () => {
    room = await openTextPartsRoom({ suite: 'text_parts_again' });
    ({ d, limit, holdsNow, row, partsOf, inTree, process_, processAgain, madeOf, processedThenFull } = room);
    ({ storedWithoutAsking, withRoom } = await import('../../server/dist/quota/space-room.js'));
    ({ storeConversionResults } = await import('../../server/dist/files/converters/pipeline.js'));
  });
  after(async () => { await room?.close(); });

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
});
