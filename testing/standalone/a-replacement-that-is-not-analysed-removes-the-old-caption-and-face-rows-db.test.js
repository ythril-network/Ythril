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
 *  4. The SAME bytes sent again are no replacement. All that was made of them stays, or goes on being made, also when it was made only in
 *     part, when such a file is not analysed any more (the size limit, the class or the documents are set so since), and when this time
 *     nobody says what they are and the name does not either; only a caller who asks for `text` by that word gets plain text. A removal
 *     that failed is the exception: it is made up for.
 *
 * ## Seen red
 *
 * On abe1bde3b the two causes about pictures left `<path>#media-chunk0` and `<path>#face-chunk0` in place, and the pending job of the old
 * bytes stayed claimable. On d8729b6b6 the same held for a file stored as plain text, every cause left the number of passages of the old
 * bytes on the record, and a picture sent again without its type read `skipped`. On b9160bbb4 a picture that read `partial` lost its rows when
 * it was sent again without its type, and so did a document sent again with a format there is not. On 8050ebe89 a document sent again after
 * the documents were switched off lost its rows, whatever it read, and so did a picture that read `partial`, over the size limit or with its
 * class switched off.
 *
 * Run: node --test testing/standalone/a-replacement-that-is-not-analysed-removes-the-old-caption-and-face-rows-db.test.js
 * (requires a prior `npm run build:server`, and a reachable mongod)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { SETTLED_STATUSES } from './_dispatch-door.mjs';
import { openReplacedBytesDoor } from './_replaced-bytes-door.mjs';
import { injectStoreFault } from './_write-faults.mjs';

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

/** Each way a replacement is not analysed: the file, the class its record then names, the arrangement and its undoing, and what the door is told of the old bytes and of the new. */
const CAUSES = {
  'over maxFileSizeBytes': { file: PICTURE, mediaType: 'image', arrange: () => d.capMediaBytes(10), undo: () => d.capMediaBytes(null) },
  'the image class off for the space': { file: PICTURE, mediaType: 'image',
    arrange: () => { spaceConfig().imageAnalysis = 'off'; }, undo: () => { delete spaceConfig().imageAnalysis; } },
  'documents off for the space': { file: LETTER,
    arrange: () => { spaceConfig().documentExtraction = 'off'; }, undo: () => { delete spaceConfig().documentExtraction; } },
  'a document stored as plain text': { file: LETTER, told: { inputFormat: 'text' } },
  'a picture stored as plain text': { file: PICTURE, told: { inputFormat: 'text' } },
  'a picture replaced by a file nobody says the kind of': { file: UNNAMED, first: { type: 'image/avif' } },
};
/** The states in which something was made of a file, or is being made: not `failed`, where a removal may be owed, and not `skipped`. */
const HOLDS_SOMETHING = SETTLED_STATUSES.filter(status => !['failed', 'skipped'].includes(status));
/** What the door answers for such a file when nothing is started for it. It has no word for a file analysed only in part; the record says that. */
const ANSWERS = { complete: 'complete', pending: 'pending', processing: 'pending', partial: undefined };

describe('a replacement that is not analysed removes the old caption and face rows (real MongoDB)', { skip }, () => {
  let cause;
  before(async () => { d = await openReplacedBytesDoor({ suite: 'skippedreplace', space: SPACE }); });
  after(async () => { await d?.close(); });
  beforeEach(async () => { await d.reset(); });
  afterEach(() => { cause?.undo?.(); cause = undefined; });

  /** The old bytes analysed, then replaced by bytes that are skipped. */
  async function replaceBy(name) {
    cause = CAUSES[name];
    await d.analysed(cause.file, OLD, cause.first);
    cause.arrange?.();
    await d.put(cause.file, NEW, cause.told);
    return await d.stored(cause.file);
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

  for (const [name, { file }] of Object.entries(CAUSES).filter(([, { arrange }]) => arrange)) {
    for (const status of HOLDS_SOMETHING) {
      it(`${name}: a file that reads ${status}, sent again unchanged, keeps all that was made of it`, async () => {
        await d.analysed(file, OLD);
        await d.settle(file, status);
        const before = await d.stored(file);
        cause = CAUSES[name];
        cause.arrange();
        const { body } = await d.put(file, OLD);
        assert.deepEqual(await d.stored(file), before, 'the file did not change, and it lost what was made of it when it was analysed');
        assert.equal(body.embeddingStatus, ANSWERS[status], 'the answer says of the file what its record does not say');
      });
    }
  }

  for (const arrival of [false, true]) {
    for (const status of HOLDS_SOMETHING) {
      it(`a picture that reads ${status}, sent again unchanged by a ${arrival ? 'peer' : 'person'} who does not say that it is one, keeps all that was made of it`, async () => {
        await d.analysed(UNNAMED, OLD, { type: 'image/avif' });
        await d.settle(UNNAMED, status);
        const before = await d.stored(UNNAMED);
        await d.put(UNNAMED, OLD, { arrival });
        assert.deepEqual(await d.stored(UNNAMED), before, 'bytes that did not change lost what was made of them, and nothing makes it again');
      });
    }
  }

  for (const inputFormat of ['markdown', '']) {
    it(`a document sent again unchanged with a format there is not (${JSON.stringify(inputFormat)}) keeps all that was made of it`, async () => {
      const before = await d.analysed(LETTER, OLD);
      await d.put(LETTER, OLD, { inputFormat });
      assert.deepEqual(await d.stored(LETTER), before, 'nobody asked for plain text, and the document lost what was made of it');
    });
  }

  it('rows that could not be removed are removed when the same bytes are sent again', async () => {
    await d.analysed(UNNAMED, OLD, { type: 'image/avif' });
    const removal = await injectStoreFault(Object.getPrototypeOf(d.jobs()), ['deleteMany'], d.jobs().collectionName);
    try { await d.put(UNNAMED, NEW, { lenient: true }); } finally { removal.restore(); }
    assert.ok(removal.fired() > 0, 'fixture check: no removal was refused');
    const { says, made } = await d.stored(UNNAMED);
    assert.equal(says.embeddingStatus, 'failed', 'the record does not say that the old rows are still there');
    assert.notDeepEqual(made, [], 'fixture check: the old rows are still there');
    await d.put(UNNAMED, NEW);
    assert.deepEqual(await d.stored(UNNAMED), { says: { embeddingStatus: 'skipped' }, job: null, made: [] }, 'the rows of the replaced bytes stay for good');
  });

  it('a document sent again unchanged, to be stored as plain text, is stored as that', async () => {
    await d.analysed(LETTER, OLD);
    await d.put(LETTER, OLD, { inputFormat: 'text' });
    assert.deepEqual(await d.stored(LETTER), { says: { embeddingStatus: 'skipped' }, job: null, made: [] }, 'the caller asked for plain text, and the document is still analysed');
  });
});
