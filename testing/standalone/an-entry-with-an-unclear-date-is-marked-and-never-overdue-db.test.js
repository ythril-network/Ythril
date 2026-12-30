/**
 * A chrono entry that holds an unclear date from before 7.0 is found, marked, and never called overdue for it (Q-631, D-113).
 *
 * ## The rule
 *
 * - "Overdue" is a statement about time, so it needs a due moment in the standard form (`util/clear-date.ts`). An entry whose due moment (`endsAt`,
 *   or `startsAt` without one) is in no such form keeps its stored status, in the rows and in the filter alike. That holds for an open version too:
 *   its dates stay as they were sent, even in a clear form, because its id is made from its text.
 * - One such entry changes no answer about the others. The database turns a text into a time for the comparison and fails the whole query where it
 *   cannot, so one entry used to take the list of overdue ones away from everybody.
 * - A date the JavaScript parser would guess at (`03/04/2020`) is unclear, not overdue.
 * - A row says the status the filter finds it by: whatever fields the caller asks for, and whichever types of the space go overdue.
 * - The rows of `filter` name the unclear dates of an entry (`unclearDates`), and `filter` finds such entries with `unclearDates: true`. The mark is
 *   computed at each read, never stored, so it goes when the date is corrected. An open version of an entry is left out: nobody can edit one.
 * - After a start, the dates a space stores are read once more, and a clear one from before 7.0 is turned then (`sync/stored-dates.ts`). Until that has
 *   ended, a filter on dates can miss an entry. So an answer about chrono names the spaces it read whose dates are still being read
 *   (`datesBeingRead`), and an answer that names none is complete.
 *
 * Asked in a space for each way the rule on passed dates can stand, because the filter is built differently for each: no rule, a type for which a
 * passed date means nothing, and a space for which it means nothing with one type that goes overdue all the same.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-entry-with-an-unclear-date-is-marked-and-never-overdue-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { openViewDoors, rowsOf } from './_view-doors.mjs';
import { openPushDoor, build } from './_push-door.mjs';

const skip = await mongoSkipReason();

/** Each space, what its schema says about a passed date, and the types that do not go overdue there. */
const SPACES = {
  dueplain: { says: 'no rule on passed dates', exempt: [], meta: {} },
  dueruled: { says: 'a type exempt from the clock', exempt: ['diary'],
    meta: { typeSchemas: { chrono: { event: {}, diary: { whenDuePasses: 'nothing' } } } } },
  duenothing: { says: 'a space exempt from the clock but for one type', exempt: ['diary'],
    meta: { whenDuePasses: 'nothing', typeSchemas: { chrono: { event: { whenDuePasses: 'overdue' }, diary: {} } } } },
};

const STORED = ['upcoming', 'active'];
const idOf = (name, status) => `${name}-${status}`;
const repeatedUntil = until => ({ recurrence: { freq: 'weekly', interval: 1, until } });
/** What each entry holds beside its status (its type is `event` where none is named), whether its due moment has passed, and its unclear dates. */
const ENTRIES = {
  passedDay: { holds: { startsAt: '2020-01-01' }, passed: true, unclear: [] },
  passedTime: { holds: { startsAt: '2020-01-01T09:00:00.000Z' }, passed: true, unclear: [] },
  passedDiary: { holds: { type: 'diary', startsAt: '2020-01-01' }, passed: true, unclear: [] },
  future: { holds: { startsAt: '2999-01-01' }, passed: false, unclear: [] },
  laterEnd: { holds: { startsAt: '2020-01-01', endsAt: '2999-01-01' }, passed: false, unclear: [] },
  words: { holds: { startsAt: 'some time in spring' }, passed: false, unclear: ['startsAt'] },
  twoReadings: { holds: { startsAt: '03/04/2020' }, passed: false, unclear: ['startsAt'] },
  noZone: { holds: { startsAt: '2020-01-01T09:00' }, passed: false, unclear: ['startsAt'] },
  noText: { holds: { startsAt: 20200101 }, passed: false, unclear: ['startsAt'] },
  clearEnd: { holds: { startsAt: '03/04/2020', endsAt: '2020-05-01' }, passed: true, unclear: ['startsAt'] },
  unclearEnd: { holds: { startsAt: '2020-01-01', endsAt: 'when it is done' }, passed: false, unclear: ['endsAt'] },
  unclearUntil: { holds: { startsAt: '2999-01-01', ...repeatedUntil('24.12.26') }, passed: false, unclear: ['recurrence.until'] },
  allUnclear: { holds: { startsAt: 'spring', endsAt: 'summer', ...repeatedUntil('autumn') }, passed: false, unclear: ['startsAt', 'endsAt', 'recurrence.until'] },
  openVersion: { holds: { startsAt: '2020-01-01T10:00:00+01:00', forkOf: idOf('passedDay', 'upcoming') }, passed: false, unclear: [] },
};
const NAMES = Object.keys(ENTRIES);
const VERSION_WITH_AN_UNCLEAR_DATE = 'an-open-version';

