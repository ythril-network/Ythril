import { formatList } from './list-format';
import { isPlainObject } from './plain-object';
import { pluralText } from './plural-text';
import { TYPE_RELATION_FIELDS, type TypeRelationField } from './type-relations';

/** The code of the warning a switch of RDF on answers with, beside the dry run that lists what breaks RDF's rules. */
export const RDF_SWITCHED_ON = 'rdf_switched_on';
/**
 * The key of the switch-on warning's sentence: what was not checked while RDF was off; its way to the stored-data check is the screen's.
 * A key, not words: the screen translates it, so the sentence follows a language switch made while it shows (final review).
 */
export const RDF_SWITCHED_ON_HEADLINE = 'rdf.switchWarning.on.headline';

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

/** What the screen knows of the stored-edge count: still being read, failed, or a count the read cut short (the ER model's `truncated`). */
export interface EdgeCountState { readonly state?: 'loading' | 'failed'; readonly approximate?: boolean }

/**
 * The switch-off warning in the parts the mockup (r2 scene 4) draws, in its order: the headline and what saving keeps, then the
 * declarations section (a heading with its count, its sentence, its list, what happens to them), then the edges section the same way.
 */
export interface SwitchOffWarning {
  readonly headline: string;
  /** What saving keeps, with the counts once known, and what switching on again does; null when nothing is kept. */
  readonly keeps: string | null;
  /** The declarations section; null when the draft declares none. */
  readonly declarations: {
    /** "5 type declarations". */
    readonly heading: string;
    /** The sentence naming the three openers, and what RDF does with them while it is off. */
    readonly what: string;
    /** Each declared relation, where it is declared: the screen links each `lead` to its type and says `targets` after it. */
    readonly items: readonly { readonly kind: string; readonly type: string; readonly field: TypeRelationField; readonly lead: string; readonly targets: string }[];
    readonly kept: string;
  } | null;
  /** The count's state while it is not known: being read, or unavailable. Null once counted. */
  readonly edgeState: string | null;
  /** The edges section; null while the count is not known or the space holds no such edge. */
  readonly edges: {
    /** "17 sameAs and differentFrom edges". */
    readonly heading: string;
    readonly what: string;
    /** Each fixed label the space holds edges under, by count: the screen links each to its edges. */
    readonly items: readonly { readonly label: string; readonly count: number; readonly text: string }[];
    readonly kept: string;
  } | null;
}

/**
 * The switch-off warning (Q-1069, the owner's rule that switching RDF off is a warning, not a refusal; mockup r2 scene 4) as its parts: the
 * headline, the sentence of what saving keeps and what switching on again does, then two sections each as the mockup orders them (a heading
 * with its count, its sentence, its list, what happens to them): each declared relation in plain words ("Cat is a kind of", then the other
 * side from the draft when the screen holds it, else "another type"), and each fixed label's edges by count ("N or more" when the read was
 * cut short); and while the count is not known a line that says it is being read or is unavailable, never a count of zero. Every count
 * goes through the plural mechanism, so "1 edge" and Polish's four forms are right. Read from the row's ids (`declarations`,
 * `storedEdges`); a part in a shape the client does not know is left out and the headline stands.
 *
 * ## What it prevents
 *
 * The server's English with ids (`entity:Cat.subTypeOf`) in German and Polish; a warning that tells the reader to delete anything (nothing is
 * deleted, the declarations and edges are kept as plain data); and a count shown as nothing while it loads or after its read failed.
 */
export function switchOffWarning(
  translate: Translate, language: string, row: unknown, targetsOf?: RelationTargets, edgeCount: EdgeCountState = {},
): SwitchOffWarning {
  const o = isPlainObject(row) ? row : {};
  const items = (Array.isArray(o['declarations']) ? o['declarations'] : []).flatMap(d => {
    const place = placeOf(d);
    if (!place) return [];
    const targets = targetsOf?.(place.kind, place.type, place.field) ?? [];
    return [{
      ...place,
      lead: translate(`rdf.switchWarning.relation.${place.field}`, { type: place.type }),
      targets: targets.length > 0 ? formatList(targets, language) : translate('rdf.switchWarning.anotherType'),
    }];
  });
  const counted = edgeCount.state === undefined;
  const stored = counted && isPlainObject(o['storedEdges']) ? Object.entries(o['storedEdges']) : [];
  const counts = stored.filter((e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]) && e[1] > 0);
  const more = edgeCount.approximate === true;
  const total = counts.reduce((n, [, count]) => n + count, 0);
  // A counted sentence goes through the plural mechanism (counted-sentences-use-the-plural-mechanism): "1 edge", "2 edges", Polish's four
  // forms. Each base is a literal at its call, as the key-coverage gate reads it; a count the read cut short ("or more") has its own bases.
  const plural = (base: string, count: number): string => pluralText({ translate }, language, base, count);
  const keeps = !counted ? translate('rdf.switchWarning.off.keepsUncounted')
    : items.length + total > 0 ? translate('rdf.switchWarning.off.keeps', {
      declared: plural('rdf.switchWarning.off.keepsDeclarations', items.length),
      stored: more ? plural('rdf.switchWarning.off.keepsStoredMore', total) : plural('rdf.switchWarning.off.keepsStored', total),
    }) : null;
  return {
    headline: translate('rdf.switchWarning.off.headline'),
    keeps: keeps === null ? null : [keeps, translate('rdf.switchWarning.off.again')].join(' '),
    declarations: items.length === 0 ? null : {
      heading: plural('rdf.switchWarning.off.declarationHeading', items.length),
      what: translate('rdf.switchWarning.off.declarationsWhat'),
      items,
      kept: translate('rdf.switchWarning.off.declarationsKept'),
    },
    edgeState: edgeCount.state === 'loading' ? translate('rdf.switchWarning.off.edgesLoading')
      : edgeCount.state === 'failed' ? translate('rdf.switchWarning.off.edgesUnavailable') : null,
    edges: counts.length === 0 ? null : {
      heading: more ? plural('rdf.switchWarning.off.edgeHeadingMore', total) : plural('rdf.switchWarning.off.edgeHeading', total),
      what: translate('rdf.switchWarning.off.edgesWhat'),
      items: counts.map(([label, count]) => ({ label, count, text: more ? plural('rdf.switchWarning.off.edgeCountMore', count) : plural('rdf.switchWarning.off.edgeCount', count) })),
      kept: translate('rdf.switchWarning.off.edgesKept'),
    },
  };
}
