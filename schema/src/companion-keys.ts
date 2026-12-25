/**
 * What does this property key of this type mean (Q-989)? The one naming rule for companion keys: the language companions of a
 * property in several languages (`label@de`, `label@ar--rtl`) and the unit companion of a quantity (`weight@unit`).
 *
 * ## The rule
 *
 * A key that is itself a declared property is that property (`a@b` declared is `a@b`, never `a` in language `b`). Otherwise the key
 * is cut at its LAST `@`; the part before must be a property the type marks with `carries`, else the whole key is an ordinary key
 * (judged by the undeclared-key rule, as before). The part after is `unit` for a quantity, or a language tag read by
 * `readLanguageTag` for a property in several languages. The cut is unique because no registered language subtag holds `@`, and
 * `unit` is never a language tag.
 *
 * ## What it prevents
 *
 * Every later reader and writer of plan D-92 (the write doors, reads, RDF export and import, both editors) goes through here. A
 * second spelling of the cut (the first `@`, a declared key cut anyway, a tag stored as typed) stores two keys for one language and
 * refuses on one door what another accepts. `companionKey` is the one writer and canonicalises, so no caller can store
 * `label@zh-hant`; `companionsOf` reports two keys of one language as `language_repeated` and keeps the sorted-first, so every
 * member of a network reads the same one. `no-key-is-cut-at-an-at-sign-outside-the-naming-module.test.js` refuses any other cut at
 * `@` in the server, the client and this package.
 *
 * Browser-safe: imports only the tag reader and the package's text quoting, never a Node module or zod.
 */
import { canonicalLanguageTag, readLanguageTag, type LanguageTag } from './language-tag.js';
import { NAME_QUOTED, peerText } from './text.js';
import type { PropertyCarries } from './vocabulary.js';

/** The mark a property carries: the vocabulary's `carries` (Q-991). A mark of any other kind is read as no mark. */
type CarriesMark = Readonly<PropertyCarries>;

/** The part of a type schema the rule reads: its declared properties and their marks. */
type CompanionTypeLike = { readonly propertySchemas?: Readonly<Record<string, { readonly carries?: CarriesMark } | undefined>> };

/** The codes a companion key is refused or reported with. */
export type CompanionCode = 'language_tag_invalid' | 'companion_kind_mismatch';

/** What one key of a record means under its type. */
export type Companion =
  | { readonly kind: 'value'; readonly property: string }
  | { readonly kind: 'language'; readonly property: string; readonly tag: LanguageTag }
  | { readonly kind: 'unit'; readonly property: string }
  | { readonly kind: 'refused'; readonly property: string; readonly key: string; readonly code: CompanionCode; readonly sentence: string };

/** A record-level finding of `companionsOf`, naming the keys it is about. */
export interface CompanionIssue {
  readonly code: CompanionCode | 'language_repeated';
  readonly property: string;
  readonly keys: readonly string[];
  readonly sentence: string;
}

/** One marked property of a record: its own value, its language companions by `language`, its unit companion. */
export interface PropertyCompanions {
  value?: unknown;
  readonly languages: Map<string, { readonly key: string; readonly tag: LanguageTag; readonly value: unknown }>;
  unit?: { readonly key: string; readonly value: unknown };
}

/** What `companionsOf` reads from a record. */
export interface RecordCompanions {
  readonly byProperty: Map<string, PropertyCompanions>;
  readonly issues: CompanionIssue[];
}

const quote = (text: string): string => peerText(text, { max: NAME_QUOTED });

/**
 * The one sentence for a companion of the wrong kind (`weight@g` on a quantity, `label@unit` on text in several languages): the naming
 * rule's and a schema violation's (`companion_kind_mismatch`), so the two cannot differ.
 */
export function companionKindSentence(key: string, property: string, carries: 'languages' | 'quantity'): string {
  return carries === 'quantity'
    ? `"${quote(key)}": ${quote(property)} is a quantity; its unit is written as ${quote(property)}@unit.`
    : `"${quote(key)}": ${quote(property)} is text in several languages; a unit belongs on a quantity.`;
}

/** The one sentence for two keys of one language (`language_repeated`): the naming rule's and a schema violation's. */
export function languageRepeatedSentence(property: string, language: string, kept: string, other: string): string {
  return `"${quote(kept)}" and "${quote(other)}" are both ${quote(property)} in ${language}; keep one.`;
}

/** The mark of `property` on `type`, own keys only (a property named `toString` is not inherited from `Object.prototype`). */
function markOf(type: CompanionTypeLike | undefined, property: string): CarriesMark | undefined {
  const props = type?.propertySchemas;
  if (!props || !Object.hasOwn(props, property)) return undefined;
  const mark = props[property]?.carries;
  return mark && (mark.kind === 'languages' || mark.kind === 'quantity') ? mark : undefined;
}

