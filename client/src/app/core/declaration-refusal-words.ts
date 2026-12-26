import { isPlainObject } from './plain-object';
import type { LabelDeclarationReason, TypeRelationReason } from './companion-rules';
import { pluralText } from './plural-text';
import { answerCode, languageOf, refusalCauses, type RefusalTranslator } from './refusal-text';
import { LABEL_HIERARCHY_FIELDS } from './type-relations';

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** The code of the refusal of type relations that contradict (the schema package's `TYPE_RELATION_REFUSED`). */
export const TYPE_RELATION_REFUSED = 'type_relation_refused';
/** The code of the refusal of edge-label declarations that contradict (the schema package's `LABEL_DECLARATION_REFUSED`, Q-775). */
export const LABEL_DECLARATION_REFUSED = 'label_declaration_refused';

/**
 * Each reason a relation is refused (the schema package's `TypeRelationReason`) and its sentence, every key spelled whole so the unused-key
 * gate reads it. Typed by the package's union (design O-3 (c)): a reason the package adds without a sentence here is a tsc error.
 */
export const REASON_KEYS: Readonly<Record<TypeRelationReason, string>> = {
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
  'hierarchy-too-large': 'rdf.refusal.typeRelation.hierarchy-too-large',
};

/**
 * Each reason an edge-label declaration is refused (the package's `LabelDeclarationReason`) and its words, said at the control the reason is
 * about and how to clear it (`{{label}}` the label, `{{name}}` the name it names). Not an RDF refusal: labels are declared with RDF off too.
 * Typed by the package's union, as {@link REASON_KEYS} is.
 */
export const LABEL_REASON_KEYS: Readonly<Record<LabelDeclarationReason, string>> = {
  'self': 'spaces.schema.refusal.label.self',
  'names-a-label': 'spaces.schema.refusal.label.names-a-label',
  'reserved': 'spaces.schema.refusal.label.reserved',
  'claimed-twice': 'spaces.schema.refusal.label.claimed-twice',
  'inverse-and-symmetric': 'spaces.schema.refusal.label.inverse-and-symmetric',
  'transitive-and-functional': 'spaces.schema.refusal.label.transitive-and-functional',
  'unequal-endpoints': 'spaces.schema.refusal.label.unequal-endpoints',
  'transitive-and-inverse-functional': 'spaces.schema.refusal.label.transitive-and-inverse-functional',
  'inverse-functional-and-symmetric': 'spaces.schema.refusal.label.inverse-functional-and-symmetric',
  'functional-on-inverse-name': 'spaces.schema.refusal.label.functional-on-inverse-name',
  // Q-778: the label hierarchy's own reasons, at `subLabelOf` or `equivalentLabel`.
  'sub-label-self': 'spaces.schema.refusal.label.sub-label-self',
  'sub-label-missing': 'spaces.schema.refusal.label.sub-label-missing',
  'sub-label-cycle': 'spaces.schema.refusal.label.sub-label-cycle',
  'functional-hierarchy': 'spaces.schema.refusal.label.functional-hierarchy',
  'fixed-in-hierarchy': 'spaces.schema.refusal.label.fixed-in-hierarchy',
  'equivalent-reads-differently': 'spaces.schema.refusal.label.equivalent-reads-differently',
  'endpoints-outside-parent': 'spaces.schema.refusal.label.endpoints-outside-parent',
  'hierarchy-too-large': 'spaces.schema.refusal.label.hierarchy-too-large',
};

/**
 * One contradicting declaration, where the editor shows it: the kind and type (an edge label is `edge` and the label), the field, the
 * reason and the other type or name it names. What the package's tables answer while a draft is edited, and what a refusal's causes say.
 */
export interface DeclarationMark {
  readonly kind: string;
  readonly type: string;
  readonly field: string;
  readonly reason: string;
  readonly other?: string;
  /** The mark is at the partner of a functional label, an `equivalentLabel` field of a label that has no such check of its own: its words name the other label's. */
  readonly partner?: true;
}

/** The words of a `functional-hierarchy` mark at an `equivalentLabel` field of a label that is not itself functional: the check to untick is the other label's. */
const FUNCTIONAL_PARTNER_KEY = 'spaces.schema.refusal.label.functional-hierarchy-partner';

/** The fields an edge-label declaration is made in (`LabelDeclarationIssue['field']`); a relation on an edge type (`edge-scoped`) is none. */
const LABEL_FIELDS: ReadonlySet<string> = new Set(['inverseOf', 'symmetric', 'transitive', 'inverseFunctional', 'functional', ...LABEL_HIERARCHY_FIELDS]);
/** Whether a mark is an edge label's declaration (worded by its label reason), not a type relation (an edge type's included). */
const isLabelMark = (m: DeclarationMark): boolean => m.kind === 'edge' && LABEL_FIELDS.has(m.field);

const PROPERTY_FIELD = 'propertySchemas.';
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const hasKey = <T extends object>(table: T, k: string): k is Extract<keyof T, string> => Object.hasOwn(table, k);

/**
 * The marks a refusal's `causes` name: each relation (`causes.relations`) and each label declaration (`causes.labels`, kind `edge`). A cause
 * not in the shape the server sends is left out, so a body the server changes never marks a field it does not name.
 */
export function declarationMarksOf(causes: unknown): DeclarationMark[] {
  if (!isPlainObject(causes)) return [];
  const out: DeclarationMark[] = [];
  const list = (k: string): unknown[] => (Array.isArray(causes[k]) ? causes[k] as unknown[] : []);
  for (const c of list('labels')) {
    if (!isPlainObject(c) || !str(c['label']) || !str(c['field']) || !str(c['reason'])) continue;
    out.push({ kind: 'edge', type: str(c['label']), field: str(c['field']), reason: str(c['reason']), ...(str(c['other']) ? { other: str(c['other']) } : {}) });
  }
  for (const c of list('relations')) {
    if (!isPlainObject(c) || !str(c['kind']) || !str(c['type']) || !str(c['field']) || !str(c['reason'])) continue;
    out.push({ kind: str(c['kind']), type: str(c['type']), field: str(c['field']), reason: str(c['reason']), ...(str(c['other']) ? { other: str(c['other']) } : {}) });
  }
  return out;
}

/**
 * The words of one mark, at its field: a label reason's (`{{label}}`, `{{name}}`), or a relation reason's (`{{type}}`, `{{other}}`,
 * `{{property}}`). One generic sentence for a reason this client has no words for, so a reason the server adds later prints no raw id and
 * draws no empty red box (final review F3).
 */
export function fieldIssueText(translate: Translate, m: DeclarationMark): string {
  if (isLabelMark(m)) {
    return hasKey(LABEL_REASON_KEYS, m.reason)
      ? translate(m.partner && m.reason === 'functional-hierarchy' ? FUNCTIONAL_PARTNER_KEY : LABEL_REASON_KEYS[m.reason], { label: m.type, name: m.other || translate('rdf.refusal.typeRelation.word.anotherType') })
      : translate('spaces.schema.refusedUnknownReason');
  }
  if (!hasKey(REASON_KEYS, m.reason)) return translate('spaces.schema.refusedUnknownReason');
  return translate(REASON_KEYS[m.reason], {
    type: m.type,
    other: m.other || translate('rdf.refusal.typeRelation.word.anotherType'),
    property: m.field.startsWith(PROPERTY_FIELD) && m.field.length > PROPERTY_FIELD.length ? m.field.slice(PROPERTY_FIELD.length) : translate('rdf.refusal.typeRelation.word.aProperty'),
  });
}

let paneSeq = 0;
/** A pane's own id prefix, `prefix` and a number no other pane has, so the ids that tie its marks to its controls never collide. */
export function paneId(prefix: string): string {
  return `${prefix}-${++paneSeq}`;
}

/**
 * The id of the `n`th mark shown at `field` in the pane `prefix` names. The marks a control's field holds are named by that control's
 * `aria-describedby` ({@link marksDescribedBy}), so a screen reader reads a refusal with the control it is about (final review F2, lens L4.3).
 */
export function markId(prefix: string, field: string, n: number): string {
  return `${prefix}-m-${field.replace(/[^\w-]/g, '_')}-${n}`;
}

/** A control's `aria-describedby`: its own `ids` (a hint), then the id of every mark at `fields`; null when there is none. */
export function marksDescribedBy(prefix: string, marksAt: (field: string) => readonly unknown[], fields: readonly string[], ...ids: string[]): string | null {
  const all = [...ids, ...fields.flatMap(f => marksAt(f).map((_, n) => markId(prefix, f, n)))];
  return all.length > 0 ? all.join(' ') : null;
}

/** How many causes a refusal is worded for at most; how many more there are is one number (Q-1256). */
const SENTENCES_MAX = 20;
/** The reason every type of a kind is named for when they inherit too much from each other in all: one fault of the whole kind, so it is said once. */
const OF_THE_WHOLE_KIND = 'hierarchy-too-large';

/** How many causes a refusal has: the server's own count, or the `named` ones where it sends none or one that cannot be. */
function causesCounted(causes: unknown, named: number): number {
  const total = isPlainObject(causes) ? causes['total'] : undefined;
  return typeof total === 'number' && Number.isInteger(total) && total >= named ? total : named;
}

/** The sentence of one cause in a whole refusal: a relation's names its types itself, a label's stands at the control, so here the label goes in front. */
function causeText(translate: Translate, m: DeclarationMark): string {
  const text = fieldIssueText(translate, m);
  return text && isLabelMark(m) ? translate('spaces.schema.refusal.label.at', { label: m.type, text }) : text;
}

/**
 * The sentences of a refusal of declarations (`type_relation_refused`, `label_declaration_refused`; drive DR3, the owner's rule that these refusals are
 * always capable and expected), one per cause the body names, labels first: the type or label, the other one it names and, for a property the hierarchy
 * gives two meanings, the property, in plain words. Each sentence once, at most {@link SENTENCES_MAX}, then how many more places are affected. A cause the
 * body does not carry in the shape the server sends is left out, and one with a reason this client has no words for is said in one generic sentence, so a
 * body the server changes never prints a raw id or throws.
 *
 * ## What it prevents
 *
 * - The server's English with ids in German and Polish, which is what a refused cycle, disjointness, dangling target or target of another
 *   kind showed before it was worded. The field's own name (`subTypeOf`) is never printed: each reason says what it means.
 * - A wall of a thousand sentences, since one mistake contradicts at every type below it, and a short list that is taken for all of them (Q-1256).
 */
export function declarationSentences(t: RefusalTranslator, causes: unknown): string[] {
  const translate: Translate = (k, p) => t.translate(k, p);
  const marks = declarationMarksOf(causes), said = new Set<string>(), wholeKinds = new Set<string>();
  let worded = 0;
  for (const m of marks) {
    if (said.size === SENTENCES_MAX) break;
    if (m.reason === OF_THE_WHOLE_KIND) {
      if (wholeKinds.has(m.kind)) continue;
      wholeKinds.add(m.kind);
    }
    said.add(causeText(translate, m));
    worded += 1;
  }
  const more = causesCounted(causes, marks.length) - worded;
  return [...said, more > 0 ? pluralText(t, languageOf(t), 'spaces.schema.refusal.more', more) : ''].filter(Boolean);
}

/** Whether the answer is a refusal of edge-label declarations, which {@link labelRefusalText} words. */
export function isLabelRefusal(err: unknown): boolean {
  return answerCode(err) === LABEL_DECLARATION_REFUSED;
}

/**
 * The words of a refusal of edge-label declarations (`label_declaration_refused`, Q-775): the headline, then each label cause as
 * "<label>: <what is wrong and how to clear it>", then any relation the same save left contradicting ({@link declarationSentences}). Never the server's
 * English.
 */
export function labelRefusalText(t: RefusalTranslator, err: unknown): string {
  return [t.translate('spaces.schema.refusal.label.headline'), ...declarationSentences(t, refusalCauses(err))].join(' ');
}
