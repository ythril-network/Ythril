/**
 * A filter on a date of a chrono entry means the day or the moment it names, in whatever clear form the caller wrote it (Q-631, D-113).
 *
 * ## The rule
 *
 * - The three dates are `startsAt`, `endsAt` and `recurrence.until`. The value of `$eq`, `$ne`, `$in`, `$nin`, `$all`, `$gt`, `$gte`, `$lt` and `$lte`
 *   on one of them goes through `util/clear-date.ts`, at any depth of the filter. An unclear one refuses the read and names the field and what to send.
 * - A whole day begins with its first moment in UTC, so a bound there takes or leaves both together, whichever of the two the caller wrote.
 *   As text they differ, and "after 24 December" would answer an entry of 24 December, 00:00.
 * - `$eq` and `$in` tell the day from its first moment: a whole day is a value of its own.
 * - A year (`2026`), a month (`2026-12`), a `$regex`, `null`, an `$expr` and a field of another name stay as they were sent.
 * - Sorting by a date is time order, for entries written in any clear form.
 *
 * ## The ways to ask
 *
 * `filter` by REST and by MCP, and the filter of `recall` in both of its grammars. A recall needs a search index, so its two rows run the predicate
 * a recall would apply (`resolveRecallFilter`, `recallPredicate`) over the same entries.
 *
 * What a bound has to answer is computed from the clock (`Date.parse` of standard forms, which it reads without guessing), not listed.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-filter-on-a-date-means-the-moment-not-its-text-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors, rowsOf } from './_view-doors.mjs';
import { build } from './_push-door.mjs';

const skip = await mongoSkipReason();

const SPACE = 'datefilter';
const ORDERED = 'dateorder';

/** The stored entries, by id; each holds its text in all three dates. */
const ENTRIES = {
  monthStart: '2026-12-01',
  dayBefore: '2026-12-23',
  lastMomentBefore: '2026-12-23T23:59:59.999Z',
  day: '2026-12-24',
  firstMoment: '2026-12-24T00:00:00.000Z',
  secondMoment: '2026-12-24T00:00:00.001Z',
  nine: '2026-12-24T09:00:00.000Z',
  dayAfter: '2026-12-25',
};
const ALL = Object.keys(ENTRIES);
const FIELDS = ['startsAt', 'endsAt', 'recurrence.until'];

/** A bound as a caller writes it, and the standard form it stands for. */
const BOUNDS = [
  ['2026-12-24', '2026-12-24'],
  ['2026-12-24T00:00:00.000Z', '2026-12-24T00:00:00.000Z'],
  ['24.12.2026', '2026-12-24'],
  ['2026-12-24T01:00+01:00', '2026-12-24T00:00:00.000Z'],
  ['2026-12-24T11:00+02:00', '2026-12-24T09:00:00.000Z'],
];
const OPERATORS = { gt: (a, b) => a > b, gte: (a, b) => a >= b, lt: (a, b) => a < b, lte: (a, b) => a <= b };

let d, admin, resolveRecallFilter, recallPredicate;

before(async () => {
  if (skip) return;
  d = await openViewDoors({ suite: 'datefilter', spaces: [SPACE, ORDERED] });
  admin = (await d.mint('datefilter-admin', {}, { admin: true })).key;
  ({ resolveRecallFilter, recallPredicate } = await import('../../server/dist/brain/recall-filter.js'));
  await d.door.coll(SPACE, 'chrono').insertMany(ALL.map((id, i) =>
    build.chrono(SPACE, id, i + 1, { startsAt: ENTRIES[id], endsAt: ENTRIES[id], recurrence: { freq: 'weekly', interval: 1, until: ENTRIES[id] } })));
});
after(async () => { await d?.close(); });

const page = (space, rest) => ({ space, collection: 'chrono', limit: 50, ...rest });
const idsOf = rows => rows.map(r => r._id);

/** What `recall` makes of `filter`, run over the entries. */
async function asRecall(filter) {
  const read = resolveRecallFilter(filter);
  if (!read.ok) return { refusal: read.error };
  const predicate = recallPredicate(undefined, read.kind === 'expression' ? read.expression : read.filter, 'chrono');
  return { ids: idsOf(await d.door.coll(SPACE, 'chrono').find(predicate).toArray()) };
}

