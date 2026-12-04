/**
 * The terms of a star answer handed to the door as term ids (Q-961, slices S11b1 and S11b3): each id's kind, the place of its value in the
 * dictionary's key bytes, its language or datatype and its metered bytes, read once per distinct id, so the door meters and writes an
 * answer without an RDF/JS term, a JSON term object or, for a value written as it is stored, a string per cell.
 *
 * ## The question it answers
 *
 * "What does the term of this id hold, as the door writes it, and how many bytes does the door's meter count for it?" Answered from the
 * dictionary's stored key, by the same rules the decode would apply (`termOfKey`, `toRdfJsTerm`, n3's literal): the value; a tagged
 * literal's tag; a typed literal's datatype unless it is `xsd:string`. An IRI's value is its key's bytes after the `I`; a literal's value,
 * when its key's JSON text holds no backslash, is that text's bytes between its quotes. Neither is decoded to a string to be metered: the
 * meter counts bytes, and the writer copies them (`answer-body.ts`).
 *
 * ## What it prevents
 *
 * - **A meter that counts other than `termBytes`.** A cell is counted as `answer-size.ts` counts the RDF/JS term the dictionary decodes the
 *   id to: the value's UTF-8 bytes; a tagged literal's tag and `rdf:langString`; a plain literal's `xsd:string`; a typed literal's datatype.
 *   A literal whose JSON text holds a backslash (an escape: its stored bytes are not its value's) is read to its value with `JSON.parse`
 *   and measured from that. A term of any other shape (a triple term, a tag n3 would rewrite or split, a datatype `rdf:langString` or
 *   `rdf:dirLangString` with no tag, a key not in the form `termKey` writes) is decoded through the dictionary and measured, and later
 *   written, from that term.
 * - **A dropped meter.** {@link meteredRows} meters every row the door may answer, an unbound cell as 0, and throws the refusal before a
 *   body is built; the door cannot ask for a row's bytes and forget to compare them.
 */
import { ByteMeter, termBytes } from '../answer-size.js';
import type { RdfJsLike } from '../rdf-js-terms.js';
import { TERM_IRI, TERM_LITERAL, TERM_NONE, type TermNames } from './dictionary.js';

/** A star answer's rows as term ids, row after row, one cell per variable (below 0: unbound), beside the dictionary that names them. */
export interface StarIds {
  cells: Int32Array;
  rows: number;
  dictionary: TermNames;
}

/** The shapes a cell's term is written in. */
export const CELL_IRI = 1;
/** A literal with no tag whose datatype is `xsd:string`: written with neither. */
export const CELL_PLAIN = 2;
export const CELL_TAGGED = 3;
export const CELL_TYPED = 4;
/** Any other term: decoded, then measured and written as the decoding path writes it. */
export const CELL_DECODED = 5;

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const RDF_DIR_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#dirLangString';
/** A tag n3's literal keeps as it is: lowercase subtags of letters and digits, no direction (`--rtl`). */
const KEPT_TAG = /^[a-z][a-z\d]*(?:-[a-z\d]+)*$/;
/** The bytes of a key before its value: `I` of an IRI key, `L[` of a literal key `L["value","datatype","language"]`. */
const IRI_OPEN = 1;
const LITERAL_OPEN = 2;
const QUOTE = 0x22;
const BACKSLASH = 0x5c;
/** The two quotes a JSON string is written between. */
const QUOTES = 2;
/** The table of slots holds at least this many places per id it may hold, and at least this many places. */
const PLACES_PER_ID = 2;
const LEAST_PLACES = 16;
const NO_SLOT = -1;
const HASH = 0x9e3779b1;
/** The table of slots doubles when it is half full. */
const GROWTH = 2;
/** The text of a slot whose value is read to a string: no bytes are copied from it. */
const NO_TEXT = Buffer.alloc(0);

