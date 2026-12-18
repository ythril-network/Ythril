/**
 * The term dictionary of one space held in memory with its star snapshot (Q-961, slice S4b, contract rows 2 and 3): keys to ids for a
 * query's constants, ids to RDF/JS terms for the rows it returns, and each literal's language and datatype without decoding it.
 *
 * ## The question it answers
 *
 * "Which id has this key, which term does this id stand for, and what are its kind, language and datatype?" answered from flat arrays,
 * never from the database: a warm star query makes no round trip.
 *
 * ## The shape
 *
 * - **Keys** (as `termKey` writes them; a key stored by its hash is held whole, from its `v`) as UTF-8 in one byte array, each id's key at
 *   `[offsets[id], offsets[id + 1])`; an id the dictionary does not hold has an empty key.
 * - **Key to id**: an open-addressing hash table (`Int32Array`, linear probing, at most half full) of ids, each slot checked against the
 *   key's bytes; each id's FNV-1a hash is kept beside it so a probe compares bytes only on an equal hash.
 * - **Kind, language and datatype** per id: one byte for the kind, and a code into the table of distinct language tags and of distinct
 *   datatypes (code 0: none). A space with more distinct tags than a code holds reads the key for the rest.
 * - **Two stored forms of one term**: a plain string and the same string typed `xsd:string` (and a tagged string with and without
 *   `rdf:langString`) are two keys of one RDF term (`keysOfTerm` looks a constant up by both). {@link TermDictionary.canonicalOf} names
 *   the lower id of the two, so DISTINCT counts them once, and {@link TermDictionary.twinOf} the other id, so a join meets both, as Comunica
 *   does.
 *
 * ## What it prevents
 *
 * - **A round trip per query**: constants, filter terms and names are read here.
 * - **An object per term**: the dictionary is typed arrays and one string table, counted in the snapshot's bytes (`memoryBytes`).
 * - **A decode for a language or a datatype**: they are read from their codes.
 */
import type * as RDF from '@rdfjs/types';
import { inspect } from 'node:util';
import { termOfKey } from '../triple-index/read.js';
import { toRdfJsTerm } from '../rdf-js-terms.js';

/** What the evaluator reads of a dictionary: the in-memory one, or a stand-in a test wraps around it. */
export interface StarDictionary {
  /** The id of each key (as `termKey` writes it) the dictionary holds; a key it does not hold is absent from the answer. */
  idsOf(keys: readonly string[]): Promise<Map<string, number>>;
  /** The RDF/JS term of each id. */
  termsOf(ids: readonly number[]): Promise<Map<number, RDF.Term>>;
}

/** Where a key's UTF-8 bytes are: `bytes[from, to)`, read only. */
export interface KeySpan { bytes: Buffer; from: number; to: number }

/**
 * What a star answer reads of the dictionary at its counter (S13b2): the loaded {@link TermDictionary}, or one with a tail of the terms the
 * writes after it inserted (`view-dictionary.ts`). The evaluator, the filters and the byte writer read only this.
 */
export interface TermNames extends StarDictionary {
  /** One past the highest id. */
  readonly size: number;
  keyOf(id: number): string | null;
  /** Where the key of `id` is, or `null` for an id the dictionary does not hold: a reader copies a key's bytes from here, never by an id's offset. */
  keySpan(id: number): KeySpan | null;
  idOf(key: string): number;
  termOf(id: number): RDF.Term;
  kindOf(id: number): number;
  languageOf(id: number): string;
  datatypeOf(id: number): string;
  canonicalOf(id: number): number;
  twinOf(id: number): number;
}

/** The kind of a term, by its key's first letter. */
export const TERM_NONE = 0;
export const TERM_IRI = 1;
export const TERM_LITERAL = 2;
export const TERM_TRIPLE = 3;

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
/** The code of "no language" and "no datatype"; the code meaning "read it from the key" when the code table is full. */
const CODE_NONE = 0;
const CODE_OVERFLOW = 0xffff;
const EMPTY_SLOT = -1;
const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const FIRST_BYTES = 1 << 16;
const FIRST_IDS = 1 << 10;
const GROWTH = 2;
/** The bytes a UTF-8 code unit can take at most. */
const UTF8_MAX_PER_UNIT = 3;
/** The table has at least this many slots per key. */
const SLOTS_PER_KEY = 2;
const MIN_SLOTS = 16;
/** The estimated bytes one term costs beyond its key's bytes (offset, hash, two table slots, kind, two codes), for the admission. */
export const DICTIONARY_BYTES_PER_TERM = 32;
/** The end of a literal key (the language's closing quote and the bracket), and what stands between its datatype and language. */
const CLOSING = '"]';
const BETWEEN = '","';
/** The bytes of one character of a held string. */
const UTF16_BYTES = 2;
/** The bytes a held string of the code tables is counted at, beyond its characters. */
const NAME_OVERHEAD_BYTES = 32;

