/**
 * The fixed-width UTC instant an ISO 8601 text names, or `null` when it names none — the one reading of "a time a caller wrote" into the
 * comparable form (`util/comparable-iso.ts`) that sorts as text.
 *
 * ## What it prevents
 *
 * A stored time compared with `<` must be the fixed-width `Z` form, or text order is not time order: `2021-03-15T09:30+01:00` sorts after
 * `2021-03-15T08:45:00.000Z` and is earlier. A reader written per field accepts what `Date.parse` accepts, which includes local times (an instant
 * that depends on the server's zone), `2021-02-30` (rolled over into March) and two-digit years. Here the forms are closed and every calendar
 * field is checked, so a text is an instant or it is refused.
 *
 * ## The forms
 *
 * A year (`2021`), a month (`2021-03`), a day (`2021-03-15`), or a date-time with its offset (`2021-03-15T09:30`, with optional seconds and
 * fraction, then `Z` or `±HH:MM`). Years 0000 to 9999, so the stored form keeps its width. A date-time with no offset is refused: it names an
 * instant only once a zone is guessed. A fraction past milliseconds is cut, never rounded (rounding could carry into the next second).
 *
 * ## Reading a date-only text as a start or as an end
 *
 * `reading: 'start'` reads a date-only text as its first instant. `reading: 'after'` reads it as the first instant AFTER it, which is what the end
 * of a half-open period `[start, end)` means when the caller writes the last period it covers: `"2023"` as an end holds through the whole of 2023 and
 * is `2024-01-01T00:00:00.000Z`. A date-time names one instant and is read the same either way, so a stored value reads back as itself.
 *
 * It answers one question and holds no field names: the edge period (`brain/edge-validity.ts`) asks it, and the reader of a date somebody wrote in
 * any form (`util/clear-date.ts`, Q-631).
 */
import { isComparableIso } from './comparable-iso.js';

/** Year, month, day, hour, minute, second, fraction, then the offset: `Z`, or its sign, hours and minutes. */
const FORM = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:(Z)|([+-])(\d{2}):(\d{2})))?)?)?$/;

/** Days per month of a common year, January first; February gains its leap day in {@link daysIn}. */
const DAYS_IN_MONTH: readonly number[] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const FEBRUARY = 2, MONTHS = 12;
/** The Gregorian leap rule: every fourth year, but not a century unless every fourth century. */
const LEAP_EVERY = 4, CENTURY = 100, LEAP_CENTURY = 400;
/** The largest hour, minute and second a time may state (no hour 24, no leap second). */
const LAST_HOUR = 23, LAST_MINUTE = 59, LAST_SECOND = 59;
/** The fraction digits the stored form keeps: milliseconds. */
const MS_DIGITS = 3;
const MS_PER_MINUTE = 60_000, MINUTES_PER_HOUR = 60;

/** The last day of `month` (1-12) in `year`, proleptic Gregorian. */
function daysIn(year: number, month: number): number {
  const leap = year % LEAP_EVERY === 0 && (year % CENTURY !== 0 || year % LEAP_CENTURY === 0);
  return DAYS_IN_MONTH[month - 1]! + (month === FEBRUARY && leap ? 1 : 0);
}

/** Milliseconds since the epoch of a UTC calendar time; `setUTCFullYear` because `Date.UTC` reads years 0-99 as 1900-1999. */
function utcMillis(y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ms = 0): number {
  const at = new Date(0);
  at.setUTCFullYear(y, mo - 1, d);
  at.setUTCHours(h, mi, s, ms);
  return at.getTime();
}

/** `millis` as the fixed-width form, or `null` when its year is outside 0000-9999. */
function fixedWidth(millis: number): string | null {
  const text = new Date(millis).toISOString();
  return isComparableIso(text) ? text : null;
}

/**
 * Whether `text` is the stored form itself: a fixed-width UTC instant every calendar field of which holds (`2021-02-30T00:00:00.000Z` has the
 * width and is no instant). The question an arriving bound asks, since a receiver never normalises what a peer sent (its hash would then differ
 * from the sender's): the canonical text reads back as itself, and any other text, or any other instant's spelling, does not.
 */
export function isStoredInstant(text: unknown): text is string {
  return isComparableIso(text) && isoInstant(text, 'start') === text;
}

/**
 * Whether `text` is a form that reads as a start but not as an end: a date-only text in the last year (`"9999"`, `"9999-12"`, `"9999-12-31"`),
 * whose first instant AFTER it is in year 10000 and has no stored form. A caller who sent one is told that, not that years to 9999 are accepted.
 */
export function endsPastLastYear(text: unknown): boolean {
  return isoInstant(text, 'start') !== null && isoInstant(text, 'after') === null;
}

/**
 * The instant `text` names, as `YYYY-MM-DDTHH:mm:ss.sssZ`, or `null` when it is not one of the forms above (see the module docblock).
 * `reading`: how a date-only text is read, as its first instant (`'start'`) or as the first instant after it (`'after'`).
 */
export function isoInstant(text: unknown, reading: 'start' | 'after'): string | null {
  if (typeof text !== 'string') return null;
  const m = FORM.exec(text);
  if (!m) return null;
  const [, ys, mos, ds, hs, mis, ss, frac, zulu, sign, ohs, oms] = m;
  const y = Number(ys);
  const mo = mos === undefined ? 1 : Number(mos);
  const d = ds === undefined ? 1 : Number(ds);
  if (mo < 1 || mo > MONTHS || d < 1 || d > daysIn(y, mo)) return null;
  if (hs === undefined) {
    // Date-only: the first instant of the year, month or day, or of the one after it.
    if (reading === 'start') return fixedWidth(utcMillis(y, mo, d));
    if (mos === undefined) return fixedWidth(utcMillis(y + 1, 1, 1));
    if (ds === undefined) return fixedWidth(utcMillis(y, mo + 1, 1));
    return fixedWidth(utcMillis(y, mo, d + 1));
  }
  const h = Number(hs);
  const mi = Number(mis);
  const s = ss === undefined ? 0 : Number(ss);
  const ms = frac === undefined ? 0 : Number(frac.slice(0, MS_DIGITS).padEnd(MS_DIGITS, '0'));
  if (h > LAST_HOUR || mi > LAST_MINUTE || s > LAST_SECOND) return null;
  let shift = 0;
  if (zulu === undefined) {
    const oh = Number(ohs);
    const om = Number(oms);
    if (oh > LAST_HOUR || om > LAST_MINUTE) return null;
    shift = (sign === '-' ? -1 : 1) * (oh * MINUTES_PER_HOUR + om) * MS_PER_MINUTE;
  }
  return fixedWidth(utcMillis(y, mo, d, h, mi, s, ms) - shift);
}
