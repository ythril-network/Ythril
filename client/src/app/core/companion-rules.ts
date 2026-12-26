/**
 * The companion rules in the browser (Q-1004, Q-1005): the schema package's naming rule, tag reader, companion rows and UCUM converter,
 * loaded lazily as a chunk of its own.
 *
 * ## Why one lazy module
 *
 * The package's two browser entries (`@ythril-network/schema/companions` and `/units`) weigh about 59 kB minified. Imported by the
 * properties editor they would land in the Brain chunk and the settings popup, past both budgets (`client/angular.json`). This module is
 * the only client file that imports them (`only-companion-rules-imports-the-schema-entries.test.js` holds it), and
 * `CompanionRulesService` loads it with `import('./companion-rules')` when a space marks a property, so the build gives it its own chunk.
 *
 * ## What it answers
 *
 * Questions an editor asks about one key, one tag, one unit, in the server's terms: what a key of a record is under its type (`readKey`), a
 * typed tag in canonical spelling (`tagView`, `languageKey`), the companion rows the server would answer for a record (`localRows`, the
 * package's `companionViolations`, which the server's validator calls), a value in the usual unit (`comparesAs`), a unit described from the
 * table (`describeUnit`), a declared name read as a companion (`clashes`). The UCUM table is passed in: the browser entry loads none.
 */
import {
  companionKey, companionOf, companionViolations, declaredCompanionClashes, languageRepeatedSentence, readLanguageTag,
} from '@ythril-network/schema/companions';
import {
  UCUM_TABLE_VERSION, describeUcum, readUcumTable, ucumConvert, ucumComparable, type UcumTable,
} from '@ythril-network/schema/units';
import type { PropertySchema } from './property-schema.types';
import type { WireRow } from './refusal-text';

export { UCUM_TABLE_VERSION };
export type { UcumTable };

/*
 * The declaration tables (Q-775): the package's own judge of edge-label declarations and type relations, the closure and the folded
 * schemas, through its leaf entry `./closure`. Here, in the one lazy module, so the type editor judges a draft by the server's very tables
 * while the entry stays out of the settings popup's chunk; `CompanionRulesService.loadClosure` loads it when an editor needs them.
 */
export {
  labelDeclarationIssues, labelReadings, typeRelationIssues, typeClosure, entityAncestorsIn, effectiveTypeSchemas, inheritedFromOf, withRdfFixedDefinitions,
  RDF_FIXED_LABELS, RESERVED_EDGE_LABELS,
} from '@ythril-network/schema/closure';
export type { LabelDeclarationReason, TypeRelationReason } from '@ythril-network/schema/closure';

type Schema = Readonly<Record<string, PropertySchema>> | null | undefined;
const typeOf = (schema: Schema) => ({ propertySchemas: schema ?? {} });

/** What one key of a record is under its type: a plain property, a language of a marked one, its unit, or a language line with no valid tag. */
export type KeyReading =
  | { readonly kind: 'plain' }
  | { readonly kind: 'language'; readonly property: string; readonly language: string; readonly direction?: 'rtl' | 'ltr' }
  | { readonly kind: 'badTag'; readonly property: string; readonly text: string }
  | { readonly kind: 'unit'; readonly property: string };

/** Read `key` by the naming rule. A companion of the wrong kind (`weight@g`, `label@unit`) is a plain row: its own refusal names it. */
export function readKey(key: string, schema: Schema): KeyReading {
  const c = companionOf(key, typeOf(schema));
  if (c.kind === 'language') return { kind: 'language', property: c.property, language: c.tag.language, ...(c.tag.direction ? { direction: c.tag.direction } : {}) };
  if (c.kind === 'unit') return { kind: 'unit', property: c.property };
  if (c.kind === 'refused' && c.code === 'language_tag_invalid') return { kind: 'badTag', property: c.property, text: key.slice(c.property.length + 1) };
  return { kind: 'plain' };
}

/** Whether `key` is a key the type does not declare, as the server judges it: a companion of a marked property is the naming rule's, never undeclared. */
export function isUndeclared(key: string, schema: Schema): boolean {
  return !!schema && !Object.hasOwn(schema, key) && companionOf(key, typeOf(schema)).kind === 'value';
}

