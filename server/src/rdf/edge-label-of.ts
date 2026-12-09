/**
 * Which edge label a statement names, and which of its two meanings an `owl:sameAs` statement has (Q-1098, amendments A1, A12).
 *
 * ## What it prevents
 *
 * - **Two routings of `owl:sameAs`.** A sameAs edge is an edge of the fixed label `sameAs` when its object is a record address other than
 *   the subject's own; anything else is a source address of the subject (Q-967). Every reader that asks "is this statement an edge?"
 *   (the records import, the schema-from-data counts, the SPARQL Update plan, the subject changes, the import count) asks it here, so the
 *   answer cannot differ by door. The one caller that also knows the record the two ends resolve to (a held source address of the subject
 *   itself, A1) hands that question in as `onItself`, and it is asked here, inside the one predicate, never as a second check beside it.
 */
import { OWL_SAME_AS } from './source-address-values.js';
import type { Term } from './literals.js';
import { recordOfAddress, termOfIri, type AddressNames } from './term-reverse.js';

/** A statement as the routing reads it: its predicate, and its subject's and object's address (`null` for a blank node or a literal). */
export interface Spoken { subject: string | null; predicate: string; object: string | null }

/** The statement `q` as {@link edgeLabelOf} reads it. */
export function spokenOf(q: { subject: Term; predicate: { value: string }; object: Term }): Spoken {
  return { subject: q.subject.kind === 'iri' ? q.subject.value : null, predicate: q.predicate.value, object: q.object.kind === 'iri' ? q.object.value : null };
}

/**
 * Which of its two meanings an `owl:sameAs` statement has (Q-1098, amendments A1, A12): an edge of the fixed label `sameAs` when its object is a
 * record address (`recordOfAddress` reads it as a record: this space's base, or a source base's `<sourceBase>entity/<id>`) other than the
 * subject's own; anything else is a source address of the subject (Q-967), with that reading's own answers (held by another, held twice,
 * naming a space record). THE one routing predicate: every reader of an edge label from a statement asks it through {@link edgeLabelOf}.
 * `onItself` is asked only for a statement that passed the address test, and answers whether the two ends resolve to one record (a held
 * address of the subject's own record, A1): such a statement stays a source address.
 */
export function sameAsNamesAnEdge(s: Spoken, names: AddressNames, onItself?: () => boolean): boolean {
  if (s.object === null || s.object === s.subject) return false;
  if (recordOfAddress(s.object, names).answer !== 'record') return false;
  return onItself === undefined || !onItself();
}

/**
 * The edge label a statement's predicate names, `shared` when several labels share its address, or `null` when it is no edge label, or when
 * the predicate is `owl:sameAs` and the statement is a source address ({@link sameAsNamesAnEdge}). A caller that asks of a predicate alone (no
 * statement) passes `null` ends, and `owl:sameAs` is then no edge label.
 */
export function edgeLabelOf(statement: Spoken, names: AddressNames, onItself?: () => boolean): string | 'shared' | null {
  const predicate = statement.predicate;
  if (predicate === OWL_SAME_AS && !sameAsNamesAnEdge(statement, names, onItself)) return null;
  const t = termOfIri(predicate, names);
  if (t.answer !== 'term' || t.owners.length === 0 || !t.owners.every(o => o.kind === 'edge' && o.prop === undefined && o.type !== null)) return null;
  return t.owners.length > 1 ? 'shared' : t.owners[0]!.type;
}
