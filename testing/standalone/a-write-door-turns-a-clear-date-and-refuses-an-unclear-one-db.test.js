/**
 * Every door that writes a chrono entry stores a clear date in the standard form and refuses an unclear one, naming the field (Q-631, D-113).
 *
 * ## The rule
 *
 * - The three dates of an entry are `startsAt`, `endsAt` and `recurrence.until`. A date with one clear meaning is stored in the standard form
 *   (`util/clear-date.ts` holds the forms, `a-date-with-one-clear-meaning-is-stored-in-one-form` states them one by one).
 * - An unclear date refuses the write: `400` by REST, an error by a tool, that one item in a bulk write, whose other items are stored. The answer
 *   names the field and what to send. Nothing of a refused write is stored.
 * - Only a date the caller states is judged. An entry that holds an unclear date from before 7.0 takes an update of its title, and one that states
 *   a clear start keeps the unclear end it did not mention. Where a change writes a stored date back, a clear one is written in the standard form.
 * - A bulk write answers counts, so it says which dates it turned, in the `normalised` list that turned edges stand in.
 *
 * ## The set of doors
 *
 * Derived: every judged write operation whose accepted fields hold `startsAt`, by REST and by its tool. An operation added later has no row in
 * `SEND` and fails the first case.
 *
 * Not here: SPARQL update, RDF import and a member's record. They keep or refuse by other rules and have files of their own.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-write-door-turns-a-clear-date-and-refuses-an-unclear-one-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { build } from './_push-door.mjs';
import { openViewDoors } from './_view-doors.mjs';

const skip = await mongoSkipReason();

const SPACE = 'cleardates';
const API = `/api/brain/spaces/${SPACE}`;

/** Each date of an entry: how a body states it, and where the stored entry holds it. */
const DATES = {
  startsAt: { state: text => ({ startsAt: text }), read: row => row.startsAt },
  endsAt: { state: text => ({ endsAt: text }), read: row => row.endsAt },
  'recurrence.until': { state: text => ({ recurrence: { freq: 'weekly', until: text } }), read: row => row.recurrence?.until },
};

/** One of each kind of clear date: a day in another form, a time with an offset, and the standard form itself. */
const TURNED = [
  ['24.12.2026', '2026-12-24'],
  ['2026-12-24T10:00+01:00', '2026-12-24T09:00:00.000Z'],
  ['2026-12-24', '2026-12-24'],
];

/** Two unclear dates, and what the answer must show the caller to send. */
const UNCLEAR = [
  ['03/04/2026', ['2026-04-03', '2026-03-04']],
  ['2026-12-24T10:00', ['2026-12-24T10:00Z', '2026-12-24T10:00+01:00']],
];

/** What an entry written before 7.0 may hold. */
const OLD_UNCLEAR = 'some time in spring';

let d, admin, operationsWithDates;

before(async () => {
  if (skip) return;
  d = await openViewDoors({ suite: 'cleardates', spaces: [SPACE] });
  admin = (await d.mint('cleardates-admin', {}, { admin: true })).key;
  const { JUDGED_WRITE_OPERATIONS, isBatchWriteOperation } = await import('../../server/dist/contract/judged-write-operations.js');
  const { acceptedWriteKeys } = await import('../../server/dist/contract/write-accepts.js');
  operationsWithDates = JUDGED_WRITE_OPERATIONS.filter(op => acceptedWriteKeys(op, isBatchWriteOperation(op) ? 'chrono' : undefined).has('startsAt'));
});

after(async () => { await d?.close(); });

const rest = (method, path, body) => d.rest(admin, method, `${API}${path}`, body);
const tool = (name, args) => d.mcp(admin, name, { space: SPACE, ...args });

const byRest = async (method, path, body) => {
  const r = await rest(method, path, body);
  assert.ok(r.status < 300 || r.status === 400, `${method} ${path} answered ${r.status}: ${r.text.slice(0, 300)}`);
  return { refusal: r.status === 400 ? r.error : null };
};
const byTool = async (name, args) => {
  const r = await tool(name, args);
  return { refusal: r.isError ? r.text : null };
};
/** A bulk answer read for its first item. */
const firstItem = (body) => ({ refusal: (body?.errors ?? []).find(e => e.type === 'chrono' && e.index === 0)?.reason ?? null });

