/**
 * A chrono entry that holds an unclear date from before 7.0 is found, marked, and never called overdue (Q-631, D-113).
 *
 * ## The rule
 *
 * - "Overdue" is a statement about time, so it needs a due moment in the standard form (`util/clear-date.ts`). An entry whose due moment (`endsAt`,
 *   or `startsAt` without one) is unclear keeps its stored status, in the rows and in the filter alike.
 * - One such entry changes no answer about the others. The database turns a text into a time for the comparison and fails the whole query where it
 *   cannot, so one entry used to take the list of overdue ones away from everybody.
 * - A date the JavaScript parser would guess at (`03/04/2020`) is unclear, not overdue.
 * - The rows of `filter` name the unclear dates of an entry (`unclearDates`), and `filter` finds such entries with `unclearDates: true`. The mark is
 *   computed at each read, never stored, so it goes when the date is corrected. An open version of an entry is left out: nobody can edit one.
 *
 * Asked in a space with no rule on passed dates and in one where a type says that a passed date means nothing: the filter is built differently.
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

const SPACES = {
  dueplain: { suppressEmbeddings: true },
  dueruled: { suppressEmbeddings: true, typeSchemas: { chrono: { event: {}, diary: { whenDuePasses: 'nothing' } } } },
};

/** The dates of each entry, whether its due moment has passed, and which of its dates are unclear. */
const ENTRIES = {
  passedDay: { dates: { startsAt: '2020-01-01' }, overdue: true, unclear: [] },
  passedTime: { dates: { startsAt: '2020-01-01T09:00:00.000Z' }, overdue: true, unclear: [] },
  future: { dates: { startsAt: '2999-01-01' }, overdue: false, unclear: [] },
  words: { dates: { startsAt: 'some time in spring' }, overdue: false, unclear: ['startsAt'] },
  twoReadings: { dates: { startsAt: '03/04/2020' }, overdue: false, unclear: ['startsAt'] },
  noZone: { dates: { startsAt: '2020-01-01T09:00' }, overdue: false, unclear: ['startsAt'] },
  noText: { dates: { startsAt: 20200101 }, overdue: false, unclear: ['startsAt'] },
  clearEnd: { dates: { startsAt: '03/04/2020', endsAt: '2020-05-01' }, overdue: true, unclear: ['startsAt'] },
  unclearEnd: { dates: { startsAt: '2020-01-01', endsAt: 'when it is done' }, overdue: false, unclear: ['endsAt'] },
  unclearUntil: { dates: { startsAt: '2999-01-01', recurrence: { freq: 'weekly', interval: 1, until: '24.12.26' } }, overdue: false, unclear: ['recurrence.until'] },
  allUnclear: { dates: { startsAt: 'spring', endsAt: 'summer', recurrence: { freq: 'weekly', interval: 1, until: 'autumn' } }, overdue: false, unclear: ['startsAt', 'endsAt', 'recurrence.until'] },
};
const STORED = ['upcoming', 'active'];
const NAMES = Object.keys(ENTRIES);
const idOf = (name, status) => `${name}-${status}`;
const OPEN_VERSION = 'an-open-version';

let d, admin;

before(async () => {
  if (skip) return;
  d = await openViewDoors({ suite: 'uncleardue', openDoor: () => openPushDoor({
    suite: 'uncleardue', spaces: Object.entries(SPACES).map(([id, meta]) => ({ id, label: id, folders: [], meta })),
  }) });
  admin = (await d.mint('uncleardue-admin', {}, { admin: true })).key;
  for (const space of Object.keys(SPACES)) {
    const rows = STORED.flatMap(status => NAMES.map(name => ({ _id: idOf(name, status), status, ...ENTRIES[name].dates })));
    rows.push({ _id: OPEN_VERSION, status: 'completed', startsAt: 'spring', forkOf: idOf('passedDay', 'upcoming') });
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

for (const [space, meta] of Object.entries(SPACES)) for (const [transport, filter] of Object.entries(DOORS)) {
  const where = `${meta.typeSchemas ? 'a type exempt from the clock' : 'no rule on passed dates'}, by ${transport}`;

  describe(`the derived status beside unclear dates (${where})`, { skip }, () => {
    it('a filter for `overdue` answers the entries whose clear due moment has passed, and no other', async () => {
      const { refusal, rows } = await filter({ space, collection: 'chrono', filter: { status: 'overdue' }, deriveStatus: true });
      assert.equal(refusal, undefined);
      assert.deepEqual(sortedIds(rows), those(e => e.overdue));
    });

    it('a filter for `upcoming` or `active` keeps every entry that is not overdue, the unclear ones too', async () => {
      for (const asked of STORED) {
        const { refusal, rows } = await filter({ space, collection: 'chrono', filter: { status: asked }, deriveStatus: true });
        assert.equal(refusal, undefined, asked);
        assert.deepEqual(sortedIds(rows), those((e, status) => status === asked && !e.overdue), asked);
      }
    });

    it('the rows say the status the filter finds them by', async () => {
      const { rows } = await filter({ space, collection: 'chrono', filter: { status: { $in: STORED } }, deriveStatus: true });
      const said = Object.fromEntries(rows.map(r => [r._id, r.status]));
      const expected = Object.fromEntries(STORED.flatMap(status => NAMES.map(name => [idOf(name, status), ENTRIES[name].overdue ? 'overdue' : status])));
      assert.deepEqual(said, expected);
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