/** FNV-1a over `bytes[from, to)`. */
function hashOf(bytes: Uint8Array, from: number, to: number): number {
  let h = FNV_OFFSET;
  for (let i = from; i < to; i++) h = Math.imul(h ^ bytes[i]!, FNV_PRIME);
  return h >>> 0;
}

/** The datatype and language of a literal key `L["value","datatype","language"]`, read from its end (neither holds a quote). */
export function literalParts(key: string): { datatype: string; language: string } {
  const end = key.length - CLOSING.length;
  const langStart = key.lastIndexOf('"', end - 1) + 1;
  const dtEnd = langStart - BETWEEN.length;
  const dtStart = key.lastIndexOf('"', dtEnd - 1) + 1;
  const language = key.slice(langStart, end);
  const datatype = key.slice(dtStart, dtEnd);
  if (language.includes('\\') || datatype.includes('\\') || key.slice(dtEnd, langStart) !== BETWEEN) {
    const [, dt, lang] = JSON.parse(key.slice(1)) as [string, string, string];
    return { datatype: dt, language: lang };
  }
  return { datatype, language };
}

/** A growable array of uint32. */
class GrowU32 {
  data = new Uint32Array(FIRST_IDS);
  length = 0;
  push(x: number): void {
    if (this.length === this.data.length) { const g = new Uint32Array(this.data.length * GROWTH); g.set(this.data); this.data = g; }
    this.data[this.length++] = x;
  }
}

/** Codes for distinct strings, 0 for the empty one. */
class Codes {
  readonly names: string[] = [''];
  private readonly byName = new Map<string, number>([['', CODE_NONE]]);
  codeOf(name: string): number {
    const hit = this.byName.get(name);
    if (hit !== undefined) return hit;
    if (this.names.length >= CODE_OVERFLOW) return CODE_OVERFLOW;
    const code = this.names.length;
    this.names.push(name);
    this.byName.set(name, code);
    return code;
  }
}

/** Builds a {@link TermDictionary} from the rows of `<space>_rdf_terms`, given in ascending id order. */
export class DictionaryBuilder {
  private bytes = new Uint8Array(FIRST_BYTES);
  private used = 0;
  private readonly offsets = new GrowU32();
  private readonly hashes = new GrowU32();
  private readonly kinds: number[] = [];
  private readonly langs = new GrowU32();
  private readonly types = new GrowU32();
  private readonly langCodes = new Codes();
  private readonly typeCodes = new Codes();
  private readonly encoder = new TextEncoder();
  private count = 0;

  /** Add the key `key` of id `id`; ids come in ascending order, and an id below the last one added throws. */
  add(id: number, key: string): void {
    if (!Number.isSafeInteger(id) || id < this.offsets.length) throw new RangeError(`dictionary ids come in ascending order: ${id} after ${this.offsets.length - 1}`);
    while (this.offsets.length < id) this.skip();
    const need = this.used + key.length * UTF8_MAX_PER_UNIT;
    if (need > this.bytes.length) {
      let size = this.bytes.length;
      while (size < need) size *= GROWTH;
      const g = new Uint8Array(size);
      g.set(this.bytes.subarray(0, this.used));
      this.bytes = g;
    }
    const start = this.used;
    this.used += this.encoder.encodeInto(key, this.bytes.subarray(start)).written;
    this.offsets.push(start);
    this.hashes.push(hashOf(this.bytes, start, this.used));
    const first = key[0];
    const kind = first === 'I' ? TERM_IRI : first === 'L' ? TERM_LITERAL : first === 'T' ? TERM_TRIPLE : TERM_NONE;
    this.kinds.push(kind);
    if (kind === TERM_LITERAL) {
      const { datatype, language } = literalParts(key);
      this.langs.push(this.langCodes.codeOf(language));
      this.types.push(this.typeCodes.codeOf(datatype));
    } else {
      this.langs.push(CODE_NONE);
      this.types.push(CODE_NONE);
    }
    this.count++;
  }