/**
 * How each operation is sent, by each transport: `(id, fields) => { refusal }`, the sentence the caller reads, or null.
 * An operation that creates by default gets the title, type and start a create needs beside the fields of the case.
 */
const SEND = {
  'chrono.create': {
    creates: true,
    rest: (id, fields) => byRest('POST', '/chrono', fields),
    tool: (id, fields) => byTool('save_chrono', { checkDuplicates: false, ...fields }),
  },
  'chrono.update': {
    creates: false,
    rest: (id, fields) => byRest('PATCH', `/chrono/${id}`, fields),
    tool: (id, fields) => byTool('update_chrono', { id, ...fields }),
  },
  'bulk.write': {
    creates: true,
    rest: async (id, fields) => firstItem((await rest('POST', '/bulk', { chrono: [fields] })).body),
    tool: async (id, fields) => firstItem((await tool('save_bulk', { chrono: [fields] })).structured),
  },
};
const DOORS = Object.entries(SEND).flatMap(([operation, { creates, ...transports }]) =>
  Object.entries(transports).map(([transport, send]) => ({ name: `${operation} by ${transport}`, creates, send })));

const entries = () => d.door.coll(SPACE, 'chrono');

/** Store an entry the way a release before 7.0 left it, and answer its id. */
async function stored(extra = {}) {
  const id = randomUUID();
  await entries().insertOne(build.chrono(SPACE, id, 3, extra));
  return id;
}

/** Send `fields` through `at` on an entry of its own, and answer the refusal and the entry as it is stored afterwards (null when there is none). */
async function send(at, fields) {
  const title = `entry ${randomUUID()}`;
  if (at.creates) {
    const answer = await at.send(undefined, { title, type: 'event', startsAt: '2026-01-01', ...fields });
    return { ...answer, row: await entries().findOne({ title }) };
  }
  const id = await stored({ title });
  const answer = await at.send(id, fields);
  return { ...answer, row: await entries().findOne({ _id: id }) };
}

describe('every door that writes a chrono entry reads its dates alike', { skip }, () => {
  it('has a row for every operation whose fields hold a date', () => {
    assert.ok(operationsWithDates.length > 0, 'no judged operation takes `startsAt`: the scan is broken');
    assert.deepEqual(Object.keys(SEND).sort(), [...operationsWithDates].sort());
  });

  for (const at of DOORS) {
    it(`${at.name}: a clear date is stored in the standard form`, async () => {
      for (const [field, { state, read }] of Object.entries(DATES)) {
        for (const [sent, kept] of TURNED) {
          const { refusal, row } = await send(at, state(sent));
          assert.equal(refusal, null, `${field}: ${sent}`);
          assert.equal(read(row), kept, `${field}: ${sent}`);
        }
      }
    });

    it(`${at.name}: three dates turned in one write are all stored so, and the repeat keeps its other parts`, async () => {
      const { refusal, row } = await send(at, { startsAt: '24.12.2026', endsAt: '25.12.2026', recurrence: { freq: 'monthly', interval: 3, until: '31.12.2027' } });
      assert.equal(refusal, null);
      const { startsAt, endsAt, recurrence } = row;
      assert.deepEqual({ startsAt, endsAt, recurrence },
        { startsAt: '2026-12-24', endsAt: '2026-12-25', recurrence: { freq: 'monthly', interval: 3, until: '2027-12-31' } });
    });

    it(`${at.name}: an unclear date is refused with its field and what to send, and nothing is stored`, async () => {
      for (const [field, { state }] of Object.entries(DATES)) {
        for (const [sent, tells] of UNCLEAR) {
          const { refusal, row } = await send(at, { ...state(sent), description: 'of the refused write' });
          assert.ok(refusal, `${field}: ${sent} was not refused`);
          for (const part of [`\`${field}\``, ...tells]) assert.ok(refusal.includes(part), `${field}: "${refusal}" does not say "${part}"`);
          assert.equal(at.creates ? row : (row.description ?? null), null, `${field}: ${sent} was refused and stored`);
        }
      }
    });
  }
});

