/**
 * The number a numeric or temporal literal stands for, read from its stored lexical form (Q-961, slice S1): what a value column of the star
 * snapshot is sorted by.
 *
 * ## The question it answers
 *
 * "Which number does this literal sort by, and is that number certain?" A numeric literal (`xsd:integer` and its derived types,
 * `xsd:decimal`, `xsd:double`, `xsd:float`) is its value as a float64. A temporal literal (`xsd:dateTime`, `xsd:dateTimeStamp`, `xsd:date`)
 * is its instant in epoch milliseconds; one written without a timezone has no single instant (XSD compares it with a zoned value only when
 * the two are more than 14 hours apart), so it is answered as `zoned: false`, at its digits read as UTC, and kept apart by the caller.
 *
 * ## What it prevents
 *
 * - **An ill-formed literal sorted as a number.** A lexical form outside its datatype's grammar answers `null`, so it is in no column and
 *   only the exact evaluation can meet it. `NaN` has no place in an order and answers `null` too.
 * - **A local-time reading.** Nothing here calls `Date.parse`: the instant is built from the digits with `Date.UTC`, so the host's zone never
 *   enters.
 */

const XSD = 'http://www.w3.org/2001/XMLSchema#';
const INTEGER_TYPES = ['integer', 'long', 'int', 'short', 'byte', 'nonNegativeInteger', 'positiveInteger', 'nonPositiveInteger', 'negativeInteger',
  'unsignedLong', 'unsignedInt', 'unsignedShort', 'unsignedByte'];
/** The numeric datatypes and the grammar of each family. */
const NUMERIC_GRAMMAR: ReadonlyMap<string, RegExp> = new Map([
  ...INTEGER_TYPES.map(t => [XSD + t, /^[+-]?\d+$/] as const),
  [`${XSD}decimal`, /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/],
  [`${XSD}double`, /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[+-]?INF|NaN)$/],
  [`${XSD}float`, /^(?:[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[+-]?INF|NaN)$/],
]);
const TEMPORAL_TYPES: ReadonlySet<string> = new Set(['date', 'dateTime', 'dateTimeStamp'].map(t => XSD + t));
const DATE_TIME = /^(-?\d{4,})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;
/** The capture group of the hour in {@link DATE_TIME}: absent for a date. */
const HOUR_GROUP = 4;
const MINUTES_PER_HOUR = 60;
const MS_PER_MINUTE = 60_000;
const MS_PER_SECOND = 1_000;

/** The integer datatype and those derived from it (S4b: the evaluator computes with these itself). */
export const INTEGER_DATATYPES: ReadonlySet<string> = new Set(INTEGER_TYPES.map(t => XSD + t));

/** Whether `datatype` is one whose literals a value column holds. */
export const isColumnDatatype = (datatype: string): boolean => NUMERIC_GRAMMAR.has(datatype) || TEMPORAL_TYPES.has(datatype);

/** The datatypes a value column holds, for a store filter that reads only their literals. */
export const COLUMN_DATATYPES: readonly string[] = Object.freeze([...NUMERIC_GRAMMAR.keys(), ...TEMPORAL_TYPES]);

/** A literal's sort value: a number, or an instant with whether its text carries a zone. */
export type LiteralValue = { kind: 'numeric'; value: number } | { kind: 'temporal'; value: number; zoned: boolean };

/**
 * A numeric or temporal literal of the dictionary, with its datatype: what a filter over it reads without the dictionary. Spelled here, not
 * in `snapshot.ts` (which re-exports it), so the dictionary tail (`view-dictionary.ts`) names it without importing the snapshot (S13h3).
 */
export type ColumnLiteral = LiteralValue & { datatype: string };

/** The sort value of the literal `value`^^`datatype`, or `null` when it has none (another datatype, or a form outside the grammar). */
export function literalValueOf(value: string, datatype: string): LiteralValue | null {
  const grammar = NUMERIC_GRAMMAR.get(datatype);
  if (grammar) {
    if (!grammar.test(value) || value === 'NaN') return null;
    const n = value.endsWith('INF') ? (value.startsWith('-') ? -Infinity : Infinity) : Number(value);
    return Number.isNaN(n) ? null : { kind: 'numeric', value: n };
  }
  if (!TEMPORAL_TYPES.has(datatype)) return null;
  const m = DATE_TIME.exec(value);
  if (!m) return null;
  const isDate = datatype === `${XSD}date`;
  if (isDate !== (m[HOUR_GROUP] === undefined)) return null;
  const [, year, month, day, hh = '0', mm = '0', ss = '0', fraction = '', zone] = m;
  // Date.UTC reads a two-digit year as 19xx: the day is set by setUTCFullYear, then the time (hour 24 rolls to the next day).
  const at = new Date(0);
  at.setUTCFullYear(Number(year), Number(month) - 1, Number(day));
  at.setUTCHours(Number(hh), Number(mm), Number(ss), Math.floor(Number(`0${fraction || '.0'}`) * MS_PER_SECOND));
  let ms = at.getTime();
  if (!Number.isFinite(ms)) return null;
  if (zone !== undefined && zone !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    const [hours, minutes] = zone.slice(1).split(':').map(Number);
    ms -= sign * (hours! * MINUTES_PER_HOUR + minutes!) * MS_PER_MINUTE;
  }
  return { kind: 'temporal', value: ms, zoned: zone !== undefined };
}

/** The most an unzoned instant may lie from its zoned reading: XSD's 14 hours. */
export const UNZONED_SPREAD_MS = 14 * 60 * MS_PER_MINUTE;
