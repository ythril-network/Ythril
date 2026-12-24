/**
 * Adding or removing one link touches that link only (bundle-497, Q-1208).
 *
 * ## The defect
 *
 * Adding a link read the links the record had, added its own, and handed the whole set to a writer that removes every link not in it. Removing
 * one did the same with the rest. A link another call added in between was removed, with a deletion mark that peers take over; a link another
 * call removed in between was written again. The face recogniser's label was a third copy.
 *
 * ## The rule
 *
 * The other call lands after EACH read of the space's links that the first call makes, in turn (`READS`), so the case holds however many reads
 * a writer makes. Afterwards the record has exactly the links both calls left, and a deletion mark stands for a removed link and for no other.
 * Stating a whole set (`linkEntities`) still replaces it.
 *
 * ## Seen red
 *
 * On v6.5.10 (2b2362b1d): 7 of the first 28 cases. The one about strict linkage came later and was not run there. The three cases about a
 * deletion mark that lands right before the write were red on f45ab3fcd, which stored the link below the mark.
 *
 * Run: node --test testing/standalone/one-link-write-touches-that-link-only-db.test.js  (a server build and the test MongoDB)
 */
import { describe, it, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { privateAddressSkipReason } from './_private-address.mjs';
import { build } from './_push-door.mjs';
import { openParkedMediaRuns } from './_parked-media-runs.mjs';
import { parkWrites } from './_write-faults.mjs';
import { seedClaim } from './_media-claim.mjs';

const skip = (await mongoSkipReason()) || privateAddressSkipReason();
const S = 'b495links';
const T0 = '2026-09-01T00:00:00.000Z';
/** After which read of the links the other call lands. A writer that makes fewer reads meets it after its own end, which has to hold too. */
const READS = [1, 2, 3];

let runs, door, links, facts, imageMod, proto, self;
let undo = [];

const rowsOf = async (from) => (await door.coll(S, 'links').find({ from }).toArray()).map(r => r.to).sort();
const markFor = (from, to, kind = 'fact') => door.coll(S, 'tombstones').findOne({ _id: links.linkIdFor(from, kind, to, 'entity') });

async function entity(type = 'concept') {
  const id = randomUUID();
  await door.coll(S, 'entities').insertOne(build.entity(S, id, 1, { type }));
  return id;
}
/** A fact with one link, and two more entities to link to. */
async function seedFact() {
  const from = randomUUID();
  await door.coll(S, 'facts').insertOne(build.fact(S, from, 1));
  const [held, mine, theirs] = [await entity(), await entity(), await entity()];
  await links.addLink(S, from, 'fact', held, 'entity');
  return { from, held, mine, theirs };
}
const add = (from, to, kind = 'fact') => links.addLink(S, from, kind, to, 'entity');
const remove = (from, to) => links.removeLink(S, links.linkIdFor(from, 'fact', to, 'entity'));

/** Run `call`, with `other` landing right after its read number `nth` of the links, or after its end when it makes fewer. */
async function meet(nth, call, other) {
  const { find, findOne } = proto;
  let seen = 0;
  let ran = false;
  const afterRead = async (collName) => {
    if (ran || collName !== `${S}_links` || ++seen !== nth) return;
    ran = true;
    await other();
  };
  proto.findOne = async function (...args) { const row = await findOne.apply(this, args); await afterRead(this.collectionName); return row; };
  proto.find = function (...args) {
    const cursor = find.apply(this, args);
    const { collectionName } = this;
    const toArray = cursor.toArray;
    cursor.toArray = async () => { const rows = await toArray.call(cursor); await afterRead(collectionName); return rows; };
    return cursor;
  };
  undo.push(() => { proto.find = find; proto.findOne = findOne; });
  const answer = await call();
  assert.ok(seen > 0, 'fixture: the call never read a link, so nothing was placed');
  if (!ran) { ran = true; await other(); }
  return answer;
}

describe('one link write touches that link only', { skip }, () => {
  before(async () => {
    runs = await openParkedMediaRuns({ suite: 'b495links', space: S, faces: true });
    runs.vision.parking(false);
    runs.face.parking(false);
    door = runs.acts.door;
    links = await import('../../server/dist/brain/links.js');
    facts = await import('../../server/dist/brain/fact.js');
    imageMod = await import('../../server/dist/files/media/image-embedder.js');
    self = (await import('../../server/dist/config/author.js')).authorRef();
    proto = Object.getPrototypeOf(door.mongo.col('probe'));
  });
  afterEach(() => { for (const f of undo.reverse()) f(); undo = []; });
  after(async () => { await runs?.close(); });

  for (const nth of READS) {
    it(`add beside add, after read ${nth}: both links stay and neither has a deletion mark`, async () => {
      const { from, held, mine, theirs } = await seedFact();
      await meet(nth, () => add(from, mine), () => add(from, theirs));
      assert.deepEqual(await rowsOf(from), [held, mine, theirs].sort());
      for (const to of [held, mine, theirs]) assert.equal(await markFor(from, to), null, 'a link that nobody removed has a deletion mark');
    });

    it(`add beside remove, after read ${nth}: the removed link stays removed`, async () => {
      const { from, held, mine } = await seedFact();
      await meet(nth, () => add(from, mine), () => remove(from, held));
      assert.deepEqual(await rowsOf(from), [mine]);
      assert.ok(await markFor(from, held), 'the removal lost its deletion mark, so a peer brings the link back');
    });

    it(`remove beside add, after read ${nth}: the added link stays`, async () => {
      const { from, held, theirs } = await seedFact();
      assert.equal(await meet(nth, () => remove(from, held), () => add(from, theirs)), true);
      assert.deepEqual(await rowsOf(from), [theirs]);
      assert.ok(await markFor(from, held));
      assert.equal(await markFor(from, theirs), null, 'a link that nobody removed has a deletion mark');
    });

    it(`remove beside remove, after read ${nth}: both links are gone, each with its mark`, async () => {
      const { from, held, theirs } = await seedFact();
      await add(from, theirs);
      await meet(nth, () => remove(from, held), () => remove(from, theirs));
      assert.deepEqual(await rowsOf(from), []);
      for (const to of [held, theirs]) assert.ok(await markFor(from, to), 'a removal lost its deletion mark');
    });

    it(`the face recogniser's label beside an added link, after read ${nth}: both stay`, async () => {
      const id = `photos/${randomUUID()}.png`;
      const png = await createRequire(new URL('../../server/package.json', import.meta.url))('sharp')({
        create: { width: 64, height: 64, channels: 3, background: '#888888' },
      }).png().toBuffer();
      const [person, place] = [await entity('person'), await entity('place')];
      await runs.acts.files.writeFile(S, id, png);
      await door.coll(S, 'files').insertOne({ _id: id, spaceId: S, path: id, sizeBytes: png.length, tags: [], createdAt: T0, updatedAt: T0, seq: 1 });
      const claim = await seedClaim(S, id);
      const copy = path.join(process.env['DATA_ROOT'], `handle-${randomUUID()}.png`);
      fs.writeFileSync(copy, png);
      // The gallery's answer is given here: a real one needs a vector-search index.
      const { aggregate } = proto;
      proto.aggregate = function gallery(pipeline, ...rest) {
        if (this.collectionName === `${S}_files` && Array.isArray(pipeline) && pipeline[0]?.['$vectorSearch']) {
          return { toArray: async () => [{ window: [{ n: 1, min: 0.99 }], hits: [{ _id: 'labelled', score: 0.99, faceEntityId: person }] }] };
        }
        return aggregate.call(this, pipeline, ...rest);
      };
      undo.push(() => { proto.aggregate = aggregate; });
      await meet(nth,
        () => imageMod.embedImage(S, id, { path: copy, size: png.length, copied: true, dispose: async () => {} }, 'image/png', { caption: async () => 'a grey square' }, { claim }),
        () => add(id, place, 'file'));
      assert.deepEqual(await rowsOf(id), [person, place].sort());
      assert.equal(await markFor(id, place, 'file'), null, 'a link that nobody removed has a deletion mark');
      // The photo names no author, so its label is this instance's: the delete of the photo removes the links this instance wrote.
      assert.equal((await door.coll(S, 'links').findOne({ from: id, to: person })).author?.instanceId, self.instanceId);
    });

    it(`the same link added twice at once, after read ${nth}: one row, both calls accepted`, async () => {
      const { from, held, mine } = await seedFact();
      const answer = await meet(nth, () => add(from, mine), () => add(from, mine));
      assert.equal(answer.to, mine);
      assert.deepEqual(await rowsOf(from), [held, mine].sort());
      assert.equal(await markFor(from, mine), null);
    });

    it(`a link is removed and added again during a removal, after read ${nth}: a mark always stands above the row it buried`, async () => {
      const { from, held } = await seedFact();
      let again;
      await meet(nth, () => remove(from, held), async () => { await remove(from, held); again = await add(from, held); });
      const [row, mark] = [await door.coll(S, 'links').findOne({ from, to: held }), await markFor(from, held)];
      // Either order is a right end: the link was added last and stands without a mark, or it was removed last.
      if (row) assert.equal(mark, null, 'a stored link has a deletion mark');
      else assert.ok(mark?.seq > again.seq, `the mark (${mark?.seq}) is not above the row it buried (${again.seq})`);
    });
  }

  it('two callers remove the same link: the second is told that it is gone, and the mark stays the first one', async () => {
    const { from, held } = await seedFact();
    let mark;
    const second = await meet(1, () => remove(from, held), async () => { assert.equal(await remove(from, held), true); mark = await markFor(from, held); });
    assert.equal(second, false);
    assert.equal((await markFor(from, held)).seq, mark.seq, 'a removal that removed nothing wrote a newer deletion mark');
  });

  it('a link is removed while its adding clears the old mark: the new mark stays', async () => {
    const { from, held } = await seedFact();
    await remove(from, held);
    const park = parkWrites(proto);
    undo.push(() => park.restore());
    const { reached, release } = park.arm(`${S}_tombstones`, { when: (method) => method === 'deleteMany' });
    let removed;
    const landed = reached.then(async () => { try { removed = await remove(from, held); } finally { release(); } });
    // The link was added, and then somebody else removed it: the entity is there, so the call is not refused in its name.
    assert.equal((await add(from, held)).to, held);
    await landed;
    assert.equal(removed, true, 'fixture: the link was not there to be removed');
    assert.deepEqual(await rowsOf(from), []);
    assert.ok(await markFor(from, held), 'the removal lost its deletion mark, so a peer brings the link back');
  });

  // The call has its version and has not written yet. A peer refuses a link at or below a deletion mark, so the link has to end above the mark.
  const peersMark = (originalSeq) => async (from, to) => {
    const mark = build.tombstone(S, links.linkIdFor(from, 'fact', to, 'entity'), 'link', 1_000_000, { originalSeq });
    await door.coll(S, 'tombstones').insertOne(mark);
    return mark.seq;
  };
  for (const [what, lands] of [
    ['a peer\'s deletion mark of an older link', peersMark(1)],
    ['a peer\'s deletion mark of a newer link', peersMark(999_999)],
    ['the same link, added and removed by two other calls', async (from, to) => {
      await add(from, to);
      assert.equal(await remove(from, to), true, 'fixture: the other link was not there to be removed');
      return (await markFor(from, to)).seq;
    }],
  ]) {
    it(`${what} lands right before the link is written: the link stands above it and without a mark`, async () => {
      const { from, mine } = await seedFact();
      const { bulkWrite } = proto;
      let markSeq;
      let met = false;
      proto.bulkWrite = async function (...args) {
        if (!met && this.collectionName === `${S}_links`) { met = true; markSeq = await lands(from, mine); }
        return bulkWrite.apply(this, args);
      };
      undo.push(() => { proto.bulkWrite = bulkWrite; });
      const answer = await add(from, mine);
      assert.ok(met, 'fixture: the link was not written in one bulk, so nothing met');
      const row = await door.coll(S, 'links').findOne({ from, to: mine });
      assert.ok(row, 'the call was accepted and its link is not stored');
      assert.equal(answer.seq, row.seq);
      assert.equal(await markFor(from, mine), null, 'a stored link has a deletion mark');
      assert.ok(row.seq > markSeq, `every peer refuses the link: its version ${row.seq} is not above the deletion mark ${markSeq}`);
    });
  }

  it('many calls add the same new link at once: all are accepted and one row is stored', async () => {
    const { from, held, mine } = await seedFact();
    const outcomes = await Promise.allSettled(Array.from({ length: 12 }, () => add(from, mine)));
    const refused = outcomes.filter(o => o.status === 'rejected');
    assert.equal(refused.length, 0, `${refused.length} of 12 were refused: ${refused[0]?.reason?.stack}`);
    assert.deepEqual(await rowsOf(from), [held, mine].sort());
  });

  it('the author of an added link is the one of the record it hangs off', async () => {
    const { from, held } = await seedFact();
    const { author } = await door.coll(S, 'facts').findOne({ _id: from });
    assert.deepEqual((await door.coll(S, 'links').findOne({ from, to: held })).author, author);
  });

  it('strict linkage asks for the target of this link only', async () => {
    const { from, held, mine } = await seedFact();
    // The space says nothing about strict linkage, which means strict. The refusal is the reference's, not the one of an entity deleted meanwhile.
    await assert.rejects(add(from, randomUUID()), err => err.constructor.name === 'ReferenceRefusal' && err.code !== 'link_target_removed');
    assert.deepEqual(await rowsOf(from), [held]);
    await door.coll(S, 'entities').deleteOne({ _id: held });
    assert.equal((await add(from, mine)).to, mine);
    assert.deepEqual(await rowsOf(from), [held, mine].sort());
  });

  it('removing a link that is not there answers false', async () => {
    const { from, held, mine } = await seedFact();
    assert.equal(await remove(from, mine), false);
    assert.deepEqual(await rowsOf(from), [held]);
  });

  it('a stated set still replaces the links', async () => {
    const { from, held, mine } = await seedFact();
    await facts.updateFact(S, from, { linkEntities: [mine] });
    assert.deepEqual(await rowsOf(from), [mine]);
    assert.ok(await markFor(from, held));
  });
});
