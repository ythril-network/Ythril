/**
 * A date with one clear meaning is turned into the standard form, and any other text is refused with its reason (Q-631, D-113).
 *
 * ## The rules this file states, on `util/clear-date.ts`
 *
 * - The standard form is a day (`2026-12-24`) or a UTC time of fixed width (`2026-12-24T09:00:00.000Z`), so text order is time order.
 *   A whole day never becomes a time.
 * - Clear and turned: ISO 8601 with a zone, a day with dots (day first), a day with the name of its month in a language of the client, and a day
 *   with slashes when every reading that exists names the same day.
 * - Everything else is refused, with a sentence that says what to send instead. It repeats no free text of the caller. For a time without a zone it
 *   shows two zones, because one example alone would be copied where it is wrong.
 * - The server's time zone decides nothing: every row below holds in three zones.
 * - THE LIST IS FROZEN FOR ALL OF 7.x. Each member turns its stored entries by itself, without a new version, so two members with two lists hold two
 *   texts at one version and make a second version of the entry. `CLEAR_BUT_NOT_ON_THE_LIST` holds forms a later release may be tempted to add:
 *   they wait for the next major release, and a row that begins to pass fails here.
 * - The web client calls a text unclear when the server does: it shows the standard form as a day or a time, and each refused text as it was written.
 *
 * The month names are checked against `Intl`, which this module does not read, and the slash rule against a calendar of this file's own, so a
 * name or a rule that is missing in the module is missed here too only if both leave it out.
 *
 * Run: node --test testing/standalone/a-date-with-one-clear-meaning-is-stored-in-one-form.test.js
 * (build the server first: npm run build:server)
 */
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { basename } from 'node:path';
import { clientModule } from './_client-module.mjs';
import { trackedSources } from './_sources.mjs';

const { clearDate, unclearDateError, STANDARD_DATE } = await import('../../server/dist/util/clear-date.js');
const { MONTH_NAMES } = await import('../../server/dist/text/month-names.js');

/** Text sent, and what is stored. */
const TURNED = [
  // The standard form reads as itself.
  ['2026-12-24', '2026-12-24'],
  ['2024-02-29', '2024-02-29'],
  ['2026-12-24T09:00:00.000Z', '2026-12-24T09:00:00.000Z'],
  // A time with its zone.
  ['2026-12-24T10:00+01:00', '2026-12-24T09:00:00.000Z'],
  ['2026-12-24T10:00:30+01:00', '2026-12-24T09:00:30.000Z'],
  ['2026-12-24T10:00:30.5+01:00', '2026-12-24T09:00:30.500Z'],
  ['2026-12-24T10:00:30.123456Z', '2026-12-24T10:00:30.123Z'],
  ['2026-12-24 10:00:00Z', '2026-12-24T10:00:00.000Z'],
  ['2026-12-24t10:00:00z', '2026-12-24T10:00:00.000Z'],
  ['2026-12-24T10:00:00+0100', '2026-12-24T09:00:00.000Z'],
  ['2026-12-24T10:00:00+01', '2026-12-24T09:00:00.000Z'],
  ['2026-12-24T10:00:00-05:30', '2026-12-24T15:30:00.000Z'],
  ['20261224T090000Z', '2026-12-24T09:00:00.000Z'],
  ['20261224T100000+0100', '2026-12-24T09:00:00.000Z'],
  // Midnight with an offset is the same moment on the day before, and stays a time.
  ['2026-12-24T00:00:00+01:00', '2026-12-23T23:00:00.000Z'],
  ['2026-12-31T23:30:00-01:00', '2027-01-01T00:30:00.000Z'],
  // A day with dots, day first.
  ['24.12.2026', '2026-12-24'],
  ['4.3.2026', '2026-03-04'],
  ['04.03.2026', '2026-03-04'],
  // A day with the name of its month.
  ['24 Dec 2026', '2026-12-24'],
  ['Dec 24, 2026', '2026-12-24'],
  ['Dec 24 2026', '2026-12-24'],
  ['December 24, 2026', '2026-12-24'],
  ['24. Dezember 2026', '2026-12-24'],
  ['24. Dez. 2026', '2026-12-24'],
  ['1. Jänner 2026', '2026-01-01'],
  ['3. MÄRZ 2026', '2026-03-03'],
  ['3. Ma\u0308rz 2026', '2026-03-03'],
  ['24 grudnia 2026', '2026-12-24'],
  ['24 grudnia 2026 r.', '2026-12-24'],
  ['24 gru 2026', '2026-12-24'],
  // Slashes, when only one day remains.
  ['24/12/2026', '2026-12-24'],
  ['12/24/2026', '2026-12-24'],
  ['5/5/2026', '2026-05-05'],
  ['2026/12/24', '2026-12-24'],
  // Space around it.
  ['  2026-12-24 ', '2026-12-24'],
];

