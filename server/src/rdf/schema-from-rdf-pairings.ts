/**
 * The edge labels a file builds, settled against the table of contradicting declarations (`labelDeclarationIssues`, the schema package): what the
 * reader hands on is a schema no save door refuses whole (bundle-276, Q-773 fix round, F1).
 *
 * ## What it prevents
 *
 * An OWL file states pairings the table refuses and OWL 2 allows: a label both symmetric and inverse-functional, an inverse that is the label itself,
 * an inverse that names a label of the file. The reader used to hand each pair on as it stood, and the save door refused the WHOLE import for it, so a
 * file that imported before the pairing was refused now lost the import. The reader is the one place a file's statements become fields, so it settles
 * every pairing the table finds, the way the arrival reader does (`labelReadings` ignores exactly the fields the table names):
 *
 * - **mapped, where one field holds exactly what the pair says**: for a symmetric label, inverse-functional is functional (a symmetric label reads the
 *   same from both ends); an inverse name that is the label itself is the label symmetric. The statement is taken as that field.
 * - **named, where none does**: the field the table names is left out and its statement is named not taken (`no-field`), with the table's own sentence,
 *   so a file is never answered with less than it said without a word.
 *
 * One table decides: this reads `labelDeclarationIssues` and never copies a row of it. Only the labels of the file are judged (a stored schema in
 * `expand` and `update` is met afterwards, by `meetStored`).
 */
import { labelDeclarationIssues, entityAncestorsIn } from '@ythril-network/schema/internal';
import type { Ledger, Place } from './schema-from-rdf-store.js';

/** What it reads of a built type: its kind, its name and its definition (the definition is settled in place). */
export interface PairedType { readonly kind: string; readonly name: string; readonly def: Record<string, unknown> }

/**
 * Settle the edge labels of `built` in place and in `ledger`: map what one field holds exactly, then leave out and name every other field
 * `labelDeclarationIssues` (with `reserved`, the names the server writes itself) finds contradicting.
 */
export function settleLabelPairings(built: readonly PairedType[], ledger: Ledger, reserved: ReadonlySet<string>): void {
  const edges = built.filter(t => t.kind === 'edge');
  const placeOf = (t: PairedType): Place => ({ kind: 'edge', type: t.name });
  for (const t of edges) {
    const { def } = t;
    // An inverse that is the label itself reads the same from both ends: it is the label symmetric.
    if (typeof def['inverseOf'] === 'string' && def['inverseOf'] === t.name) {
      delete def['inverseOf'];
      def['symmetric'] = true;
      ledger.reread(placeOf(t), 'inverseOf', 'symmetric');
    }
    // A symmetric label's inverse-functional is its functional (the table's own sentence for the pair).
    if (def['symmetric'] === true && def['inverseFunctional'] === true) {
      delete def['inverseFunctional'];
      def['functional'] = true;
      ledger.reread(placeOf(t), 'inverseFunctional', 'functional');
    }
  }
  const byName = new Map(edges.map(t => [t.name, t]));
  // A sub-label's endpoint that is a subtype of its parent's is within it (Q-778): the file's own types read as one closure (an import is RDF).
  const byKind: Record<string, Record<string, unknown>> = {};
  for (const t of built) (byKind[t.kind] ??= {})[t.name] = t.def;
  for (const issue of labelDeclarationIssues(Object.fromEntries(edges.map(t => [t.name, t.def])), reserved, entityAncestorsIn(byKind, true))) {
    // Q-778 (A7): a hierarchy target the file does not build may be a label the space holds (the label reader judged it against both), so a
    // missing target is the save door's to judge; and a functional label keeps its cardinality: its partner's hierarchy field goes (`placesToDrop`).
    if (issue.reason === 'sub-label-missing') continue;
    // Labels that inherit too much are no pairing one field settles: the file keeps what it says, and the save door refuses it as it refuses any schema (Q-1256).
    if (issue.reason === 'hierarchy-too-large') continue;
    if (issue.reason === 'functional-hierarchy' && (issue.field === 'functional' || issue.field === 'inverseFunctional')) continue;
    const t = byName.get(issue.label);
    if (t === undefined || !Object.hasOwn(t.def, issue.field)) continue;
    delete t.def[issue.field];
    ledger.retire(placeOf(t), issue.field, 'no-field', `${issue.message}: the statement is not taken, so the import is not refused whole`);
  }
}
