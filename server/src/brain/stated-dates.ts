/**
 * The dates a caller states of a chrono entry, read into the standard form before anything is planned or written (Q-631).
 *
 * ## What it prevents
 *
 * - **An unclear date stored.** `03/04/2026` is two days and a time without its zone is another moment in each country. Text order is time order only
 *   in the standard form, so a list by date, a filter and `overdue` are wrong for every other text. A write door refuses it, naming the field and
 *   what to send ({@link statedDates}).
 * - **An entry nobody can change.** Only what the caller states is judged. An entry stored before 7.0 may hold a date that is not clear, and a new
 *   title of it is no statement about that date; so this stands at the doors, and never in the checks every planned record passes.
 * - **A stored date written back in its old text.** A removal of one part of a repeat, and an RDF import of a file that states a part of a stored
 *   entry, write stored dates back beside what they change. A clear one goes back in the standard form, because the pass over the stored dates may have
 *   read past the entry already ({@link turnWrittenDates}). An open version keeps its text until somebody keeps it, and becomes an ordinary entry then:
 *   written onto its record (`fork-keep.ts`), or as the record itself where that one is gone (`forks.ts`, {@link turnedDatesOf}).
 *
 * A leaf: the forms are `util/clear-date.ts`, the three fields `chrono-date-filter.ts`, and what a row says is `sync/authored-content.ts`, a leaf too.
 */
import { authoredContentHash, type AuthoredContent } from '../sync/authored-content.js';
import { clearDate, unclearDateError } from '../util/clear-date.js';
import { RequestRefusal } from '../util/errors.js';
import { DATE_PATHS, dateAt } from './chrono-date-filter.js';

/** The text each turned date was sent as, by the path of the date. */
export type TurnedDates = Readonly<Record<string, string>>;

/** `entry` with the date at `path`, a field or a part of one, set to `date`. */
function withDateAt<T extends object>(entry: T, path: string, date: string): T {
  const [field, part] = path.split('.') as [string, string?];
  return { ...entry, [field]: part === undefined ? date : { ...(entry as Record<string, object>)[field], [part]: date } };
}

/**
 * `entry` with each clear date in the standard form, what the changed ones were sent as (`turned`, absent when none was), and the refusal of the
 * first one that is not clear (`unclear`), which stays as it is. A date that is absent or `null` is not judged.
 */
export function turnDates<T extends object>(entry: T): { entry: T; turned?: TurnedDates; unclear?: string } {
  const turned: Record<string, string> = {};
  let unclear: string | null = null;
  let read = entry;
  for (const path of DATE_PATHS) {
    const sent = dateAt(entry, path);
    if (sent === undefined || sent === null) continue;
    const { date } = clearDate(sent);
    if (date === undefined) unclear ??= unclearDateError(path, sent);
    else if (date !== sent) {
      turned[path] = String(sent);
      read = withDateAt(read, path, date);
    }
  }
  return { entry: read, ...(Object.keys(turned).length > 0 ? { turned } : {}), ...(unclear === null ? {} : { unclear }) };
}

/**
 * `doc`, a chrono entry of another member or of a backup, as it is stored here. Nothing is refused: a date with no clear meaning stays, an open version
 * keeps the text its id is made from, and what is no document at all is the next check's to refuse.
 */
export function withArrivedDates<T>(doc: T): T {
  return typeof doc !== 'object' || doc === null || (doc as { forkOf?: unknown }).forkOf !== undefined ? doc : turnDates(doc).entry;
}

/** Turn the dates in `$set`, what an update of a stored entry is about to write. Nothing is refused: one that is not clear was stored before. */
export function turnWrittenDates($set: Record<string, unknown>): void {
  Object.assign($set, turnDates($set).entry);
}

/** The fields of `entry` whose dates are clear and not in the standard form, in that form. A repeat comes whole. */
export function turnedDatesOf<T extends object>(entry: T): Partial<T> {
  const { entry: read, turned = {} } = turnDates(entry);
  const fields = new Set(Object.keys(turned).map(path => path.split('.')[0]!));
  return Object.fromEntries(Object.entries(read).filter(([field]) => fields.has(field))) as Partial<T>;
}

/**
 * What `row` of `family` says, the dates of a chrono entry in the standard form: for asking whether two rows say the same when one of them may hold a
 * text from before 7.0. Never for the id of an open version, which is made from the text as it was sent.
 */
export const contentOf = (family: string, row: Readonly<Record<string, unknown>>): AuthoredContent =>
  authoredContentHash(family, family === 'chrono' ? turnDates(row).entry : row);

/** `fields` as a door that writes one entry stores them; throws the refusal of the first date that is not clear. */
export function statedDates<T extends object>(fields: T): T {
  const { entry, unclear } = turnDates(fields);
  if (unclear !== undefined) throw new RequestRefusal(unclear);
  return entry;
}