/** A typed tag read: its language part and its direction, or null when it is no valid tag. */
export function tagView(text: string): { language: string; direction?: 'rtl' | 'ltr' } | null {
  const t = readLanguageTag(text.trim());
  if ('refused' in t) return null;
  return { language: t.language, ...(t.direction ? { direction: t.direction } : {}) };
}

/**
 * The key a language line is sent under: the canonical companion key for a valid tag, and `<property>@<text>` as typed for one that is not,
 * so the server refuses it in every mode with its own row and nothing typed is lost (design Q11, challenge 2).
 *
 * `keep` is the direction the line already had: a tag typed without one (`ar` over a stored `ar--rtl`) keeps it, so retyping a tag never
 * drops the direction the record stored. A tag that states its own (`ar--ltr`) takes that one.
 */
export function languageKey(property: string, text: string, keep?: 'rtl' | 'ltr'): string {
  const t = text.trim();
  const view = tagView(t);
  if (!view) return `${property}@${t}`;
  return companionKey(property, keep && !view.direction ? `${t}--${keep}` : t);
}

/** The row the server answers for two keys of one language (`language_repeated`, at the key not kept), for a line typed beside one that holds it. */
export function repeatedRow(property: string, language: string, kept: string, other: string): WireRow {
  return {
    field: `properties.${other}`, code: 'language_repeated', params: { property, language, keys: [kept, other] },
    reason: languageRepeatedSentence(property, language, kept, other),
  };
}

/** The key of a quantity's unit. */
export function unitKey(property: string): string {
  return companionKey(property, 'unit');
}

/** Read the UCUM table text the browser fetched. Throws for a table cut short or of another version. */
export function readTable(xml: string): UcumTable {
  return readUcumTable(xml);
}

/**
 * The companion rows the server answers for `properties` under the type, in the wire shape (`field`, `code`, `params`, `reason`), for the
 * client's row builder. `table` is read only for a quantity's unit; without one a unit is not judged here (Save judges it).
 */
export function localRows(properties: Readonly<Record<string, unknown>>, schema: Schema, table: UcumTable | null): WireRow[] {
  const marks = schema ?? {};
  // Without a table a unit cannot be read here: its companion is left out of what is judged, never judged by a table that is not there.
  const judged = table ? properties : Object.fromEntries(Object.entries(properties).filter(([k]) => readKey(k, marks).kind !== 'unit'));
  return companionViolations(judged, typeOf(marks), table).map(({ field, code, params, reason }) => ({ field, code, params: params as unknown as Record<string, unknown>, reason }));
}

/** `value` in `unit`, expressed in `usual`; null when it is not a number or the units do not compare. */
export function comparesAs(value: unknown, unit: string, usual: string, table: UcumTable): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(n) || ucumComparable(unit, usual, table) !== true) return null;
  return ucumConvert(n, unit, usual, table);
}

/** Whether a value in `from` compares with one in `to`: the question a changed usual unit asks, in the converter's own terms (not its sentence). */
export function unitsCompare(from: string, to: string, table: UcumTable): boolean {
  return ucumComparable(from, to, table) === true;
}

/** A usual unit described from the table, or the `unit_unknown` row's params when the code is none. */
export type UnitDescription =
  | { readonly ok: true; readonly code: string; readonly name?: string; readonly property?: string; readonly comparesWithOthers: boolean; readonly examples: readonly string[] }
  | { readonly ok: false; readonly params: { unit: string; reason: string; suggestions: string[] } };

export function describeUnit(code: string, table: UcumTable): UnitDescription {
  const d = describeUcum(code, table);
  if ('refused' in d) return { ok: false, params: { unit: code, reason: d.reason, suggestions: [...(d.suggestions ?? [])] } };
  return {
    ok: true, code: d.code, ...(d.name ? { name: d.name } : {}), ...(d.property ? { property: d.property } : {}),
    comparesWithOthers: d.kind === 'ordinary' || d.kind === 'affine', examples: d.examples,
  };
}

/** Each declared property whose name reads as a companion of a marked one: what the schema save refuses. */
export function clashes(schema: Schema): Array<{ declared: string; marked: string }> {
  return declaredCompanionClashes(typeOf(schema));
}
