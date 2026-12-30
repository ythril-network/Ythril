/**
 * A chrono entry that comes from another member or out of an export is stored with its clear dates in the standard form, and no open version of it is
 * left that only repeats what stands beside it (Q-631).
 *
 * ## The rule
 *
 * - A date with one clear meaning is stored in the standard form, whatever door the entry comes through. One with no clear meaning is stored as it was
 *   sent: it is never refused here, because the member that sent it could not repair it.
 * - The dates are read before copies are compared, so one moment in two texts is one content and no divergence.
 * - An open version keeps the text it was sent with, because its id is made from that text. So one content can stand in two rows once a member that
 *   set a copy aside before 7.0 meets one that did so afterwards. Of several that say the same the one with the lowest id stays, in whichever order
 *   they arrive, and one in a text from before 7.0 goes when its entry says the same at the same version.
 * - Everything else stays: a version of another content, of another shared version, one in the standard form that says what the entry says (the newer
 *   entry it belongs to is on its way), and a redacted one.
 * - A copy that is set aside has the entry offered again. Which of two contents is the entry goes by their texts, and turned texts can order the other
 *   way round: the member that sent the copy was sent the entry before that, and would keep its own for good.
 * - An open version in a text from before 7.0 counts as the content it says: its content arriving again takes no second place, also where an entry
 *   has as many open versions as it may have.
 * - A member that is still below 7.0 makes at most one open version of an entry whose date was turned, and whichever content is chosen the entry ends
 *   in the standard form.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-entry-that-arrives-says-each-date-in-one-form-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build, openPushDoor } from './_push-door.mjs';
import { forkIdOfBody, initForkFixtures, reviewDoors } from './_fork-kinds.mjs';

const skip = await mongoSkipReason();

const S = 'q631arrives';
const SEQ = 5;
/** An entry as a member of 6.x or a backup of it states it, and what is stored. */
const ENTRIES = {
  day: [{ startsAt: '24.12.2026' }, { startsAt: '2026-12-24' }],
  moment: [{ startsAt: '2026-12-24T10:00+01:00', endsAt: '24 grudnia 2026' }, { startsAt: '2026-12-24T09:00:00.000Z', endsAt: '2026-12-24' }],
  series: [{ startsAt: '2026-12-24', recurrence: { freq: 'weekly', interval: 1, until: 'Dec 31, 2026' } }, { startsAt: '2026-12-24', recurrence: { freq: 'weekly', interval: 1, until: '2026-12-31' } }],
  unclear: [{ startsAt: '03/04/2026', endsAt: '31.12.2026' }, { startsAt: '03/04/2026', endsAt: '2026-12-31' }],
};
const SENT = 0, KEPT = 1;

