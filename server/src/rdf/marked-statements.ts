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
 *   value in the usual unit, and a converge onto a stored unit states the usual unit ({@link convergedProperties}).
 * - **An earlier file refused.** The form an earlier release exported (`label@de`, `weight@unit` as predicates of their own, the raw number)
 *   is read into the same slots.
 * - **A tag or a unit dropped on an unmarked property.** It is answered by the reason that names the mark and kept, where the mode records
 *   it, under the key the naming rule would give ({@link readUnmarked}).
 *
 * Pure: it reads no store. Keys are named as the file states them (`companionKey`, the schema package's one writer of a stored key: the import
 * names a stated key before the merge, as a write body does); the write door's merge rule ({@link convergedProperties}) lays them over the stored ones.
 */
import { companionKey, readLanguageTag, readUcum, ucumComparable, ucumConvert, UCUM_CODE_MAX, type LanguageTag } from '@ythril-network/schema';
import { mergeProperties } from '../brain/merge-fields.js';
import type { ImportReasonCode } from './import-reasons.js';
import { CDT_UCUM, type LiteralTerm, type Quad, type Term } from './literals.js';

/** A mark a property carries (`carries`, Q-991). */
export type Mark = { kind: 'languages' } | { kind: 'quantity'; unit: string };
export type MarkedTypeSchema = { propertySchemas?: Record<string, { carries?: Mark } | undefined> };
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

/**
 * The value and unit code of a `cdt:ucum` literal, or `null` when its lexical form is not one or its code is no UCUM unit: the one reader of
 * the lexical, for the translation and for the schema inference, so a column the inference marks is a column the translation reads.
 */
export function ucumValueOf(l: Term): { value: number; code: string } | null {
  if (l.kind !== 'literal') return null;
  const [, lexical, code] = UCUM_LEXICAL.exec(l.value) ?? [];
  if (lexical === undefined || code === undefined || code.length > UCUM_CODE_MAX) return null;
  const value = Number(lexical);
  if (!Number.isFinite(value) || 'refused' in readUcum(code)) return null;
  return { value, code };
}

/** How far a plain number beside a `cdt:ucum` value may be from it in the usual unit and still be its echo: relative, exact at zero. */
const ECHO_TOLERANCE = 1e-9;

/**
 * Is `n` the echo of `value` in `code`, stated in `usual`? The one rule of an echo, for the translation (which refuses a number that
 * disagrees) and for the inference (which marks the unit the file's numbers agree with). A code that does not compare to `usual` has no echo
 * to disagree with: the write door refuses that unit with its own sentence.
 */
export function echoAgrees(value: number, code: string, n: number, usual: string): boolean {
  if (ucumComparable(code, usual) !== true) return true;
  const c = ucumConvert(value, code, usual);
  return Math.abs(n - c) <= ECHO_TOLERANCE * Math.max(Math.abs(n), Math.abs(c));
}

/** What a statement's object says, whole: the key values are compared by, here and in {@link readUnmarked} (one spelling, so the two never disagree). */
const objectKey = (q: Quad): string => JSON.stringify(q.object);

/** How many different values `quads` state: a property is one value however many addresses state it, so the statements are counted by what they say. */
export const distinctObjects = (quads: readonly Quad[]): number => new Set(quads.map(q => objectKey(q))).size;

/**
 * The slot of an unmarked property a statement's value is compared in, and the key it is compared by there. A tagged value is of its language's slot (the
 * language as `readLanguageTag` spells it, so `en` and `EN` are one slot) and is compared by its text; every other value (plain, unit or number) is of one slot
 * and compared whole.
 */
function slotOf(q: Quad, readers: Pick<MarkReaders, 'isPlain' | 'numberOf'>): { slot: string; key: string } {
  if (shapeOfValue(q.object, readers) !== 'tagged') return { slot: 'untagged', key: objectKey(q) };
  const { language, value } = q.object as LiteralTerm;
  const tag = readLanguageTag(language!);
  return { slot: `lang:${'refused' in tag ? language!.toLowerCase() : tag.language}`, key: value };
}

/**
 * Whether the addresses of a property state different values (06f: "one value at both, or at one alone, is its value; two values are refused"). Each address
 * states its values by slot (a language, or the untagged and unit values together). The addresses agree when one of them, the widest, holds every other's
 * slots with the same values: a language only that address states is its value, and the others say nothing of it. A tagged value at one address and a
 * plain one at another, or two languages one at each, are two values.
 */
