/**
 * The statements of a marked property read into companion keys: the RDF import's reader of languages and quantities (Q-1001, bundle-391,
 * design D2 items 1 and 2). Moved out of `quads-to-ops.ts`, which asks it per property and hands in its ledger and its literal readers.
 *
 * ## What it prevents
 *
 * - **Languages collapsed or lost.** A property in several languages takes at most one plain value and one value per language (`ar` and
 *   `ar--rtl` are one language, as `companionsOf` reads them), each under the key the naming rule spells; two values of one language are
 *   `several-values`, never one of them chosen.
 * - **A unit read wrong.** A quantity takes at most one `cdt:ucum` value (the stored value and its unit) and one number. The number beside a
 *   UCUM value is its echo in the usual unit: taken when it agrees, `quantity-echo-disagrees` (every mode) when it does not; alone it is the
 *   value in the usual unit, and a converge onto a stored unit states the usual unit ({@link usualUnitOverStoredUnit}).
 * - **An earlier file refused.** The form an earlier release exported (`label@de`, `weight@unit` as predicates of their own, the raw number)
 *   is read into the same slots.
 * - **A tag or a unit dropped on an unmarked property.** It is answered by the reason that names the mark and kept, where the mode records
 *   it, under the key the naming rule would give ({@link readUnmarked}).
 *
 * Pure: it reads no store. Keys are named as the file states them ({@link statedKey}); the write door's merge rule stores them.
 */
import { readLanguageTag, readUcum, ucumComparable, ucumConvert, UCUM_CODE_MAX, type LanguageTag, type SpaceMeta } from '@ythril-network/schema';
import type { ImportReasonCode } from './import-reasons.js';
import { CDT_UCUM, type LiteralTerm, type Quad, type Term } from './literals.js';

/** A mark a property carries (`carries`, Q-991). */
export type Mark = { kind: 'languages' } | { kind: 'quantity'; unit: string };
type MarkedTypeSchema = { propertySchemas?: Record<string, { carries?: Mark } | undefined> };
type PropertyValue = string | number | boolean;

/** What the reader asks of the caller's ledger: take a statement, or answer statements with a reason (kept when `keepable` and recorded). */
export interface MarkLedger {
  take(q: Quad): void;
  reason(code: ImportReasonCode, quads: readonly Quad[], keepable?: boolean): boolean;
}

/** The caller's literal readers, so the import reads a number and a plain text one way. */
export interface MarkReaders {
  isPlain(l: LiteralTerm): boolean;
  numberOf(l: LiteralTerm): number | null;
  /** The value the other statements of an unmarked property give, read as any property's are. */
  readRest(prop: string, quads: readonly Quad[]): PropertyValue | undefined;
}

const isBag = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The type schema of `type` of `kind` in the resolved meta, own keys only. */
export function markedTypeSchemaOf(meta: SpaceMeta, kind: string, type: string): MarkedTypeSchema | undefined {
  const kinds = isBag(meta.typeSchemas) ? meta.typeSchemas as Record<string, unknown> : {};
  const types = Object.hasOwn(kinds, kind) && isBag(kinds[kind]) ? kinds[kind] as Record<string, unknown> : undefined;
  const def = types !== undefined && Object.hasOwn(types, type) ? types[type] : undefined;
  return isBag(def) ? def as MarkedTypeSchema : undefined;
}

/** The mark `property` carries on `type`, own keys only. */
export function markOf(type: MarkedTypeSchema | undefined, property: string): Mark | undefined {
  const props = type?.propertySchemas;
  const mark = props && Object.hasOwn(props, property) ? props[property]?.carries : undefined;
  return mark?.kind === 'languages' || mark?.kind === 'quantity' ? mark : undefined;
}

/** What a statement's object is to a marked property: plain text, tagged text, a `cdt:ucum` value, a number, or something else. */
export function shapeOfValue(object: Term, readers: Pick<MarkReaders, 'isPlain' | 'numberOf'>): 'plain' | 'tagged' | 'ucum' | 'number' | 'other' {
  if (object.kind !== 'literal') return 'other';
  if (object.language !== undefined) return 'tagged';
  if (object.datatype === CDT_UCUM) return 'ucum';
  if (readers.isPlain(object)) return 'plain';
  return readers.numberOf(object) === null ? 'other' : 'number';
}

/** The CDT `ucum` lexical space: a decimal, an optional exponent, at least one space, a unit code. Linear: no nested quantifier. */
const UCUM_LEXICAL = /^\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s+(\S+)\s*$/;

