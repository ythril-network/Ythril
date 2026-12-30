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
 * - Where an entry has as many open versions as it may have, places are counted by content: one that says what the entry or another one says takes
 *   none, in whichever text it arrives or is held, and a copy that becomes the entry gives up its own. Refused, it would leave two members with two
 *   entries for good. Other content is refused there as ever, what the page itself brought counted in, and a redacted version takes its place.
 * - No content goes that is still open somewhere: one that says what the entry says goes only where its place is needed. An entry that moves on from a
 *   content that is open beside it can have one more than ten for good, and even then what is open already is not refused:
 *   not as an open version, not as the copy that becomes the entry, and not in a second text of every one of them in one page. One more stays where
 *   that copy is overtaken by a newer entry before it becomes the entry, and none beyond that one.
 * - Nor does one go that another page is setting its entry aside for: the pages of a space that set aside, swap and remove versions take turns, and each
 *   plans only when it has its turn. What somebody settled, deleted, redacted or opened while a page waited is what it finds, and so are the types of the
 *   space and whether it can take a page at all. A page that only fills in what the entry here lacks takes its turn as well: the entry it fills can be
 *   replaced by another page. A page waits only for a part of its time: then it has written nothing and is answered with an error its sender repeats, and
 *   in a cycle of this instance it is not taken for a database that is down. A page that is sent again after a later failure removes what the first one
 *   left open twice, where a copy of it is set aside or a newer entry overtook one.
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
import { holdsWithin, waitFor } from '../_shared/wait-for.mjs';
import { build, openPushDoor } from './_push-door.mjs';
import { copyBeating, forkIdOfBody, initForkFixtures, reviewDoors } from './_fork-kinds.mjs';
import { parkWrites, withWriteBound } from './_write-faults.mjs';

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
  let door, review, maxOpenVersions, inTurnOfVersions;
  before(async () => {
    door = await openPushDoor({ suite: 'q631arrives', spaces: [{ id: S, label: S, folders: [], meta: { suppressEmbeddings: true } }], monitorCommands: true });
    await initForkFixtures();
    review = await reviewDoors(door, S);
    maxOpenVersions = (await import('../../server/dist/sync/upsert-plan.js')).MAX_FORKS_PER_RECORD;
    const versions = await import('../../server/dist/sync/repeated-versions.js');
    inTurnOfVersions = (spaceId, act) => versions.inTurnOfVersions(spaceId, async takeTurn => { await takeTurn(); return act(); });
  });
  after(async () => { await door?.close(); });
  beforeEach(async () => { await door.wipe(S); await door.setCounter(S, 100); });

  const chrono = () => door.coll(S, 'chrono');
  const rows = () => chrono().find({}).sort({ _id: 1 }).toArray();
  const entry = (id, dates, extra = {}) => build.chrono(S, id, SEQ, { title: 'one title', ...dates, ...extra });
  /** An open version of `of` as a member serves it: the id is made from the text of the row. */
  function version(startsAt, extra = {}, of = 'P') {
    const row = { ...entry('', { startsAt }), forkOf: of, forkAt: SEQ, ...extra };
    return { ...row, _id: forkIdOfBody('chrono', of, row) };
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
  const PAIRS = [['2026-12-24', '2026-12-25'], ['2026-12-25', '2026-12-24']];
  /** The two days as a member of 6.x may have stored them. */
  const BEFORE_7 = { '2026-12-24': '24 Dec 2026', '2026-12-25': '25 Dec 2026' };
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

  const saysOf = ({ startsAt }) => Object.keys(BEFORE_7).find(day => BEFORE_7[day] === startsAt) ?? startsAt;
  const copy = (startsAt) => entry('P', { startsAt });
  const OTHER = '2026-12-31', NEW = '2027-01-01';
  const other = (i, startsAt = OTHER, of = 'P') => version(startsAt, { title: `title ${i}` }, of);
  /** `P` with `others` open versions, each of another content, and beside them `open`. */
  async function withOpen(others, startsAt, ...open) {
    await stored(copy(startsAt));
    for (const v of [...Array.from({ length: others }, (_, i) => other(i)), ...open]) await stored({ ...v, seq: SEQ + 1 });
  }
  /** `P` with one open version less than it may have, and beside them `open`. */
  const almostFull = (startsAt, ...open) => withOpen(maxOpenVersions - 1, startsAt, ...open);
  /** What the open versions of `P` say, and what `others` open versions of another content each say beside `contents`. */
  const open = async () => (await rows()).filter(r => r.forkOf === 'P').map(saysOf).sort();
  const beside = (others, ...contents) => [...contents, ...Array(others).fill(OTHER)].sort();
  /**
   * What says nothing new to an entry that has as many open versions as it may have. `wins` is the content that is the entry of the two and `loses`
   * the other one: `was` is stored as the entry, `open` as the last of its versions, and each ends with `wins` as the entry and `loses` open once.
   */
  const NOTHING_NEW = {
    'a copy of the entry whose content is open in a text from before 7.0': (wins, loses) => ({ was: wins, open: BEFORE_7[loses], arrive: [copy(loses)] }),
    'an open version whose content is open in a text from before 7.0': (wins, loses) => ({ was: wins, open: BEFORE_7[loses], arrive: [version(loses)] }),
    'an open version in a text from before 7.0 whose content is open in the standard form': (wins, loses) => ({ was: wins, open: loses, arrive: [version(BEFORE_7[loses])] }),
    'an open version that says what the entry says': (wins, loses) => ({ was: wins, open: loses, arrive: [version(wins)] }),
    'an open version that says what the entry says, in a text from before 7.0': (wins, loses) => ({ was: wins, open: loses, arrive: [version(BEFORE_7[wins])] }),
    'the copy that becomes the entry and is open in a text from before 7.0': (wins, loses) => ({ was: loses, open: BEFORE_7[wins], arrive: [copy(wins)] }),
    'the copy that becomes the entry and is open in the standard form': (wins, loses) => ({ was: loses, open: wins, arrive: [copy(wins)] }),
    'the second of two open versions of one page that say the same': (wins, loses) => ({ was: wins, arrive: [version(BEFORE_7[loses]), version(loses)] }),
    'an open version of the page that has just set its content aside': (wins, loses) => ({ was: wins, arrive: [copy(loses), version(BEFORE_7[loses])] }),
  };
  for (const [what, make] of Object.entries(NOTHING_NEW)) {
    it(`${what} is not refused at the most open versions an entry may have, and takes no place`, async () => {
      const [{ pair: [wins, loses] }] = await pairsThatStay();
      const { was, open: last, arrive } = make(wins, loses);
      await almostFull(was, ...(last ? [version(last)] : []));
      assert.equal((await page(...arrive)).forkDepthRefused, 0);
      assert.equal((await chrono().findOne({ _id: 'P' })).startsAt, wins);
      assert.deepEqual(await open(), beside(maxOpenVersions - 1, loses));
      // Any other content still finds no room.
      assert.equal((await page(version(NEW))).forkDepthRefused, 1);
    });
  }

  const newer = () => entry('P', { startsAt: '2027-02-01' }, { seq: SEQ + 1 });
  /** What a page brings before another content that finds no room behind it; `last` is the open version that stands beside the others before the page. */
  const COUNTED = {
    'a copy it sets aside': (wins, loses) => ({ bring: copy(loses), stay: loses }),
    'an open version it brings': (wins, loses) => ({ bring: version(loses), stay: loses }),
    'a newer entry, beside which the content of the older one takes a place': (wins) => ({ last: version(wins), bring: newer(), stay: wins }),
  };
  for (const [what, make] of Object.entries(COUNTED)) {
    it(`a page counts ${what}`, async () => {
      const [{ pair: [wins, loses] }] = await pairsThatStay();
      const { last, bring, stay } = make(wins, loses);
      await almostFull(wins, ...(last ? [last] : []));
      assert.equal((await page(bring, version(NEW))).forkDepthRefused, 1);
      assert.deepEqual(await open(), beside(maxOpenVersions - 1, stay));
    });
  }

  it('an open version that says what the entry says stays when a second text of one beside it arrives, because no place is needed', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(maxOpenVersions - 2, wins, version(wins), version(BEFORE_7[loses]));
    assert.equal((await page(version(loses))).forkDepthRefused, 0);
    assert.deepEqual(await open(), beside(maxOpenVersions - 2, wins, loses));
  });

  it('an entry that moves on from a content that is open beside it keeps every open version, and what is open already is not refused', async () => {
    const [{ pair: [wins] }] = await pairsThatStay();
    await almostFull(wins, version(wins));
    // The content of the entry takes no place when the new one arrives, and stands for itself as soon as the entry says something else.
    assert.equal((await page(version(NEW), newer())).forkDepthRefused, 0);
    const all = beside(maxOpenVersions - 1, wins, NEW);
    assert.deepEqual(await open(), all);
    assert.equal((await page(other(0, '31 Dec 2026'))).forkDepthRefused, 0);
    assert.equal((await open()).length, all.length);
    assert.equal((await page(version('2027-01-02'))).forkDepthRefused, 1);
  });

  it('a copy that becomes the entry and is open already is not refused where one content more than ten is open', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(maxOpenVersions, loses, version(BEFORE_7[wins]));
    assert.equal((await page(copy(wins))).forkDepthRefused, 0);
    assert.equal((await chrono().findOne({ _id: 'P' })).startsAt, wins);
    assert.deepEqual(await open(), beside(maxOpenVersions, loses));
  });

  it('a copy that would become the entry is refused where other content takes every place', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(maxOpenVersions, loses);
    assert.equal((await page(copy(wins))).forkDepthRefused, 1);
    assert.equal((await chrono().findOne({ _id: 'P' })).startsAt, loses);
    assert.deepEqual(await open(), beside(maxOpenVersions));
  });

  it('a copy that wins and is overtaken by a newer entry leaves no content open twice', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(0, loses, version(BEFORE_7[loses]));
    await page(copy(wins), newer());
    assert.equal((await chrono().findOne({ _id: 'P' })).seq, SEQ + 1);
    assert.deepEqual(await open(), [loses]);
  });

  /** Pages that find one content open twice and set nothing new aside: what stands is what a first try left that failed while it looked for repeated ones. */
  const SENT_AGAIN = {
    'whose copy a newer entry overtook': (wins, loses) => ({ was: newer(), again: [copy(wins), newer()] }),
    'whose copy is set aside already': (wins, loses) => ({ was: copy(wins), again: [copy(loses)] }),
  };
  for (const [what, make] of Object.entries(SENT_AGAIN)) {
    it(`a page ${what} leaves no content open twice when it is sent again after a failure`, async () => {
      const [{ pair: [wins, loses] }] = await pairsThatStay();
      const { was, again } = make(wins, loses);
      for (const row of [was, version(loses), version(BEFORE_7[loses])]) await stored(row);
      await page(...again);
      assert.deepEqual(await open(), [loses]);
    });
  }

  const send = (...docs) => door.push('/batch-upsert', { chrono: docs }, { spaceId: S });

  /**
   * Send `docs` while another page has the turn, and run `meanwhile` in that turn once the page of `docs` has read which versions of its entries are open.
   * `sending` is how they are sent: by default as a page that has to be taken.
   */
  async function whileAnotherHasTheTurn(docs, meanwhile, sending = page) {
    const client = door.mongo.getMongo(), asked = new Set();
    let read = false, sent;
    const onStarted = ({ commandName, command, requestId }) => {
      if (commandName === 'aggregate' && command.aggregate === `${S}_chrono` && command.pipeline.some(step => step.$group?._id === '$forkOf')) asked.add(requestId);
    };
    const onSucceeded = ({ requestId }) => { read ||= asked.has(requestId); };
    client.on('commandStarted', onStarted);
    client.on('commandSucceeded', onSucceeded);
    try {
      await inTurnOfVersions(S, async () => {
        sent = sending(...docs);
        await waitFor(async () => read, 10_000, 5, undefined, { what: 'the page to read which versions of its entries are open' });
        await meanwhile();
      });
    } finally {
      client.off('commandStarted', onStarted);
      client.off('commandSucceeded', onSucceeded);
    }
    return sent;
  }

  /** What `sending` is answered while another page has the turn and keeps it, where a page has `whole` ms in all. */
  async function answeredInAnothersTurn(sending, whole = 8_000) {
    let answer;
    // The page may spend a quarter of its time on the wait: 2 seconds of the 8. The limit below is only for a page that would wait for ever, or for all its time.
    await withWriteBound({ holdDeadlineMs: whole, writeTimeoutMs: whole }, () => inTurnOfVersions(S, async () => {
      sending().then(got => { answer = got; });
      await waitFor(async () => answer !== undefined, 20_000, 20, undefined, { what: 'the page to be answered while another one has the turn' });
    }));
    // Its place in the row of turns has passed once a later one has run.
    await inTurnOfVersions(S, async () => {});
    return answer;
  }

  it('the content of an entry is open after a copy replaced it, although another page removed that open version meanwhile', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    const relied = version(loses), entryOf = { author: { instanceId: 'member-a', instanceLabel: 'A' }, deliveredBy: 'member-b' };
    await withOpen(0, loses, relied);
    await chrono().updateOne({ _id: 'P' }, { $set: entryOf });
    await whileAnotherHasTheTurn([copy(wins)], () => chrono().deleteOne({ _id: relied._id }));
    assert.equal((await chrono().findOne({ _id: 'P' })).startsAt, wins);
    assert.deepEqual(await open(), [loses]);
    // The same row as the one that went, and still the entry's: its author, its times, and who sent it here.
    const again = await chrono().findOne({ _id: relied._id });
    const { seq, ...said } = { ...relied, ...entryOf };
    assert.deepEqual(Object.fromEntries(Object.keys(said).map(field => [field, again?.[field]])), said);
  });

  for (const keep of ['fork', 'parent']) {
    it(`an open version that somebody settles (${keep}) while a page waits to replace its entry stays settled`, async () => {
      const [{ pair: [wins, loses] }] = await pairsThatStay();
      const relied = version(loses);
      await withOpen(0, loses, relied);
      await whileAnotherHasTheTurn([copy(wins)], async () => {
        const settled = await review.resolve.REST('chrono', relied._id, keep);
        assert.equal(settled.ok, true, settled.sentence);
      });
      const { startsAt, seq } = await chrono().findOne({ _id: 'P' });
      assert.deepEqual([startsAt, seq > SEQ], [loses, true]);
      assert.deepEqual(await open(), []);
    });
  }

  /** What a page that brings the second of two contents plans for an entry that says the first: by `wins`, the entry of the two, and `loses`. */
  const PLANNED = {
    'to replace it': (wins, loses) => ({ was: loses, open: [], arrives: wins }),
    'to replace it, its content open beside it': (wins, loses) => ({ was: loses, open: [version(loses)], arrives: wins }),
    'to set a copy of it aside': (wins, loses) => ({ was: wins, open: [], arrives: loses }),
  };
  for (const [what, make] of Object.entries(PLANNED)) {
    it(`an entry that is deleted while a page waits ${what} does not come back, nor a version of it`, async () => {
      const [{ pair: [wins, loses] }] = await pairsThatStay();
      const { was, open: beside, arrives } = make(wins, loses);
      const { deleteChrono } = await import('../../server/dist/brain/chrono.js');
      // Written by another member than the one that sends it: a deletion never refuses what the author of the record sends itself.
      const author = { instanceId: 'member-a', instanceLabel: 'A' };
      await withOpen(0, was, ...beside);
      await chrono().updateMany({}, { $set: { author } });
      await whileAnotherHasTheTurn([{ ...copy(arrives), author }], async () => { assert.equal(await deleteChrono(S, 'P'), true); });
      assert.deepEqual(await rows(), []);
    });
  }

  it('copies of an entry that a newer one overtook while their page waits are not set aside', async () => {
    await whileAnotherHasTheTurn(PAIRS[0].map(copy), () => stored(newer()));
    assert.deepEqual((await rows()).map(r => [r._id, r.seq]), [['P', SEQ + 1]]);
  });

  it('a page counts the versions that were opened while it waited', async () => {
    const [{ pair: [wins] }] = await pairsThatStay();
    await almostFull(wins);
    const answer = await whileAnotherHasTheTurn([version(NEW)], () => stored({ ...other('more'), seq: SEQ + 1 }));
    assert.equal(answer.forkDepthRefused, 1);
    assert.deepEqual(await open(), beside(maxOpenVersions));
  });

  it('the text of an entry that was redacted while a page waits to replace it is not in the version the page sets aside', async () => {
    const { redactLapsedChronoContent } = await import('../../server/dist/brain/chrono-redaction.js');
    const held = entry('P', { startsAt: '2026-12-24' }, { description: 'what was redacted' });
    const arriving = await copyBeating('chrono', S, 'P', SEQ, held, 'another title');
    await stored({ ...held, _contentExpireAt: new Date(0) });
    await whileAnotherHasTheTurn([arriving], async () => { assert.equal(await redactLapsedChronoContent(S, new Date()), 1); });
    assert.deepEqual((await rows()).filter(r => r.description === held.description), []);
  });

  /** What a page brings that waits too long for its turn, by the content that wins against the stored one. */
  const WAITS_TOO_LONG = {
    'to replace an entry': (wins) => [copy(wins)],
    'to replace an entry, with a newer one of it': (wins) => [copy(wins), newer()],
  };
  for (const [what, make] of Object.entries(WAITS_TOO_LONG)) {
    it(`a page that waits too long ${what} is answered as one to send again and has written nothing, and sent again it sets the content aside`, async () => {
      const [{ pair: [wins, loses] }] = await pairsThatStay();
      const docs = make(wins);
      await withOpen(0, loses);
      const before = await rows();
      const { code, body } = await answeredInAnothersTurn(() => send(...docs));
      assert.equal(code, 503, JSON.stringify(body));
      assert.deepEqual(await rows(), before);
      await page(...docs);
      assert.equal((await chrono().findOne({ _id: 'P' })).startsAt, docs.at(-1).startsAt);
      assert.deepEqual(await open(), [loses]);
    });
  }

  it('a page that finds another copy stored while it writes waits for its turn, too, before it sets one of the two aside', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    const park = parkWrites(Object.getPrototypeOf(door.mongo.col('probe')));
    try {
      const { reached, release } = park.arm(`${S}_chrono`, { when: method => method === 'bulkWrite' });
      const { code, body } = await answeredInAnothersTurn(async () => {
        const sent = send(copy(wins));
        await reached;
        await stored(copy(loses));
        release();
        return sent;
      });
      assert.equal(code, 503, JSON.stringify(body));
    } finally { park.restore(); }
    assert.deepEqual((await rows()).map(saysOf), [loses]);
    await page(copy(wins));
    assert.equal((await chrono().findOne({ _id: 'P' })).startsAt, wins);
    assert.deepEqual(await open(), [loses]);
  });

  it('a page that has its turn sets a copy aside that was stored while it writes, waits for nobody, and keeps who sent that copy', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await stored({ ...copy(loses), seq: SEQ - 1 });
    const park = parkWrites(Object.getPrototypeOf(door.mongo.col('probe')));
    try {
      const { reached, release } = park.arm(`${S}_chrono`, { when: method => method === 'bulkWrite' });
      const sent = send(version(NEW), copy(wins));
      await reached;
      await chrono().replaceOne({ _id: 'P' }, { pos: SEQ, posAtSeq: SEQ, ...copy(loses), deliveredBy: 'member-b' });
      release();
      const { code, body } = await sent;
      assert.equal(code, 200, JSON.stringify(body));
    } finally { park.restore(); }
    assert.equal((await chrono().findOne({ _id: 'P' })).startsAt, wins);
    assert.deepEqual(await open(), [loses, NEW].sort());
    assert.equal((await chrono().findOne({ _id: version(loses)._id })).deliveredBy, 'member-b');
  });

  it('a page that only fills in what the entry here lacks waits for its turn, too, and has written nothing when it waited too long', async () => {
    const sourceAddresses = ['https://example.org/entries/1'];
    await stored(copy(OTHER));
    const before = await rows();
    const { code, body } = await answeredInAnothersTurn(() => send({ ...copy(OTHER), sourceAddresses }));
    assert.equal(code, 503, JSON.stringify(body));
    assert.deepEqual(await rows(), before);
    await page({ ...copy(OTHER), sourceAddresses });
    assert.deepEqual((await rows()).map(r => [r._id, r.sourceAddresses]), [['P', sourceAddresses]]);
  });

  it('a page waits for its turn only for a part of its time, so its sender still hears that it has to send it again', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(0, loses);
    // Longer in all than the helper waits for the answer, and a quarter of it is well within that.
    assert.equal((await answeredInAnothersTurn(() => send(copy(wins)), 24_000)).code, 503);
  });

  it('a page of a cycle that does not get its turn stops what it belongs to, and is not taken for a database that is down', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(0, loses);
    const { acceptArrivingPage } = await import('../../server/dist/sync/accept-page.js');
    const { LinkageCheck } = await import('../../server/dist/sync/linkage-check.js');
    const { landingStop } = await import('../../server/dist/sync/arrival-stop.js');
    const { StoreTimeout } = await import('../../server/dist/db/write-timeout.js');
    const { VersionsTurnTimeout } = await import('../../server/dist/util/errors.js');
    const pulled = { door: 'pull', deliveredBy: 'member-b', from: 'Peer', linkage: new LinkageCheck(S, 'member-b') };
    const thrown = await answeredInAnothersTurn(() => acceptArrivingPage(S, { chrono: [copy(wins)] }, pulled).then(() => 'taken', err => err));
    assert.ok(thrown instanceof VersionsTurnTimeout, String(thrown));
    /** What the transfer is stopped by, whether the cycle ends with it, and whether the reason names the database. */
    const stopOf = (err) => {
      const outcome = { deliveredThrough: 0, truncated: false };
      const reason = landingStop(outcome, err, S);
      return [outcome.stoppedBy, outcome.storeDown === true, /database failed/.test(reason)];
    };
    assert.deepEqual(stopOf(thrown), ['local', false, false]);
    assert.deepEqual(stopOf(new StoreTimeout()), ['local', true, true]);
  });

  it('a page is judged by the types its space has when the page has its turn', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(0, loses);
    const { getConfig } = await import('../../server/dist/config/loader.js');
    const { meta } = getConfig().spaces.find(space => space.id === S);
    try {
      await whileAnotherHasTheTurn([copy(wins)], async () => { meta.typeSchemas = { chrono: { milestone: {} } }; });
    } finally { delete meta.typeSchemas; }
    assert.deepEqual((await rows()).map(saysOf), [loses]);
  });

  it('a page whose space cannot take one any more when the page has its turn is answered as held, and has written nothing', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(0, loses);
    const { COUNTERS, forgetPositionsReady } = await import('../../server/dist/sync/positions-ready.js');
    const owes = async (change) => { await door.mongo.col(COUNTERS).updateOne({ _id: S }, change); forgetPositionsReady(S); };
    const before = await rows();
    try {
      const { code, body } = await whileAnotherHasTheTurn([copy(wins)], () => owes({ $set: { positionsOwed: 'repair' } }), send);
      assert.deepEqual([code, body.code], [503, 'positions_building']);
    } finally { await owes({ $unset: { positionsOwed: '' } }); }
    assert.deepEqual(await rows(), before);
  });

  it('an open version that says what the entry says is not removed while another page replaces that entry', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await withOpen(0, loses, version(BEFORE_7[loses]));
    await whileAnotherHasTheTurn([other(0)], async () => {
      // A page that did not wait for its turn would store its version here and remove the other one; one that waits lets this time pass.
      await holdsWithin(async () => (await open()).join() === OTHER, 300, 5);
      await chrono().updateOne({ _id: 'P' }, { $set: { startsAt: wins } });
    });
    assert.deepEqual(await open(), [loses, OTHER].sort());
  });

  it('copies that win and are overtaken by a newer entry bring one content more than eleven, however many come', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    const later = [0, 1, 2], at = (n, startsAt) => entry('P', { startsAt }, { seq: SEQ + n });
    const others = maxOpenVersions + 1 - later.length;
    await withOpen(others, loses, ...later.map(n => version(wins, { forkAt: SEQ + n })));
    // The content the copy displaces is set aside before the copy becomes the entry, and by then the entry is the newer one of the page.
    for (const n of later) await page(at(n, wins), at(n + 1, loses));
    assert.equal((await chrono().findOne({ _id: 'P' })).seq, SEQ + later.length);
    assert.equal((await idsOf()).length, maxOpenVersions + 2);
    // A second text of every one of them in one page is the most that an entry has open for a time.
    const before7 = [...Array.from({ length: others }, (_, i) => other(i, '31 Dec 2026')), ...later.map(n => version(BEFORE_7[wins], { forkAt: SEQ + n })), version(BEFORE_7[loses])];
    assert.equal((await page(...before7)).forkDepthRefused, 0);
    assert.equal((await idsOf()).length, maxOpenVersions + 2);
  });

  it('a page that brings a second text of all that is open beside two entries leaves each content open once', async () => {
    const both = ['P', 'Q'], titles = Array.from({ length: maxOpenVersions + 1 }, (_, i) => i);
    const everyOne = startsAt => both.flatMap(of => titles.map(i => other(i, startsAt, of)));
    for (const id of both) await stored(entry(id, { startsAt: '2026-12-24' }));
    for (const v of everyOne(OTHER)) await stored({ ...v, seq: SEQ + 1 });
    const says = v => `${v.forkOf} ${v.title}`;
    assert.equal((await page(...everyOne('31 Dec 2026'))).forkDepthRefused, 0);
    assert.deepEqual((await rows()).filter(r => r.forkOf !== undefined).map(says).sort(), everyOne(OTHER).map(says).sort());
  });

  it('a page with very many texts of one content leaves that content open once', async () => {
    const [{ pair: [wins] }] = await pairsThatStay();
    await almostFull(wins);
    const two = n => String(n).padStart(2, '0');
    // Noon in UTC, as the clocks of 24 zones show it.
    const texts = Array.from({ length: 24 }, (_, hour) => `2026-12-25T${two(hour)}:00${hour < 12 ? '-' : '+'}${two(Math.abs(hour - 12))}:00`);
    await page(...texts.map(text => version(text)));
    const [moment, ...more] = (await rows()).filter(r => texts.includes(r.startsAt));
    assert.ok(moment, 'the moment is open');
    assert.deepEqual([more.length, (await idsOf()).length], [0, maxOpenVersions]);
  });

  it('a redacted open version takes a place whatever it said, so what it was made from finds none beside it', async () => {
    const [{ pair: [wins, loses] }] = await pairsThatStay();
    await almostFull(wins, version(loses, { contentRedacted: true, contentRedactedAt: '2026-09-02T00:00:00.000Z' }));
    const before = await idsOf();
    assert.equal((await page(version(BEFORE_7[loses]))).forkDepthRefused, 1);
    assert.deepEqual(await idsOf(), before);
  });

  it('two redacted open versions that read alike both stay, because what they said is not known', async () => {
    const redacted = ['one', 'two'].map(was => ({ ...version('2026-12-25', { contentRedacted: true, contentRedactedAt: '2026-09-02T00:00:00.000Z' }), _id: `made from text ${was}` }));
    await withOpen(0, '2026-12-24', ...redacted);
    // One in a text from before 7.0 makes the server compare them.
    const compared = version('31 Dec 2026');
    await page(compared);
    assert.deepEqual(await idsOf(), [...redacted, compared].map(v => v._id).sort());
  });

  for (const [held, arriving] of PAIRS) {
    it(`a copy that says ${arriving} meets an entry that says ${held} and has it as ${BEFORE_7[arriving]}: each content stands once`, async () => {
      await stored(copy(held));
      await stored({ ...version(BEFORE_7[arriving]), seq: SEQ + 1 });
      await page(copy(arriving));
      const all = await rows();
      assert.deepEqual(all.map(saysOf).sort(), Object.keys(BEFORE_7));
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
