/**
 * What a SPARQL Update makes of the dates of a chrono entry (Q-631): which stored statement a stated date means, and that a date which is not
 * clear refuses the Update.
 *
 * ## What it prevents
 *
 * - **A date nobody can take back.** The store holds a date in the standard form, so a program that sent `2026-12-24T10:00:00+01:00` would remove
 *   nothing with the literal it sent. A statement that names the stored moment, in any spelling, is therefore the statement the store holds, as a
 *   relation in another spelling of a stored edge is that edge's own ({@link datesAsStored}).
 * - **A date lost while the stored one is not in the standard form.** The stored text is compared by its moment too, and one that is not clear by
 *   itself, so the comparison holds before an entry's dates were brought into the standard form and where they cannot be.
 * - **Two parts of one Update that disagree on a date.** The parts read each other's changes before anything is compared with the store, so a date
 *   removed by one spelling would still stand for the next part. Each date enters the change set as the literal the space writes for it, a clear one
 *   in the standard form ({@link dateInStandardForm}).
 * - **A guess written.** Who writes an Update states each date in it, so one that is not clear refuses the Update in every mode, where an import
 *   records it and keeps it ({@link refusalsOfUpdate}).
 *
 * Pure: it reads the stored records it is handed.
 */
import { DataFactory } from 'n3';
import type * as N3 from 'n3';
import { clearDate } from '../util/clear-date.js';
import type { AsHeld } from './change-set-store.js';
import { readChronoDate } from './chrono-dates.js';
import { literalForTemporal, type Quad } from './literals.js';
import { FIELDS, recordKey, type ReasonEntry, type StoredRecord } from './quads-to-ops.js';
import { fromRdfJsTerm, toRdfJsTerm } from './rdf-js-terms.js';
import { recordOfAddress, type AddressNames } from './term-reverse.js';

/** The statements an Update removes and inserts. */
interface Stated { readonly removed: readonly Quad[]; readonly inserted: readonly Quad[] }

const fieldOf = (holder: unknown, name: string): unknown =>
  (holder !== null && typeof holder === 'object' && Object.hasOwn(holder, name) ? (holder as Record<string, unknown>)[name] : undefined);

/** Where a chrono entry holds the date `predicate` states, as the path to it in the record, or null for a predicate that states none of its dates. */
function datePath(predicate: string): readonly string[] | null {
  const spec = Object.hasOwn(FIELDS.chrono, predicate) ? FIELDS.chrono[predicate] : undefined;
  if (spec?.target !== 'temporal') return null;
  return spec.part === undefined ? [spec.field] : [spec.field, spec.part];
}

/** The date of a chrono entry of this space that `predicate` states of the address `subject`: the entry's id and the path, or null for anything else. */
function dateOfEntry(subject: string, predicate: string, names: AddressNames): { id: string; path: readonly string[] } | null {
  const path = datePath(predicate);
  if (path === null) return null;
  const read = recordOfAddress(subject, names);
  return read.answer === 'record' && read.of === 'space' && read.kind === 'chrono' ? { id: read.id, path } : null;
}

/** The text the store holds for the date `q` states of a chrono entry of this space, or undefined where it holds none. */
function storedDate(q: Quad, names: AddressNames, stored: ReadonlyMap<string, StoredRecord>): string | undefined {
  const date = q.subject.kind === 'iri' ? dateOfEntry(q.subject.value, q.predicate.value, names) : null;
  if (date === null) return undefined;
  const text = date.path.reduce(fieldOf, stored.get(recordKey('chrono', date.id))?.doc);
  return typeof text === 'string' ? text : undefined;
}

/**
 * What brings a statement of a date of a chrono entry into the literal the space writes for it: a clear date in its standard form, an unclear one with
 * its own text and the datatype that text has. Every other statement is answered as itself.
 */
export function dateInStandardForm(names: AddressNames): AsHeld {
  return (q) => {
    if (q.subject.termType !== 'NamedNode' || q.object.termType !== 'Literal') return q;
    if (dateOfEntry(q.subject.value, q.predicate.value, names) === null) return q;
    const object = fromRdfJsTerm(q.object);
    const sent = object.kind === 'literal' ? readChronoDate(object) : null;
    return sent === null ? q : DataFactory.quad(q.subject, q.predicate, toRdfJsTerm(literalForTemporal(sent.text)) as N3.Literal, q.graph);
  };
}

/** `stated`, each date that names the moment its entry is stored with as the statement the store holds; every other statement as it was sent. */
export function datesAsStored(stated: Stated, names: AddressNames, stored: ReadonlyMap<string, StoredRecord>): { removed: Quad[]; inserted: Quad[] } {
  const asStored = (q: Quad): Quad => {
    const held = storedDate(q, names, stored);
    const sent = held !== undefined && q.object.kind === 'literal' ? readChronoDate(q.object) : null;
    if (held === undefined || sent === null) return q;
    return sent.text === held || (sent.clear && sent.text === clearDate(held).date) ? { ...q, object: literalForTemporal(held) } : q;
  };
  return { removed: stated.removed.map(asStored), inserted: stated.inserted.map(asStored) };
}

/** The reasons that refuse an Update: those that refuse in the space's mode, and a date that is not clear in every mode. */
export function refusalsOfUpdate(reasons: readonly ReasonEntry[]): ReasonEntry[] {
  return reasons.flatMap((r): ReasonEntry[] => {
    if (r.outcome === 'refused') return [r];
    return r.code === 'date-not-clear' ? [{ ...r, outcome: 'refused', kept: false }] : [];
  });
}
