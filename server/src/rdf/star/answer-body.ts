/**
 * The body of a star answer written from term ids as bytes (Q-961, slice S11b3): SPARQL results JSON, CSV or TSV, byte for byte what the
 * door's writers make of the decoded rows, built in one buffer the door sends as it is.
 *
 * ## The question it answers
 *
 * "What are the bytes of this answer's body?" Each slot's cell is planned once, on its first cell: a value whose stored bytes the format
 * writes as they are (`IdTerms.from`/`to`) is copied from the dictionary's key bytes between fixed framing; any other cell (one JSON
 * escapes, CSV quotes around a quote or a line break, TSV escapes in an IRI; a decoded term; a value read to a string) is the text the
 * caller's writer gives for the slot, encoded once and copied for every cell that names the slot.
 *
 * ## What it prevents
 *
 * - **A test per cell.** Whether a value needs escaping is decided per slot and kept; a slot named by many cells costs one decision.
 * - **A string flattened at send.** No body string is built: the cells go straight into the buffer the door ends the response with.
 * - **A second rule for escaped text.** A cell the bytes cannot be copied for is written by the caller's own writer (`textOf`), the one
 *   the decoded route uses; only the test of which bytes a format leaves as they are lives here, and a byte at or above 0x80 is left as
 *   it is by every format (JSON escapes no character a valid UTF-8 key holds above it; TSV and CSV escape only ASCII).
 */
import { CELL_IRI, CELL_PLAIN, CELL_TAGGED, CELL_TYPED, type IdTerms, type StarIds } from './answer-bytes.js';

/** The three bodies the door writes from ids. */
export type BodyForm = 'json' | 'csv' | 'tsv';

/** What the door hands over to write a body. */
export interface IdBody {
  form: BodyForm;
  /** The body's opening as the door writes it: JSON up to the bindings' `[`; CSV and TSV the header line, without its end. */
  head: string;
  /** The variables CSV and TSV write, in their order (the answer's `vars`). */
  vars: readonly string[];
  /** The cell of `slot` as the door's own writer writes it (a JSON term, a CSV field, a TSV term): for a slot whose bytes are not copied. */
  textOf(slot: number): string;
}

/** An answer's rows as term ids: the evaluator's variables, the ids, and the terms read for the meter. */
export interface IdRows { variables: readonly string[]; ids: StarIds; terms: IdTerms }

const utf8 = (s: string): Buffer => Buffer.from(s, 'utf8');
const NONE = Buffer.alloc(0);
const JSON_IRI_OPEN = utf8('{"type":"uri","value":"');
const JSON_IRI_CLOSE = utf8('"}');
const JSON_LITERAL_OPEN = utf8('{"type":"literal","value":');
const ROW_OPEN = utf8('{');
const ROW_NEXT = utf8(',{');
const OBJECT_CLOSE = utf8('}');
const JSON_END = utf8(']}}');
const IRI_OPEN = utf8('<');
const IRI_CLOSE = utf8('>');
const CSV_SEP = utf8(',');
const CSV_END = utf8('\r\n');
const TSV_SEP = utf8('\t');
const TSV_END = utf8('\n');
/** What TSV writes between a literal and its tag. */
const TSV_TAG_MARK = '@';
/** The first byte that is not ASCII: no format escapes it. */
const NOT_ASCII = 0x80;
/** A copy this short is a loop; a longer one is the runtime's. */
const SHORT_COPY = 32;
/** The bytes a body starts with per cell before it grows. */
const FIRST_BYTES_PER_CELL = 48;
const FIRST_BYTES = 1 << 12;
/** The most a body starts with, whatever its cells: a longer one grows by doubling. */
const MOST_FIRST_BYTES = 1 << 24;

/** The ASCII bytes `test` names, as a table of 128. */
function asciiSet(test: (b: number) => boolean): Uint8Array {
  const set = new Uint8Array(NOT_ASCII);
  for (let b = 0; b < NOT_ASCII; b++) set[b] = test(b) ? 1 : 0;
  return set;
}
/** What `JSON.stringify` escapes in a string (a lone surrogate cannot be in UTF-8 bytes). */
const JSON_ESCAPED = asciiSet(b => b < 0x20 || b === 0x22 || b === 0x5c);
/** What makes a CSV field quoted (RFC 4180). */
const CSV_QUOTED = asciiSet(b => b === 0x22 || b === 0x2c || b === 0x0d || b === 0x0a);
/** What TSV escapes in an IRI (`iriRef`: the controls, the space and `<>"{}|^` and backtick and backslash). */
const TSV_IRI_ESCAPED = asciiSet(b => b <= 0x20 || '<>"{}|^`\\'.includes(String.fromCharCode(b)));

/** Whether a byte of `text` in `[from, to)` is in `set`. */
function holds(text: Uint8Array, from: number, to: number, set: Uint8Array): boolean {
  for (let i = from; i < to; i++) { const b = text[i]!; if (b < NOT_ASCII && set[b] === 1) return true; }
  return false;
}
/** Whether a character of `s` is in `set`. */
const holdsText = (s: string, set: Uint8Array): boolean => {
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); if (c < NOT_ASCII && set[c] === 1) return true; }
  return false;
};