  /** An id the dictionary does not hold. */
  private skip(): void {
    this.offsets.push(this.used);
    this.hashes.push(0);
    this.kinds.push(TERM_NONE);
    this.langs.push(CODE_NONE);
    this.types.push(CODE_NONE);
  }

  done(): TermDictionary {
    const steps = this.steps();
    for (let step = steps.next(); ; step = steps.next()) if (step.done) return step.value;
  }

  /**
   * {@link DictionaryBuilder.done}, with `pause()` awaited after each step of {@link DictionaryBuilder.steps}: a snapshot load or fold
   * holds the event loop for one chunk of copying, filling or placing, never for the whole table (S13d: 545 000 terms placed at once took
   * about 40 ms; S13d5: the table's copies and slot fill at once, then the first chunk of placing, held it 65 ms with all host CPUs booked).
   */
  async doneYielding(pause: () => Promise<void>): Promise<TermDictionary> {
    const steps = this.steps();
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      await pause();
    }
  }

  /**
   * The dictionary, built in steps that each copy, fill or place at most {@link COPY_CHUNK} elements or {@link PLACE_CHUNK} ids: the
   * generator yields between two steps and returns the dictionary. {@link DictionaryBuilder.done} runs it through, and
   * {@link DictionaryBuilder.doneYielding} pauses at each yield, so both build one table.
   */
  private *steps(): Generator<void, TermDictionary, void> {
    const size = this.offsets.length;
    const offsets = new Uint32Array(size + 1);
    yield* copiedInChunks(offsets, this.offsets.data, size);
    offsets[size] = this.used;
    const bytes = new Uint8Array(this.used);
    yield* copiedInChunks(bytes, this.bytes, this.used);
    const hashes = new Uint32Array(this.hashes.length);
    yield* copiedInChunks(hashes, this.hashes.data, this.hashes.length);
    // A counted fill: `Uint8Array.from` of the array walks it in one go.
    const kinds = new Uint8Array(this.kinds.length);
    for (let from = 0; from < kinds.length; from += COPY_CHUNK) {
      const to = Math.min(kinds.length, from + COPY_CHUNK);
      for (let i = from; i < to; i++) kinds[i] = this.kinds[i]!;
      yield;
    }
    let slotCount = MIN_SLOTS;
    while (slotCount < this.count * SLOTS_PER_KEY) slotCount *= GROWTH;
    const slots = new Int32Array(slotCount);
    for (let from = 0; from < slotCount; from += COPY_CHUNK) {
      slots.fill(EMPTY_SLOT, from, Math.min(slotCount, from + COPY_CHUNK));
      yield;
    }
    const mask = slotCount - 1;
    for (let from = 0; from < size; from += PLACE_CHUNK) {
      const to = Math.min(size, from + PLACE_CHUNK);
      for (let id = from; id < to; id++) {
        if (kinds[id] === TERM_NONE) continue;
        let at = hashes[id]! & mask;
        while (slots[at] !== EMPTY_SLOT) at = (at + 1) & mask;
        slots[at] = id;
      }
      yield;
    }
    const langs = new Uint16Array(this.langs.length);
    yield* copiedInChunks(langs, this.langs.data, this.langs.length);
    const types = new Uint16Array(this.types.length);
    yield* copiedInChunks(types, this.types.data, this.types.length);
    return new TermDictionary(bytes, offsets, slots, hashes, kinds, langs, this.langCodes.names, types, this.typeCodes.names, this.count);
  }
}
/** Ids {@link DictionaryBuilder.steps} places in its key table in one step. */
const PLACE_CHUNK = 65_536;
/** Elements {@link DictionaryBuilder.steps} copies or fills in one step (S13d5). */
const COPY_CHUNK = 1 << 20;

/**
 * The first `n` elements of `src` copied into `dst`, {@link COPY_CHUNK} a step, yielding after each (a uint32 source into a uint16
 * target keeps the low bits, as `Uint16Array.from` did). What it prevents: a copy of a whole dictionary array in one go (S13d5).
 */
