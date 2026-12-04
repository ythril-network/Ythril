import { formatList } from './list-format';
import { TYPE_RELATION_FIELDS, type TypeRelationField } from './type-relations';

/** The key family of the switch-off refusal's parts, beside the family's own sentence (`rdf.refusal.rdf_switch_off_refused`). */
const KEY = 'rdf.refusal.switchOff';

/** What the screen holds of a relation's other side, from the draft: the type keys `field` of `kind:type` lists, or nothing known. */
export type RelationTargets = (kind: string, type: string, field: TypeRelationField) => readonly string[] | undefined;

type Translate = (key: string, params?: Record<string, unknown>) => string;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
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
 * The sentences a refused switch-off of RDF says beyond its headline (`rdf_switch_off_refused`, Q-769, the owner's rule that the refusal is an
 * expected answer): each declared relation in plain words ("Cat is a kind of Animal", the other side taken from the draft when the screen
 * holds it, else "another type"), each fixed label's stored edges by count, and how to clear each. A cause the body does not carry in the
 * shape the server sends is left out and the headline still stands, so a body the server changes never prints a raw id or throws.
 *
 * ## What it prevents
 *
 * The server's English with ids (`entity:Cat.subTypeOf`) in German and Polish, which is what the refusal showed before it was worded.
 */
export function switchOffParts(translate: Translate, language: string, causes: unknown, targetsOf?: RelationTargets): string[] {
  if (!isRecord(causes)) return [];
  const declared = Array.isArray(causes['declarations']) ? causes['declarations'] : [];
  const sentences = declared.flatMap((d): string[] => {
    const place = placeOf(d);
    if (!place) return [];
    const targets = targetsOf?.(place.kind, place.type, place.field) ?? [];
    return [translate(`${KEY}.${place.field}`, { type: place.type, targets: targets.length > 0 ? formatList(targets, language) : translate(`${KEY}.anotherType`) })];
  });
  const parts = sentences.length > 0 ? [...sentences, translate(`${KEY}.clearDeclared`)] : [];
  const stored = isRecord(causes['storedEdges']) ? Object.entries(causes['storedEdges']) : [];
  const edges = stored.filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] > 0);
  if (edges.length > 0) parts.push(...edges.map(([label, count]) => translate(`${KEY}.edges`, { label, count })), translate(`${KEY}.clearEdges`));
  return parts;
}
