/**
 * How the dates of a chrono entry are compared and which of them have no clear meaning (Q-631): the one place that knows the three date fields
 * and the text form they are compared in. The forms themselves are `util/clear-date.ts`.
 *
 * ## A date in a filter means the moment it names
 *
 * A stored date is text in the standard form, so text order is time order. A caller's date is not: `24.12.2026` sorts after every ISO date, and
 * `2026-12-24T10:00+01:00` after a moment later than it. {@link withClearDates} turns each into the standard form, at any depth, and refuses one with
 * no clear meaning, naming the field and what to send. Kept as sent: a year or a month (`2026-12`, compared as the beginning of a text), a pattern,
 * an expression (`$expr`), `null`, an existence test, a list compared as a whole, and a field of another name.
 *
 * ## A whole day and its first moment
 *
 * They are one moment and two texts: `2026-12-24` sorts before `2026-12-24T00:00:00.000Z`. So a bound there is written as the one of the two that
 * leaves both on the same side ({@link boundOf}); without that, "after 24 December" answers an entry of 24 December, 00:00. Equality tells them
 * apart, because a whole day is a value of its own.
 *
 * ## What cannot fail
 *
 * The due moment is compared as text with the standard form asked beside it ({@link duePassed}). A database expression that turns the text into a time
 * ends the whole query at the first entry it cannot turn, and guesses at others.
 */
import { clearDate, unclearDateError, STANDARD_DATE } from '../util/clear-date.js';

type Doc = Readonly<Record<string, unknown>>;

/** The dates of a chrono entry by their path, in the order an answer names them. */
export const DATE_PATHS: readonly string[] = ['startsAt', 'endsAt', 'recurrence.until'];

/** What the tools that take a filter say about its dates, so no two of them describe {@link withClearDates} differently. */
export const DATES_IN_A_FILTER = 'On a chrono entry\'s `startsAt`, `endsAt` and `recurrence.until`, a date to compare with may be written in any form with one clear '
  + 'meaning (`2026-12-24`, `24.12.2026`, `2026-12-24T10:00+01:00`) and means that day or moment: a bound takes or leaves a whole day together with its first '
  + 'moment in UTC. One with no clear meaning (`03/04/2026`, a time without its zone) is refused, naming the field and what to send. A year or a month alone '
  + '(`2026-12`), a pattern and a date inside `$expr` are compared as text.';

const FIRST_MOMENT = 'T00:00:00.000Z';
const LOGICAL: ReadonlySet<string> = new Set(['$and', '$or', '$nor']);
/** The operators that compare with one date and with a list of them, in both grammars of a filter (`$gte` and `gte`). */
const WITH_ONE: ReadonlySet<string> = new Set(['eq', 'ne', 'gt', 'gte', 'lt', 'lte']);
const WITH_A_LIST: ReadonlySet<string> = new Set(['in', 'nin', 'all']);

const isDoc = (v: unknown): v is Doc => v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
const nameOf = (operator: string): string => operator.replace(/^\$/, '');

/** The text to compare with for `date`, a date in the standard form: a bound takes or leaves a whole day together with its first moment. */
function boundOf(operator: string, date: string): string {
  if (operator === 'gt' || operator === 'lte') return date.includes('T') ? date : `${date}${FIRST_MOMENT}`;
  if (operator === 'gte' || operator === 'lt') return date.endsWith(FIRST_MOMENT) ? date.slice(0, -FIRST_MOMENT.length) : date;
  return date;
}

/** `filter` with each date in the form it is compared in, or the refusal of the first one with no clear meaning. */
export function withClearDates(filter: Doc): { filter: Record<string, unknown> } | { error: string } {
  const refused: string[] = [];

  function dateRead(path: string, operator: string, value: unknown): unknown {
    if (value === undefined || value === null || typeof value === 'object') return value;
    const read = clearDate(value);
    if (read.date !== undefined) return boundOf(operator, read.date);
    if (read.why !== 'no-day') refused.push(unclearDateError(path, value)!);
    return value;
  }

  function conditionRead(path: string, condition: unknown): unknown {
    if (!isDoc(condition)) return dateRead(path, 'eq', condition);
    return Object.fromEntries(Object.entries(condition).map(([key, value]): [string, unknown] => {
      const operator = nameOf(key);
      if (operator === 'not') return [key, isDoc(value) ? conditionRead(path, value) : value];
      if (WITH_A_LIST.has(operator) && Array.isArray(value)) return [key, value.map(v => dateRead(path, 'eq', v))];
      return [key, WITH_ONE.has(operator) ? dateRead(path, operator, value) : value];
    }));
  }

  function clausesRead(doc: Doc): Record<string, unknown> {
    return Object.fromEntries(Object.entries(doc).map(([key, value]): [string, unknown] => {
      if (LOGICAL.has(key) && Array.isArray(value)) return [key, value.map(clause => (isDoc(clause) ? clausesRead(clause) : clause))];
      return [key, DATE_PATHS.includes(key) ? conditionRead(key, value) : value];
    }));
  }

  const read = clausesRead(filter);
  return refused.length > 0 ? { error: refused[0]! } : { filter: read };
}

/**
 * The entries whose due moment, `endsAt` or `startsAt` without one, lies before `now`: alternatives for an `$or`, or for a `$nor` that wants the
 * others. An entry whose due moment is not in the standard form is never among them.
 */
export function duePassed(now: Date): Array<Record<string, unknown>> {
  const passed = { $regex: STANDARD_DATE, $lt: boundOf('lt', now.toISOString()) };
  return [{ endsAt: passed }, { endsAt: null, startsAt: passed }];
}

/** The entries that hold a date outside the standard form, without the unresolved versions of an entry: nobody can correct one of those. */
export const WITH_UNCLEAR_DATE: Doc = {
  forkOf: { $exists: false },
  $or: DATE_PATHS.map(path => ({ [path]: { $ne: null, $not: { $regex: STANDARD_DATE } } })),
};

/** The date `entry` holds at `path`, or `undefined`. */
export function dateAt(entry: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((at, key) => (isDoc(at) ? at[key] : undefined), entry);
}

/**
 * `rows` with `unclearDates` on each that holds a date with no clear meaning, naming those dates; the same array when there is none. Computed at each
 * read and never stored, so it needs no exchange between members and goes when the date is corrected. A date the caller projected away is not named.
 */
export function withUnclearDatesNamed<T extends object>(rows: readonly T[]): T[] {
  const named = rows.map(row => DATE_PATHS.filter(path => {
    const date = dateAt(row, path);
    return date !== undefined && date !== null && clearDate(date).why !== undefined;
  }));
  if (named.every(paths => paths.length === 0)) return rows as T[];
  return rows.map((row, i) => (named[i]!.length > 0 ? { ...row, unclearDates: named[i] } : row));
}