/** The terms an answer names, by slot: each id read from its key on first sight. */
export class IdTerms {
  /**
   * Per slot, the key bytes {@link from} and {@link to} point into: the buffer the dictionary's `keySpan` answered for its id (S13b2: the
   * base's, or a tail term's own), never the base's buffer read at an id it does not hold.
   */
  readonly texts: Buffer[] = [];
  readonly shapes: number[] = [];
  /**
   * Where the value's bytes are in the slot's {@link texts}, `[from, to)`: an IRI's value; a literal's JSON text with its quotes (it holds
   * no backslash, so it is the value between two quotes). -1 for a value read to a string ({@link valueOf}).
   */
  readonly from: number[] = [];
  readonly to: number[] = [];
  /** A tagged literal's tag or a typed literal's datatype. */
  readonly tags: string[] = [];
  readonly bytes: number[] = [];
  readonly decoded: Array<RdfJsLike | undefined> = [];
  private readonly values: Array<string | undefined> = [];
  /** Open addressing by id (linear probing, at most half full): the id in `placed`, its slot in `slotAt`. */
  private placed: Int32Array;
  private slotAt: Int32Array;
  private readonly tails = new Map<string, Buffer>();

  /** `cells`: how many cells may be asked, which sizes the table of slots (it grows past it). */
  constructor(private readonly dictionary: TermNames, cells: number) {
    let places = LEAST_PLACES;
    while (places < Math.min(cells, dictionary.size) * PLACES_PER_ID) places *= GROWTH;
    this.placed = new Int32Array(places).fill(NO_SLOT);
    this.slotAt = new Int32Array(places);
  }

  /** The slot of `id`; throws for an id the dictionary does not hold (the snapshot and its dictionary disagree). */
  slotOf(id: number): number {
    const mask = this.placed.length - 1;
    let at = Math.imul(id, HASH) >>> 0 & mask;
    for (let held = this.placed[at]!; held !== NO_SLOT; held = this.placed[at]!) {
      if (held === id) return this.slotAt[at]!;
      at = (at + 1) & mask;
    }
    const slot = this.read(id);
    this.placed[at] = id;
    this.slotAt[at] = slot;
    if (this.shapes.length * PLACES_PER_ID > this.placed.length) this.grow();
    return slot;
  }

  /** The value of `slot` as a string, read from its bytes on first ask. */
  valueOf(slot: number): string {
    let value = this.values[slot];
    if (value === undefined) {
      const from = this.from[slot]!;
      const to = this.to[slot]!;
      const text = this.texts[slot]!;
      value = this.shapes[slot] === CELL_IRI ? text.toString('utf8', from, to) : text.toString('utf8', from + 1, to - 1);
      this.values[slot] = value;
    }
    return value;
  }

  private grow(): void {
    const placed = this.placed;
    const slotAt = this.slotAt;
    this.placed = new Int32Array(placed.length * GROWTH).fill(NO_SLOT);
    this.slotAt = new Int32Array(placed.length * GROWTH);
    const mask = this.placed.length - 1;
    for (let i = 0; i < placed.length; i++) {
      const id = placed[i]!;
      if (id === NO_SLOT) continue;
      let at = Math.imul(id, HASH) >>> 0 & mask;
      while (this.placed[at] !== NO_SLOT) at = (at + 1) & mask;
      this.placed[at] = id;
      this.slotAt[at] = slotAt[i]!;
    }
  }