function valuesDiffer(byAddress: ReadonlyArray<readonly Quad[]>, readers: Pick<MarkReaders, 'isPlain' | 'numberOf'>): boolean {
  const slots = byAddress.map(quads => {
    const here = new Map<string, Set<string>>();
    for (const q of quads) {
      const { slot, key } = slotOf(q, readers);
      if (!here.has(slot)) here.set(slot, new Set());
      here.get(slot)!.add(key);
    }
    return here;
  });
  const widest = slots.reduce((a, b) => (b.size > a.size ? b : a));
  return slots.some(here => [...here].some(([slot, keys]) => {
    const held = widest.get(slot);
    return held === undefined || held.size !== keys.size || [...keys].some(k => !held.has(k));
  }));
}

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
  const unitKey = companionKey(base, 'unit');
  for (const { key, tag: tagOfKey, quads } of entries) {
    const own = key === base;
    for (const q of quads) {
      const shape = shapeOfValue(q.object, readers);
      if (mark.kind === 'languages') {
        if (own && shape === 'plain') slot('plain', base, q);
        else if (own && shape === 'tagged') {
          const tag = readLanguageTag((q.object as LiteralTerm).language!);
          if ('refused' in tag) L.reason('language-tag-invalid', [q]);
          else slot(`lang:${tag.language}`, companionKey(base, tag.tag), q);
        } else if (!own && shape === 'plain' && tagOfKey !== undefined) slot(`lang:${tagOfKey.language}`, companionKey(base, tagOfKey.tag), q);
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
  const unitKey = companionKey(base, 'unit');
  const ucumText = ucum === undefined ? undefined : oneValue(L, ucum);
  const numberText = number === undefined ? undefined : oneValue(L, number);
  const unitText = unit === undefined ? undefined : oneValue(L, unit);
  if (ucumText === null || numberText === null || unitText === null) return;
  const n = number === undefined ? undefined : readers.numberOf(number[0]!.object as LiteralTerm) ?? undefined;
  if (ucum !== undefined) {
    const read = ucumValueOf(ucum[0]!.object);
    if (read === null) { L.reason('datatype-refused', ucum); return; }
    if (unit !== undefined && unitText !== read.code) { L.reason('several-values', [...ucum, ...unit]); return; }
    if (number !== undefined && n !== undefined && !echoAgrees(read.value, read.code, n, usual)) { L.reason('quantity-echo-disagrees', [...ucum, ...number]); return; }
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
 *
 * `byAddress`: the statements by the address of the property they are at (an inherited property is written at each namer's, `property-home.ts`). One
 * property at several addresses is one value, so addresses that state different values say no one value: `inherited-values-differ`, and the property
 * is left out whole (its tagged and unit keys too), whatever the values look like (R6-3). Values are compared per language (a tag spelled in two cases is one)
 * and the untagged and unit values apart ({@link valuesDiffer}): a language only the widest address states is its value, as a property one address states is.
 */
export function readUnmarked(L: MarkLedger, readers: MarkReaders, prop: string, byAddress: ReadonlyArray<readonly Quad[]>, properties: Record<string, PropertyValue>): void {
  const quads = byAddress.flat();
  if (valuesDiffer(byAddress, readers)) {
    L.reason('inherited-values-differ', quads);
    return;
  }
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
      if (s === undefined) tagged.set(tag.language, { key: companionKey(prop, tag.tag), quads: [q] }); else s.quads.push(q);
    } else if (shape === 'ucum') ucums.push(q);
    else if (shape === 'number') numbers.push(q);
    else rest.push(q);
  }
  for (const { key, quads: qs } of tagged.values()) {
    if (new Set(qs.map(q => (q.object as LiteralTerm).value)).size > 1) { L.reason('several-values', qs); continue; }
    if (L.reason('property-not-marked-for-languages', qs, true)) properties[key] = (qs[0]!.object as LiteralTerm).value;
  }
  if (ucums.length > 0) {
    // One value stated at several addresses of the property is one value (R4-4): its statements are all answered, and the value is read once.
    const several = distinctObjects(ucums) > 1;
    const read = several ? null : ucumValueOf(ucums[0]!.object);
    if (several) L.reason('several-values', ucums);
    else if (read === null) L.reason('datatype-refused', ucums);
    else if (L.reason('property-not-marked-as-quantity', ucums, true)) { properties[prop] = read.value; properties[companionKey(prop, 'unit')] = read.code; }
    if (numbers.length > 0) L.reason('property-not-marked-as-quantity', numbers);
  } else rest.push(...numbers);
  if (rest.length === 0) return;
  // The UCUM value already holds the property: the text beside it is a second value, answered and never taken and then lost.
  if (Object.hasOwn(properties, prop)) { L.reason('several-values', rest); return; }
  const value = readers.readRest(prop, rest);
  if (value !== undefined) properties[prop] = value;
}

/**
 * The properties a converge leaves its record with: the stated ones laid over the stored ones by the write door's own merge rule
 * (`mergeProperties`: a stored key of a language the file states under another spelling, `label@ar` for `"y"@ar--rtl`, is replaced, never kept
 * beside it), and, for a quantity the file states as a number alone (design Q5), the stored unit set to the usual unit: the number is in the usual
 * unit, so a stored unit kept beside it would read it in that unit.
 */
export function convergedProperties(typeSchema: MarkedTypeSchema | undefined, stored: Readonly<Record<string, PropertyValue>>, stated: Readonly<Record<string, PropertyValue>>): Record<string, PropertyValue> {
  const properties = mergeProperties({ ...stored }, { ...stated }, typeSchema);
  for (const [p, def] of Object.entries(typeSchema?.propertySchemas ?? {})) {
    const mark = def?.carries;
    if (mark?.kind !== 'quantity') continue;
    const unitKey = companionKey(p, 'unit');
    if (Object.hasOwn(stated, p) && !Object.hasOwn(stated, unitKey) && Object.hasOwn(properties, unitKey)) properties[unitKey] = mark.unit;
  }
  return properties;
}
