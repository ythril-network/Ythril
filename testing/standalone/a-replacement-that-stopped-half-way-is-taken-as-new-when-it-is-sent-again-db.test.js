/**
 * A replacement that stopped half-way is taken as new when it is sent again (bundle-413, Q-1031).
 *
 * ## The defect that bought it
 *
 * The write door first stores the record of the new bytes and then decides what becomes of them: a job, or the removal of what the old bytes made.
 * Between the two the record held the new hash and still said `complete`, which was said of the old bytes. When the server ended there, or the store
 * took nothing more, the same upload sent again was taken for one that is done with: a picture or a document was never analysed, and a file stored
 * as it is kept the passages of the file before it. Sending it again, the one thing a person can do, was the thing that did not help.
 *
 * ## The rules
 *
 *  1. The write that records other bytes takes off all that was said of the processing of the old ones. The record of a file that nothing was done
 *     with yet says nothing of its processing.
 *  2. The same bytes sent again are then treated as the first time: they get a job, or the old rows are removed and the record says `skipped`.
 *
 * ## How the stop is made
 *
 * The record is stored, and the store refuses the step after it. For a file that is analysed that is the state `pending`, which comes before the
 * job. For a file that is stored as it is there are two: the removal of the old job, before the old rows go, and the state `skipped`, after them.
 *
 * ## Seen red
 *
 * On b9160bbb4 the record says `complete` over the new bytes and the second upload changes nothing.
 *
 * Run: node --test testing/standalone/a-replacement-that-stopped-half-way-is-taken-as-new-when-it-is-sent-again-db.test.js
 * (requires a prior `npm run build:server`, and a reachable mongod)
 */
import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openReplacedBytesDoor, sha256Of } from './_replaced-bytes-door.mjs';
import { injectStoreFault } from './_write-faults.mjs';

const skip = await mongoSkipReason();

const SPACE = 'halfreplaced';
const OLD = 'the bytes of the file before it was replaced';
const NEW = 'the bytes of the file that replaced it';

/** A picture whose name does not say that it is one: sent the second time without a type, it is a file nobody says the kind of. */
const UNNAMED = { file: 'portrait.avif', first: { type: 'image/avif' }, analysed: false };
/** Where the door is stopped: the file, whether its class is analysed, and whether the removal of the old job is refused as well as the state. */
const STOPS = {
  'a picture, before its job is made': { file: 'portrait.png', analysed: true },
  'a document, before its job is made': { file: 'letter.md', analysed: true },
  'a file nobody says the kind of, before the old rows are removed': { ...UNNAMED, removal: true },
  'a file nobody says the kind of, before its state is written': UNNAMED,
};

describe('a replacement that stopped half-way is taken as new when it is sent again (real MongoDB)', { skip }, () => {
  let d;
  let faults = [];
  const letGo = () => { for (const fault of faults.splice(0).reverse()) fault.restore(); };
  before(async () => { d = await openReplacedBytesDoor({ suite: 'halfreplaced', space: SPACE }); });
  after(async () => { await d?.close(); });
  beforeEach(async () => { await d.reset(); });
  afterEach(letGo);

  /** The new bytes sent while the store refuses what follows the record; then it takes everything again. */
  async function sentAndStopped({ file, removal }, by) {
    const proto = Object.getPrototypeOf(d.jobs());
    // The state is the one `updateMany` of the file's record; the record itself is written by another method.
    faults.push(await injectStoreFault(proto, ['updateMany'], d.files().collectionName));
    if (removal) faults.push(await injectStoreFault(proto, ['deleteMany'], d.jobs().collectionName));
    await d.put(file, NEW, { ...by, lenient: true });
    for (const fault of faults) assert.ok(fault.fired() > 0, 'fixture check: the door asked for nothing that was refused');
    letGo();
    assert.equal((await d.files().findOne({ _id: file })).sha256, sha256Of(NEW), 'fixture check: the record names the new bytes');
  }

  for (const [name, stop] of Object.entries(STOPS)) {
    for (const arrival of [false, true]) {
      const who = arrival ? 'a peer' : 'a person';
      it(`${name}, sent by ${who}: the record says nothing of the old bytes, and the same upload is processed`, async () => {
        await d.analysed(stop.file, OLD, { ...stop.first, arrival });
        await d.settle(stop.file, 'complete');
        await sentAndStopped(stop, { arrival });
        assert.deepEqual((await d.stored(stop.file)).says, {}, 'the record says of the new bytes what was said of the old ones');

        await d.put(stop.file, NEW, { arrival });
        const { says, job, made } = await d.stored(stop.file);
        if (stop.analysed) {
          assert.equal(says.embeddingStatus, 'pending', 'the upload was taken for one that is done with');
          assert.deepEqual({ status: job.status, sha256: job.sha256 }, { status: 'pending', sha256: sha256Of(NEW) }, 'no job analyses the new bytes');
        } else {
          assert.deepEqual({ says, job, made }, { says: { embeddingStatus: 'skipped' }, job: null, made: [] }, 'what was made of the old bytes stays for good');
        }
      });
    }
  }
});