/** The value and unit code of a `cdt:ucum` literal, or `null` when its lexical form is not one or its code is no UCUM unit. */
function ucumValueOf(l: Term): { value: number; code: string } | null {
  if (l.kind !== 'literal') return null;
  const [, lexical, code] = UCUM_LEXICAL.exec(l.value) ?? [];
  if (lexical === undefined || code === undefined || code.length > UCUM_CODE_MAX) return null;
  const value = Number(lexical);
  if (!Number.isFinite(value) || 'refused' in readUcum(code)) return null;
  return { value, code };
}

/**
 * The companion key a statement names: `<property>@unit`, or `<property>@<tag>` with the tag as `readLanguageTag` spells it (canonical case).
 * It is only what the file states: the write door's merge rule (`mergeProperties`, `brain/merge-fields.ts`) is the one writer of a stored
 * key, and the one that calls `companionKey`.
 */
const statedKey = (property: string, suffix: 'unit' | { readonly tag: string }): string => property.concat('@', suffix === 'unit' ? 'unit' : suffix.tag);

/** How far a plain number beside a `cdt:ucum` value may be from it in the usual unit and still be its echo: relative, exact at zero. */
const ECHO_TOLERANCE = 1e-9;

/** The literal value the statements of one slot agree on, or a `several-values` reason over the slot. */
function oneValue(L: MarkLedger, quads: readonly Quad[]): string | null {
  const values = new Set(quads.map(q => (q.object as LiteralTerm).value));
  if (values.size > 1) { L.reason('several-values', quads); return null; }
  return [...values][0] ?? null;
}

/** One predicate's statements of a marked property: its own (`key` is the property) or an old-form companion's, with that companion's tag. */
export interface MarkedEntry { key: string; tag?: LanguageTag; quads: Quad[] }

/** The statements of a marked property, grouped by what each states, into `properties`. */
export function readMarked(L: MarkLedger, readers: MarkReaders, base: string, mark: Mark, entries: readonly MarkedEntry[], properties: Record<string, PropertyValue>): void {
  const slots = new Map<string, { key: string; quads: Quad[] }>();
  const slot = (name: string, key: string, q: Quad): void => {
    const s = slots.get(name);
    if (s === undefined) slots.set(name, { key, quads: [q] });
    else { s.quads.push(q); if (key < s.key) s.key = key; }
  };
  const unitKey = statedKey(base, 'unit');
  for (const { key, tag: tagOfKey, quads } of entries) {
    const own = key === base;
    for (const q of quads) {
      const shape = shapeOfValue(q.object, readers);
      if (mark.kind === 'languages') {
        if (own && shape === 'plain') slot('plain', base, q);
        else if (own && shape === 'tagged') {
          const tag = readLanguageTag((q.object as LiteralTerm).language!);
          if ('refused' in tag) L.reason('language-tag-invalid', [q]);
          else slot(`lang:${tag.language}`, statedKey(base, tag), q);
        } else if (!own && shape === 'plain' && tagOfKey !== undefined) slot(`lang:${tagOfKey.language}`, statedKey(base, tagOfKey), q);
        else L.reason('datatype-refused', [q]);
      } else if (own && (shape === 'ucum' || shape === 'number')) slot(shape, base, q);
      else if (key === unitKey && shape === 'plain') slot('unit', unitKey, q);
      else L.reason('datatype-refused', [q]);
    }
  }
  if (mark.kind === 'languages') {
    for (const { key, quads } of slots.values()) {
      const value = oneValue(L, quads);
      if (value === null) continue;
      quads.forEach(q => L.take(q));
      properties[key] = value;
    }
    return;
  }
  readQuantity(L, readers, base, mark.unit, slots.get('ucum')?.quads, slots.get('number')?.quads, slots.get('unit')?.quads, properties);
}

