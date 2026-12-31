/**
 * A document that is processed again keeps its parts and their vectors until the new ones are stored (Q-982).
 *
 * ## The rule
 *
 *  - **Processed again:** what the document becomes takes the place of what was made of it, in one step. Until then the old parts stand with their vectors,
 *    and it is at no moment without any. So a document that gets no vectors since the model is away, or cannot be stored, can be found as before, and the
 *    run after it still asks for nothing but the difference.
 *  - **The record of the file** names the parts that are stored, whatever became of the run.
 *  - **A run whose file was written again meanwhile** writes no converted text and no picture over those of the run after it.
 *
 * Whether there is room for what it becomes: `a-text-whose-parts-do-not-fit-is-kept-and-not-processed-db.test.js`.
 *
 * Run: node --test testing/standalone/a-text-keeps-its-vectors-until-the-new-ones-are-stored-db.test.js (server build and the test MongoDB)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { elapse } from '../_shared/sleep.mjs';
import { isLeaseLost, revoke, seedClaim } from './_media-claim.mjs';
import { metricSeries } from './_metric-series.mjs';
import { mongoSkipReason } from './_mongo-harness.mjs';
import {
  ANSWERS, Collection, IS_AWAY, isTried, KiB, model, openTextPartsRoom, PICTURE, REFUSES, SECTIONS, sha256, SHORT, TRIES, waitsForModel, whileModel,
} from './_text-parts-room.mjs';

const skip = await mongoSkipReason();

describe('a document that is processed again, and its parts have vectors', { skip, timeout: 240_000 }, () => {
  let room, d, limit, holdsNow, row, partsOf, inTree, process_, processAgain, nextTry, convertedText, pictures, madeOf, processedThenFull;
  let conversionGrowth, storeConversionResults, embedConcurrency;
  before(async () => {
    room = await openTextPartsRoom({ suite: 'text_parts_vectors' });
    ({ d, limit, holdsNow, row, partsOf, inTree, process_, processAgain, nextTry, convertedText, pictures, madeOf, processedThenFull } = room);
    ({ conversionGrowth } = await import('../../server/dist/files/file-growth.js'));
    ({ storeConversionResults } = await import('../../server/dist/files/converters/pipeline.js'));
    ({ embedConcurrency } = await import('../../server/dist/files/converters/embed-concurrency.js'));
    // The door opens a space that makes no vectors.
    d.loader.mutateConfig((cfg) => { cfg.spaces.find((s) => s.id === d.space).meta.suppressEmbeddings = false; });
  });
  after(async () => { await room?.close(); });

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
