/**
 * An unresolved version of a chrono entry keeps its dates as they were sent, and takes the standard form when it is kept (Q-631).
 *
 * ## The rule
 *
 * The id of an open version is made from its text, so the pass over the stored dates (`sync/stored-dates.ts`) leaves its dates, its id and its
 * version alone: another text under that id would be offered by the next member as a further version of the same entry. When somebody settles it in
 * Review, what becomes the record is an ordinary entry, and its dates are in the standard form like those of every other:
 *
 * - `keep: 'fork'` writes the version onto its record (`brain/fork-keep.ts`);
 * - with the record deleted meanwhile, the version becomes the record itself (`brain/forks.ts`);
 * - `keep: 'parent'` leaves the record, whose dates the pass has turned.
 *
 * An unclear date is kept as it was sent and refuses nothing: the person who settles the version did not write that date, and the entry is marked
 * afterwards like any other with an unclear one.
 *
 * What was settled is told by what a version says, too: an open version of the same content in another text goes with the one that is settled, and an
 * entry that another member wrote when it kept a version is shown as that version, whose text the entry no longer has. A redacted version goes with
 * no other one: what it said is not known.
 *
 * Both of Review's transports are asked, for each of the three dates of an entry.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-open-version-takes-the-standard-date-when-it-is-kept-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build, openPushDoor } from './_push-door.mjs';
import { forkIdOfRow, initForkFixtures, reviewDoors, rowsOf, seedFork } from './_fork-kinds.mjs';

const skip = await mongoSkipReason();

const SPACE = 'datesopenversion';
const SEQ = 5;
const repeatedUntil = until => ({ recurrence: { freq: 'weekly', interval: 1, until } });

/** For each date of an entry: what the record and its open version hold as 6.x stored them, and what each says in the standard form. */
const CASES = {
  startsAt: { record: [{ startsAt: '24.12.2026' }, { startsAt: '2026-12-24' }], version: [{ startsAt: '2026-12-24T10:00+01:00' }, { startsAt: '2026-12-24T09:00:00.000Z' }] },
  endsAt: { record: [{ endsAt: '24.12.2026' }, { endsAt: '2026-12-24' }], version: [{ endsAt: '31 grudnia 2026' }, { endsAt: '2026-12-31' }] },
  until: { record: [repeatedUntil('24.12.2026'), repeatedUntil('2026-12-24')], version: [repeatedUntil('Dec 31, 2026'), repeatedUntil('2026-12-31')] },
  unclear: { record: [{ startsAt: '24.12.2026' }, { startsAt: '2026-12-24' }], version: [{ startsAt: '03/04/2026' }, { startsAt: '03/04/2026' }] },
  both: { record: [{ startsAt: '24.12.2026' }, { startsAt: '2026-12-24' }],
    version: [{ startsAt: '03/04/2026', endsAt: '31.12.2026' }, { startsAt: '03/04/2026', endsAt: '2026-12-31' }] },
};
const SENT = 0, KEPT = 1;
const datesOf = ({ startsAt, endsAt, recurrence }) => ({ startsAt, endsAt, recurrence });
/** The dates of a row that was built with `extra`: the builder's own where `extra` says none. */
const expected = extra => datesOf(build.chrono(SPACE, 'any', SEQ, extra));