/** What `key` means on a record of `type`. Never throws; a companion of a marked property that breaks the rule is `refused`. */
export function companionOf(key: string, type: CompanionTypeLike | undefined): Companion {
  const props = type?.propertySchemas;
  if (props && Object.hasOwn(props, key)) return { kind: 'value', property: key };
  const at = key.lastIndexOf('@');
  if (at < 0) return { kind: 'value', property: key };
  const property = key.slice(0, at);
  const suffix = key.slice(at + 1);
  const mark = markOf(type, property);
  if (!mark) return { kind: 'value', property: key };
  if (mark.kind === 'quantity') {
    if (suffix === 'unit') return { kind: 'unit', property };
    return {
      kind: 'refused', property, key, code: 'companion_kind_mismatch', sentence: companionKindSentence(key, property, 'quantity'),
    };
  }
  if (suffix === 'unit') {
    return {
      kind: 'refused', property, key, code: 'companion_kind_mismatch', sentence: companionKindSentence(key, property, 'languages'),
    };
  }
  const tag = readLanguageTag(suffix);
  if ('refused' in tag) return { kind: 'refused', property, key, code: 'language_tag_invalid', sentence: tag.sentence };
  return { kind: 'language', property, tag };
}

/**
 * `keys` by the property each one stands beside: the part before its last `@`, where {@link companionOf} cuts it. A key without an `@` stands
 * beside none. For a caller that asks for the companions of many properties of one record: it lists the keys once, and asks `companionOf`,
 * which alone says what a key means, about the keys of one property only. Each group keeps the order of `keys`.
 */
export function keysBesideProperties(keys: Iterable<string>): Map<string, string[]> {
  const beside = new Map<string, string[]>();
  for (const key of keys) {
    const at = key.lastIndexOf('@');
    if (at < 0) continue;
    const property = key.slice(0, at);
    const group = beside.get(property);
    if (group) group.push(key);
    else beside.set(property, [key]);
  }
  return beside;
}

/**
 * The one writer of a companion key: `property@unit`, or `property@<tag>` with the tag in canonical spelling. Throws
 * `LanguageTagRefused` for a bad tag and an Error for an empty property, never answering a key that would cut wrong.
 */
export function companionKey(property: string, of: 'unit' | string): string {
  if (typeof property !== 'string' || property.length === 0) throw new Error('a companion key needs the name of its property');
  if (of === 'unit') return `${property}@unit`;
  return `${property}@${canonicalLanguageTag(of).tag}`;
}

/**
 * Every companion of a record, per marked property, and what breaks the rule: a bad tag, a companion of the wrong kind, two keys of
 * one language (by case, or one with a direction and one without). The key kept for a repeated language is the least of them and
 * the issues come sorted, whatever order the record lists its keys in, so every member reads the same.
 */
export function companionsOf(properties: Readonly<Record<string, unknown>>, type: CompanionTypeLike | undefined): RecordCompanions {
  const byProperty = new Map<string, PropertyCompanions>();
  const issues: CompanionIssue[] = [];
  const entry = (property: string): PropertyCompanions => {
    let found = byProperty.get(property);
    if (!found) { found = { languages: new Map() }; byProperty.set(property, found); }
    return found;
  };
  /** Every key of one language, kept apart until all are seen, so the key kept is the least whatever order the record lists them in. Found
   *  by name, never by a search through them all, so the time grows with the record's size only. */
  const repeated = new Map<string, { property: string; language: string; keys: string[] }>();
  for (const key of Object.keys(properties)) {
    const value = properties[key];
    const companion = companionOf(key, type);
    if (companion.kind === 'value') {
      if (markOf(type, companion.property)) entry(companion.property).value = value;
    } else if (companion.kind === 'unit') {
      entry(companion.property).unit = { key, value };
    } else if (companion.kind === 'refused') {
      issues.push({ code: companion.code, property: companion.property, keys: [key], sentence: companion.sentence });
    } else {
      const languages = entry(companion.property).languages;
      const first = languages.get(companion.tag.language);
      if (!first) {
        languages.set(companion.tag.language, { key, tag: companion.tag, value });
      } else {
        // The language first: a tag holds no control character, so the two names cannot run into each other.
        const id = `${companion.tag.language}\u0000${companion.property}`;
        let group = repeated.get(id);
        if (!group) { group = { property: companion.property, language: companion.tag.language, keys: [first.key] }; repeated.set(id, group); }
        group.keys.push(key);
        if (key < first.key) languages.set(companion.tag.language, { key, tag: companion.tag, value });
      }
    }
  }
  for (const { property, language, keys } of repeated.values()) {
    const [kept = '', ...others] = keys.sort();
    for (const other of others) {
      issues.push({
        code: 'language_repeated', property, keys: [kept, other], sentence: languageRepeatedSentence(property, language, kept, other),
      });
    }
  }
  issues.sort((a, b) => (a.keys.join('\u0000') < b.keys.join('\u0000') ? -1 : a.keys.join('\u0000') > b.keys.join('\u0000') ? 1 : 0));
  return { byProperty, issues };
}

/** Every declared property whose last-`@` base is a marked property of the same type, whatever the suffix, sorted by the declared name. */
export function declaredCompanionClashes(type: CompanionTypeLike | undefined): Array<{ declared: string; marked: string }> {
  const props = type?.propertySchemas;
  if (!props) return [];
  const clashes: Array<{ declared: string; marked: string }> = [];
  for (const declared of Object.keys(props)) {
    const at = declared.lastIndexOf('@');
    if (at < 0) continue;
    const marked = declared.slice(0, at);
    if (markOf(type, marked)) clashes.push({ declared, marked });
  }
  return clashes.sort((a, b) => (a.declared < b.declared ? -1 : a.declared > b.declared ? 1 : 0));
}