/** A body's bytes, grown as it is written. */
class Bytes {
  buf: Buffer;
  at = 0;
  constructor(bytes: number) { this.buf = Buffer.allocUnsafe(bytes); }
  private room(n: number): void {
    if (this.at + n <= this.buf.length) return;
    const next = Buffer.allocUnsafe(Math.max(this.buf.length * 2, this.at + n));
    this.buf.copy(next, 0, 0, this.at);
    this.buf = next;
  }
  /** Append `src[from, to)`. */
  put(src: Uint8Array, from = 0, to = src.length): void {
    const n = to - from;
    this.room(n);
    const { buf } = this;
    if (n <= SHORT_COPY) { for (let i = from, at = this.at; i < to; i++, at++) buf[at] = src[i]!; }
    else buf.set(src.subarray(from, to), this.at);
    this.at += n;
  }
  done(): Buffer { return this.buf.subarray(0, this.at); }
}

/**
 * The body of `rows` in `body.form`: byte for byte what the door writes from the decoded rows. JSON keys each row's bound cells in the
 * evaluator's variable order; CSV and TSV write `body.vars`, an unbound cell empty.
 */
export function idBody(body: IdBody, rows: IdRows): Buffer {
  const { form } = body;
  const { variables, ids, terms } = rows;
  const { texts } = terms;
  const width = variables.length;
  const { cells } = ids;
  /** Per slot: its opening bytes, the range of its `texts` copied, its closing bytes (planned on first sight). */
  const opens: Array<Uint8Array | undefined> = [];
  const closes: Uint8Array[] = [];
  const froms: number[] = [];
  const tos: number[] = [];
  const closings = new Map<string, Buffer>();
  const closing = (s: string): Buffer => { let b = closings.get(s); if (b === undefined) { b = utf8(s); closings.set(s, b); } return b; };

  const plan = (slot: number): void => {
    const shape = terms.shapes[slot]!;
    const text = texts[slot]!;
    let from = terms.from[slot]!;
    let to = terms.to[slot]!;
    let open: Uint8Array | null = null;
    let close: Uint8Array = NONE;
    if (from >= 0) {
      const tag = terms.tags[slot]!;
      if (form === 'json') {
        if (shape !== CELL_IRI) {
          open = JSON_LITERAL_OPEN;
          close = shape === CELL_PLAIN ? OBJECT_CLOSE : closing(`,${shape === CELL_TAGGED ? '"xml:lang"' : '"datatype"'}:${JSON.stringify(tag)}}`);
        } else if (!holds(text, from, to, JSON_ESCAPED)) {
          open = JSON_IRI_OPEN;
          close = JSON_IRI_CLOSE;
        }
      } else if (form === 'csv') {
        // A literal's text holds no quote and no line break (each is a JSON escape): with a comma it is written between its own quotes.
        if (shape !== CELL_IRI) {
          open = NONE;
          if (!holds(text, from + 1, to - 1, CSV_QUOTED)) { from += 1; to -= 1; }
        } else if (!holds(text, from, to, CSV_QUOTED)) open = NONE;
      } else if (shape === CELL_IRI) {
        if (!holds(text, from, to, TSV_IRI_ESCAPED)) { open = IRI_OPEN; close = IRI_CLOSE; }
      } else if (shape === CELL_PLAIN) open = NONE; // its JSON text is the TSV text: no backslash, so no quote, line break or tab
      else if (shape === CELL_TAGGED) { open = NONE; close = closing(`${TSV_TAG_MARK}${tag}`); }
      else if (shape === CELL_TYPED && !holdsText(tag, TSV_IRI_ESCAPED)) { open = NONE; close = closing(`^^<${tag}>`); }
    }
    if (open === null) {
      open = utf8(body.textOf(slot));
      close = NONE;
      from = 0;
      to = 0;
    }
    opens[slot] = open;
    closes[slot] = close;
    froms[slot] = from;
    tos[slot] = to;
  };
  const out = new Bytes(Math.min(MOST_FIRST_BYTES, Math.max(FIRST_BYTES, ids.rows * width * FIRST_BYTES_PER_CELL)));
  const cell = (id: number): void => {
    const slot = terms.slotOf(id);
    if (opens[slot] === undefined) plan(slot);
    out.put(opens[slot]!);
    out.put(texts[slot]!, froms[slot]!, tos[slot]!);
    out.put(closes[slot]!);
  };

  out.put(utf8(body.head));
  if (form === 'json') {
    const keys = variables.map(v => utf8(`${JSON.stringify(v)}:`));
    const nextKeys = variables.map(v => utf8(`,${JSON.stringify(v)}:`));
    for (let r = 0; r < ids.rows; r++) {
      out.put(r > 0 ? ROW_NEXT : ROW_OPEN);
      let first = true;
      for (let c = 0; c < width; c++) {
        const id = cells[r * width + c]!;
        if (id < 0) continue;
        out.put(first ? keys[c]! : nextKeys[c]!);
        cell(id);
        first = false;
      }
      out.put(OBJECT_CLOSE);
    }
    out.put(JSON_END);
    return out.done();
  }
  const at = body.vars.map(v => variables.indexOf(v));
  const sep = form === 'csv' ? CSV_SEP : TSV_SEP;
  const end = form === 'csv' ? CSV_END : TSV_END;
  for (let r = 0; r < ids.rows; r++) {
    out.put(end);
    for (let j = 0; j < at.length; j++) {
      if (j > 0) out.put(sep);
      const c = at[j]!;
      const id = c < 0 ? -1 : cells[r * width + c]!;
      if (id >= 0) cell(id);
    }
  }
  out.put(end);
  return out.done();
}