const isOverdue = (space, { holds, passed }) => passed && !SPACES[space].exempt.includes(holds.type);
/** The status each entry of `space` has to show, by id. */
const statusesIn = space => Object.fromEntries(STORED.flatMap(status =>
  NAMES.map(name => [idOf(name, status), isOverdue(space, ENTRIES[name]) ? 'overdue' : status])));

let d, admin;

before(async () => {
  if (skip) return;
  d = await openViewDoors({ suite: 'uncleardue', openDoor: () => openPushDoor({
    suite: 'uncleardue', spaces: Object.entries(SPACES).map(([id, { meta }]) => ({ id, label: id, folders: [], meta: { suppressEmbeddings: true, ...meta } })),
  }) });
  admin = (await d.mint('uncleardue-admin', {}, { admin: true })).key;
  for (const space of Object.keys(SPACES)) {
    const rows = STORED.flatMap(status => NAMES.map(name => ({ _id: idOf(name, status), status, ...ENTRIES[name].holds })));
    rows.push({ _id: VERSION_WITH_AN_UNCLEAR_DATE, status: 'completed', startsAt: 'spring', forkOf: idOf('passedDay', 'upcoming') });
    await d.door.coll(space, 'chrono').insertMany(rows.map(({ _id, ...extra }, i) => build.chrono(space, _id, i + 1, extra)));
  }
});
after(async () => { await d?.close(); });

/** `filter` by each transport: `{ refusal }` or `{ rows }`. */
const DOORS = {
  REST: async (args) => {
    const r = await d.rest(admin, 'POST', '/api/filter', { limit: 100, ...args });
    return r.status >= 400 ? { refusal: `${r.status} ${r.error}` } : { rows: rowsOf(r) };
  },
  MCP: async (args) => {
    const r = await d.mcp(admin, 'filter', { limit: 100, ...args });
    return r.isError ? { refusal: r.text } : { rows: rowsOf(r) };
  },
};
const sortedIds = rows => rows.map(r => r._id).sort();
/** The ids of the entries `keep` takes, over both stored statuses. */
const those = keep => STORED.flatMap(status => NAMES.filter(name => keep(ENTRIES[name], status)).map(name => idOf(name, status))).sort();
const saidBy = rows => Object.fromEntries(rows.map(r => [r._id, r.status]));

