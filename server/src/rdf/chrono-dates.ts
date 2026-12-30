/**
 * A date of a chrono entry as an RDF statement states it, read into the standard form (Q-631). Every door that takes RDF reads it here: the
 * translation of an import and of a SPARQL Update (`quads-to-ops.ts`), and the comparison with the stored date (`sparql-update-dates.ts`).
 *
 * ## What it prevents
 *
 * - **A second rule of which dates are clear.** The text of the literal is judged by `util/clear-date.ts`, the function the other write doors ask.
 * - **A date type taken at its word.** A literal is read when it is plain text, or when its text is one its type can hold: `"2026-12-24"^^xsd:dateTime`
 *   and `"24.12.2026"^^xsd:date` are no literals of their types. A text in a language is no date.
 *
 * Pure.
 */
import { clearDate } from '../util/clear-date.js';
import { isTemporalLiteral, temporalKind, xsd, type LiteralTerm } from './literals.js';

/** A date as it is stored: in the standard form, or, where it is not `clear`, the text as it was stated. */
export interface ChronoDate { readonly text: string; readonly clear: boolean }

/** Is the literal's text one a date is read from? A time with a zone is a `dateTimeStamp` and also a `dateTime`, which leaves the zone open. */
function statesADate(l: LiteralTerm): boolean {
  if (l.datatype === undefined || l.datatype === xsd('string') || isTemporalLiteral(l)) return true;
  return l.datatype === xsd('dateTime') && temporalKind(l.value) === 'dateTimeStamp';
}

/** The date `literal` states, or null when it is no literal of a date. */
export function readChronoDate(literal: LiteralTerm): ChronoDate | null {
  if (literal.language !== undefined || !statesADate(literal)) return null;
  const read = clearDate(literal.value);
  return read.why === undefined ? { text: read.date, clear: true } : { text: literal.value, clear: false };
}