/** Text sent, why it is refused, and what the sentence must tell the caller to send. */
const REFUSED = [
  ['2026-12-24T10:00:00', 'no-zone', ['2026-12-24T10:00:00Z', '2026-12-24T10:00:00+01:00', '(2026-12-24)']],
  ['2026-12-24T10:00', 'no-zone', ['2026-12-24T10:00Z', '2026-12-24T10:00+01:00', '(2026-12-24)']],
  ['2026-12-24 10:00:00.123', 'no-zone', ['2026-12-24T10:00:00.123Z', '2026-12-24T10:00:00.123+01:00', '(2026-12-24)']],
  ['20261224T100000', 'no-zone', ['2026-12-24T10:00:00Z', '2026-12-24T10:00:00+01:00', '(2026-12-24)']],
  ['03/04/2026', 'two-readings', ['2026-04-03', '2026-03-04']],
  ['2026/03/04', 'two-readings', ['2026-03-04', '2026-04-03']],
  ['24.12.26', 'two-digit-year', ['all four']],
  ['24/12/26', 'two-digit-year', ['all four']],
  ['24 Dec 26', 'two-digit-year', ['all four']],
  ['Dec 24, 26', 'two-digit-year', ['all four']],
  ['2026-02-30', 'not-in-calendar', ['calendar']],
  ['2025-02-29', 'not-in-calendar', ['calendar']],
  ['2026-13-01', 'not-in-calendar', ['calendar']],
  ['31.04.2026', 'not-in-calendar', ['calendar']],
  ['31 April 2026', 'not-in-calendar', ['calendar']],
  ['13/13/2026', 'not-in-calendar', ['calendar']],
  ['2026-12-24T24:00:00Z', 'not-in-calendar', ['calendar']],
  ['2026-12-24T25:00:00', 'not-in-calendar', ['calendar']],
  ['0000-01-01T00:00:00+01:00', 'not-in-calendar', ['calendar']],
  ['2026-12', 'no-day', ['whole day']],
  ['2026', 'no-day', ['whole day']],
  ['', 'unknown-form', ['2026-12-24']],
  ['tomorrow', 'unknown-form', ['2026-12-24']],
  ['next Tuesday', 'unknown-form', ['2026-12-24']],
  ['1766570400', 'unknown-form', ['2026-12-24']],
  ['24 Foo 2026', 'unknown-form', ['2026-12-24']],
  ['2026-12-24\n2026-12-25', 'unknown-form', ['2026-12-24']],
  [1766570400000, 'not-text', ['text']],
  [null, 'not-text', ['text']],
  [undefined, 'not-text', ['text']],
  [{ date: '2026-12-24' }, 'not-text', ['text']],
  [['2026-12-24'], 'not-text', ['text']],
];