describe('an open version of a chrono entry and the standard form of its dates', { skip, timeout: 240_000 }, () => {
  let door, review, dates;
  const rows = () => door.coll(SPACE, 'chrono');

  before(async () => {
    door = await openPushDoor({ suite: 'q631openversion', spaces: [{ id: SPACE, label: SPACE, folders: [], meta: { suppressEmbeddings: true } }] });
    await initForkFixtures();
    review = await reviewDoors(door, SPACE);
    dates = await import('../../server/dist/sync/stored-dates.js');
  });
  after(async () => { await door?.close(); });

  const versions = {};
  beforeEach(async () => {
    await door.wipe(SPACE);
    await rows().insertMany(Object.entries(CASES).map(([name, { record }]) => build.chrono(SPACE, name, SEQ, { ...record[SENT], pos: SEQ, posAtSeq: SEQ })));
    for (const [name, { version }] of Object.entries(CASES)) versions[name] = await seedFork(door, SPACE, 'chrono', name, SEQ, version[SENT]);
    await door.setCounter(SPACE, SEQ);
    dates.holdStoredDatesUntilRead();
    for (let turn = 0; turn < 20 && !(await dates.finishStoredDatesOf(SPACE, { rows: 100 })).finished; turn++) { /* to the end */ }
  });

  it('the pass turns the record and leaves the open version, its id and its version number as they are', async () => {
    for (const [name, { record }] of Object.entries(CASES)) {
      assert.deepEqual(datesOf(await rows().findOne({ _id: name })), expected(record[KEPT]), name);
      const { _id, seq, forkOf, ...stored } = versions[name];
      const now = await rows().findOne({ _id });
      assert.ok(now, `${name}: the version is not there under its id`);
      assert.deepEqual({ seq: now.seq, forkOf: now.forkOf, dates: datesOf(now) }, { seq, forkOf, dates: datesOf(stored) }, name);
    }
  });

  /** The record `id` on 24 December and an open version of it for each of `dates`, which differs from it in its dates alone; the versions. */
  async function seeded(id, ...dates) {
    const title = 'one title';
    await rows().insertOne(build.chrono(SPACE, id, SEQ, { title, startsAt: '2026-12-24', pos: SEQ, posAtSeq: SEQ }));
    const open = [];
    for (const text of dates) open.push(await seedFork(door, SPACE, 'chrono', id, SEQ, { title, ...text }));
    return open;
  }

  for (const transport of ['REST', 'MCP']) {
    it(`${transport}: a kept version gives its record the standard form, a kept record stays in it`, async () => {
      for (const [name, { record, version }] of Object.entries(CASES)) {
        // One of the two answers per entry: the unclear one is the case of a kept version as well.
        for (const [keep, says] of [['fork', version], ['parent', record]]) {
          const id = `${name}-${keep}`;
          await rows().insertOne(build.chrono(SPACE, id, SEQ, { ...record[SENT], pos: SEQ, posAtSeq: SEQ }));
          const open = await seedFork(door, SPACE, 'chrono', id, SEQ, version[SENT]);
          const settled = await review.resolve[transport]('chrono', open._id, keep);
          assert.equal(settled.ok, true, `${id}: ${settled.sentence}`);
          assert.deepEqual(datesOf(await rows().findOne({ _id: id })), expected(says[KEPT]), id);
          assert.equal(await rows().countDocuments({ forkOf: id }), 0, `${id}: the version still stands`);
        }
      }
    });

    for (const keep of ['fork', 'parent']) {
      it(`${transport}: an open version of the same content in another text goes with the one that is settled (${keep})`, async () => {
        const [settled, same, other] = await seeded('repeated', { startsAt: '31 Dec 2026' }, { startsAt: '31.12.2026' }, { startsAt: '30.12.2026' });
        const { ok, sentence, body } = await review.resolve[transport]('chrono', settled._id, keep);
        assert.equal(ok, true, sentence);
        assert.deepEqual(body.siblingsRemoved, [same._id]);
        assert.deepEqual((await rows().find({ forkOf: 'repeated' }).toArray()).map(r => r._id), [other._id]);
      });
    }

    it(`${transport}: a redacted open version stays when another one that reads alike is settled`, async () => {
      const redacted = { contentRedacted: true, contentRedactedAt: '2026-09-02T00:00:00.000Z' };
      const madeFrom = await seeded('redacted', { startsAt: '2026-12-31', description: 'one' }, { startsAt: '2026-12-31', description: 'two' }, { startsAt: '2026-12-31' });
      await rows().updateMany({ _id: { $in: madeFrom.slice(0, 2).map(v => v._id) } }, { $set: redacted, $unset: { description: '' } });
      const [first, second, whole] = madeFrom;
      for (const [settled, left] of [[whole, [first, second]], [first, [second]]]) {
        const { ok, sentence, body } = await review.resolve[transport]('chrono', settled._id, 'parent');
        assert.equal(ok, true, sentence);
        assert.deepEqual(body.siblingsRemoved, []);
        assert.deepEqual((await rows().find({ forkOf: 'redacted' }).toArray()).map(r => r._id).sort(), left.map(v => v._id).sort());
      }
    });

    it(`${transport}: the list says which side another member kept, by what the versions say`, async () => {
      const kept = { 'this version': '2026-12-31', original: '2026-12-24' };
      for (const [side, startsAt] of Object.entries(kept)) {
        const [open] = await seeded(side, { startsAt: '31 Dec 2026' });
        await rows().updateOne({ _id: open._id }, { $set: { _resolvedElsewhere: [{ by: 'member-a', at: '2026-12-01T00:00:00.000Z', seq: SEQ + 1, proven: true }] } });
        await rows().updateOne({ _id: side }, { $set: { startsAt, seq: SEQ + 1, author: { instanceId: 'member-a', instanceLabel: 'A' } } });
        const listed = rowsOf((await review.list[transport]({ kind: 'chrono' })).body).find(row => forkIdOfRow(row) === open._id);
        assert.deepEqual(listed?.resolvedElsewhere?.map(mark => mark.kept), [side]);
      }
    });

    it(`${transport}: a version whose record is gone becomes a record in the standard form`, async () => {
      for (const [name, { version }] of Object.entries(CASES)) {
        await rows().deleteOne({ _id: name });
        const settled = await review.resolve[transport]('chrono', versions[name]._id, 'fork', { ifMatchParentSeq: 0 });
        assert.equal(settled.ok, true, `${name}: ${settled.sentence}`);
        const kept = await rows().findOne({ _id: versions[name]._id });
        assert.equal(kept?.forkOf, undefined, `${name}: it is still an open version`);
        assert.deepEqual(datesOf(kept), expected(version[KEPT]), name);
      }
    });
  }
});