/** A quantity's slots: its `cdt:ucum` value with the number beside it as its echo, or a number alone (with an old-form unit). */
function readQuantity(
  L: MarkLedger, readers: MarkReaders, base: string, usual: string,
  ucum: Quad[] | undefined, number: Quad[] | undefined, unit: Quad[] | undefined, properties: Record<string, PropertyValue>,
): void {
  const unitKey = statedKey(base, 'unit');
  const ucumText = ucum === undefined ? undefined : oneValue(L, ucum);
  const numberText = number === undefined ? undefined : oneValue(L, number);
  const unitText = unit === undefined ? undefined : oneValue(L, unit);
  if (ucumText === null || numberText === null || unitText === null) return;
  const n = number === undefined ? undefined : readers.numberOf(number[0]!.object as LiteralTerm) ?? undefined;
  if (ucum !== undefined) {
    const read = ucumValueOf(ucum[0]!.object);
    if (read === null) { L.reason('datatype-refused', ucum); return; }
    if (unit !== undefined && unitText !== read.code) { L.reason('several-values', [...ucum, ...unit]); return; }
    if (number !== undefined && n !== undefined && ucumComparable(read.code, usual) === true) {
      const c = ucumConvert(read.value, read.code, usual);
      if (Math.abs(n - c) > ECHO_TOLERANCE * Math.max(Math.abs(n), Math.abs(c))) { L.reason('quantity-echo-disagrees', [...ucum, ...number]); return; }
    }
    // The echo agrees, or the code does not compare (the write door then refuses the unit with its own sentence in every mode).
    [...ucum, ...(number ?? []), ...(unit ?? [])].forEach(q => L.take(q));
    properties[base] = read.value;
    properties[unitKey] = read.code;
    return;
  }
  if (number !== undefined && n !== undefined) { number.forEach(q => L.take(q)); properties[base] = n; }
  if (unit !== undefined && unitText !== undefined) { unit.forEach(q => L.take(q)); properties[unitKey] = unitText; }
}

/**
 * A property with no mark whose statements carry a tag or a unit (design Q2): each tagged value and the UCUM value are answered by the reason
 * that names the mark, and kept, where the mode records it, under the key the naming rule would give (`label@de`; `weight` and `weight@unit`).
 * A number beside a UCUM value is answered and not kept: no usual unit exists to check it against. The rest is read as any property is.
 */
export function readUnmarked(L: MarkLedger, readers: MarkReaders, prop: string, quads: readonly Quad[], properties: Record<string, PropertyValue>): void {
  const tagged = new Map<string, { key: string; quads: Quad[] }>();
  const ucums: Quad[] = [];
  const numbers: Quad[] = [];
  const rest: Quad[] = [];
  for (const q of quads) {
    const shape = shapeOfValue(q.object, readers);
    if (shape === 'tagged') {
      const tag = readLanguageTag((q.object as LiteralTerm).language!);
      if ('refused' in tag) { L.reason('language-tag-invalid', [q]); continue; }
      const s = tagged.get(tag.language);
      if (s === undefined) tagged.set(tag.language, { key: statedKey(prop, tag), quads: [q] }); else s.quads.push(q);
    } else if (shape === 'ucum') ucums.push(q);
    else if (shape === 'number') numbers.push(q);
    else rest.push(q);
  }
  for (const { key, quads: qs } of tagged.values()) {
    if (new Set(qs.map(q => (q.object as LiteralTerm).value)).size > 1) { L.reason('several-values', qs); continue; }
    if (L.reason('property-not-marked-for-languages', qs, true)) properties[key] = (qs[0]!.object as LiteralTerm).value;
  }
  if (ucums.length > 0) {
    const read = ucums.length === 1 ? ucumValueOf(ucums[0]!.object) : null;
    if (ucums.length > 1) L.reason('several-values', ucums);
    else if (read === null) L.reason('datatype-refused', ucums);
    else if (L.reason('property-not-marked-as-quantity', ucums, true)) { properties[prop] = read.value; properties[statedKey(prop, 'unit')] = read.code; }
    if (numbers.length > 0) L.reason('property-not-marked-as-quantity', numbers);
  } else rest.push(...numbers);
  if (rest.length === 0) return;
  const value = readers.readRest(prop, rest);
  if (value !== undefined && !(prop in properties)) properties[prop] = value;
}

/**
 * A converge whose file states a quantity as a number alone (design Q5): the number is in the usual unit, so a stored unit kept beside it
 * would read it in that unit. Sets the unit key of each such quantity of `typeSchema` to the usual unit in `properties` (the stored keys
 * with the stated ones over them).
 */
export function usualUnitOverStoredUnit(typeSchema: MarkedTypeSchema | undefined, stated: Readonly<Record<string, unknown>>, properties: Record<string, PropertyValue>): void {
  for (const [p, def] of Object.entries(typeSchema?.propertySchemas ?? {})) {
    const mark = def?.carries;
    if (mark?.kind !== 'quantity') continue;
    const unitKey = statedKey(p, 'unit');
    if (p in stated && !(unitKey in stated) && unitKey in properties) properties[unitKey] = mark.unit;
  }
}
