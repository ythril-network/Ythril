/**
 * A SPARQL Update removes a date by the literal that was once sent for it, stores a clear one in the standard form and refuses an unclear one (Q-631).
 *
 * ## The rule
 *
 * The store holds a date in the standard form, and a program that sent `2026-12-24T10:00:00+01:00` still names it that way when it takes the
 * statement back. So a date an Update states is brought into the standard form BEFORE it is compared with the stored one:
 *
 * - `DELETE DATA` with the literal once sent removes the date, and with another moment it removes nothing;
 * - `INSERT DATA` of the moment that is stored, in another spelling, is no change: the entry keeps its version;
 * - `INSERT DATA` of a clear date stores the standard form; an unclear one refuses the whole Update as `date-not-clear`, naming the statement;
 * - an unclear date that is stored already is removed by its own text, and an Update of another field leaves it alone;
 * - a clear one that is stored in another form is written in the standard form by such an Update, which writes the whole entry back;
 * - the parts of one Update (`;`) see one date in every spelling: what one part removed is gone for the next, and a removal taken back by another
 *   spelling of the same moment removes nothing.
 *
 * Every door of the Update is asked.
 *
 * Run: a Mongo the harness accepts (see `_mongo-harness.mjs`), then
 *      node --test testing/standalone/a-sparql-update-removes-a-date-by-the-literal-once-sent-db.test.js
 * (requires a prior `npm run build` in schema/ and server/)
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mongoSkipReason } from './_mongo-harness.mjs';
import { baseOf, openSparqlDoors, rdfMeta } from './_sparql-doors.mjs';

const skip = await mongoSkipReason();

const SPACE = 'sparqldates';
const ENTRY = `<${baseOf(SPACE)}chrono/meeting>`;
const LABEL = '<http://www.w3.org/2000/01/rdf-schema#label>';
const START = 'http://schema.org/startDate', END = 'http://schema.org/endDate';
const REPEAT = 'https://w3id.org/ythril/ns#recurrence';
const typed = (value, type) => `"${value}"^^<http://www.w3.org/2001/XMLSchema#${type}>`;
const says = (predicate, literal) => `DATA { ${ENTRY} <${predicate}> ${literal} }`;

const STORED = { startsAt: '2026-12-24T09:00:00.000Z', endsAt: '2026-12-31' };
const FIRST_SEQ = 5;
/** The stored start and end, each as a program may have sent it. */
const START_ONCE_SENT = [typed('2026-12-24T10:00:00+01:00', 'dateTimeStamp'), typed('2026-12-24T09:00:00Z', 'dateTime'), '"2026-12-24T10:00+01:00"'];
const END_ONCE_SENT = [typed('2026-12-31', 'date'), '"31.12.2026"', '"31 grudnia 2026"'];

