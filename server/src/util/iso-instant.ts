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
 * It answers one question and holds no field names: the edge period (`brain/edge-validity.ts`) is its first caller, chrono's times the next (Q-631).
 */
import { isComparableIso } from './comparable-iso.js';

const FORM = /^(\d{4})(?:-(\d{2})(?:-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2}))?)?)?$/;

/** The last day of `month` (1-12) in `year`, proleptic Gregorian. */
function daysIn(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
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
 * The instant `text` names, as `YYYY-MM-DDTHH:mm:ss.sssZ`, or `null` when it is not one of the forms above (see the module docblock).
 * `reading`: how a date-only text is read, as its first instant (`'start'`) or as the first instant after it (`'after'`).
 */
export function isoInstant(text: unknown, reading: 'start' | 'after'): string | null {
  if (typeof text !== 'string') return null;
  const m = FORM.exec(text);
  if (!m) return null;
  const [, ys, mos, ds, hs, mis, ss, frac, offset] = m;
  const y = Number(ys);
  const mo = mos === undefined ? 1 : Number(mos);
  const d = ds === undefined ? 1 : Number(ds);
  if (mo < 1 || mo > 12 || d < 1 || d > daysIn(y, mo)) return null;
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
  const ms = frac === undefined ? 0 : Number(frac.slice(0, 3).padEnd(3, '0'));
  if (h > 23 || mi > 59 || s > 59) return null;
  let shift = 0;
  if (offset !== 'Z') {
    const oh = Number(offset!.slice(1, 3));
    const om = Number(offset!.slice(4, 6));
    if (oh > 23 || om > 59) return null;
    shift = (offset!.startsWith('-') ? -1 : 1) * (oh * 60 + om) * 60_000;
  }
  return fixedWidth(utcMillis(y, mo, d, h, mi, s, ms) - shift);
}