  private read(id: number): number {
    const d = this.dictionary;
    const kind = d.kindOf(id);
    const span = kind === TERM_NONE ? null : d.keySpan(id);
    if (span === null) throw new Error(`term ${id} of the answer is in no dictionary row: the snapshot and the dictionary disagree`);
    const { bytes: text, from: start, to: end } = span;
    if (kind === TERM_IRI) return this.add(CELL_IRI, text, start + IRI_OPEN, end, '', end - start - IRI_OPEN);
    if (kind === TERM_LITERAL) {
      const language = d.languageOf(id);
      const datatype = d.datatypeOf(id);
      const open = start + LITERAL_OPEN;
      const close = this.textEnd(text, end, datatype, language);
      if (close - open >= QUOTES && text[open] === QUOTE && text[close - 1] === QUOTE) {
        // A backslash is an escape: the value is the text read by JSON, its bytes are not the stored ones.
        let raw = true;
        for (let i = open; i < close && raw; i++) raw = text[i] !== BACKSLASH;
        const value = raw ? null : (JSON.parse(text.toString('utf8', open, close)) as string);
        const bytes = value === null ? close - open - QUOTES : Buffer.byteLength(value, 'utf8');
        let shape = 0;
        let tag = '';
        let counted = bytes;
        // `toRdfJsTerm` gives a tagged literal its tag whatever datatype is stored beside it; n3 types it `rdf:langString`.
        if (language !== '') {
          if (KEPT_TAG.test(language)) { shape = CELL_TAGGED; tag = language; counted = bytes + language.length + RDF_LANG_STRING.length; }
        } else if (datatype === '' || datatype === XSD_STRING) {
          shape = CELL_PLAIN;
          counted = bytes + XSD_STRING.length;
        } else if (datatype !== RDF_LANG_STRING && datatype !== RDF_DIR_LANG_STRING) {
          shape = CELL_TYPED; tag = datatype; counted = bytes + datatype.length;
        }
        if (shape !== 0) {
          const slot = this.add(shape, text, value === null ? open : -1, value === null ? close : -1, tag, counted);
          if (value !== null) this.values[slot] = value;
          return slot;
        }
      }
    }
    const term = d.termOf(id) as unknown as RdfJsLike;
    const slot = this.add(CELL_DECODED, NO_TEXT, -1, -1, '', termBytes(term));
    this.decoded[slot] = term;
    this.values[slot] = term.value;
    return slot;
  }

  /**
   * Where the JSON text of a literal key ending at `end` in `text` ends, when the key ends as `termKey` writes one with this datatype and
   * language (`,"datatype","language"]`); -1 when it does not.
   */
  private textEnd(text: Buffer, end: number, datatype: string, language: string): number {
    const name = `${datatype}\u0000${language}`;
    let tail = this.tails.get(name);
    if (tail === undefined) {
      tail = Buffer.from(`,${JSON.stringify(datatype)},${JSON.stringify(language)}]`, 'utf8');
      this.tails.set(name, tail);
    }
    const at = end - tail.length;
    if (at < 0) return -1;
    for (let i = 0; i < tail.length; i++) if (text[at + i] !== tail[i]) return -1;
    return at;
  }

  private add(shape: number, text: Buffer, from: number, to: number, tag: string, bytes: number): number {
    const slot = this.shapes.length;
    this.shapes.push(shape);
    this.texts.push(text);
    this.from.push(from);
    this.to.push(to);
    this.tags.push(tag);
    this.bytes.push(bytes);
    this.decoded.push(undefined);
    this.values.push(undefined);
    return slot;
  }
}

/**
 * Meter the rows of `ids` (each `width` cells) the door may answer, as the door meters a decoded answer: row after row, the first
 * `bound + 1` of them (one past the bound is enough to refuse it), each row's bound cells by {@link IdTerms}, an unbound one as 0.
 * Throws `413 sparql_answer_too_large` the moment the sum passes `maxBytes`.
 */
export function meteredRows(ids: StarIds, width: number, terms: IdTerms, bound: number, maxBytes: number): void {
  const meter = new ByteMeter(maxBytes);
  const rows = Math.min(ids.rows, bound + 1);
  const { cells } = ids;
  for (let r = 0; r < rows; r++) {
    let bytes = 0;
    for (let c = r * width, end = c + width; c < end; c++) {
      const id = cells[c]!;
      if (id >= 0) bytes += terms.bytes[terms.slotOf(id)]!;
    }
    meter.add(bytes);
  }
}
