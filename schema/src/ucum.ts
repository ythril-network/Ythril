/**
 * What a UCUM unit code is, and what a value in it is worth in another code: the one converter every door, filter, export and editor
 * of Ythril reads (Q-990). Browser-safe: no Node module and no zod (held by `the-units-entry-imports-no-node-module.test.js`).
 *
 * ## The table is the official file, read as it is
 *
 * The units come from the official `ucum-essence.xml`, shipped byte for byte beside this package under the UCUM Copyright Notice and
 * License Version 1.1 (owner's decision D-93; see `ucum/UCUM-NOTICE.txt`). `readUcumTable` reads that file's text at load with a
 * small element scanner; nothing here is generated from it, because the licence forbids derivative works and says software that
 * "merely communicates with and/or interoperates with an unmodified instance of the Work" is not one. On a server the shipped file is
 * read by `defaultUcumTable` (`ucum-default.ts`); a browser passes a table it read itself.
 *
 * ## What it prevents, each inside, so no caller can drop it
 *
 * - **A partial table loading as a smaller one**: a table with fewer than 24 prefixes, 7 base units or 300 units, or of another
 *   version, refuses to load (`UcumTableRefused`) instead of answering "not a UCUM unit" for everything past a cut.
 * - **Two answers for one value**: magnitudes are exact rationals over BigInt, built from the table's decimal text and from the
 *   decimal text JavaScript prints for the value (`0.1` is one tenth); the answer is rounded once, correctly (`toDouble`), so a
 *   server and a browser give the same double.
 * - **A conversion Ythril never makes**: a unit with an annotation (`{EUR}`, `kg{total}`), an arbitrary unit (`[IU]`) and a
 *   logarithmic unit (`[pH]`, `B[SPL]`) compare only with the identical code, in `ucumConvert` and `ucumComparable` both. That is
 *   Ythril's comparison rule, not UCUM's meaning (UCUM reads an annotation as unity), and every sentence says so.
 * - **A code that stalls a write**: at most `UCUM_CODE_MAX` characters, an exponent of at most 24 (308 on `10*` and `10^`),
 *   parentheses at most 8 deep, at most 16 units in one code, and a magnitude of at most `MAGNITUDE_BITS_MAX` bits in numerator and in
 *   denominator, each sized before the arithmetic it bounds (`[pi]24` nine times is 62 characters and seconds of BigInt work otherwise).
 *   A parse is memoised per table.
 *
 * Every refusal's sentence comes from `ucumRefusalSentence`, the one renderer.
 */
import { LruMap } from './lru-map.js';
import { peerText } from './text.js';

/** The official table this package ships and reads: its version, revision date and the sha256 of its bytes. */
export const UCUM_TABLE_SOURCE = Object.freeze({
  version: '2.2',
  revisionDate: '2024-06-17',
  sha256: 'dfccea1b5dc284245ebae97edd1dc03c45864da4e87df55bc9851797b4fd0b61',
});
/** `version/revisionDate`: what a loaded table's root must say, or it refuses to load. */
export const UCUM_TABLE_VERSION = `${UCUM_TABLE_SOURCE.version}/${UCUM_TABLE_SOURCE.revisionDate}`;
/** The longest unit code read. */
export const UCUM_CODE_MAX = 64;

const EXPONENT_MAX = 24;
const POWER_OF_TEN_MAX = 308;
const DEPTH_MAX = 8;
const COMPONENTS_MAX = 16;
/** The most bits the numerator or the denominator of a code's magnitude may hold (`10*308` is 1 024; a real unit is far below). */
export const MAGNITUDE_BITS_MAX = 4096;
const EXPONENT_DIGITS_MAX = 3;
const MEMO_MAX = 1024;
const SUGGESTIONS_MAX = 3;
const EXAMPLES_MAX = 3;
const FLOOR = { prefixes: 24, baseUnits: 7, units: 300 } as const;

/** An exact rational, `n / d`, `d > 0`, in lowest terms. */
export interface UcumRational { readonly n: bigint; readonly d: bigint }
/** How a unit compares: `ordinary` and `affine` (`Cel`, `[degF]`, `[degRe]`) convert; the other three only to the identical code. */
export type UcumKind = 'ordinary' | 'affine' | 'logarithmic' | 'arbitrary' | 'annotated';
/** A unit code read: its magnitude in base units, its dimension over the table's base units, its kind and UCUM's own property. */
export interface UcumUnit {
  readonly code: string;
  readonly magnitude: UcumRational;
  readonly dimension: readonly number[];
  readonly kind: UcumKind;
  readonly property?: string;
}
/** A loaded table. Its contents are read through the functions of this module. */
export interface UcumTable {
  readonly version: string;
  /** The sha256 of the bytes the table was read from, when its loader checked them (the shipped table always does): what a stored value names the table by. */
  readonly sha256?: string;
  readonly prefixCount: number;
  readonly baseUnits: readonly string[];
  readonly unitCount: number;
}
export type UcumRefusalReason =
  | 'unknown' | 'too_long' | 'exponent' | 'magnitude' | 'depth' | 'components' | 'special_alone'
  | 'annotated' | 'arbitrary' | 'logarithmic' | 'dimension';
