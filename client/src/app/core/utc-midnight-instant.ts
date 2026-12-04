/**
 * The instant a date input's value (`YYYY-MM-DD`) means: the UTC midnight of the picked date, as an ISO string
 * (`2028-01-31` is `2028-01-31T00:00:00.000Z`).
 *
 * ## What it prevents
 *
 * The create and the edit dialog of a token each turned the date input into an expiry with `new Date(value).toISOString()`.
 * Two spellings of one rule drift: one dialog moving to local midnight would mint tokens that expire on another day than
 * the one the other dialog shows for the same pick. The date is read as UTC, in every time zone, so a token minted for a
 * date opens on that date for every operator and the edit dialog can show the same date back.
 *
 * A value that is no date throws a `RangeError`: an empty or invalid instant sent to the server is a worse answer than a
 * stop. Callers test for an empty input before asking.
 */
export function utcMidnightInstantOf(dateInputValue: string): string {
  return new Date(`${dateInputValue}T00:00:00.000Z`).toISOString();
}