/** Each way to send a filter in MongoDB's grammar: `{ refusal }` or `{ ids }`. */
const WAYS = {
  'filter by REST': async (filter) => {
    const r = await d.rest(admin, 'POST', '/api/filter', page(SPACE, { filter }));
    assert.ok(r.status === 200 || r.status === 400, `answered ${r.status}: ${r.text.slice(0, 300)}`);
    return r.status === 400 ? { refusal: r.error } : { ids: idsOf(rowsOf(r)) };
  },
  'filter by MCP': async (filter) => {
    const r = await d.mcp(admin, 'filter', page(SPACE, { filter }));
    return r.isError ? { refusal: r.text } : { ids: idsOf(rowsOf(r)) };
  },
  'the filter of recall': asRecall,
};

/** `answer` holds exactly `expected`, in any order. */
function answers(answer, expected, what) {
  assert.equal(answer.refusal, undefined, what);
  assert.deepEqual([...answer.ids].sort(), [...expected].sort(), what);
}

describe('a bound on a date takes the entries on its side of the moment', { skip }, () => {
  /** The ids an operator has to answer for a bound in the standard form. */
  const onItsSide = (op, bound) => ALL.filter(id => OPERATORS[op](Date.parse(ENTRIES[id]), Date.parse(bound)));

  it('the entries stand on both sides of every bound', () => {
    for (const [, bound] of BOUNDS) for (const op of Object.keys(OPERATORS)) {
      const n = onItsSide(op, bound).length;
      assert.ok(n > 0 && n < ALL.length, `${op} ${bound} answers ${n} of ${ALL.length}, so it tells nothing`);
    }
  });

  for (const [way, ask] of Object.entries(WAYS)) {
    it(`${way}: every operator, for a day, its first moment and a time, in any clear form`, async () => {
      for (const [sent, bound] of BOUNDS) for (const op of Object.keys(OPERATORS)) {
        answers(await ask({ startsAt: { [`$${op}`]: sent } }), onItsSide(op, bound), `startsAt $${op} ${sent}`);
      }
    });

    it(`${way}: the end and the last repetition read a bound as the start does`, async () => {
      for (const field of FIELDS.slice(1)) for (const op of Object.keys(OPERATORS)) {
        answers(await ask({ [field]: { [`$${op}`]: '24.12.2026' } }), onItsSide(op, '2026-12-24'), `${field} $${op}`);
      }
    });
  }

  it('the filter of recall in its own grammar (`gte`, not `$gte`): the same answers', async () => {
    for (const field of FIELDS) for (const [sent, bound] of BOUNDS) for (const op of Object.keys(OPERATORS)) {
      answers(await asRecall({ [field]: { [op]: sent } }), onItsSide(op, bound), `${field} ${op} ${sent}`);
    }
    answers(await asRecall({ startsAt: { eq: '24 Dec 2026' } }), ['day'], 'eq');
    answers(await asRecall({ startsAt: { in: ['24 Dec 2026', '2026-12-24T10:00+01:00'] } }), ['day', 'nine'], 'in');
    assert.match((await asRecall({ endsAt: { lt: '03/04/2026' } })).refusal ?? '', /`endsAt`.*2026-03-04.*2026-04-03/);
  });
});