/** Why a code is not read, or two codes do not compare, with the facts its sentence is rendered from. */
export interface UcumRefusal {
  readonly refused: true;
  readonly code: 'unit_unknown' | 'unit_not_convertible';
  readonly reason: UcumRefusalReason;
  /** The code refused, or the first of the two that do not compare. */
  readonly from: string;
  readonly to?: string;
  readonly suggestions?: readonly string[];
  /** For `logarithmic`: the logarithmic code of the two. For `dimension`: UCUM's property of each, and units of `to`'s kind. */
  readonly special?: string;
  readonly fromProperty?: string;
  readonly toProperty?: string;
  readonly examples?: readonly string[];
  readonly sentence: string;
}

/** Thrown by `ucumConvert` when two codes do not compare; carries the refusal. */
export class UcumRefused extends Error {
  readonly code: UcumRefusal['code'];
  readonly sentence: string;
  constructor(readonly refusal: UcumRefusal) {
    super(refusal.sentence);
    this.name = 'UcumRefused';
    this.code = refusal.code;
    this.sentence = refusal.sentence;
  }
}

/** Thrown by `readUcumTable` for a table that is cut short, empty or of another version. */
export class UcumTableRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UcumTableRefused';
  }
}

// ── The one renderer ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

const quoted = (code: string): string => peerText(code, { max: UCUM_CODE_MAX });
const article = (word: string): string => (/^[aeiou]/i.test(word) ? 'an' : 'a');
function orList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} or ${items[items.length - 1]}`;
}

/**
 * UCUM's own property names that have a plainer word in a sentence a person reads: UCUM calls what a scale shows `mass`, a person says weight.
 * The refusal keeps UCUM's name in `fromProperty` and `toProperty` (a client words them itself); only the sentence says the plain one.
 */
const PLAIN_PROPERTY: ReadonlyMap<string, string> = new Map([['mass', 'weight']]);
const plainProperty = (property: string): string => PLAIN_PROPERTY.get(property) ?? property;

/** The sentence for a refusal: the one wording of every UCUM refusal Ythril gives. */
export function ucumRefusalSentence(r: Omit<UcumRefusal, 'sentence' | 'refused'>): string {
  const from = quoted(r.from);
  const to = r.to === undefined ? '' : quoted(r.to);
  switch (r.reason) {
    case 'unknown':
      return r.suggestions && r.suggestions.length > 0
        ? `"${from}" is not a UCUM unit. Did you mean ${orList(r.suggestions)}?`
        : `"${from}" is not a UCUM unit. Use a code such as g, kg or m.`;
    case 'too_long':
      return `"${from}" is not read: a UCUM code is at most ${UCUM_CODE_MAX} characters, and this one has ${r.from.length}.`;
    case 'exponent':
      return `"${from}" is not read: Ythril reads an exponent of at most ${EXPONENT_MAX}, and a power of ten (10* or 10^) of at most ${POWER_OF_TEN_MAX}.`;
    case 'magnitude':
      return `"${from}" is not read: its value is too large or too fine for Ythril to compare (more than ${MAGNITUDE_BITS_MAX} bits).`;
    case 'depth':
      return `"${from}" is not read: Ythril reads parentheses nested at most ${DEPTH_MAX} deep.`;
    case 'components':
      return `"${from}" is not read: Ythril reads at most ${COMPONENTS_MAX} units multiplied or divided in one code.`;
    case 'special_alone':
      return `"${from}" is not read: a special unit such as Cel or [pH] stands alone, with no exponent and in no product.`;
    case 'annotated':
      return `${from} and ${to} are not converted: Ythril compares a unit with an annotation only with the same unit.`;
    case 'arbitrary':
      return `${from} and ${to} are not converted: Ythril compares an arbitrary unit only with itself.`;
    case 'logarithmic': {
      const special = quoted(r.special ?? r.from);
      return `${from} and ${to} are not converted: Ythril compares ${special} only with ${special}.`;
    }
    case 'dimension': {
      if (!r.fromProperty) return `${from} and ${to} measure different quantities and are not converted.`;
      const fromWord = plainProperty(r.fromProperty);
      const head = `${from} is ${article(fromWord)} ${fromWord} and cannot be compared with ${to}.`;
      if (!r.toProperty || !r.examples || r.examples.length === 0) return head;
      const toWord = plainProperty(r.toProperty);
      return `${head} Use ${article(toWord)} ${toWord} unit such as ${orList(r.examples)}.`;
    }
  }
}

function refuse(facts: Omit<UcumRefusal, 'sentence' | 'refused' | 'code'>): UcumRefusal {
  const code = facts.reason === 'annotated' || facts.reason === 'arbitrary' || facts.reason === 'logarithmic' || facts.reason === 'dimension'
    ? 'unit_not_convertible' : 'unit_unknown';
  const out: UcumRefusal = { refused: true, code, ...facts, sentence: '' };
  return { ...out, sentence: ucumRefusalSentence(out) };
}

// ── Rationals over BigInt ─────────────────────────────────────────────────────────────────────────────────────────────────────────

type R = UcumRational;
function gcd(a: bigint, b: bigint): bigint {
  if (a < 0n) a = -a;
  if (b < 0n) b = -b;
  while (b) [a, b] = [b, a % b];
  return a;
}
function rat(n: bigint, d: bigint = 1n): R {
  if (d === 0n) throw new RangeError('a UCUM magnitude divided by zero');
  if (d < 0n) { n = -n; d = -d; }
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}
const ONE = rat(1n);
const mul = (a: R, b: R): R => rat(a.n * b.n, a.d * b.d);
const div = (a: R, b: R): R => rat(a.n * b.d, a.d * b.n);
const add = (a: R, b: R): R => rat(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: R, b: R): R => add(a, rat(-b.n, b.d));
function pow(a: R, e: number): R {
  const base = e < 0 ? rat(a.d, a.n) : a;
  let n = 1n, d = 1n;
  for (let i = 0; i < Math.abs(e); i++) { n *= base.n; d *= base.d; }
  return rat(n, d);
}
/** A product is sized before it is computed against this many times the bound (the reduced result is checked against the bound itself). */
const WORK_FACTOR = 2;
/** {@link pow} of a magnitude, sized before it is computed: the result is `base^|e|`, so its bits are known from the base's. @throws ParseFail `magnitude` */
function powBounded(a: R, e: number): R {
  if (Math.max(bitLength(a.n), bitLength(a.d)) * Math.abs(e) > MAGNITUDE_BITS_MAX) throw new ParseFail('magnitude');
  return pow(a, e);
}
/**
 * A product or quotient of two magnitudes inside the bound: the work is sized first and the reduced result checked after, so no code makes
 * the arithmetic run on numbers past it. A quotient by a magnitude of zero (`g/0.g`) is no unit. @throws ParseFail `magnitude`, `unknown`
 */
function bounded(op: 'mul' | 'div', a: R, b: R): R {
  if (op === 'div' && b.n === 0n) throw new ParseFail('unknown');
  const [bn, bd] = op === 'mul' ? [b.n, b.d] : [b.d, b.n];
  const workMax = WORK_FACTOR * MAGNITUDE_BITS_MAX;
  if (bitLength(a.n) + bitLength(bn) > workMax || bitLength(a.d) + bitLength(bd) > workMax) throw new ParseFail('magnitude');
  const out = op === 'mul' ? mul(a, b) : div(a, b);
  if (bitLength(out.n) > MAGNITUDE_BITS_MAX || bitLength(out.d) > MAGNITUDE_BITS_MAX) throw new ParseFail('magnitude');
  return out;
}
/** A decimal or e-notation string (`'0.1'`, `'1e24'`, `'-1e-7'`) as the exact rational it writes. */
function decimal(text: string): R {
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(text.trim());
  const [, sign, whole = '', frac = '', power] = m ?? [];
  if (!m || (whole === '' && frac === '')) throw new RangeError(`not a decimal: ${quoted(text)}`);
  let n = BigInt((whole || '0') + frac);
  let d = 10n ** BigInt(frac.length);
  const e = Number(power ?? 0);
  if (e > 0) n *= 10n ** BigInt(e); else if (e < 0) d *= 10n ** BigInt(-e);
  return rat(sign === '-' ? -n : n, d);
}
const BINARY = 2;
/** The largest binary exponent of a finite double, and the step a power of two is applied in so no factor overflows on its own. */
const DOUBLE_EXPONENT_MAX = 1023;
const POWER_OF_TWO_STEP = 1000;
const bitLength = (x: bigint): number => x.toString(BINARY).length;

/**
 * The double nearest `r`, ties to even: the quotient is scaled to 65 or 66 significant bits with a sticky remainder, cut to the 53
 * bits a double holds (fewer for a subnormal), rounded once, then scaled back by exact powers of two. `Number(n) / Number(d)` is
 * correctly rounded only while both are below 2^53; this is on every value and every engine.
 */
function toDouble(r: R): number {
  if (r.n === 0n) return 0;
  const negative = r.n < 0n;
  const n = negative ? -r.n : r.n;
  const shift = 65 - (bitLength(n) - bitLength(r.d));
  const num = shift >= 0 ? n << BigInt(shift) : n;
  const den = shift >= 0 ? r.d : r.d << BigInt(-shift);
  const q = num / den;
  const sticky = num % den !== 0n;
  const bits = bitLength(q);
  const e = bits - 1 - shift;
  if (e > DOUBLE_EXPONENT_MAX) return negative ? -Infinity : Infinity;
  const precision = e >= -1022 ? 53 : 53 - (-1022 - e);
  if (precision <= 0) return negative ? -0 : 0;
  const drop = bits - precision;
  let m = q >> BigInt(drop);
  const rest = q & ((1n << BigInt(drop)) - 1n);
  const half = 1n << BigInt(drop - 1);
  if (rest > half || (rest === half && (sticky || (m & 1n) === 1n))) m += 1n;
  let result = Number(m);
  let exp = drop - shift;
  while (exp > 0) { const s = Math.min(exp, POWER_OF_TWO_STEP); result *= BINARY ** s; exp -= s; }
  while (exp < 0) { const s = Math.min(-exp, POWER_OF_TWO_STEP); result /= BINARY ** s; exp += s; }
  return negative ? -result : result;
}

// ── The table ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Atom {
  readonly code: string;
  readonly CODE: string;
  readonly names: readonly string[];
  readonly property?: string;
  readonly cls?: string;
  readonly metric: boolean;
  readonly baseIndex?: number;
  readonly arbitrary: boolean;
  readonly special?: { readonly fn: string; readonly value: string; readonly unit: string };
  readonly unit?: string;
  readonly value?: string;
}
interface Prefix { readonly code: string; readonly CODE: string; readonly name: string; readonly factor: R }
/** A parsed value: magnitude, dimension, and what makes it compare only with itself. */
interface Value {
  readonly mag: R;
  readonly dim: readonly number[];
  readonly annotated: boolean;
  readonly arbitrary: boolean;
  /** A special unit's function, with the prefix factor written before it (`mCel`). */
  readonly special?: { readonly fn: string; readonly prefix: R };
}
interface Parsed { readonly unit: UcumUnit; readonly value: Value }
interface State {
  readonly prefixes: readonly Prefix[];
  readonly atoms: ReadonlyMap<string, Atom>;
  readonly atomByCODE: ReadonlyMap<string, string>;
  readonly bases: readonly string[];
  readonly resolved: Map<string, Value>;
  readonly memo: LruMap<string, Parsed | UcumRefusal>;
  byDimension?: Map<string, { property?: string; examples: string[] }>;
}
const STATE = new WeakMap<UcumTable, State>();
let defaultLoader: (() => UcumTable) | undefined;

/** Set by `ucum-default.ts`: where a call with no table gets one. Not exported from an entry. */
export function setDefaultUcumTableLoader(load: () => UcumTable): void {
  defaultLoader = load;
}

function attributes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, name, value] of text.matchAll(/([\w-]+)="([^"]*)"/g)) out[name!] = value!;
  return out;
}
const textOf = (body: string, tag: string): string | undefined => new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(body)?.[1]?.trim();
const namesOf = (body: string): string[] => [...body.matchAll(/<name>([^<]*)<\/name>/g)].map(m => m[1]!.trim().toLowerCase());

/**
 * Read the text of `ucum-essence.xml` as a table. Throws `UcumTableRefused` for a table below the floors (24 prefixes, 7 base units,
 * 300 units: a file cut short, or not the table at all) or of another version than `UCUM_TABLE_VERSION`; never answers an empty or
 * partial table.
 */
export function readUcumTable(xml: string, sha256?: string): UcumTable {
  const text = typeof xml === 'string' ? xml : '';
  const prefixes: Prefix[] = [];
  for (const [, head = '', body = ''] of text.matchAll(/<prefix\s([^>]*)>([\s\S]*?)<\/prefix>/g)) {
    const a = attributes(head);
    const v = /<value\s([^>]*)>/.exec(body);
    if (!a.Code || !v) continue;
    prefixes.push({ code: a.Code, CODE: a.CODE ?? a.Code, name: (textOf(body, 'name') ?? '').toLowerCase(), factor: decimal(attributes(v[1]!).value ?? '') });
  }
  const atoms = new Map<string, Atom>();
  const bases: string[] = [];
  for (const [, head = '', body = ''] of text.matchAll(/<base-unit\s([^>]*)>([\s\S]*?)<\/base-unit>/g)) {
    const a = attributes(head);
    if (!a.Code) continue;
    atoms.set(a.Code, { code: a.Code, CODE: a.CODE ?? a.Code, names: namesOf(body), property: textOf(body, 'property'), metric: true, baseIndex: bases.length, arbitrary: false });
    bases.push(a.Code);
  }
  let units = 0;
  for (const [, head = '', body = ''] of text.matchAll(/<unit\s([^>]*)>([\s\S]*?)<\/unit>/g)) {
    const a = attributes(head);
    const v = /<value\s([^>]*)>/.exec(body);
    if (!a.Code || !v) continue;
    const value = attributes(v[1]!);
    const fn = /<function\s([^>]*)\/>/.exec(body);
    const f = fn ? attributes(fn[1]!) : undefined;
    atoms.set(a.Code, {
      code: a.Code, CODE: a.CODE ?? a.Code, names: namesOf(body), property: textOf(body, 'property'), cls: a.class,
      metric: a.isMetric === 'yes', arbitrary: a.isArbitrary === 'yes',
      special: a.isSpecial === 'yes' && f?.name && f.value && f.Unit ? { fn: f.name, value: f.value, unit: f.Unit } : undefined,
      unit: value.Unit, value: value.value,
    });
    units++;
  }
  if (prefixes.length < FLOOR.prefixes || bases.length < FLOOR.baseUnits || units < FLOOR.units) {
    throw new UcumTableRefused(`The UCUM table holds ${prefixes.length} prefixes, ${bases.length} base units and ${units} units; a whole table holds at least ${FLOOR.prefixes}, ${FLOOR.baseUnits} and ${FLOOR.units}, so it is not loaded.`);
  }
  const root = attributes(/<root\s([^>]*)>/.exec(text)?.[1] ?? '');
  const version = `${root.version ?? ''}/${root['revision-date'] ?? ''}`;
  if (version !== UCUM_TABLE_VERSION) {
    throw new UcumTableRefused(`The UCUM table is version ${peerText(version, { max: 40 })}; this package reads only version ${UCUM_TABLE_VERSION}, so it is not loaded.`);
  }
  const atomByCODE = new Map<string, string>();
  for (const atom of atoms.values()) if (!atomByCODE.has(atom.CODE)) atomByCODE.set(atom.CODE, atom.code);
  const table: UcumTable = Object.freeze({
    version, ...(sha256 !== undefined ? { sha256 } : {}), prefixCount: prefixes.length, baseUnits: Object.freeze([...bases]), unitCount: units,
  });
  STATE.set(table, {
    // Longest prefix first, so `da` is tried before `d`.
    prefixes: [...prefixes].sort((x, y) => y.code.length - x.code.length),
    atoms, atomByCODE, bases, resolved: new Map(), memo: new LruMap(MEMO_MAX),
  });
  return table;
}

/**
 * The table a call with none gets: what the loader answers, or what it throws (a refusal of the table stays the table's). Asked by a caller
 * that stores a value computed by it and must name the table (the converted-value key), so a table that cannot load is its failure and
 * never an answer of "no value".
 */
export function loadedUcumTable(): UcumTable {
  const t = defaultLoader?.();
  if (!t) throw new Error('No UCUM table is loaded: pass one read by readUcumTable, or import @ythril-network/schema, which reads the shipped one.');
  return t;
}

function stateOf(table: UcumTable | undefined): State {
  const t = table ?? loadedUcumTable();
  const state = STATE.get(t);
  if (!state) throw new Error('This UCUM table was not read by readUcumTable.');
  return state;
}

// ── The parser ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

class ParseFail extends Error {
  constructor(readonly reason: 'unknown' | 'exponent' | 'magnitude' | 'special_alone') { super(reason); }
}
const AFFINE: Readonly<Record<string, { toK: (x: R) => R; fromK: (k: R) => R }>> = {
  Cel: { toK: x => add(x, decimal('273.15')), fromK: k => sub(k, decimal('273.15')) },
  degF: { toK: x => mul(add(x, decimal('459.67')), rat(5n, 9n)), fromK: k => sub(mul(k, rat(9n, 5n)), decimal('459.67')) },
  degRe: { toK: x => add(mul(x, rat(5n, 4n)), decimal('273.15')), fromK: k => mul(sub(k, decimal('273.15')), rat(4n, 5n)) },
};
const ANNOTATION = /\{([^{}]*)\}$/;
const ANNOTATION_TEXT = /^[\x21-\x7a\x7c\x7e]*$/;

function zero(state: State): number[] { return state.bases.map(() => 0); }
function unity(state: State, annotated = false): Value { return { mag: ONE, dim: zero(state), annotated, arbitrary: false }; }

/** Split at the top-level `.` and `/`, each part with the operator before it. */
function splitTop(code: string): Array<[string, string]> {
  const parts: Array<[string, string]> = [];
  let depth = 0, cur = '', op = '.';
  for (const c of code) {
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    if (depth === 0 && (c === '.' || c === '/')) { parts.push([op, cur]); op = c; cur = ''; } else cur += c;
  }
  parts.push([op, cur]);
  return parts;
}

function atomValue(state: State, code: string, seen: ReadonlySet<string>): Value {
  const done = state.resolved.get(code);
  if (done) return done;
  const atom = state.atoms.get(code)!;
  if (seen.has(code)) throw new ParseFail('unknown');
  const inner = new Set([...seen, code]);
  let v: Value;
  if (atom.baseIndex !== undefined) {
    const dim = zero(state);
    dim[atom.baseIndex] = 1;
    v = { mag: ONE, dim, annotated: false, arbitrary: false };
  } else if (atom.special) {
    const of = parseExpression(state, atom.special.unit, inner);
    v = { mag: mul(of.mag, decimal(atom.special.value)), dim: of.dim, annotated: false, arbitrary: false, special: { fn: atom.special.fn, prefix: ONE } };
  } else if (atom.arbitrary) {
    v = { mag: ONE, dim: zero(state), annotated: false, arbitrary: true };
  } else {
    const of = atom.unit === undefined || atom.unit === '1' ? unity(state) : parseExpression(state, atom.unit, inner);
    v = { ...of, mag: mul(of.mag, decimal(atom.value ?? '1')) };
  }
  state.resolved.set(code, v);
  return v;
}

/** An atom, or a prefix on a metric atom; `undefined` when `symbol` is neither. */
function simple(state: State, symbol: string, seen: ReadonlySet<string>): { value: Value; atom: Atom } | undefined {
  const atom = state.atoms.get(symbol);
  if (atom) return { value: atomValue(state, symbol, seen), atom };
  for (const p of state.prefixes) {
    if (!symbol.startsWith(p.code)) continue;
    const rest = state.atoms.get(symbol.slice(p.code.length));
    if (!rest?.metric) continue;
    const v = atomValue(state, rest.code, seen);
    return { atom: rest, value: { ...v, mag: mul(v.mag, p.factor), special: v.special ? { fn: v.special.fn, prefix: p.factor } : undefined } };
  }
  return undefined;
}

function component(state: State, text: string, seen: ReadonlySet<string>): Value {
  let c = text;
  if (c.startsWith('(')) {
    if (!c.endsWith(')')) throw new ParseFail('unknown');
    return parseExpression(state, c.slice(1, -1), seen);
  }
  let annotated = false;
  const ann = ANNOTATION.exec(c);
  if (ann) {
    if (!ANNOTATION_TEXT.test(ann[1]!)) throw new ParseFail('unknown');
    annotated = true;
    c = c.slice(0, ann.index);
    if (c === '') return unity(state, true);
  }
  if (/^\d+$/.test(c)) return { ...unity(state, annotated), mag: rat(BigInt(c)) };
  let found = simple(state, c, seen);
  let e = 1;
  if (!found) {
    const m = /^(.*?)([+-]?\d+)$/.exec(c);
    const [, symbol = '', exponent = ''] = m ?? [];
    if (symbol !== '') {
      found = simple(state, symbol, seen);
      const tenPower = symbol === '10*' || symbol === '10^';
      const digits = exponent.replace(/^[+-]/, '');
      // Bounded before `pow` runs: one `10*99999` sent to a door must not stall it.
      if (found && (digits.length > EXPONENT_DIGITS_MAX || Number(digits) > (tenPower ? POWER_OF_TEN_MAX : EXPONENT_MAX))) throw new ParseFail('exponent');
      e = Number(exponent);
    }
  }
  if (!found) throw new ParseFail('unknown');
  const v = found.value;
  if (v.special && e !== 1) throw new ParseFail('special_alone');
  return { ...v, mag: powBounded(v.mag, e), dim: v.dim.map(x => x * e), annotated: annotated || v.annotated };
}

function parseExpression(state: State, code: string, seen: ReadonlySet<string>): Value {
  if (code === '') throw new ParseFail('unknown');
  const leading = code.startsWith('/');
  const parts = splitTop(leading ? code.slice(1) : code);
  if (leading) parts[0]![0] = '/';
  let acc = unity(state);
  let special: Value['special'];
  for (const [op, c] of parts) {
    if (c === '') throw new ParseFail('unknown');
    const v = component(state, c, seen);
    if (v.special && parts.length > 1) throw new ParseFail('special_alone');
    if (v.special) special = v.special;
    const sign = op === '/' ? -1 : 1;
    acc = {
      mag: bounded(op === '/' ? 'div' : 'mul', acc.mag, v.mag),
      dim: acc.dim.map((x, i) => x + sign * v.dim[i]!),
      annotated: acc.annotated || v.annotated,
      arbitrary: acc.arbitrary || v.arbitrary,
    };
  }
  if (special && parts[0]![0] === '/') throw new ParseFail('special_alone');
  return special ? { ...acc, special } : acc;
}

/** The deepest parenthesis and the number of units in `code`, counted before any parse. */
function shape(code: string): { depth: number; components: number } {
  let depth = 0, deepest = 0, components = 1, bracket = 0;
  for (const c of code) {
    if (c === '[' || c === '{') bracket++;
    else if (c === ']' || c === '}') bracket--;
    else if (bracket === 0 && c === '(') deepest = Math.max(deepest, ++depth);
    else if (bracket === 0 && c === ')') depth--;
    else if (bracket === 0 && (c === '.' || c === '/')) components++;
  }
  return { depth: deepest, components };
}

const dimensionKey = (dim: readonly number[]): string => dim.join(',');

/** UCUM's property for each dimension, and units to name for it: a short list of our own, else the table's own SI units. */
const EXAMPLES: Readonly<Record<string, readonly string[]>> = {
  mass: ['g', 'kg', '[lb_av]'],
  length: ['m', 'km', '[ft_i]'],
  time: ['s', 'min', 'h'],
  temperature: ['K', 'Cel', '[degF]'],
  volume: ['L', 'mL', '[gal_us]'],
};
function dimensionFacts(state: State, dim: readonly number[]): { property?: string; examples: string[] } {
  if (!state.byDimension) {
    const map = new Map<string, { property?: string; examples: string[] }>();
    for (const atom of state.atoms.values()) {
      if (atom.arbitrary || atom.special) continue;
      let v: Value;
      try { v = atomValue(state, atom.code, new Set()); } catch { continue; }
      if (v.annotated) continue;
      const key = dimensionKey(v.dim);
      const entry = map.get(key) ?? { examples: [] };
      // Base units come first in the table, so a dimension a base unit has takes its property; another takes the first unit's.
      if (!entry.property && atom.property) entry.property = atom.property;
      if ((atom.baseIndex !== undefined || atom.cls === 'si') && entry.examples.length < EXAMPLES_MAX) entry.examples.push(atom.code);
      map.set(key, entry);
    }
    for (const entry of map.values()) {
      const ours = entry.property ? EXAMPLES[entry.property] : undefined;
      if (ours) entry.examples = [...ours];
    }
    state.byDimension = map;
  }
  return state.byDimension.get(dimensionKey(dim)) ?? { examples: [] };
}

function kindOf(v: Value): UcumKind {
  if (v.annotated) return 'annotated';
  if (v.arbitrary) return 'arbitrary';
  if (v.special) return AFFINE[v.special.fn] ? 'affine' : 'logarithmic';
  return 'ordinary';
}

function parseCode(state: State, code: string): Parsed | UcumRefusal {
  if (typeof code !== 'string' || code.length === 0) return refuse({ reason: 'unknown', from: String(code ?? ''), suggestions: [] });
  if (code.length > UCUM_CODE_MAX) return refuse({ reason: 'too_long', from: code });
  const memo = state.memo.get(code);
  if (memo) return memo;
  let out: Parsed | UcumRefusal;
  const { depth, components } = shape(code);
  if (depth > DEPTH_MAX) out = refuse({ reason: 'depth', from: code });
  else if (components > COMPONENTS_MAX) out = refuse({ reason: 'components', from: code });
  else {
    try {
      const value = parseExpression(state, code, new Set());
      // A unit worth nothing (`0.g`) is no unit to convert to: a conversion into it would divide by zero.
      if (value.mag.n === 0n) throw new ParseFail('unknown');
      const single = splitTop(code).length === 1 ? state.atoms.get(code) ?? simple(state, code, new Set())?.atom : undefined;
      const property = single?.property ?? dimensionFacts(state, value.dim).property;
      const unit: UcumUnit = Object.freeze({
        code, magnitude: value.mag, dimension: Object.freeze([...value.dim]), kind: kindOf(value), ...(property ? { property } : {}),
      });
      out = { unit, value };
    } catch (e) {
      if (!(e instanceof ParseFail)) throw e;
      out = e.reason === 'unknown'
        ? refuse({ reason: 'unknown', from: code, suggestions: suggestIn(state, code) })
        : refuse({ reason: e.reason, from: code });
    }
  }
  state.memo.set(code, out);
  return out;
}

const isRefusal = (x: Parsed | UcumRefusal): x is UcumRefusal => 'refused' in x;

/** Read a UCUM code (case-sensitive, the `Code` column): the unit, or a refusal with its sentence. Never throws for a bad code. */
export function readUcum(code: string, table?: UcumTable): UcumUnit | UcumRefusal {
  const parsed = parseCode(stateOf(table), code);
  return isRefusal(parsed) ? parsed : parsed.unit;
}

/** What a unit code is, for a person choosing a usual unit: the table's name, UCUM's property, how it compares, units of its kind. */
export interface UcumDescription {
  readonly code: string;
  /** The table's own name (English data), for a code that is one atom, with or without a prefix (`kilo` + `gram`); absent for a compound. */
  readonly name?: string;
  readonly property?: string;
  readonly kind: UcumKind;
  /** Units of the same kind a value in this one is converted from, without the code itself; none for a unit compared only with itself. */
  readonly examples: readonly string[];
}

/** The table's name of a code that is one atom, or a prefix on a metric atom; undefined for anything else. */
function nameOf(state: State, code: string): string | undefined {
  if (splitTop(code).length !== 1 || ANNOTATION.test(code)) return undefined;
  const atom = state.atoms.get(code);
  if (atom) return atom.names[0];
  for (const p of state.prefixes) {
    if (!code.startsWith(p.code)) continue;
    const rest = state.atoms.get(code.slice(p.code.length));
    if (!rest?.metric) continue;
    return p.name && rest.names[0] ? `${p.name}${rest.names[0]}` : undefined;
  }
  return undefined;
}

/**
 * Describe a UCUM code (Q-1005): its name, UCUM's property and units of its kind, or the refusal `readUcum` gives. What the schema editor
 * says while a usual unit is typed ("kilogram. Values in g or [lb_av] are converted for comparing."), read from the one table, so no client
 * reads the XML itself.
 */
export function describeUcum(code: string, table?: UcumTable): UcumDescription | UcumRefusal {
  const state = stateOf(table);
  const parsed = parseCode(state, code);
  if (isRefusal(parsed)) return parsed;
  const { unit, value } = parsed;
  const name = nameOf(state, code);
  const converts = unit.kind === 'ordinary' || unit.kind === 'affine';
  const examples = converts ? dimensionFacts(state, value.dim).examples.filter(e => e !== code) : [];
  return Object.freeze({
    code, ...(name ? { name } : {}), ...(unit.property ? { property: unit.property } : {}), kind: unit.kind, examples: Object.freeze(examples),
  });
}

// ── Suggestions ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────

function suggestIn(state: State, input: string): string[] {
  const text = typeof input === 'string' ? input.trim() : '';
  if (text === '' || text.length > UCUM_CODE_MAX) return [];
  const out: string[] = [];
  const offer = (code: string): void => {
    if (out.length >= SUGGESTIONS_MAX || out.includes(code) || code === text) return;
    try { parseExpression(state, code, new Set()); out.push(code); } catch { /* not a code: not offered */ }
  };
  const upper = text.toUpperCase();
  const lower = text.toLowerCase();
  // The case-insensitive CODE column, bare or with a prefix.
  const exact = state.atomByCODE.get(upper);
  if (exact) offer(exact);
  for (const p of state.prefixes) {
    if (!upper.startsWith(p.CODE)) continue;
    const rest = state.atomByCODE.get(upper.slice(p.CODE.length));
    if (rest && state.atoms.get(rest)?.metric) offer(p.code + rest);
  }
  // A unit's name, then a prefix's name and a unit's name.
  for (const atom of state.atoms.values()) if (atom.names.includes(lower)) offer(atom.code);
  for (const p of state.prefixes) {
    if (!p.name || !lower.startsWith(p.name) || lower === p.name) continue;
    const rest = lower.slice(p.name.length);
    for (const atom of state.atoms.values()) if (atom.metric && atom.names.includes(rest)) offer(p.code + atom.code);
  }
  // A bare prefix name: the gram, first and alone (a person who types `kilo` means kilograms; the metre and the litre are a guess at a guess).
  for (const p of state.prefixes) if (p.name && lower === p.name) offer(`${p.code}g`);
  return out;
}

/** At most three UCUM codes a mistyped unit may have meant (`kilo` gives kg alone); none when nothing fits. */
export function suggestUcum(input: string, table?: UcumTable): string[] {
  return suggestIn(stateOf(table), input);
}

// ── Comparing and converting ──────────────────────────────────────────────────────────────────────────────────────────────────────

function compare(state: State, from: string, to: string): { a: Parsed; b: Parsed } | UcumRefusal {
  const a = parseCode(state, from);
  if (isRefusal(a)) return a;
  const b = parseCode(state, to);
  if (isRefusal(b)) return b;
  if (from === to) return { a, b };
  const ka = a.unit.kind, kb = b.unit.kind;
  if (ka === 'annotated' || kb === 'annotated') return refuse({ reason: 'annotated', from, to });
  if (ka === 'arbitrary' || kb === 'arbitrary') return refuse({ reason: 'arbitrary', from, to });
  if (ka === 'logarithmic' || kb === 'logarithmic') return refuse({ reason: 'logarithmic', from, to, special: ka === 'logarithmic' ? from : to });
  if (dimensionKey(a.value.dim) !== dimensionKey(b.value.dim)) {
    const fa = dimensionFacts(state, a.value.dim), fb = dimensionFacts(state, b.value.dim);
    return refuse({
      reason: 'dimension', from, to,
      ...(fa.property ? { fromProperty: fa.property } : {}), ...(fb.property ? { toProperty: fb.property } : {}), examples: fb.examples,
    });
  }
  return { a, b };
}

/** Whether a value in `from` can be compared with one in `to`: `true`, or the refusal with its sentence. */
export function ucumComparable(from: string, to: string, table?: UcumTable): true | UcumRefusal {
  const c = compare(stateOf(table), from, to);
  return 'refused' in c ? c : true;
}

/**
 * `value` in `from`, expressed in `to`: exact, then rounded once to the nearest double. The identical code returns `value` itself.
 * Throws `UcumRefused` when the codes do not compare (see `ucumComparable`), and a `TypeError` for a value that is not a finite number.
 */
export function ucumConvert(value: number, from: string, to: string, table?: UcumTable): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError('A UCUM conversion takes a finite number.');
  const c = compare(stateOf(table), from, to);
  if ('refused' in c) throw new UcumRefused(c);
  if (from === to) return value;
  const x = decimal(String(value));
  const a = c.a.value, b = c.b.value;
  const fa = a.special ? AFFINE[a.special.fn] : undefined;
  const fb = b.special ? AFFINE[b.special.fn] : undefined;
  const base = fa ? fa.toK(mul(x, a.special!.prefix)) : mul(x, a.mag);
  return toDouble(fb ? div(fb.fromK(base), b.special!.prefix) : div(base, b.mag));
}
