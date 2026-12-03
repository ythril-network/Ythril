/**
 * The terms of a star answer handed to the door as term ids (Q-961, slice S11b1): each id's kind, value, language or datatype and metered
 * bytes, read from its stored key once per distinct id, so the door meters and writes an answer without an RDF/JS term or a JSON term
 * object per cell.
 *
 * ## The question it answers
 *
 * "What does the term of this id hold, as the door writes it, and how many bytes does the door's meter count for it?" Answered from the
 * dictionary's stored key, by the same rules the decode would apply (`termOfKey`, `toRdfJsTerm`, n3's literal): the value; a tagged
 * literal's tag; a typed literal's datatype unless it is `xsd:string`.
 *
 * ## What it prevents
 *
 * - **A meter that counts other than `termBytes`.** A cell is counted as `answer-size.ts` counts the RDF/JS term the dictionary decodes the
 *   id to: the value's UTF-8 bytes; a tagged literal's tag and `rdf:langString`; a plain literal's `xsd:string`; a typed literal's datatype.
 *   A term of any other shape (a triple term, a tag n3 would rewrite or split, a datatype `rdf:langString` or `rdf:dirLangString` with no
 *   tag, a key not in the form `termKey` writes) is decoded through the dictionary and measured, and later written, from that term.
 * - **A dropped meter.** {@link meteredRows} meters every row the door may answer, an unbound cell as 0, and throws the refusal before a
 *   body is built; the door cannot ask for a row's bytes and forget to compare them.
 */
import { ByteMeter, termBytes } from '../answer-size.js';
import type { RdfJsLike } from '../rdf-js-terms.js';
import { TERM_IRI, TERM_LITERAL, type TermDictionary } from './dictionary.js';

/** A star answer's rows as term ids, row after row, one cell per variable (below 0: unbound), beside the dictionary that names them. */
export interface StarIds {
  cells: Int32Array;
  rows: number;
  dictionary: TermDictionary;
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
/** The opening of a literal key `L["value","datatype","language"]` before its value's text. */
const LITERAL_OPEN = 2;
/** The two quotes a JSON string is written between. */
const QUOTES = 2;

/** The terms an answer names, by slot: each id read from its key on first sight. */
export class IdTerms {
  private readonly slots = new Map<number, number>();
  readonly shapes: number[] = [];
  /** The value; a tagged literal's tag or a typed literal's datatype in `tags`; a decoded term in `decoded`. */
  readonly values: string[] = [];
  readonly tags: string[] = [];
  readonly bytes: number[] = [];
  readonly decoded: Array<RdfJsLike | undefined> = [];

  constructor(private readonly dictionary: TermDictionary) {}

  /** The slot of `id`; throws for an id the dictionary does not hold (the snapshot and its dictionary disagree). */
  slotOf(id: number): number {
    let slot = this.slots.get(id);
    if (slot === undefined) {
      slot = this.read(id);
      this.slots.set(id, slot);
    }
    return slot;
  }

  private read(id: number): number {
    const d = this.dictionary;
    const key = d.keyOf(id);
    if (key === null) throw new Error(`term ${id} of the answer is in no dictionary row: the snapshot and the dictionary disagree`);
    const kind = d.kindOf(id);
    if (kind === TERM_IRI) {
      const value = key.slice(1);
      return this.add(CELL_IRI, value, '', Buffer.byteLength(value, 'utf8'));
    }
    if (kind === TERM_LITERAL) {
      const language = d.languageOf(id);
      const datatype = d.datatypeOf(id);
      const value = literalValue(key, datatype, language);
      if (value !== null) {
        const bytes = Buffer.byteLength(value, 'utf8');
        // `toRdfJsTerm` gives a tagged literal its tag whatever datatype is stored beside it; n3 types it `rdf:langString`.
        if (language !== '') {
          if (KEPT_TAG.test(language)) return this.add(CELL_TAGGED, value, language, bytes + language.length + RDF_LANG_STRING.length);
        } else if (datatype === '' || datatype === XSD_STRING) {
          return this.add(CELL_PLAIN, value, '', bytes + XSD_STRING.length);
        } else if (datatype !== RDF_LANG_STRING && datatype !== RDF_DIR_LANG_STRING) {
          return this.add(CELL_TYPED, value, datatype, bytes + datatype.length);
        }
      }
    }
    const term = d.termOf(id) as unknown as RdfJsLike;
    const slot = this.add(CELL_DECODED, term.value, '', termBytes(term));
    this.decoded[slot] = term;
    return slot;
  }

  private add(shape: number, value: string, tag: string, bytes: number): number {
    const slot = this.shapes.length;
    this.shapes.push(shape);
    this.values.push(value);
    this.tags.push(tag);
    this.bytes.push(bytes);
    this.decoded.push(undefined);
    return slot;
  }
}

/**
 * The value of literal key `key` whose datatype and language the dictionary read: its JSON text between `L[` and the datatype, as
 * `termKey` wrote it (`JSON.stringify`); `null` when the key does not end as that form would.
 */
function literalValue(key: string, datatype: string, language: string): string | null {
  const tail = `,${JSON.stringify(datatype)},${JSON.stringify(language)}]`;
  if (!key.endsWith(tail)) return null;
  const text = key.slice(LITERAL_OPEN, key.length - tail.length);
  if (text.length < QUOTES ||text[0] !== '"' || text[text.length - 1] !== '"') return null;
  return text.includes('\\') ? (JSON.parse(text) as string) : text.slice(1, -1);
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
