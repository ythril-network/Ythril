/**
 * What a text says that a person typed, or that a record stores: a number, a day, or only text. The properties editor asks it to choose a
 * property's control and the type it sends (Q-1200).
 */

/**
 * A number as a person types it: digits with an optional sign, decimals (`.5` and `5.` too) and power of ten; `Number` alone would also take ""
 * and "0x10". Not one with a zero in front ("007"): that is a code, and as a number it would lose its digits.
 */
const NUMBER_TEXT = /^[+-]?((0|[1-9]\d*)(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i;

/** Does `text` say a number that can be stored without changing it: a whole number past the exact range would come out as another one. */
export function saysNumber(text: string): boolean {
  const n = Number(text);
  return NUMBER_TEXT.test(text) && Number.isFinite(n) && (!/^[+-]?\d+$/.test(text) || Number.isSafeInteger(n));
}

/** A day as a date control takes it. */
const DAY_TEXT = /^(?!0000)\d{4}-\d\d-\d\d$/;

/** Whether a number or a date control shows `text`: it stays empty for every other one, a day that no calendar has included. */
export const SHOWN_BY: Record<'number' | 'date', (text: string) => boolean> = {
  number: text => /^-?(\d+(\.\d+)?|\.\d+)(e[+-]?\d+)?$/i.test(text) && Number.isFinite(Number(text)),
  date: text => DAY_TEXT.test(text) && !Number.isNaN(Date.parse(text)) && new Date(text).toISOString().startsWith(text),
};

/**
 * The text of a row whose type no schema says, in the type the value was stored with (`was`) when the text fits it, else as text: 5 changed to
 * 6 stays a number, 5 changed to "five" does not (Q-1200). A row added by hand has no stored value, so it stays text.
 */
export function inStoredType(was: string | number | boolean | undefined, text: string): string | number | boolean {
  if (typeof was === 'boolean' && (text === 'true' || text === 'false')) return text === 'true';
  if (typeof was === 'number' && saysNumber(text.trim())) return Number(text);
  return text;
}