function* copiedInChunks(dst: Uint8Array | Uint16Array | Uint32Array, src: Uint8Array | Uint32Array, n: number): Generator<void, void, void> {
  for (let from = 0; from < n; from += COPY_CHUNK) {
    dst.set(src.subarray(from, Math.min(n, from + COPY_CHUNK)), from);
    yield;
  }
}

/** The index of `id` in the sorted `ids`, or -1 when it is not there. */
function sortedIndex(ids: Uint32Array, id: number): number {
  let a = 0;
  let b = ids.length;
  while (a < b) { const m = (a + b) >>> 1; if (ids[m]! < id) a = m + 1; else b = m; }
  return a < ids.length && ids[a] === id ? a : -1;
}

/** The dictionary of one space, in memory (the module docblock gives the shape). */
export class TermDictionary implements TermNames {
  private readonly text: Buffer;
  private readonly encoder = new TextEncoder();
  private scratch = new Uint8Array(FIRST_BYTES);
  /** Each id whose term another, lower id also names, sorted, with that id beside it. */
  private readonly aliasIds: Uint32Array;
  private readonly aliasTo: Uint32Array;
  /** The same pairs the other way round: each lower id sorted, with the higher id beside it. */
  private readonly lowIds: Uint32Array;
  private readonly lowTo: Uint32Array;
  /** The bytes the dictionary holds. */
  readonly memoryBytes: number;

  constructor(
    private readonly bytes: Uint8Array, private readonly offsets: Uint32Array, private readonly slots: Int32Array,
    private readonly hashes: Uint32Array, private readonly kinds: Uint8Array,
    private readonly langCodes: Uint16Array, private readonly langNames: readonly string[],
    private readonly typeCodes: Uint16Array, private readonly typeNames: readonly string[],
    /** How many terms it holds. */
    readonly count: number,
  ) {
    this.text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const aliases = this.twins();
    this.aliasIds = Uint32Array.from(aliases.map(a => a[0]));
    this.aliasTo = Uint32Array.from(aliases.map(a => a[1]));
    const byLow = [...aliases].sort((a, b) => a[1] - b[1]);
    this.lowIds = Uint32Array.from(byLow.map(a => a[1]));
    this.lowTo = Uint32Array.from(byLow.map(a => a[0]));
    let names = 0;
    for (const n of [...langNames, ...typeNames]) names += NAME_OVERHEAD_BYTES + n.length * UTF16_BYTES;
    this.memoryBytes = bytes.byteLength + offsets.byteLength + slots.byteLength + hashes.byteLength + kinds.byteLength
      + langCodes.byteLength + typeCodes.byteLength + this.aliasIds.byteLength + this.aliasTo.byteLength + this.lowIds.byteLength + this.lowTo.byteLength + names;
  }

  /** One past the highest id. */
  get size(): number { return this.offsets.length - 1; }

  /** The key of `id`, or `null` when the dictionary holds no such id. */
  keyOf(id: number): string | null {
    if (!(id >= 0 && id < this.size) || this.kinds[id] === TERM_NONE) return null;
    return this.text.toString('utf8', this.offsets[id]!, this.offsets[id + 1]!);
  }

  /**
   * Where the key of `id` is in the keys' UTF-8 bytes (read only), or `null` for an id the dictionary does not hold: for a reader that
   * measures or copies a key's bytes without decoding it to a string (`answer-bytes.ts`).
   */
  keySpan(id: number): KeySpan | null {
    if (!(id >= 0 && id < this.size) || this.kinds[id] === TERM_NONE) return null;
    return { bytes: this.text, from: this.offsets[id]!, to: this.offsets[id + 1]! };
  }

  [inspect.custom](): string { return `TermDictionary(${this.count} terms, ${this.memoryBytes} bytes)`; }

  /** The id of `key`, or -1 when the dictionary holds none. */
  idOf(key: string): number {
    if (this.scratch.length < key.length * UTF8_MAX_PER_UNIT) this.scratch = new Uint8Array(key.length * UTF8_MAX_PER_UNIT);
    const n = this.encoder.encodeInto(key, this.scratch).written;
    const h = hashOf(this.scratch, 0, n);
    const mask = this.slots.length - 1;
    for (let at = h & mask; ; at = (at + 1) & mask) {
      const id = this.slots[at]!;
      if (id === EMPTY_SLOT) return -1;
      if (this.hashes[id] !== h) continue;
      const from = this.offsets[id]!;
      if (this.offsets[id + 1]! - from !== n) continue;
      let same = true;
      for (let i = 0; i < n && same; i++) same = this.bytes[from + i] === this.scratch[i];
      if (same) return id;
    }
  }