describe('the dates of a SPARQL Update', { skip, timeout: 240_000 }, () => {
  let doors, key;
  const rows = () => doors.col(doors.spaceCollection(SPACE, 'chrono'));
  const entry = () => rows().findOne({ _id: 'meeting' });
  const datesOf = ({ startsAt, endsAt }) => ({ startsAt, endsAt });
  const store = async (dates) => {
    await rows().deleteMany({});
    await doors.seed(SPACE, 'chrono', [{ _id: 'meeting', spaceId: SPACE, title: 'Meeting', type: 'event', status: 'upcoming', seq: FIRST_SEQ, ...dates }]);
  };

  before(async () => {
    doors = await openSparqlDoors({ suite: 'q631sparql', spaces: [{ id: SPACE, meta: rdfMeta(SPACE) }] });
    await (await import('../../server/dist/brain/links-conversion.js')).convertAndMarkSpaces([{ id: SPACE }]);
    key = (await doors.mint('sparql-dates-admin', {}, { admin: true })).key;
  });
  after(async () => { await doors?.close(); });
  beforeEach(async () => { await store(STORED); });

  for (const door of ['rest', 'mcp', 'tool']) {
    describe(door, () => {
      const update = async (text) => {
        const answer = await doors.sparqlUpdate(door, key, SPACE, text);
        return { ...answer, said: `${text}\n${door} ${answer.status} ${answer.code} ${(answer.text ?? '').slice(0, 500)}` };
      };

      it('a date is removed by each literal it may have been sent as', async () => {
        for (const literal of END_ONCE_SENT) {
          await store(STORED);
          const answer = await update(`DELETE ${says(END, literal)}`);
          assert.equal(answer.status, 200, answer.said);
          assert.deepEqual(datesOf(await entry()), { startsAt: STORED.startsAt, endsAt: undefined }, answer.said);
        }
      });

      it('and exchanged by it in one Update', async () => {
        for (const literal of START_ONCE_SENT) {
          await store(STORED);
          const answer = await update(`DELETE ${says(START, literal)} ; INSERT ${says(START, typed('2027-01-31', 'date'))}`);
          assert.equal(answer.status, 200, answer.said);
          assert.deepEqual(datesOf(await entry()), { ...STORED, startsAt: '2027-01-31' }, answer.said);
        }
      });

      it('another moment removes nothing', async () => {
        const answer = await update(`DELETE ${says(END, '"30.12.2026"')}`);
        assert.equal(answer.status, 200, answer.said);
        const { seq, ...now } = await entry();
        assert.deepEqual({ seq, ...datesOf(now) }, { seq: FIRST_SEQ, ...STORED }, answer.said);
      });

      it('the stored moment in another spelling is no change', async () => {
        for (const literal of START_ONCE_SENT) {
          const answer = await update(`INSERT ${says(START, literal)}`);
          assert.equal(answer.status, 200, answer.said);
          const { seq, ...now } = await entry();
          assert.deepEqual({ seq, ...datesOf(now) }, { seq: FIRST_SEQ, ...STORED }, answer.said);
        }
      });

      it('a clear date is stored in the standard form', async () => {
        await store({ startsAt: STORED.startsAt });
        const answer = await update(`INSERT ${says(END, '"24.12.2026"')}`);
        assert.equal(answer.status, 200, answer.said);
        assert.equal((await entry()).endsAt, '2026-12-24', answer.said);
      });

      it('an unclear one refuses the Update whole and names the statement, not its text', async () => {
        // Not the time that the refusal's own text gives as its example.
        for (const literal of [typed('2026-12-24T08:15:00', 'dateTime'), '"03/04/2026"', '"some time in spring"']) {
          await store({ startsAt: STORED.startsAt });
          const answer = await update(`INSERT DATA { ${ENTRY} ${LABEL} "renamed" } ; DELETE DATA { ${ENTRY} ${LABEL} "Meeting" } ; INSERT ${says(END, literal)}`);
          assert.equal(answer.code, 'sparql_update_refused', answer.said);
          if (door !== 'mcp') assert.equal(answer.status, 422, answer.said);
          assert.ok(answer.text.includes('date-not-clear') && answer.text.includes(END), answer.said);
          assert.ok(!answer.text.includes(literal.split('"')[1]), `the refusal repeats the text: ${answer.said}`);
          const { title, seq, endsAt } = await entry();
          assert.deepEqual({ title, seq, endsAt }, { title: 'Meeting', seq: FIRST_SEQ, endsAt: undefined }, answer.said);
        }
      });

      it('an unclear date that is stored already stands through a change beside it, and goes by its own text', async () => {
        await store({ startsAt: STORED.startsAt, endsAt: '03/04/2026' });
        const renamed = await update(`DELETE DATA { ${ENTRY} ${LABEL} "Meeting" } ; INSERT DATA { ${ENTRY} ${LABEL} "Renamed" }`);
        assert.equal(renamed.status, 200, renamed.said);
        const { title, endsAt } = await entry();
        assert.deepEqual({ title, endsAt }, { title: 'Renamed', endsAt: '03/04/2026' }, renamed.said);
        const removed = await update(`DELETE ${says(END, '"03/04/2026"')}`);
        assert.equal(removed.status, 200, removed.said);
        assert.equal((await entry()).endsAt, undefined, removed.said);
      });

      it('a clear date that is stored in another form is written in the standard one by a change beside it', async () => {
        await store({ startsAt: '2026-12-24T10:00+01:00', endsAt: '31.12.2026' });
        const renamed = await update(`DELETE DATA { ${ENTRY} ${LABEL} "Meeting" } ; INSERT DATA { ${ENTRY} ${LABEL} "Renamed" }`);
        assert.equal(renamed.status, 200, renamed.said);
        const { title, ...dates } = await entry();
        assert.deepEqual({ title, ...datesOf(dates) }, { title: 'Renamed', ...STORED }, renamed.said);
      });

      it('a part sees what an earlier one removed or inserted by another spelling', async () => {
        const next = typed('2027-01-31', 'date');
        const exchanged = await update(`DELETE ${says(END, '"31.12.2026"')} ; INSERT { ${ENTRY} <${END}> ${next} } WHERE { FILTER NOT EXISTS { ${ENTRY} <${END}> ?any } }`);
        assert.equal(exchanged.status, 200, exchanged.said);
        assert.equal((await entry()).endsAt, '2027-01-31', exchanged.said);
        await store(STORED);
        const gone = await update(`INSERT ${says(END, '"31.12.2026"')} ; DELETE ${says(END, '"31 grudnia 2026"')}`);
        assert.equal(gone.status, 200, gone.said);
        assert.equal((await entry()).endsAt, undefined, gone.said);
      });

      it('an insert that is taken back takes the stored end with it, in whatever form the entry holds it', async () => {
        const literal = typed('2026-12-24T10:00:00+01:00', 'dateTimeStamp');
        for (const endsAt of ['2026-12-24T09:00:00.000Z', '2026-12-24T10:00:00+01:00']) {
          await store({ ...STORED, endsAt });
          const answer = await update(`INSERT ${says(END, literal)} ; DELETE ${says(END, literal)}`);
          assert.equal(answer.status, 200, answer.said);
          assert.equal((await entry()).endsAt, undefined, `stored as ${endsAt}: ${answer.said}`);
        }
      });

      it('a repeat whose end is stated again is not removed with the rest of it', async () => {
        const recurrence = { freq: 'weekly', interval: 1, until: '2027-01-31' };
        await store({ ...STORED, recurrence });
        const answer = await update(`DELETE { ${ENTRY} ?p ?o } WHERE { ${ENTRY} ?p ?o FILTER(STRSTARTS(STR(?p), "${REPEAT}")) } ; INSERT ${says(`${REPEAT}Until`, '"31.01.2027"')}`);
        assert.equal(answer.code, 'sparql_update_refused', answer.said);
        assert.deepEqual((await entry()).recurrence, recurrence, answer.said);
      });

      it('two starts are refused, also where one of them is the stored moment in another spelling', async () => {
        const answer = await update(`DELETE ${says(START, START_ONCE_SENT[0])} ; INSERT DATA { ${ENTRY} <${START}> ${START_ONCE_SENT[1]} , "24.12.2027" }`);
        assert.equal(answer.code, 'sparql_update_refused', answer.said);
        assert.ok(answer.text.includes('several-values'), answer.said);
        assert.deepEqual(datesOf(await entry()), STORED, answer.said);
      });
    });
  }
});
