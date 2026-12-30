/**
 * A statement that states a date of a chrono entry is read as the moment it names, by whichever literal it says so (Q-631).
 *
 * ## The rule
 *
 * - The translation of an RDF statement brings a date with one clear meaning into the standard form, for each of the three dates of an entry. A
 *   literal of a date type is read when its text is one that type can hold, so `xsd:dateTime` with a zone is; any other type, a text its type
 *   cannot hold and a text in a language are refused as `datatype-refused` or `language-tagged-literal`.
 * - A date that is not clear is kept as it is stated, and named.
 * - Only a chrono entry has these dates: a property of an entity that uses the same address keeps the text it was sent.
 * - An Update that names the moment an entry is stored with, in any spelling, means the statement the store holds, also while the stored text is
 *   not in the standard form yet or is not clear at all.
 *
 * The doors are asked by `an-rdf-import-turns-clear-dates-and-names-unclear-ones-db` and
 * `a-sparql-update-removes-a-date-by-the-literal-once-sent-db`.
 *
 * Run: node --test testing/standalone/a-chrono-date-in-rdf-is-read-as-the-moment-it-names.test.js (after the server build)
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { META, BASE } from './_rdf-writer-fixtures.mjs';
import { contextFor, fn, lit, mapper, q, RDF, reverse, SCHEMA_ORG, tagged, XSD } from './_quads-to-ops-doors.mjs';

const { YTHRIL_NS } = await import('../../server/dist/rdf/ythril-vocabulary.js');
const updateDates = await import('../../server/dist/rdf/sparql-update-dates.js').catch(() => ({}));

const START = `${SCHEMA_ORG}startDate`;
/** The three dates of an entry: the predicate of each, and how it stands in an operation. */
const DATES = {
  startsAt: { predicate: START, of: fields => fields.startsAt },
  endsAt: { predicate: `${SCHEMA_ORG}endDate`, of: fields => fields.endsAt },
  until: { predicate: `${YTHRIL_NS}recurrenceUntil`, of: fields => fields.recurrence?.until },
};
const typed = (text, type) => lit(text, `${XSD}${type}`);
const NINE = '2026-12-24T09:00:00.000Z';

const CLEAR = [
  [typed('2026-12-24', 'date'), '2026-12-24'],
  [typed('2026-12-24T10:00:00+01:00', 'dateTimeStamp'), NINE],
  [typed('2026-12-24T10:00:00+01:00', 'dateTime'), NINE],
  [typed('24.12.2026', 'string'), '2026-12-24'],
  [lit('2026-12-24T10:00+01:00'), NINE],
  [lit('24 grudnia 2026'), '2026-12-24'],
];
const UNCLEAR = [typed('2026-12-24T10:00:00', 'dateTime'), typed('2026-12-24+01:00', 'date'), lit('03/04/2026'), lit('some time in spring')];
const REFUSED = [
  [typed('24.12.2026', 'date'), 'datatype-refused'],
  [typed('2026-12-24', 'dateTime'), 'datatype-refused'],
  [typed('2026-12-24T10:00:00', 'dateTimeStamp'), 'datatype-refused'],
  [typed('2026', 'gYear'), 'datatype-refused'],
  [tagged('24 December 2026', 'en'), 'language-tagged-literal'],
];

const names = reverse.addressNames(META);
/** What the import makes of one subject's statements: the fields of its one operation, and its reasons. */
function translated(subject, kind, quads, meta = META) {
  const out = fn('quadsToOps')(quads, contextFor({ meta, names: reverse.addressNames(meta), quads, minted: new Map([[subject, { kind, id: 'minted' }]]) }));
  assert.equal(out.ops.length, 1);
  return { fields: out.ops[0].fields, reasons: out.reasons };
}
const ENTRY = 'http://entries.example/one';
const entry = (predicate, literal) => translated(ENTRY, 'chrono', [q(ENTRY, `${RDF}type`, `${BASE}vocab/chrono/event`), q(ENTRY, predicate, literal)]);
const said = literal => JSON.stringify(literal);

describe('a date of a chrono entry in an RDF file', () => {
  for (const [name, { predicate, of }] of Object.entries(DATES)) {
    it(`${name}: a clear one is brought into the standard form`, () => {
      for (const [literal, standard] of CLEAR) {
        const { fields, reasons } = entry(predicate, literal);
        assert.equal(of(fields), standard, said(literal));
        assert.deepEqual(reasons, [], said(literal));
      }
    });

    it(`${name}: one that is not clear is kept as stated and named`, () => {
      for (const literal of UNCLEAR) {
        const { fields, reasons } = entry(predicate, literal);
        assert.equal(of(fields), literal.value, said(literal));
        assert.deepEqual(reasons.map(r => [r.code, r.outcome, r.kept, r.quads.map(x => x.object)]), [['date-not-clear', 'recorded', true, [literal]]], said(literal));
      }
    });

    it(`${name}: a literal that is no date is refused`, () => {
      for (const [literal, code] of REFUSED) {
        const { fields, reasons } = entry(predicate, literal);
        assert.equal(of(fields), undefined, said(literal));
        assert.deepEqual(reasons.map(r => [r.code, r.outcome]), [[code, 'refused']], said(literal));
      }
    });
  }

  it('a property of an entity at the same address keeps its text', () => {
    const meta = { ...META, typeSchemas: { ...META.typeSchemas, entity: { show: { propertySchemas: { opens: { type: 'string', iri: START } } } } } };
    const show = 'http://shows.example/one';
    const { fields, reasons } = translated(show, 'entity', [q(show, `${RDF}type`, `${BASE}vocab/entity/show`), q(show, START, lit('24.12.2026'))], meta);
    assert.deepEqual([fields.properties, reasons], [{ opens: '24.12.2026' }, []]);
  });
});