  /** The RDF/JS term of `id`; throws for an id the dictionary does not hold (the snapshot and its dictionary disagree). */
  termOf(id: number): RDF.Term {
    const key = this.keyOf(id);
    if (key === null) throw new Error(`term ${id} is in no dictionary row: the snapshot and the dictionary disagree`);
    return toRdfJsTerm(termOfKey(key)) as RDF.Term;
  }

  /** The kind of `id` ({@link TERM_IRI}, {@link TERM_LITERAL}, {@link TERM_TRIPLE}, or {@link TERM_NONE}). */
  kindOf(id: number): number { return id >= 0 && id < this.size ? this.kinds[id]! : TERM_NONE; }

  /** The language tag of literal `id` as stored ('' for none). */
  languageOf(id: number): string {
    const code = this.langCodes[id] ?? CODE_NONE;
    return code === CODE_OVERFLOW ? literalParts(this.keyOf(id)!).language : this.langNames[code]!;
  }

  /** The datatype of literal `id` as stored ('' for a plain or tagged string written without one). */
  datatypeOf(id: number): string {
    const code = this.typeCodes[id] ?? CODE_NONE;
    return code === CODE_OVERFLOW ? literalParts(this.keyOf(id)!).datatype : this.typeNames[code]!;
  }

  /** The lowest id that names the same RDF term as `id` (itself, unless the term is stored in two forms). */
  canonicalOf(id: number): number {
    const at = sortedIndex(this.aliasIds, id);
    return at >= 0 ? this.aliasTo[at]! : id;
  }

  /**
   * The id of the other stored form of the term `id` names (a plain string and the same string typed `xsd:string`, a tagged string with and
   * without `rdf:langString`), or -1 when the term is stored in one form. A join over a variable asks it: the two ids are one RDF term.
   */
  twinOf(id: number): number {
    const high = sortedIndex(this.aliasIds, id);
    if (high >= 0) return this.aliasTo[high]!;
    const low = sortedIndex(this.lowIds, id);
    return low >= 0 ? this.lowTo[low]! : -1;
  }

  /** Each id of a literal whose datatype is one of `datatypes`, with its stored value and datatype. */
  *literalsOfType(datatypes: ReadonlySet<string>): Generator<[number, string, string]> {
    const codes = new Set<number>();
    this.typeNames.forEach((name, code) => { if (datatypes.has(name)) codes.add(code); });
    const overflow = this.typeNames.length >= CODE_OVERFLOW;
    for (let id = 0; id < this.size; id++) {
      const code = this.typeCodes[id]!;
      if (this.kinds[id] !== TERM_LITERAL || !(codes.has(code) || (overflow && code === CODE_OVERFLOW))) continue;
      const [value, datatype] = JSON.parse(this.keyOf(id)!.slice(1)) as [string, string, string];
      if (datatypes.has(datatype)) yield [id, value, datatype];
    }
  }

  async idsOf(keys: readonly string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    for (const k of keys) { const id = this.idOf(k); if (id >= 0) out.set(k, id); }
    return out;
  }

  async termsOf(ids: readonly number[]): Promise<Map<number, RDF.Term>> {
    const out = new Map<number, RDF.Term>();
    for (const id of ids) if (!out.has(id)) out.set(id, this.termOf(id));
    return out;
  }

  /** Each id whose key is the second form of a term a lower id holds in the other form, with that lower id. */
  private twins(): Array<[number, number]> {
    const out: Array<[number, number]> = [];
    const forms = new Set<number>();
    this.typeNames.forEach((name, code) => { if (name === XSD_STRING || name === RDF_LANG_STRING) forms.add(code); });
    if (forms.size === 0) return out;
    for (let id = 0; id < this.size; id++) {
      if (this.kinds[id] !== TERM_LITERAL || !forms.has(this.typeCodes[id]!)) continue;
      const [value, , language] = JSON.parse(this.keyOf(id)!.slice(1)) as [string, string, string];
      const other = this.idOf(`L${JSON.stringify([value, '', language])}`);
      if (other < 0) continue;
      out.push(other < id ? [id, other] : [other, id]);
    }
    return out.sort((a, b) => a[0] - b[0]);
  }
}