describe('a chrono entry that arrives', { skip }, () => {
  let door, review, maxOpenVersions;
  before(async () => {
    door = await openPushDoor({ suite: 'q631arrives', spaces: [{ id: S, label: S, folders: [], meta: { suppressEmbeddings: true } }] });
    await initForkFixtures();
    review = await reviewDoors(door, S);
    maxOpenVersions = (await import('../../server/dist/sync/upsert-plan.js')).MAX_FORKS_PER_RECORD;
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.wipe(S); await door.setCounter(S, 100); });

  const chrono = () => door.coll(S, 'chrono');
  const rows = () => chrono().find({}).sort({ _id: 1 }).toArray();
  const entry = (id, dates, extra = {}) => build.chrono(S, id, SEQ, { title: 'one title', ...dates, ...extra });
  /** An open version of `P` as a member serves it: the id is made from the text of the row. */
  function version(startsAt, extra = {}) {
    const row = { ...entry('', { startsAt }), forkOf: 'P', forkAt: SEQ, ...extra };
    return { ...row, _id: forkIdOfBody('chrono', 'P', row) };
  }
  async function page(...docs) {
    const { code, body } = await door.push('/batch-upsert', { chrono: docs }, { spaceId: S });
    assert.equal(code, 200, JSON.stringify(body));
    return body.chrono;
  }
  const stored =(doc) => chrono().insertOne({ pos: SEQ, posAtSeq: SEQ, ...doc });
  const idsOf = async () => (await rows()).filter(r => r.forkOf !== undefined).map(r => r._id);

  const DOORS = {
    'a page of a member': async (docs) => page(...docs),
    'an import into the space': async (docs) => {
      const { importDocuments } = await import('../../server/dist/sync/space-import.js');
      await importDocuments(S, { chrono: docs });
    },
  };
  for (const [name, deliver] of Object.entries(DOORS)) {
    it(`${name}: clear dates are stored in the standard form, one with no clear meaning as it was sent`, async () => {
      await deliver(Object.entries(ENTRIES).map(([id, form]) => entry(id, form[SENT])));
      const held = Object.fromEntries((await rows()).map(({ _id, startsAt, endsAt, recurrence }) => [_id, { startsAt, endsAt, recurrence }]));
      assert.deepEqual(held, Object.fromEntries(Object.entries(ENTRIES).map(([id, form]) => [id, { endsAt: undefined, recurrence: undefined, ...form[KEPT] }])));
    });

    it(`${name}: an open version keeps the text its id is made from`, async () => {
      const open = version('25 Dec 2026');
      await deliver([entry('P', { startsAt: '2026-12-24' }), open]);
      const held = (await rows()).find(r => r.forkOf === 'P');
      assert.deepEqual([held?._id, held?.startsAt], [open._id, '25 Dec 2026']);
    });
  }

  it('one moment in two texts at one version is one content: no version is set aside', async () => {
    await stored(entry('P', { startsAt: '2026-12-24T09:00:00.000Z' }));
    await page(entry('P', { startsAt: '2026-12-24T10:00+01:00' }));
    assert.deepEqual((await rows()).map(r => [r._id, r.startsAt]), [['P', '2026-12-24T09:00:00.000Z']]);
  });

  it('of several open versions that say the same the one with the lowest id stays, in whichever order they arrive', async () => {
    const same = ['25 Dec 2026', '2026-12-25', '25.12.2026'].map(text => version(text));
    const lowest = same.map(v => v._id).sort()[0];
    for (const order of [same, [...same].reverse(), [same[1], same[2], same[0]]]) {
      await door.wipe(S);
      await door.setCounter(S, 100);
      await stored(entry('P', { startsAt: '2026-12-24' }));
      for (const v of order) await page(v);
      assert.deepEqual(await idsOf(), [lowest], `after ${order.map(v => v.startsAt).join(', ')}`);
    }
  });

  // Which of two copies stays the entry goes by their texts, so both are tried as the stored one: one of the two is a swap.
  const PAIRS = [['2026-12-24', '2026-12-25', '25 Dec 2026'], ['2026-12-25', '2026-12-24', '24 Dec 2026']];
  /** Those of `PAIRS` whose stored content stays the entry when the other arrives, each tried in an empty space. */
  async function pairsThatStay() {
    const stay = [];
    for (const pair of PAIRS) {
      await door.wipe(S);
      await door.setCounter(S, 100);
      await stored(entry('P', { startsAt: pair[0] }));
      await page(entry('P', { startsAt: pair[1] }));
      const { startsAt, pos } = await chrono().findOne({ _id: 'P' });
      if (startsAt === pair[0]) stay.push({ pair, pos });
    }
    await door.wipe(S);
    await door.setCounter(S, 100);
    assert.equal(stay.length, 1, 'one of the two contents is the entry, whichever arrives');
    return stay;
  }

  it('a copy that is set aside has the entry offered again, and the same copy once more has not', async () => {
    const [{ pair: [held, arriving], pos }] = await pairsThatStay();
    assert.ok(pos > SEQ, `the entry that stayed stands at ${pos}, where the sender has read past it`);
    await stored(entry('P', { startsAt: held }));
    await page(entry('P', { startsAt: arriving }));
    const once = await rows();
    await page(entry('P', { startsAt: arriving }));
    assert.deepEqual(await rows(), once);
  });

  const ARRIVES_AS = { 'a copy of the entry': arriving => entry('P', { startsAt: arriving }), 'an open version': arriving => version(arriving) };
  for (const [what, copy] of Object.entries(ARRIVES_AS)) {
    it(`${what} whose content is held in a text from before 7.0 is not refused at the most open versions an entry may have`, async () => {
      const [{ pair: [held, arriving, before7] }] = await pairsThatStay();
      await stored(entry('P', { startsAt: held }));
      await stored({ ...version(before7), seq: SEQ + 1 });
      for (let i = 1; i < maxOpenVersions; i++) await stored({ ...version('2026-12-31', { title: `title ${i}` }), seq: SEQ + 1 });
      assert.equal((await page(copy(arriving))).forkDepthRefused, 0);
      assert.equal((await chrono().findOne({ _id: 'P' })).startsAt, held);
      const versions = (await rows()).filter(r => r.forkOf === 'P').map(r => (r.startsAt === before7 ? arriving : r.startsAt));
      assert.deepEqual(versions.sort(), [arriving, ...Array(maxOpenVersions - 1).fill('2026-12-31')].sort());
      // Any other content still finds no room.
      assert.equal((await page(version('2027-01-01'))).forkDepthRefused, 1);
    });
  }

  for (const [held, arriving, before7] of PAIRS) {
    it(`a copy that says ${arriving} meets an entry that says ${held} and has it as ${before7}: each content stands once`, async () => {
      await stored(entry('P', { startsAt: held }));
      await stored({ ...version(before7), seq: SEQ + 1 });
      await page(entry('P', { startsAt: arriving }));
      const standard = { '24 Dec 2026': '2026-12-24', '25 Dec 2026': '2026-12-25' };
      const all = await rows();
      assert.deepEqual(all.map(r => standard[r.startsAt] ?? r.startsAt).sort(), ['2026-12-24', '2026-12-25']);
      assert.equal(all.filter(r => r._id === 'P').length, 1);
    });
  }

  it('an open version in a text from before 7.0 goes when its entry says the same at the same version', async () => {
    await stored(entry('P', { startsAt: '2026-12-25' }));
    await page(version('25 Dec 2026'));
    assert.deepEqual((await rows()).map(r => r._id), ['P']);
  });

  // What a member below 7.0 makes of an entry this one has turned: the two texts are two contents there, and either can be the one it sets aside.
  const OF_OLD_MEMBER = { 'the turned text': { itsEntry: '24.12.2026', aside: '2026-12-24', open: 1 }, 'its own text': { itsEntry: '2026-12-24', aside: '24.12.2026', open: 0 } };
  for (const [what, { itsEntry, aside, open }] of Object.entries(OF_OLD_MEMBER)) for (const keep of ['fork', 'parent']) {
    it(`a member below 7.0 that set ${what} aside brings at most one open version, and settling it (${keep}) keeps the standard form`, async () => {
      await stored(entry('P', { startsAt: '2026-12-24' }));
      await page(entry('P', { startsAt: itsEntry }));
      await page(version(aside));
      await page(entry('P', { startsAt: itsEntry }), version(aside));
      const versions = await idsOf();
      assert.equal(versions.length, open);
      for (const id of versions) {
        const settled = await review.resolve.REST('chrono', id, keep);
        assert.equal(settled.ok, true, settled.sentence);
      }
      assert.deepEqual((await rows()).map(r => [r._id, r.startsAt]), [['P', '2026-12-24']]);
    });
  }

  const STAYS = {
    'of another day': version => version('26 Dec 2026'),
    'of another title': version => version('25 Dec 2026', { title: 'another title' }),
    'of an earlier shared version': version => version('25 Dec 2026', { forkAt: SEQ - 1 }),
    'in the standard form, although the entry says the same': version => version('2026-12-25'),
    'that was redacted': version => version('25 Dec 2026', { contentRedacted: true, contentRedactedAt: '2026-09-02T00:00:00.000Z' }),
  };
  for (const [what, make] of Object.entries(STAYS)) {
    // Alone, and beside one in a text from before 7.0 that says something else: only then are the versions of the entry compared at all.
    for (const beside of [[], ['31 Dec 2026']]) it(`an open version ${what} stays${beside.map(text => `, beside one of ${text}`).join('')}`, async () => {
      const open = make(version), others = beside.map(text => version(text));
      await stored(entry('P', { startsAt: '2026-12-25' }, open.contentRedacted ? { contentRedacted: true, contentRedactedAt: open.contentRedactedAt } : {}));
      await page(...others, open);
      assert.deepEqual(await idsOf(), [...others, open].map(v => v._id).sort());
    });
  }
});