describe('a date in a filter is read once, wherever it stands', { skip }, () => {
  const without = (...ids) => ALL.filter(id => !ids.includes(id));
  const READ = [
    [{ startsAt: '24.12.2026' }, ['day']],
    [{ startsAt: { $eq: '2026-12-24T01:00+01:00' } }, ['firstMoment']],
    [{ startsAt: { $ne: '24 Dec 2026' } }, without('day')],
    [{ startsAt: { $in: ['24.12.2026', '2026-12-24T10:00+01:00'] } }, ['day', 'nine']],
    [{ startsAt: { $nin: ['24.12.2026', '2026-12-24T10:00+01:00'] } }, without('day', 'nine')],
    [{ startsAt: { $all: ['24.12.2026'] } }, ['day']],
    [{ $or: [{ startsAt: { $lt: '24.12.2026' } }, { $and: [{ endsAt: { $not: { $lte: '24.12.2026' } } }] }] }, without('day', 'firstMoment')],
    [{ $nor: [{ startsAt: { $lt: '24.12.2026' } }] }, without('monthStart', 'dayBefore', 'lastMomentBefore')],
    // Kept as sent: a text that is no whole date (read as 1 December, `$gt` would leave the first entry out), a pattern, an expression, no date at
    // all, and a field that only shares the name.
    [{ startsAt: { $gt: '2026-12' } }, ALL],
    [{ $expr: { $lt: ['$startsAt', '24.12.2026'] } }, ALL],
    [{ startsAt: { $lt: '2026' } }, []],
    [{ startsAt: { $regex: '^2026-12-23' } }, ['dayBefore', 'lastMomentBefore']],
    [{ endsAt: null }, []],
    [{ endsAt: { $exists: true } }, ALL],
    [{ 'properties.startsAt': 'tomorrow' }, []],
  ];
  const REFUSED = [
    [{ startsAt: 'tomorrow' }, 'startsAt', ['2026-12-24']],
    [{ endsAt: { $lt: 1766570400000 } }, 'endsAt', ['text']],
    [{ startsAt: { $gte: '03/04/2026' } }, 'startsAt', ['2026-04-03', '2026-03-04']],
    [{ 'recurrence.until': { $in: ['2026-12-24', '24.12.26'] } }, 'recurrence.until', ['all four']],
    [{ endsAt: { $all: ['03/04/2026'] } }, 'endsAt', ['2026-04-03', '2026-03-04']],
    [{ $nor: [{ startsAt: 'tomorrow' }] }, 'startsAt', ['2026-12-24']],
    [{ $or: [{ startsAt: '2026-12-24' }, { endsAt: { $not: { $lt: '2026-12-24T10:00' } } }] }, 'endsAt', ['2026-12-24T10:00Z', '2026-12-24T10:00+01:00']],
  ];
  for (const [way, ask] of Object.entries(WAYS)) {
    it(`${way}: turns a clear date and keeps what is no whole date`, async () => {
      for (const [filter, expected] of READ) answers(await ask(filter), expected, JSON.stringify(filter));
    });

    it(`${way}: refuses an unclear date with its field and what to send`, async () => {
      for (const [filter, field, tells] of REFUSED) {
        const { refusal } = await ask(filter);
        assert.ok(refusal, `${JSON.stringify(filter)} was not refused`);
        for (const part of [`\`${field}\``, ...tells]) assert.ok(refusal.includes(part), `${JSON.stringify(filter)}: "${refusal}" does not say "${part}"`);
      }
    });
  }
});

describe('entries sorted by a date stand in time order', { skip }, () => {
  /** In time order; the first two are one moment, and the whole day stands before it. */
  const IN_ORDER = ['2026-12-24', '2026-12-24T02:00:00+02:00', '2026-12-24T10:00:00+02:00', '2026-12-24T08:00:00.500Z', '2026-12-24T09:00:00Z', '25.12.2026'];

  it('whatever form each was written in, both ways round', async () => {
    for (const n of [3, 5, 0, 4, 2, 1]) {
      const r = await d.rest(admin, 'POST', `/api/brain/spaces/${ORDERED}/chrono`, { title: String(n), type: 'event', startsAt: IN_ORDER[n], endsAt: IN_ORDER[n] });
      assert.equal(r.status, 201, r.text.slice(0, 300));
    }
    for (const sort of ['startsAt', 'endsAt']) for (const dir of ['asc', 'desc']) {
      const r = await d.rest(admin, 'POST', '/api/filter', page(ORDERED, { sort, dir }));
      assert.equal(r.status, 200, r.text.slice(0, 300));
      const expected = IN_ORDER.map((_, n) => String(n));
      assert.deepEqual(rowsOf(r).map(row => row.title), dir === 'asc' ? expected : expected.reverse(), `${sort} ${dir}`);
    }
  });
});
