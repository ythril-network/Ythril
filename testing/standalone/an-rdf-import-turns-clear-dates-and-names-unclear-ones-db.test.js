/**
 * An RDF import stores each date with one clear meaning in the standard form, and keeps and names an unclear one (Q-631).
 *
 * ## The rule
 *
 * An import brings a whole file in, and the person who runs it did not write each date in it. So it never refuses for an unclear date, in no
 * validation mode:
 *
 * - a date with one clear meaning is stored in the standard form, whether the file states it as text or as a typed literal;
 * - an unclear one, a time without a zone above all, is stored as the file states it, and the report names its statement under
 *   `date-not-clear`, by the length of the text and never by the text;
 * - the same file imported again changes nothing, and neither does the space's own export: a date the file spells in another way than the store
 *   is no change;
 * - a file that states a part of an entry leaves its other fields as they are stored, except that a clear date from before 7.0 is written back in
 *   the standard form: the import writes the whole entry.
 *
 * What a single write answers for the same dates is `a-write-door-turns-a-clear-date-and-refuses-an-unclear-one-db`; what an Update does with them is
 * `a-sparql-update-removes-a-date-by-the-literal-once-sent-db`.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/an-rdf-import-turns-clear-dates-and-names-unclear-ones-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { baseOf, openRdfImportDoors, rdfMeta, reasonCodes } from './_rdf-import-doors.mjs';

const skip = await mongoSkipReason();

const SPACES = { strict: 'rdfdatesstrict', warn: 'rdfdateswarn', off: 'rdfdatesoff' };
const RDFS_LABEL = 'http://www.w3.org/2000/01/rdf-schema#label';
const YTHRIL = 'https://w3id.org/ythril/ns#';
/** Where each date of an entry stands in a file. */
const PREDICATE = { startsAt: 'http://schema.org/startDate', endsAt: 'http://schema.org/endDate', until: `${YTHRIL}recurrenceUntil` };
const PLAIN = '2026-12-01';

const text = value => ({ value, turtle: `"${value}"` });
const typed = (value, type) => ({ value, turtle: `"${value}"^^<http://www.w3.org/2001/XMLSchema#${type}>` });
/** Each entry of the file: the date it states (its field and its literal) and what is stored for it; `unclear` ones are named. */
const ENTRIES = {
  day: { field: 'startsAt', sent: typed('2026-12-24', 'date'), stored: '2026-12-24' },
  offset: { field: 'startsAt', sent: typed('2026-12-24T10:00:00+01:00', 'dateTimeStamp'), stored: '2026-12-24T09:00:00.000Z' },
  zulu: { field: 'startsAt', sent: typed('2026-12-24T09:00:00Z', 'dateTime'), stored: '2026-12-24T09:00:00.000Z' },
  dots: { field: 'startsAt', sent: text('24.12.2026'), stored: '2026-12-24' },
  name: { field: 'endsAt', sent: text('31 grudnia 2026'), stored: '2026-12-31' },
  until: { field: 'until', sent: text('Dec 31, 2026'), stored: '2026-12-31' },
  // Not the time that the reason's own text gives as its example.
  noZone: { field: 'startsAt', sent: typed('2026-12-24T08:15:00', 'dateTime'), unclear: true },
  twoReadings: { field: 'endsAt', sent: text('03/04/2026'), unclear: true },
  noDate: { field: 'until', sent: text('some time in spring'), unclear: true },
};
const UNCLEAR = Object.keys(ENTRIES).filter(name => ENTRIES[name].unclear);
const subjectOf = name => `http://entries.example/${name}`;

/** The file, for the space whose terms it uses. */
function fileFor(space) {
  return Object.entries(ENTRIES).map(([name, { field, sent }]) => [
    `<${subjectOf(name)}> a <${baseOf(space)}vocab/chrono/event>`,
    `<${RDFS_LABEL}> "${name}"`, `<${YTHRIL}status> "upcoming"`,
    ...(field === 'startsAt' ? [] : [`<${PREDICATE.startsAt}> "${PLAIN}"`]),
    ...(field === 'until' ? [`<${YTHRIL}recurrenceFreq> "weekly"`, `<${YTHRIL}recurrenceInterval> 1`] : []),
    `<${PREDICATE[field]}> ${sent.turtle}`,
  ].join(' ; ')).join(' .\n') + ' .\n';
}

const dateOf = (row, field) => (field === 'until' ? row.recurrence?.until : row[field]);

