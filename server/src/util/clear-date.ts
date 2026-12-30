/**
 * The standard form of a date somebody wrote, when it has ONE clear meaning, or why it has none.
 *
 * ## THE LIST OF FORMS IS FROZEN FOR ALL OF 7.x
 *
 * Each member of a network turns the dates it already stores by itself, in place, without a new version of the entry: same text, same function,
 * same result, so there is nothing to exchange. A 7.1 that turned one form more, or one form differently, would hold another text than a 7.0
 * member at the same version, and the two would make a second version of the entry. A new form waits for the next major release. The names of the
 * months (`text/month-names.ts`) are part of the list.
 *
 * ## The standard form
 *
 * A day (`2026-12-24`) or a UTC time of fixed width (`2026-12-24T09:00:00.000Z`), so text order is time order. A whole day never becomes a time.
 *
 * ## What has one clear meaning
 *
 * - ISO 8601: a day, or a time WITH its zone (`2026-12-24T10:00+01:00`). Seconds and a fraction may be missing, a space may stand for the `T`,
 *   `t` and `z` may be small (RFC 3339, section 5.6), the zone may read `+0100` or `+01`, and `20261224T090000Z` is taken.
 * - `24.12.2026`: a day with dots is always day first.
 * - `24 Dec 2026`, `Dec 24, 2026`, `24. Dezember 2026`, `24 grudnia 2026 r.`: the month by its name, in the languages of the client.
 * - `24/12/2026`, `2026/12/24`: with slashes, when every reading that is a day of the calendar is the SAME day.
 *
 * Everything else is refused. A time without a zone is another moment in each country, `03/04/2026` is two days, `tomorrow` depends on the day it
 * was written.
 *
 * ## What it prevents
 *
 * The JavaScript date parser accepts all of these by guessing: it reads `04.03.2026` as 3 April, `2026-02-30` as 2 March, and a time without a
 * zone by the clock of the server. So no text reaches it: the forms are matched here, and the calendar is asked through `util/iso-instant.ts`.
 *
 * It never throws, for any value, and its sentence repeats no free text of the caller, only a day and a clock it has read. A door refuses with
 * {@link unclearDateError}; whoever may not refuse (an arrival, an import, a stored entry) keeps the text where there is no `date`.
 */
import { isoInstant } from './iso-instant.js';
import { monthOfName } from '../text/month-names.js';

/** Why a value is no clear date. */
export type UnclearDate =
  | 'not-text'
  | 'no-zone'
  | 'two-readings'
  | 'two-digit-year'
  | 'not-in-calendar'
  | 'no-day'
  | 'unknown-form';

/** The standard form, or why there is none with what to send instead: `sentence` goes on after the name of the field. */
export type ClearDate =
  | { readonly date: string; readonly why?: undefined }
  | { readonly date?: undefined; readonly why: UnclearDate; readonly sentence: string };

type Refusal = Extract<ClearDate, { why: UnclearDate }>;

const DAY_FORM = '2026-12-24';
const TIME_FORM = '2026-12-24T10:00:00+01:00';

const NOT_TEXT: Refusal = { why: 'not-text', sentence: `must be a text: a day (${DAY_FORM}) or a time with its zone (${TIME_FORM})` };
const TWO_DIGIT_YEAR: Refusal = { why: 'two-digit-year', sentence: `has a year of two digits; send all four, as in ${DAY_FORM}` };
const NOT_IN_CALENDAR: Refusal = { why: 'not-in-calendar', sentence: `is no day or no time of the calendar; send one that exists, as in ${DAY_FORM} or ${TIME_FORM}` };
const NO_DAY: Refusal = { why: 'no-day', sentence: `names no day; send the whole day, as in ${DAY_FORM}` };
const UNKNOWN_FORM: Refusal = { why: 'unknown-form', sentence: `is no date with one clear meaning; send a day (${DAY_FORM}) or a time with its zone (${TIME_FORM})` };

/** Longer than any form below; a longer text is refused before a pattern reads it. */
const LONGEST = 64;

const ZONE = '(?<zone>[Zz]|[+-]\\d{2}(?::?\\d{2})?)?';
const FRACTION = '(?:\\.(?<fraction>\\d{1,9}))?';
const ISO_DAY = /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})$/;
const ISO_TIME = new RegExp(`^(?<day>\\d{4}-\\d{2}-\\d{2})[Tt ](?<clock>\\d{2}:\\d{2})(?::(?<second>\\d{2})${FRACTION})?${ZONE}$`);
const COMPACT_TIME = new RegExp(`^(?<year>\\d{4})(?<month>\\d{2})(?<dayOfMonth>\\d{2})[Tt](?<hour>\\d{2})(?<minute>\\d{2})(?<second>\\d{2})${FRACTION}${ZONE}$`);
const DOTS = /^(?<day>\d{1,2})\.(?<month>\d{1,2})\.(?<year>\d{4}|\d{2})$/;
const SLASHES = /^(?<a>\d{1,2})\/(?<b>\d{1,2})\/(?<year>\d{4}|\d{2})$/;
const SLASHES_YEAR_FIRST = /^(?<year>\d{4})\/(?<a>\d{1,2})\/(?<b>\d{1,2})$/;
const DAY_THEN_NAME = /^(?<day>\d{1,2})\.?\s+(?<name>\p{L}[\p{L}\p{M}]*)\.?\s+(?<year>\d{4}|\d{2})(?:\s+r\.)?$/u;
const NAME_THEN_DAY = /^(?<name>\p{L}[\p{L}\p{M}]*)\.?\s+(?<day>\d{1,2}),?\s+(?<year>\d{4}|\d{2})$/u;
const YEAR_OR_MONTH = /^\d{4}(?:-\d{2})?$/;