/** Forms a person reads without doubt, left out on purpose: see the header. A form that begins to pass here forks entries between two members of 7.x. */
const CLEAR_BUT_NOT_ON_THE_LIST = [
  'Thursday, 24 December 2026', 'Thu, 24 Dec 2026 09:00:00 +0100', '24th December 2026', 'December 24th, 2026', '20261224', '2026-358', '2026-W52-4',
  '24-Dec-2026', '24. 12. 2026', '24.12.2026 10:00', '2026-12-24 10:00 UTC', '2026-12-24T10:00:00+01:00[Europe/Berlin]', '24 wrzesnia 2026',
];

/** One zone behind UTC, one far ahead of it, and UTC itself. */
const ZONES = ['America/New_York', 'Pacific/Kiritimati', 'UTC'];

describe('a date with one clear meaning is stored in one form', () => {
  const zoneBefore = process.env.TZ;
  after(() => { if (zoneBefore === undefined) delete process.env.TZ; else process.env.TZ = zoneBefore; });

  it('turns every clear form and refuses every other one, alike in three server time zones', () => {
    const offsets = new Set();
    for (const zone of ZONES) {
      process.env.TZ = zone;
      offsets.add(new Date(2026, 11, 24).getTimezoneOffset());
      for (const [sent, stored] of TURNED) assert.deepEqual(clearDate(sent), { date: stored }, `${JSON.stringify(sent)} in ${zone}`);
      for (const [sent, why] of REFUSED) assert.equal(clearDate(sent).why, why, `${JSON.stringify(sent)} in ${zone}`);
      for (const sent of CLEAR_BUT_NOT_ON_THE_LIST) assert.equal(clearDate(sent).why, 'unknown-form', `${sent} in ${zone}: the list is frozen for all of 7.x`);
    }
    assert.equal(offsets.size, ZONES.length, 'the zone of this process did not change, so the rows ran three times in one zone');
  });

  it('reads its own answer as itself, so a second pass or a second member changes nothing', () => {
    for (const [, stored] of TURNED) assert.deepEqual(clearDate(stored), { date: stored });
  });

  it('puts turned times in time order as text, a whole day before its first moment', () => {
    const inOrder = ['2026-12-24', '2026-12-24T02:00:00+02:00', '2026-12-24T10:00:00+02:00', '2026-12-24T08:00:00.500Z', '2026-12-24T09:00:00Z', '25.12.2026']
      .map(sent => clearDate(sent).date);
    assert.deepEqual([...inOrder].sort(), inOrder);
    assert.equal(new Set(inOrder).size, inOrder.length);
  });

  it('reads a day the way each language of the client writes it, long and short', () => {
    const languages = trackedSources('client/public/assets/i18n', { ext: ['.json'], floor: 3 }).map(f => basename(String(f), '.json')).sort();
    assert.deepEqual(Object.keys(MONTH_NAMES).sort(), languages, 'a language of the client has no month names, or the reverse');
    for (const language of languages) {
      for (const month of ['long', 'short']) {
        const write = new Intl.DateTimeFormat(language, { day: 'numeric', month, year: 'numeric', timeZone: 'UTC' });
        for (let m = 0; m < 12; m++) {
          const day = new Date(Date.UTC(2026, m, 24));
          assert.deepEqual(clearDate(write.format(day)), { date: day.toISOString().slice(0, 10) }, `${language}, ${month}: ${write.format(day)}`);
        }
      }
    }
  });

  it('gives no name of a month two meanings across the languages', () => {
    const meaning = new Map();
    for (const [language, months] of Object.entries(MONTH_NAMES)) {
      assert.equal(months.length, 12, language);
      months.forEach((names, i) => {
        for (const name of names) {
          assert.equal(meaning.get(name) ?? i, i, `'${name}' names two months`);
          meaning.set(name, i);
        }
      });
    }
  });

  it('turns a day with slashes exactly when the readings that exist name one day', () => {
    const exists = (month, day) => { const d = new Date(Date.UTC(2026, month - 1, day)); return month >= 1 && month <= 12 && day >= 1 && d.getUTCMonth() === month - 1; };
    const iso = (month, day) => `2026-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const seen = { turned: 0, 'two-readings': 0, 'not-in-calendar': 0 };
    for (let a = 0; a <= 32; a++) {
      for (let b = 0; b <= 32; b++) {
        const days = [...new Set([[b, a], [a, b]].filter(([m, d]) => exists(m, d)).map(([m, d]) => iso(m, d)))];
        for (const sent of [`${a}/${b}/2026`, `2026/${a}/${b}`]) {
          const read = clearDate(sent);
          if (days.length === 1) { assert.deepEqual(read, { date: days[0] }, sent); seen.turned++; continue; }
          const why = days.length === 2 ? 'two-readings' : 'not-in-calendar';
          assert.equal(read.why, why, sent);
          seen[why]++;
        }
      }
    }
    for (const [outcome, count] of Object.entries(seen)) assert.ok(count > 100, `${outcome}: only ${count} texts`);
  });

  it('names the field, the reason and what to send, in one sentence that repeats no free text', () => {
    for (const [sent, why, tells] of REFUSED) {
      const said = unclearDateError('startsAt', sent);
      assert.match(said, /^`startsAt` [a-z].*[^.]$/, `${why}: ${said}`);
      for (const part of tells) assert.ok(said.includes(part), `${JSON.stringify(sent)}: "${said}" does not say "${part}"`);
    }
    for (const [sent] of TURNED) assert.equal(unclearDateError('startsAt', sent), null, sent);
    const marker = 'a-text-nobody-should-see-again';
    assert.ok(!unclearDateError('endsAt', marker).includes(marker));
  });

  it('is a day or a time to the web client too, and a refused text is unclear there', async () => {
    const { chronoDateKind } = await clientModule('client/src/app/core/chrono-date.ts');
    for (const [, stored] of TURNED) assert.equal(chronoDateKind(stored), stored.includes('T') ? 'moment' : 'day', stored);
    const refused = [...REFUSED.map(([sent]) => sent).filter(sent => typeof sent === 'string'), ...CLEAR_BUT_NOT_ON_THE_LIST];
    for (const sent of refused) assert.equal(chronoDateKind(sent), 'unclear', JSON.stringify(sent));
  });

  it('answers for any value and any length, and never throws', () => {
    const odd = ['\ud800', '9'.repeat(1_000_000), ' '.repeat(1_000_000), `24 ${'z'.repeat(1_000_000)} 2026`, Symbol('x'), 1n, NaN, () => '2026-12-24', new Date(NaN)];
    for (const value of odd) {
      const read = clearDate(value);
      assert.equal(read.date, undefined);
      assert.ok(unclearDateError('startsAt', value).length < 300);
    }
  });

  it('describes the standard form to the database exactly as it reads it', () => {
    const pattern = () => new RegExp(STANDARD_DATE);
    const two = n => String(n).padStart(2, '0');
    let standard = 0;
    for (const year of ['0000', '0004', '1900', '2000', '2023', '2024', '2026', '2100', '9999']) {
      for (let month = 0; month <= 13; month++) {
        for (let day = 0; day <= 32; day++) {
          const text = `${year}-${two(month)}-${two(day)}`;
          const read = clearDate(text).date === text;
          assert.equal(pattern().test(text), read, text);
          assert.equal(pattern().test(`${text}T23:59:59.999Z`), read, `${text}T23:59:59.999Z`);
          if (read) standard++;
        }
      }
    }
    assert.ok(standard > 3_000, `only ${standard} days were in the standard form`);
    const times = ['2026-12-24T24:00:00.000Z', '2026-12-24T10:60:00.000Z', '2026-12-24T10:00:60.000Z', '2026-12-24T10:00:00Z', '2026-12-24T10:00:00.000+00:00', '2026-12-24\n', ' 2026-12-24', '2026-12-24T'];
    for (const text of times) assert.equal(pattern().test(text), false, JSON.stringify(text));
  });
});
