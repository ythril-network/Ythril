/**
 * The keys of an edge's triplet (its from, label and to) and the triplets a group of statements asserts and reifies: what `quads-to-ops.ts`
 * (the translator), the Update's planner and the import's memory count agree on when they ask whether two statements are one edge (bundle-270
 * S3 for the translator; Q-1099, finding Q8: the one reader of a key's text).
 *
 * ## What it prevents
 *
 * A key read by hand. A {@link tripletKey} is a JSON text of the subject's key, the predicate and the object's key (`_:<id>` for a blank
 * node, the address otherwise); a caller that parses the text or tests its `_:` form itself is a second copy of that format, and the next
 * change of the format breaks one copy and not the other. {@link statementOfTripletKey} reads it back, here, beside the maker.
 *
 * A leaf: pure, reads no store and holds no state.
 */
import { stdIri, type BlankTerm, type IriTerm, type Quad, type Term } from './literals.js';

export const RDF_TYPE = stdIri('rdf', 'type').value;
export const RDF_REIFIES = stdIri('rdf', 'reifies').value;
export const RDF_SUBJECT = stdIri('rdf', 'subject').value;
export const RDF_PREDICATE = stdIri('rdf', 'predicate').value;
export const RDF_OBJECT = stdIri('rdf', 'object').value;

/** A node's key: its address, or `_:<id>` for a blank node. */
export const termKey = (t: IriTerm | BlankTerm): string => (t.kind === 'iri' ? t.value : `_:${t.id}`);

/** Can the term be an edge's end: a node (an address or a blank node), never a literal or a triple term? */
export const isEdgeObject = (t: Term): t is IriTerm | BlankTerm => t.kind === 'iri' || t.kind === 'blank';

/** The key of a triplet (an edge's from, label and to) in `ctx.asserted`, `ctx.reified` and, for an edge without details, `ctx.minted`. */
export function tripletKey(subject: IriTerm | BlankTerm, predicate: IriTerm, object: IriTerm | BlankTerm): string {
  return JSON.stringify([termKey(subject), predicate.value, termKey(object)]);
}

/**
 * The statement a {@link tripletKey} was made from, as `edgeLabelOf` reads one: the ends as addresses, a blank node's end as null. The one reader
 * of a key's text (`_:<id>` for a blank end), so no caller parses the key or tests its `_:` form itself.
 */
export function statementOfTripletKey(key: string): { subject: string | null; predicate: string; object: string | null } {
  const [s, p, o] = JSON.parse(key) as string[];
  const address = (k: string | undefined): string | null => (k === undefined || k.startsWith('_:') ? null : k);
  return { subject: address(s), predicate: p ?? '', object: address(o) };
}

/** The triplets a group asserts (every statement whose object is a node) and those its reifier names, in either edge form. */
export function tripletsOfGroup(group: readonly Quad[]): { asserted: string[]; reified: string[] } {
  const asserted: string[] = [];
  const reified: string[] = [];
  const parts = new Map<string, { s: Term[]; p: Term[]; o: Term[] }>();
  for (const q of group) {
    const p = q.predicate.value;
    if (p === RDF_REIFIES && q.object.kind === 'triple' && isEdgeObject(q.object.object)) {
      reified.push(tripletKey(q.object.subject, q.object.predicate, q.object.object));
    } else if (p === RDF_SUBJECT || p === RDF_PREDICATE || p === RDF_OBJECT) {
      const key = termKey(q.subject);
      const entry = parts.get(key) ?? { s: [], p: [], o: [] };
      (p === RDF_SUBJECT ? entry.s : p === RDF_PREDICATE ? entry.p : entry.o).push(q.object);
      parts.set(key, entry);
    } else if (p !== RDF_TYPE && isEdgeObject(q.object)) {
      asserted.push(tripletKey(q.subject, q.predicate, q.object));
    }
  }
  for (const { s, p, o } of parts.values()) {
    const [s0, p0, o0] = [s[0], p[0], o[0]];
    if (s.length === 1 && p.length === 1 && o.length === 1 && s0 && isEdgeObject(s0) && p0?.kind === 'iri' && o0 && isEdgeObject(o0)) reified.push(tripletKey(s0, p0, o0));
  }
  return { asserted, reified };
}