describe('the dates of an RDF import', { skip, timeout: 240_000 }, () => {
  let doors, writer;
  before(async () => {
    doors = await openRdfImportDoors({ suite: 'q631rdfimport', spaces: Object.entries(SPACES).map(([mode, id]) => ({ id, meta: rdfMeta(id, { validationMode: mode }) })) });
    writer = await doors.mint('rdf-dates-writer', Object.fromEntries(Object.values(SPACES).map(id => [id, doors.row({ knowledge: 'write', schema: 'admin' })])));
  });
  after(async () => { await doors?.close(); });

  const rowsOf = async (space) => (await doors.records(space, 'chrono')).sort((a, b) => (a._id < b._id ? -1 : 1));
  /** The report names exactly the statements with an unclear date, each by its place and the length of its text. */
  function assertNamed(report, where) {
    assert.deepEqual(reasonCodes(report), ['date-not-clear'], where);
    const named = report.reasons.map(({ outcome, statements }) => {
      assert.equal(outcome, 'recorded', where);
      return statements;
    }).flat();
    assert.deepEqual(named.map(s => `${s.subject} ${s.predicate}`).sort(), UNCLEAR.map(name => `${subjectOf(name)} ${PREDICATE[ENTRIES[name].field]}`).sort(), where);
    const answer = JSON.stringify(report);
    for (const name of UNCLEAR) assert.ok(!answer.includes(ENTRIES[name].sent.value), `${where}: the report repeats the text of ${name}`);
  }

  for (const [mode, space] of Object.entries(SPACES)) {
    it(`${mode}: every entry is stored, clear dates in the standard form, unclear ones as sent and named`, async () => {
      const answer = await doors.importRest(writer.key, space, fileFor(space));
      assert.equal(answer.status, 200, answer.text.slice(0, 500));
      assert.equal(answer.body.kinds.chrono.inserted, Object.keys(ENTRIES).length);
      assertNamed(answer.body, mode);
      const byTitle = Object.fromEntries((await rowsOf(space)).map(row => [row.title, row]));
      for (const [name, { field, sent, stored }] of Object.entries(ENTRIES)) {
        assert.equal(dateOf(byTitle[name] ?? {}, field), stored ?? sent.value, `${name}: ${sent.turtle}`);
      }
    });

    it(`${mode}: the same file again, and the space's own export, change nothing`, async () => {
      const was = await rowsOf(space);
      const again = await doors.importRest(writer.key, space, fileFor(space));
      assert.equal(again.status, 200, again.text.slice(0, 500));
      assert.deepEqual({ ...again.body.kinds.chrono, unchanged: again.body.unchanged?.chrono }, { inserted: 0, converged: was.length, unchanged: was.length });
      assertNamed(again.body, `${mode}, again`);

      const exported = await doors.exportRest(writer.key, space, { format: 'turtle' });
      assert.equal(exported.status, 200);
      const back = await doors.importRest(writer.key, space, exported.text);
      assert.equal(back.status, 200, back.text.slice(0, 500));
      assert.deepEqual({ ...back.body.kinds.chrono, unchanged: back.body.unchanged?.chrono }, { inserted: 0, converged: was.length, unchanged: was.length });
      assert.deepEqual(await rowsOf(space), was);
    });
  }

  it('a file that states the title alone writes the stored dates back: clear ones in the standard form, an unclear one as it is', async () => {
    const space = SPACES.warn;
    const idOf = Object.fromEntries((await rowsOf(space)).map(row => [row.title, row._id]));
    // As a release before 7.0 stored them; the end of the second one is unclear already.
    const before7 = { name: { startsAt: '1.12.2026', endsAt: '31 grudnia 2026' }, twoReadings: { startsAt: '1 Dec 2026' } };
    const chrono = doors.col(doors.spaceCollection(space, 'chrono'));
    for (const [name, dates] of Object.entries(before7)) await chrono.updateOne({ _id: idOf[name] }, { $set: dates });

    const file = Object.keys(before7).map(name => `<${baseOf(space)}chrono/${idOf[name]}> <${RDFS_LABEL}> "${name} again" .`).join('\n');
    const answer = await doors.importRest(writer.key, space, file);
    assert.equal(answer.status, 200, answer.text.slice(0, 500));
    const now = Object.fromEntries((await rowsOf(space)).map(({ _id, title, startsAt, endsAt }) => [_id, { title, startsAt, endsAt }]));
    assert.deepEqual([now[idOf.name], now[idOf.twoReadings]], [
      { title: 'name again', startsAt: PLAIN, endsAt: ENTRIES.name.stored }, { title: 'twoReadings again', startsAt: PLAIN, endsAt: ENTRIES.twoReadings.sent.value },
    ], answer.text.slice(0, 500));
  });

  it('the tool of the assistants names the same statements, in a dry run as well', async () => {
    const answer = await doors.importMcp(writer.key, { space: SPACES.strict, document: fileFor(SPACES.strict), format: 'turtle', dryRun: true });
    assert.equal(answer.isError, false, answer.text.slice(0, 500));
    assertNamed(answer.structured, 'import_rdf');
  });
});
