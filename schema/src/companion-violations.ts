/**
 * The companion rows of a record under its type (Q-993, extracted for Q-1004): which row goes on which key when a companion key breaks the
 * naming rule or a quantity's unit is no code of its kind. The one placement, for the server's validator and the browser's record drawer.
 *
 * ## What it prevents
 *
 * The drawer must say before Save what the server refuses, in the same words. The placement lived inside the server's validator, so a client
 * that wanted the rows had to copy it, and a later change to one copy would leave the drawer saying what the server does not. Here it is
 * written once; the server builds its violation rows from these and the drawer words them through its own row builder.
 *
 * ## The rows
 *
 * - a bad tag (`language_tag_invalid`), a companion of the wrong kind (`companion_kind_mismatch`) at the key itself;
 * - two keys of one language (`language_repeated`) at the key NOT kept;
 * - a unit companion of a marked quantity that is no text or no UCUM code (`unit_unknown`) or not of the usual unit's kind
 *   (`unit_not_convertible`) at `<property>@unit`.
 *
 * Each `reason` is the package's own sentence (the server words the same code and params alike). A companion's VALUE (a language text that
 * is no string) is the value rule's, not this one's: the server judges it beside these rows.
 *
 * The table is read only for a quantity whose unit companion holds text, so a type marking only languages needs none. Without one passed,
 * the default table is taken (the package's main entry loads the shipped file; the browser entry has none and throws for a unit, which a
 * browser caller avoids by passing the table it fetched).
 *
 * Browser-safe: imports the naming rule, the tag reader and the converter, never a Node module or zod.
 */
import { companionOf, companionsOf, companionKindSentence, languageRepeatedSentence } from './companion-keys.js';
import { languageTagSentence } from './language-tag.js';
import { peerText } from './text.js';
import { readUcum, suggestUcum, ucumComparable, ucumRefusalSentence, type UcumTable } from './ucum.js';
import type { PropertyCarries } from './vocabulary.js';

/** Why a unit companion is no unit this package reads: the converter's reasons for a code, and `not_text` for a value that is no text. */
export type CompanionUnitReason = 'unknown' | 'too_long' | 'exponent' | 'magnitude' | 'depth' | 'components' | 'special_alone' | 'not_text';

/** The codes and params of the companion rows, as the server's violation table names them. */
export type CompanionViolation =
  | CompanionRow<'language_tag_invalid', { key: string; tag: string }>
  | CompanionRow<'companion_kind_mismatch', { key: string; property: string; carries: 'languages' | 'quantity' }>
  | CompanionRow<'language_repeated', { property: string; language: string; keys: string[] }>
  | CompanionRow<'unit_unknown', { unit: string; reason: CompanionUnitReason; suggestions: string[] }>
  | CompanionRow<'unit_not_convertible', { property: string; unit: string; usualUnit: string }>;

/** One row: the field it points at (`properties.<key>`), the record's key, its code and params, and the sentence. */
export interface CompanionRow<C extends string, P> {
  readonly field: string;
  readonly key: string;
  readonly code: C;
  readonly params: P;
  readonly reason: string;
}

/** The part of a type schema the rows read: its declared properties and their marks. */
type CompanionTypeLike = { readonly propertySchemas?: Readonly<Record<string, { readonly carries?: Readonly<PropertyCarries> } | undefined>> };

/** The sentence of a unit that is no unit: the converter's, or the one for a value that is not written as text. */
export function unitUnknownSentence(unit: string, reason: CompanionUnitReason, suggestions: readonly string[]): string {
  return reason === 'not_text'
    ? `${peerText(unit)} is not a UCUM unit: a unit is written as text, such as g, kg or m.`
    : ucumRefusalSentence({ code: 'unit_unknown', reason, from: unit, ...(suggestions.length > 0 ? { suggestions: [...suggestions] } : {}) });
}

/**
 * The companion rows of `properties` under `type`, in a stable order (the naming rule's issues sorted, then the units by property). Empty
 * when the type marks nothing.
 */
export function companionViolations(properties: Readonly<Record<string, unknown>>, type: CompanionTypeLike | undefined, table?: UcumTable | null): CompanionViolation[] {
  const marks = type?.propertySchemas;
  if (!marks || !Object.values(marks).some(s => s?.carries !== undefined)) return [];
  const rows: CompanionViolation[] = [];
  const read = companionsOf(properties, type);
  for (const issue of read.issues) {
    if (issue.code === 'language_repeated') {
      const [kept = '', other = ''] = issue.keys;
      const found = companionOf(other, type);
      const language = found.kind === 'language' ? found.tag.language : '';
      rows.push({
        field: `properties.${other}`, key: other, code: 'language_repeated', params: { property: issue.property, language, keys: [kept, other] },
        reason: languageRepeatedSentence(issue.property, language, kept, other),
      });
    } else if (issue.code === 'language_tag_invalid') {
      const key = issue.keys[0] ?? '';
      const tag = key.slice(issue.property.length + 1);
      rows.push({ field: `properties.${key}`, key, code: 'language_tag_invalid', params: { key, tag }, reason: languageTagSentence(tag) });
    } else {
      const key = issue.keys[0] ?? '';
      const carries = marks[issue.property]?.carries?.kind === 'quantity' ? 'quantity' : 'languages';
      rows.push({
        field: `properties.${key}`, key, code: 'companion_kind_mismatch', params: { key, property: issue.property, carries },
        reason: companionKindSentence(key, issue.property, carries),
      });
    }
  }
  for (const [property, found] of read.byProperty) {
    const mark = marks[property]?.carries;
    if (mark?.kind !== 'quantity') continue;
    const unit = found.unit;
    if (unit === undefined || unit.value === undefined || unit.value === null) continue;
    const at = { field: `properties.${unit.key}`, key: unit.key };
    if (typeof unit.value !== 'string') {
      const text = String(JSON.stringify(unit.value) ?? unit.value);
      rows.push({ ...at, code: 'unit_unknown', params: { unit: text, reason: 'not_text', suggestions: [] }, reason: unitUnknownSentence(text, 'not_text', []) });
      continue;
    }
    const t = table ?? undefined;
    const parsed = readUcum(unit.value, t);
    if ('refused' in parsed) {
      const reason = parsed.reason as CompanionUnitReason;
      const suggestions = reason === 'unknown' ? suggestUcum(unit.value, t) : [];
      rows.push({ ...at, code: 'unit_unknown', params: { unit: unit.value, reason, suggestions }, reason: unitUnknownSentence(unit.value, reason, suggestions) });
      continue;
    }
    const comparable = ucumComparable(unit.value, mark.unit, t);
    if (comparable !== true) {
      rows.push({ ...at, code: 'unit_not_convertible', params: { property, unit: unit.value, usualUnit: mark.unit }, reason: comparable.sentence });
    }
  }
  return rows;
}

