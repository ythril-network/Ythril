import { formatList } from './list-format';
import { isPlainObject } from './plain-object';
import { TYPE_RELATION_FIELDS, type TypeRelationField } from './type-relations';

/** The code of the warning a switch of RDF off answers with (the schema package's `RDF_SWITCHED_OFF`). */
export const RDF_SWITCHED_OFF = 'rdf_switched_off';
/** The code of the warning a switch of RDF on answers with, beside the dry run that lists what breaks RDF's rules. */
export const RDF_SWITCHED_ON = 'rdf_switched_on';
export type RdfSwitchWarningCode = typeof RDF_SWITCHED_OFF | typeof RDF_SWITCHED_ON;

/** What the screen holds of a relation's other side, from the draft: the type keys `field` of `kind:type` lists, or nothing known. */
export type RelationTargets = (kind: string, type: string, field: TypeRelationField) => readonly string[] | undefined;

type Translate = (key: string, params?: Record<string, unknown>) => string;

const isRelationField = (f: string): f is TypeRelationField => (TYPE_RELATION_FIELDS as readonly string[]).includes(f);

/** `entity:Cat.subTypeOf` as its parts, or null for anything that is not one a person can be told about. */
function placeOf(declaration: unknown): { kind: string; type: string; field: TypeRelationField } | null {
  if (typeof declaration !== 'string') return null;
  const colon = declaration.indexOf(':');
  const dot = declaration.lastIndexOf('.');
  if (colon <= 0 || dot <= colon + 1 || dot === declaration.length - 1) return null;
  const field = declaration.slice(dot + 1);
  return isRelationField(field) ? { kind: declaration.slice(0, colon), type: declaration.slice(colon + 1, dot), field } : null;
}

/**
 * The sentences of an RDF switch warning (Q-1069, the owner's rule that switching RDF off is a warning, not a refusal): the headline, then
 * for a switch-off each declared relation in plain words ("Cat is a kind of Animal", the other side from the draft when the screen holds it,
 * else "another type") with what becomes of them, and each fixed label's stored edges by count, kept as ordinary edges. A switch-on says what
 * was not checked while RDF was off; its link to the stored-data check is the screen's. Read from the row's ids (`declarations`,
 * `storedEdges`), never from the server's English; a part in a shape the client does not know is left out and the headline still stands.
 *
 * ## What it prevents
 *
 * The server's English with ids (`entity:Cat.subTypeOf`) in German and Polish, and a warning that tells the reader to delete anything:
 * nothing is deleted, the declarations and edges are kept as plain data.
 */
export function switchWarningParts(
  translate: Translate, language: string, code: RdfSwitchWarningCode, row: unknown, targetsOf?: RelationTargets,
): string[] {
  const direction = code === RDF_SWITCHED_ON ? 'on' : 'off';
  const parts = [translate(`rdf.switchWarning.${direction}.headline`)];
  if (!isPlainObject(row) || direction === 'on') return parts;
  const declared = Array.isArray(row['declarations']) ? row['declarations'] : [];
  const sentences = declared.flatMap((d): string[] => {
    const place = placeOf(d);
    if (!place) return [];
    const targets = targetsOf?.(place.kind, place.type, place.field) ?? [];
    return [translate(`rdf.switchWarning.relation.${place.field}`, {
      type: place.type, targets: targets.length > 0 ? formatList(targets, language) : translate('rdf.switchWarning.anotherType'),
    })];
  });
  if (sentences.length > 0) parts.push(...sentences, translate('rdf.switchWarning.off.declarations', { count: sentences.length }));
  const stored = isPlainObject(row['storedEdges']) ? Object.entries(row['storedEdges']) : [];
  const edges = stored.filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] > 0);
  if (edges.length > 0) parts.push(...edges.map(([label, count]) => translate('rdf.switchWarning.off.edges', { label, count })), translate('rdf.switchWarning.off.edgesKept'));
  return parts;
}