describe('only a date the caller states is judged', { skip }, () => {
  for (const at of DOORS.filter(d => !d.creates)) {
    it(`${at.name}: a new title goes through on an entry whose dates are unclear, and leaves them as they are`, async () => {
      const old = { startsAt: OLD_UNCLEAR, endsAt: OLD_UNCLEAR, recurrence: { freq: 'weekly', interval: 1, until: OLD_UNCLEAR } };
      const id = await stored(old);
      const { refusal } = await at.send(id, { title: 'a new title' });
      assert.equal(refusal, null);
      const { title, startsAt, endsAt, recurrence } = await entries().findOne({ _id: id });
      assert.deepEqual({ title, startsAt, endsAt, recurrence }, { title: 'a new title', ...old });
    });

    it(`${at.name}: taking a part of the repeat away writes its other parts back, a clear end in the standard form and an unclear one as it is`, async () => {
      for (const [until, kept] of [['Dec 31, 2026', '2026-12-31'], [OLD_UNCLEAR, OLD_UNCLEAR]]) {
        const id = await stored({ recurrence: { freq: 'weekly', interval: 2, until } });
        const { refusal } = await at.send(id, { deleteFields: ['recurrence.interval'] });
        assert.equal(refusal, null);
        assert.deepEqual((await entries().findOne({ _id: id })).recurrence, { freq: 'weekly', until: kept });
      }
    });
  }

  for (const at of DOORS.filter(d => d.creates)) {
    it(`${at.name}: a save by id with a clear start keeps the unclear end it does not mention`, async () => {
      const id = await stored({ title: 'an old entry', startsAt: OLD_UNCLEAR, endsAt: OLD_UNCLEAR });
      const { refusal } = await at.send(id, { id, title: 'an old entry', type: 'event', startsAt: '24.12.2026' });
      assert.equal(refusal, null);
      const { startsAt, endsAt } = await entries().findOne({ _id: id });
      assert.deepEqual({ startsAt, endsAt }, { startsAt: '2026-12-24', endsAt: OLD_UNCLEAR });
    });
  }
});

describe('a bulk write judges each item by itself and says which dates it turned', { skip }, () => {
  const bulk = {
    rest: async items => (await rest('POST', '/bulk', { chrono: items })).body,
    tool: async items => (await tool('save_bulk', { chrono: items })).structured,
  };
  for (const [transport, write] of Object.entries(bulk)) {
    it(`by ${transport}: the item with an unclear date is refused, the others are stored`, async () => {
      const run = randomUUID();
      const item = (n, startsAt) => ({ title: `${run} ${n}`, type: 'event', startsAt });
      const body = await write([item(0, '24.12.2026'), item(1, '03/04/2026'), item(2, '2026-12-25')]);
      assert.deepEqual(body.errors.map(e => [e.type, e.index]), [['chrono', 1]]);
      const rows = await entries().find({ title: { $regex: `^${run}` } }).sort({ title: 1 }).toArray();
      assert.deepEqual(rows.map(r => [r.title, r.startsAt]), [[`${run} 0`, '2026-12-24'], [`${run} 2`, '2026-12-25']]);
    });

    it(`by ${transport}: the answer names the item and the text of each date it turned, and no other`, async () => {
      const item = fields => ({ title: `entry ${randomUUID()}`, type: 'event', startsAt: '2026-12-24', ...fields });
      const body = await write([
        item({}),
        item({ startsAt: '24.12.2026', endsAt: '2026-12-31' }),
        item({ endsAt: '2026-12-24T10:00+01:00', recurrence: { freq: 'weekly', until: '31.12.2026' } }),
      ]);
      assert.deepEqual(body.errors, []);
      assert.deepEqual(body.normalised, [
        { type: 'chrono', index: 1, normalisedFrom: { startsAt: '24.12.2026' } },
        { type: 'chrono', index: 2, normalisedFrom: { endsAt: '2026-12-24T10:00+01:00', 'recurrence.until': '31.12.2026' } },
      ]);
    });
  }
});
