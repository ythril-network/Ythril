import { isPlainObject } from './plain-object';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The code of the refusal of type relations that contradict (the schema package's `TYPE_RELATION_REFUSED`). */
export const TYPE_RELATION_REFUSED = 'type_relation_refused';

/**
 * Each reason a relation is refused (the schema package's `TypeRelationReason`) and its sentence, every key spelled whole so the unused-key
 * gate reads it. A reason this table lacks is left out of the words and the headline still stands (`typeRelationParts`).
 */
const REASON_KEYS: Readonly<Record<string, string>> = {
  'edge-scoped': 'rdf.refusal.typeRelation.edge-scoped',
  'rdf-off': 'rdf.refusal.typeRelation.rdf-off',
  'self': 'rdf.refusal.typeRelation.self',
  'missing': 'rdf.refusal.typeRelation.missing',
  'other-kind': 'rdf.refusal.typeRelation.other-kind',
  'cycle': 'rdf.refusal.typeRelation.cycle',
  'disjoint-with-equivalent': 'rdf.refusal.typeRelation.disjoint-with-equivalent',
  'disjoint-with-related': 'rdf.refusal.typeRelation.disjoint-with-related',
  'shared-subtype': 'rdf.refusal.typeRelation.shared-subtype',
  'redefined-type': 'rdf.refusal.typeRelation.redefined-type',
  'redefined-pattern': 'rdf.refusal.typeRelation.redefined-pattern',
  'redefined-carries': 'rdf.refusal.typeRelation.redefined-carries',
  'enum-widens': 'rdf.refusal.typeRelation.enum-widens',
  'enum-empty': 'rdf.refusal.typeRelation.enum-empty',
  'parents-disagree': 'rdf.refusal.typeRelation.parents-disagree',
};

const PROPERTY_FIELD = 'propertySchemas.';
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * The sentences of a refusal of type relations (`type_relation_refused`, drive DR3, the owner's rule that these refusals are always capable
 * and expected), one per cause the body names: the type, the other type it names and, for a property the hierarchy gives two meanings, the
 * property, in plain words. A cause the body does not carry in the shape the server sends, or with a reason this client has no words for,
 * is left out and the headline still stands, so a body the server changes never prints a raw id or throws.
 *
 * ## What it prevents
 *
 * The server's English with ids in German and Polish, which is what a refused cycle, disjointness, dangling target or target of another
 * kind showed before it was worded. The field's own name (`subTypeOf`) is never printed: each reason says what it means.
 */
export function typeRelationParts(translate: Translate, causes: unknown): string[] {
  const relations = isPlainObject(causes) && Array.isArray(causes['relations']) ? causes['relations'] : [];
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const cause of relations) {
    if (!isPlainObject(cause)) continue;
    const key = REASON_KEYS[str(cause['reason'])];
    const type = str(cause['type']);
    if (!key || !type) continue;
    const field = str(cause['field']);
    const params = {
      type,
      other: str(cause['other']) || translate('rdf.refusal.typeRelation.word.anotherType'),
      property: field.startsWith(PROPERTY_FIELD) && field.length > PROPERTY_FIELD.length ? field.slice(PROPERTY_FIELD.length) : translate('rdf.refusal.typeRelation.word.aProperty'),
    };
    const sentence = translate(key, params);
    if (!seen.has(sentence)) { seen.add(sentence); parts.push(sentence); }
  }
  return parts;
}
