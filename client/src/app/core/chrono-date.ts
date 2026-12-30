/**
 * What the stored date of a chrono entry is: a whole day, a moment, or a text without one clear meaning (Q-631).
 *
 * The server stores a date in one form, a day (`2026-12-24`) or a UTC time. A text it cannot read with one meaning stays as somebody wrote it: a
 * version before 7.0, an import or another member may have sent one.
 *
 * What it prevents: the parser of the browser answers for all three. It reads a whole day as midnight UTC, which is the day before in America; it
 * takes `03/04/2026` for the 4th of March, and `2026-02-30` for the 2nd. So a stored date is asked here before anything formats or edits it.
 *
 * The server's rule is `server/src/util/clear-date.ts`. Its test runs its texts through this file too, which is why nothing is imported here.
 */
export type ChronoDateKind = 'day' | 'moment' | 'unclear';

const WHOLE_DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A date and a clock with its zone; without a zone it is another moment in each country. The parser would also take hour 24. */
const MOMENT = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The UTC time the parser reads, or '' for none. */
function utcOf(text: string): string {
  const at = Date.parse(text);
  return Number.isNaN(at) ? '' : new Date(at).toISOString();
}

/** Whether the calendar has this day: the parser moves a day that does not exist into the next month, so its answer has to name the same one. */
const isInCalendar = (day: string): boolean => utcOf(`${day}T00:00:00Z`).startsWith(day);

/** Whether the time is one, in a year of four digits: a zone can move a time of the first or the last year out of them. */
const isInRange = (time: string): boolean => WHOLE_DAY.test(utcOf(time).slice(0, '2026-12-24'.length));

export function chronoDateKind(stored: string): ChronoDateKind {
  if (WHOLE_DAY.test(stored)) return isInCalendar(stored) ? 'day' : 'unclear';
  const day = MOMENT.exec(stored)?.[1];
  return day !== undefined && isInCalendar(day) && isInRange(stored) ? 'moment' : 'unclear';
}