const FULL_YEAR = 4, TWO = 2;
const twoDigits = (n: string | number): string => String(n).padStart(TWO, '0');

/** The groups of `form` in `text`, or null. A group that took no part is undefined. */
function read(form: RegExp, text: string): Readonly<Record<string, string | undefined>> | null {
  return form.exec(text)?.groups ?? null;
}

/** The day in the standard form, or null when the calendar has none like it. */
function dayOf(year: string, month: string | number, day: string | number): string | null {
  const text = `${year}-${twoDigits(month)}-${twoDigits(day)}`;
  return isoInstant(text, 'start') === null ? null : text;
}

/** One day of the calendar from a form that leaves no choice. */
function oneDay(year: string, month: string | number, day: string | number): ClearDate {
  if (year.length < FULL_YEAR) return TWO_DIGIT_YEAR;
  const date = dayOf(year, month, day);
  return date === null ? NOT_IN_CALENDAR : { date };
}

/** A time: `clock` is `HH:mm` with what follows it, `zone` as it was written. */
function timeOf(day: string, clock: string, zone: string | undefined): ClearDate {
  if (zone === undefined) {
    if (isoInstant(`${day}T${clock}Z`, 'start') === null) return NOT_IN_CALENDAR;
    return { why: 'no-zone', sentence: `is a time without a zone, which is another moment in each country; send the same time with its zone (${day}T${clock}Z for UTC, ${day}T${clock}+01:00 for an hour ahead of it), or the day alone (${day})` };
  }
  // `+01` and `+0100` as `+01:00`: the one spelling `isoInstant` reads.
  const digits = zone.slice(1).replace(':', '');
  const offset = digits === '' ? 'Z' : `${zone[0]}${digits.slice(0, TWO)}:${digits.slice(TWO) || '00'}`;
  const date = isoInstant(`${day}T${clock}${offset}`, 'start');
  return date === null ? NOT_IN_CALENDAR : { date };
}

/** Two numbers with slashes beside a year: the days both orders name. One day is clear, two are not. */
function slashes(year: string, a: string, b: string): ClearDate {
  if (year.length < FULL_YEAR) return TWO_DIGIT_YEAR;
  const [first, second] = new Set([dayOf(year, a, b), dayOf(year, b, a)].filter(d => d !== null));
  if (first === undefined) return NOT_IN_CALENDAR;
  if (second === undefined) return { date: first };
  return { why: 'two-readings', sentence: `can be ${first} or ${second}; send the day you mean in this form` };
}

/** The standard form of `value` when it has one clear meaning, else why it has none. See the module docblock for the list. */
export function clearDate(value: unknown): ClearDate {
  if (typeof value !== 'string') return NOT_TEXT;
  const text = value.trim();
  if (text.length > LONGEST) return UNKNOWN_FORM;

  let m = read(ISO_DAY, text);
  if (m) return oneDay(m['year']!, m['month']!, m['day']!);

  m = read(ISO_TIME, text);
  if (m) return timeOf(m['day']!, `${m['clock']}${clockTail(m['second'], m['fraction'])}`, m['zone']);
  m = read(COMPACT_TIME, text);
  if (m) return timeOf(`${m['year']}-${m['month']}-${m['dayOfMonth']}`, `${m['hour']}:${m['minute']}${clockTail(m['second'], m['fraction'])}`, m['zone']);

  m = read(DOTS, text);
  if (m) return oneDay(m['year']!, m['month']!, m['day']!);
  m = read(SLASHES, text) ?? read(SLASHES_YEAR_FIRST, text);
  if (m) return slashes(m['year']!, m['a']!, m['b']!);

  m = read(DAY_THEN_NAME, text) ?? read(NAME_THEN_DAY, text);
  const month = m ? monthOfName(m['name']!) : undefined;
  if (m && month !== undefined) return oneDay(m['year']!, month, m['day']!);

  return YEAR_OR_MONTH.test(text) ? NO_DAY : UNKNOWN_FORM;
}

/** The seconds and the fraction as they stand behind `HH:mm`, nothing where they are missing. */
function clockTail(second: string | undefined, fraction: string | undefined): string {
  if (second === undefined) return '';
  return `:${second}${fraction === undefined ? '' : `.${fraction}`}`;
}

/** The sentence a door refuses `field` with, or null when `value` has one clear meaning. */
export function unclearDateError(field: string, value: unknown): string | null {
  const judged = clearDate(value);
  return judged.why === undefined ? null : `\`${field}\` ${judged.sentence}`;
}

const LEAP_YEAR = '(?:[0-9]{2}(?:0[48]|[2468][048]|[13579][26])|(?:[02468][048]|[13579][26])00)';
const CALENDAR_DAY = '(?:[0-9]{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12][0-9]|3[01])|(?:0[469]|11)-(?:0[1-9]|[12][0-9]|30)|02-(?:0[1-9]|1[0-9]|2[0-8]))'
  + `|${LEAP_YEAR}-02-29)`;
const UTC_CLOCK = 'T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]\\.[0-9]{3}Z';
/**
 * The standard form as a pattern for the database, the calendar included: a stored text matches exactly when {@link clearDate} reads it as itself.
 * A query cannot call the function, and a pattern of the width alone would take `2026-02-30`. The end is `(?![\s\S])`, not `$`, which in the
 * database's dialect also matches before a last line break.
 */
export const STANDARD_DATE = `^${CALENDAR_DAY}(?:${UTC_CLOCK})?(?![\\s\\S])`;