describe('a date of a chrono entry in an Update', () => {
  const ID = 'meeting', SUBJECT = `${BASE}chrono/${ID}`;
  const entryWith = date => ({ _id: ID, title: 'Meeting', type: 'event', status: 'upcoming', tags: [], startsAt: '2026-12-01', ...date });
  /** The three dates, each set to `text` in a stored entry. */
  const HOLDING = { startsAt: text => ({ startsAt: text }), endsAt: text => ({ endsAt: text }), until: text => ({ recurrence: { freq: 'weekly', interval: 1, until: text } }) };

  /** The statements an Update of an entry stored with `doc` is planned with, for the ones it was sent with. */
  function read(doc, sent) {
    assert.equal(typeof updateDates.datesAsStored, 'function', 'datesAsStored is not exported by server/src/rdf/sparql-update-dates.ts');
    return updateDates.datesAsStored(sent, names, new Map([[fn('recordKey')('chrono', ID), { doc }]]));
  }
  /** The one statement the store writes for a date of `doc`. */
  function held(doc, predicate) {
    const [statement, ...more] = mapper.recordTriples(META, 'chrono', doc, { edgeDetails: 'rdf12' }).quads.filter(x => x.predicate.value === predicate);
    assert.ok(statement && more.length === 0, predicate);
    return statement;
  }

  const SAME = [
    // [the stored text, literals that name it]: in the standard form, not brought into it yet, and not clear.
    [NINE, CLEAR.filter(([, standard]) => standard === NINE).map(([literal]) => literal)],
    ['2026-12-24T09:00:00Z', [typed('2026-12-24T09:00:00Z', 'dateTimeStamp'), typed(NINE, 'dateTimeStamp'), lit('2026-12-24T10:00+01:00')]],
    ['2026-12-24', [typed('2026-12-24', 'date'), lit('24.12.2026')]],
    ['03/04/2026', [lit('03/04/2026')]],
    ['2026-12-24T10:00:00', [typed('2026-12-24T10:00:00', 'dateTime'), lit('2026-12-24T10:00:00')]],
  ];
  const OTHER = [
    [NINE, typed('2026-12-24', 'date')],
    [NINE, typed('2026-12-24T09:00:00.001Z', 'dateTimeStamp')],
    ['03/04/2026', typed('2026-04-03', 'date')],
    ['2026-12-24T10:00:00', typed('2026-12-24T10:00:00Z', 'dateTime')],
    ['2026-12-24', typed('24.12.2026', 'date')],
    ['2026-12-24', tagged('2026-12-24', 'en')],
  ];

  for (const [name, { predicate }] of Object.entries(DATES)) {
    it(`${name}: each literal of the stored moment is read as the stored statement, removed or inserted`, () => {
      for (const [text, literals] of SAME) {
        const doc = entryWith(HOLDING[name](text));
        const sent = literals.map(literal => q(SUBJECT, predicate, literal));
        const stored = sent.map(() => held(doc, predicate));
        assert.deepEqual(read(doc, { removed: sent, inserted: [] }), { removed: stored, inserted: [] }, text);
        assert.deepEqual(read(doc, { removed: [], inserted: sent }), { removed: [], inserted: stored }, text);
      }
    });

    it(`${name}: a literal of another moment stays as it was sent`, () => {
      for (const [text, literal] of OTHER) {
        const sent = { removed: [q(SUBJECT, predicate, literal)], inserted: [] };
        assert.deepEqual(read(entryWith(HOLDING[name](text)), sent), sent, `${text}: ${said(literal)}`);
      }
    });
  }

  it('a statement of another record, of another field and of an entry that is not stored stays as it was sent', () => {
    const sent = {
      removed: [q(`${BASE}entity/${ID}`, START, lit('24.12.2026')), q(SUBJECT, `${SCHEMA_ORG}description`, lit('24.12.2026'))],
      inserted: [q(`${BASE}chrono/new`, START, lit('24.12.2026'))],
    };
    assert.deepEqual(read(entryWith({ startsAt: '2026-12-24', description: '2026-12-24' }), sent), sent);
  });
});
