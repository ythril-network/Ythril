/**
 * Bytes that replace a file and are NOT analysed (over `maxFileSizeBytes`, the class or the documents switched off for the space, or
 * stored as plain text) take the old bytes' caption and face rows with them, and the job that would have written more (bundle-236,
 * Q-698, DESIGN v3 C4).
 *
 * ## The defect that bought it
 *
 * The write door's skipped branches record `embeddingStatus: 'skipped'` and return. The file's derived rows (its caption
 * `<path>#media-chunk0` and its face rows `<path>#face-chunkN`) were made from the bytes that are now gone, and nothing removes
 * them: recall keeps finding the replaced picture by the caption of the one before, and the face gallery keeps matching a person
 * the new file may not even show. A new run would have cleared them at its start; a skipped replacement has no run, so the door
 * is the only place that can.
 *
 * ## The rules
 *
 *  1. A replacement leaves NO derived row under the path, whichever of the causes it is (and the row reads `skipped`).
 *  2. The job of the old bytes is revoked: nothing is left claimable at the path, so a run of the old bytes cannot write a row after
 *     the delete.
 *  3. Nothing the runs of the old bytes wrote on the record stays (an error, a number of passages, the class): it is about a file that is
 *     gone. The record says `skipped`, and the class where the door knows it.
 *  4. The SAME bytes sent again are no replacement. All that was made of them stays, also when this time nobody says what they are and the
 *     name does not either; only a caller who asks for plain text gets plain text.
 *
 * ## Seen red
 *
 * On abe1bde3b the two causes about pictures left `<path>#media-chunk0` and `<path>#face-chunk0` in place, and the pending job of the old
 * bytes stayed claimable. On d8729b6b6 the same held for a file stored as plain text, every cause left the number of passages of the old
 * bytes on the record, and a picture sent again without its type read `skipped`.
 *
 * Run: node --test testing/standalone/a-replacement-that-is-not-analysed-removes-the-old-caption-and-face-rows-db.test.js
 * (requires a prior `npm run build:server`, and a reachable mongod)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openReplacedBytesDoor } from './_replaced-bytes-door.mjs';
import { processingFields } from './_processing-state-writes.mjs';

const skip = await mongoSkipReason();

const SPACE = 'skippedreplace';
const PICTURE = 'portrait.png';
const LETTER = 'letter.md';
/** A picture whose name does not say that it is one: only the type sent with it does. */
const UNNAMED = 'portrait.avif';
const OLD = 'the bytes of the file before it was replaced';
const NEW = 'the bytes of the file that replaced it, which are skipped';

let d;
const spaceConfig = () => d.loader.getConfig().spaces.find(s => s.id === SPACE);

/** Each way a replacement is not analysed: the file, the class its record then names, the arrangement and its undoing, and what the door is told. */
const CAUSES = {
  'over maxFileSizeBytes': { file: PICTURE, mediaType: 'image', arrange: () => d.capMediaBytes(10), undo: () => d.capMediaBytes(null) },
  'the image class off for the space': { file: PICTURE, mediaType: 'image',
    arrange: () => { spaceConfig().imageAnalysis = 'off'; }, undo: () => { delete spaceConfig().imageAnalysis; } },
  'documents off for the space': { file: LETTER,
    arrange: () => { spaceConfig().documentExtraction = 'off'; }, undo: () => { delete spaceConfig().documentExtraction; } },
  'a document stored as plain text': { file: LETTER, told: { inputFormat: 'text' } },
  'a picture stored as plain text': { file: PICTURE, told: { inputFormat: 'text' } },
};

describe('a replacement that is not analysed removes the old caption and face rows (real MongoDB)', { skip }, () => {
  let cause;
  before(async () => { d = await openReplacedBytesDoor({ suite: 'skippedreplace', space: SPACE }); });
  after(async () => { await d?.close(); });
  beforeEach(async () => { await d.reset(); });
  afterEach(() => { cause?.undo?.(); cause = undefined; });

  /** What is stored of a file: what its record says of its processing, its job, and the rows made from it. */
  async function stored(file) {
    const { row, job } = await d.stateOf(file);
    const says = Object.fromEntries(processingFields().filter(field => field in row).map(field => [field, row[field]]));
    return { says, job, made: await d.derivedIds(file) };
  }

  /** The old bytes sent and analysed: a caption row and a face row stored, and on the record `complete` with every other field a run can write. */
  async function analysed(file, told) {
    await d.put(file, OLD, told);
    const said = Object.fromEntries(processingFields().map(field => [field, `${field} of the bytes before these`]));
    await d.files().updateOne({ _id: file }, { $set: { ...said, embeddingStatus: 'complete' } });
    // Claimable now, as it would be once its settle delay is over: only a revocation by the replacement can keep it from a worker.
    const { matchedCount } = await d.jobs().updateOne({ _id: file }, { $set: { claimableAfter: null } });
    assert.equal(matchedCount, 1, 'fixture check: the old bytes have a job');
    const ids = await d.seedDerived(file);
    const before = await stored(file);
    assert.deepEqual(before.made, [...ids].sort(), 'fixture check: the old rows are stored');
    return before;
  }

  /** The old bytes analysed, then replaced by bytes that are skipped. */
  async function replaceBy(name) {
    cause = CAUSES[name];
    await analysed(cause.file);
    cause.arrange?.();
    await d.put(cause.file, NEW, cause.told);
    return await stored(cause.file);
  }

  for (const [name, { mediaType }] of Object.entries(CAUSES)) {
    it(`${name}: the replacement is skipped and no caption or face row of the old bytes is left`, async () => {
      const { says, made } = await replaceBy(name);
      assert.equal(says.embeddingStatus, 'skipped', 'fixture check: the replacement was skipped');
      assert.deepEqual(made, [],
        'the rows made from the bytes that are gone are still stored under the replaced path: recall and the face gallery keep answering from them');
    });

    it(`${name}: what the runs of the old bytes wrote is gone from the record`, async () => {
      const { says } = await replaceBy(name);
      assert.deepEqual(says, { embeddingStatus: 'skipped', ...(mediaType ? { mediaType } : {}) }, 'the record says of the new file what was said of the old one');
    });

    it(`${name}: the job of the old bytes is revoked, nothing is left claimable at the path`, async () => {
      await replaceBy(name);
      d.queue.markSpaceMayHaveWork(SPACE);
      const claimed = await d.queue.claimNextJob([SPACE]);
      assert.equal(claimed, null, `a worker claimed the job of the old bytes (${claimed?._id}): its run would write rows for a file that was not analysed`);
    });
  }

  for (const arrival of [false, true]) {
    it(`a picture sent again unchanged by a ${arrival ? 'peer' : 'person'} who does not say that it is one keeps all that was made of it`, async () => {
      const before = await analysed(UNNAMED, { type: 'image/avif' });
      await d.put(UNNAMED, OLD, { arrival });
      assert.deepEqual(await stored(UNNAMED), before, 'bytes that did not change lost what was made of them');
    });
  }

  it('a document sent again unchanged, to be stored as plain text, is stored as that', async () => {
    await analysed(LETTER);
    await d.put(LETTER, OLD, { inputFormat: 'text' });
    assert.deepEqual(await stored(LETTER), { says: { embeddingStatus: 'skipped' }, job: null, made: [] }, 'the caller asked for plain text, and the document is still analysed');
  });
});