for (const [space, { says }] of Object.entries(SPACES)) for (const [transport, filter] of Object.entries(DOORS)) {
  const where = `${says}, by ${transport}`;

  describe(`the derived status beside unclear dates (${where})`, { skip }, () => {
    it('a filter for `overdue` answers the entries whose clear due moment has passed, and no other', async () => {
      const { refusal, rows } = await filter({ space, collection: 'chrono', filter: { status: 'overdue' }, deriveStatus: true });
      assert.equal(refusal, undefined);
      assert.deepEqual(sortedIds(rows), those(e => isOverdue(space, e)));
    });

    it('a filter for `upcoming` or `active` keeps every entry that is not overdue, the unclear ones too', async () => {
      for (const asked of STORED) {
        const { refusal, rows } = await filter({ space, collection: 'chrono', filter: { status: asked }, deriveStatus: true });
        assert.equal(refusal, undefined, asked);
        assert.deepEqual(sortedIds(rows), those((e, status) => status === asked && !isOverdue(space, e)), asked);
      }
    });

    it('the rows say the status the filter finds them by', async () => {
      const { rows } = await filter({ space, collection: 'chrono', filter: { status: { $in: STORED } }, deriveStatus: true });
      assert.deepEqual(saidBy(rows), statusesIn(space));
    });

    it('and say it whatever fields the caller asks for, which are the only ones answered', async () => {
      for (const projection of [{ status: 1 }, { status: 1, startsAt: 1 }, { startsAt: 0, endsAt: 0, type: 0, spaceId: 0 }]) for (const lang of [{}, { lang: 'en' }]) {
        const what = JSON.stringify({ projection, ...lang });
        const { refusal, rows } = await filter({ space, collection: 'chrono', filter: { status: { $in: STORED } }, deriveStatus: true, projection, ...lang });
        assert.equal(refusal, undefined, what);
        assert.deepEqual(saidBy(rows), statusesIn(space), what);
        const answered = field => (projection.status === 1 ? projection[field] === 1 : projection[field] !== 0);
        for (const { _id, unclearDates = [], languages: _languages, ...fields } of rows) {
          assert.deepEqual(Object.keys(fields).filter(field => !answered(field)), [], `${what}: ${_id} has a field nobody asked for`);
          assert.deepEqual(unclearDates, ENTRIES[_id.split('-')[0]].unclear.filter(path => answered(path.split('.')[0])), `${what}: ${_id}`);
        }
      }
    });
  });

  describe(`the mark for an unclear date (${where})`, { skip }, () => {
    it('a row names its unclear dates, and a row without one carries no mark', async () => {
      const { rows } = await filter({ space, collection: 'chrono', filter: { status: { $in: STORED } } });
      assert.equal(rows.length, STORED.length * NAMES.length);
      for (const row of rows) {
        const { unclear } = ENTRIES[row._id.split('-')[0]];
        assert.deepEqual(row.unclearDates, unclear.length > 0 ? unclear : undefined, row._id);
      }
    });

    it('`unclearDates: true` finds exactly the marked entries, without the open versions, and narrows the filter beside it', async () => {
      const all = await filter({ space, collection: 'chrono', unclearDates: true });
      assert.equal(all.refusal, undefined);
      assert.deepEqual(sortedIds(all.rows), those(e => e.unclear.length > 0));
      const some = await filter({ space, collection: 'chrono', filter: { status: 'active' }, unclearDates: true });
      assert.deepEqual(sortedIds(some.rows), those((e, status) => status === 'active' && e.unclear.length > 0));
    });

    it('`unclearDates` on another collection is refused by name', async () => {
      const { refusal } = await filter({ space, collection: 'entities', unclearDates: true });
      assert.match(refusal ?? 'answered', /`unclearDates`.*chrono/);
    });
  });
}

describe('an answer while the stored dates of a space are still being read', { skip }, () => {
  const [HELD, READ] = Object.keys(SPACES);
  /** The spaces an answer names as still being read, by each transport. */
  const NAMED = {
    REST: async args => (await d.rest(admin, 'POST', '/api/filter', { limit: 1, ...args })).body?.data,
    MCP: async args => (await d.mcp(admin, 'filter', { limit: 1, ...args })).structured,
  };

  for (const [transport, answerTo] of Object.entries(NAMED)) {
    it(`${transport}: names the space, for chrono alone, until its dates were read to the end`, async () => {
      const { holdDatesOf, releaseDatesOf } = await import('../../server/dist/sync/positions-ready.js');
      const named = async (args) => {
        const answer = await answerTo(args);
        assert.equal(typeof answer?.total, 'number', `no answer to ${JSON.stringify(args)}`);
        return answer.datesBeingRead;
      };
      holdDatesOf([HELD]);
      try {
        assert.deepEqual(await named({ space: HELD, collection: 'chrono', unclearDates: true }), [HELD]);
        assert.deepEqual(await named({ space: HELD, collection: 'chrono' }), [HELD]);
        assert.deepEqual(await named({ collection: 'chrono' }), [HELD], 'of all spaces it read, the one');
        assert.equal(await named({ space: READ, collection: 'chrono' }), undefined, 'another space');
        assert.equal(await named({ space: HELD, collection: 'entities' }), undefined, 'a collection without such dates');
      } finally { releaseDatesOf(HELD); }
      assert.equal(await named({ space: HELD, collection: 'chrono' }), undefined, 'read to the end');
    });
  }
});

describe('one page over several spaces', { skip }, () => {
  for (const [transport, filter] of Object.entries(DOORS)) {
    it(`${transport}: each row follows the rule of its own space, and holds the fields that were asked for`, async () => {
      const { refusal, rows } = await filter({ collection: 'chrono', filter: { status: { $in: STORED } }, deriveStatus: true, projection: { spaceId: 1, status: 1 } });
      assert.equal(refusal, undefined);
      for (const space of Object.keys(SPACES)) assert.deepEqual(saidBy(rows.filter(r => r.spaceId === space)), statusesIn(space), space);
      for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ['_id', 'spaceId', 'status']);
    });
  }
});
