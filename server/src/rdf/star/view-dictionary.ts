/**
 * The terms the writes after a star snapshot loaded brought into its space: a tail to the snapshot's dictionary and literal table, and the
 * dictionary a view at a later counter reads (Q-961 S13b2, design s13 §3b "A new term").
 *
 * ## The question it answers
 *
 * "Which key, kind, language, datatype, twin and value does term `id` have at counter W?" asked of the base's dictionary for an id it holds
 * and of the tail for one the applies S + 1 .. W inserted. The overlay (`overlay.ts`) feeds the tail every apply's inserted term rows
 * (`triple-index/applied.ts`, in commit order) and hands a view the dictionary at its counter ({@link DictionaryTail.at}).
 *
 * ## The rules
 *
 * - **Past the base, ascending.** The store hands ids out from one counter inside the apply's transaction, so the committed ids rise with
 *   the write counter; an inserted row whose id is not past every id held, or whose key the base or the tail already holds, is refused
 *   (the overlay closes: a term is never guessed).
 * - **Two forms of one term, both ways.** A new `"x"^^xsd:string` (or a tagged string with `rdf:langString`) may be the second form of a
 *   plain `"x"` the base or an earlier tail term holds, and a new plain `"x"` the second form of a held typed one. The tail looks the other
 *   form up when the row arrives and records the pair on both sides, so {@link ViewDictionary.twinOf} and {@link ViewDictionary.canonicalOf}
 *   answer as a dictionary loaded at W would (the lower id is the canonical one).
 * - **Values too.** A new numeric or temporal literal gets its sort value and datatype ({@link ViewDictionary.literalOf}), else a FILTER
 *   over it would read no number and drop it.
 * - **Pinned.** A dictionary at W reads the tail's first entries up to W alone; later entries never reach it. The tail only grows: the
 *   overlay replaces it when it closes, never truncates it, so a dictionary already handed out stays whole.
 * - **Carried across folds (S13h3, design s13h §3 a).** A fold hands its snapshot the tail at its head ({@link DictionaryTail.at}) instead
 *   of building a dictionary from every term; the overlay over that snapshot goes on adding to the same tail. It replays the applies the
 *   fold heard, which the overlay folded already added: a row the tail holds at its own id is skipped, as a row the base holds is. Only a
 *   compaction (`fold.ts`) or a load starts a new base and a new tail.
 *
 * ## What it prevents
 *
 * - **A key read past the base's bytes.** {@link ViewDictionary.keySpan} answers each key with the buffer it sits in; the byte writer
 *   (`answer-bytes.ts`) never indexes the base's buffer by an id the base does not hold.
 */
import type * as RDF from '@rdfjs/types';
import { inspect } from 'node:util';
import type { TermRow } from '../triple-index/terms.js';
import { termOfKey } from '../triple-index/read.js';
import { toRdfJsTerm } from '../rdf-js-terms.js';
import { TERM_NONE, TERM_IRI, TERM_LITERAL, TERM_TRIPLE, literalParts, type TermDictionary, type TermNames, type KeySpan } from './dictionary.js';
import { COLUMN_DATATYPES, literalValueOf, type ColumnLiteral } from './literal-values.js';

const XSD_STRING = 'http://www.w3.org/2001/XMLSchema#string';
const RDF_LANG_STRING = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#langString';
const COLUMN = new Set(COLUMN_DATATYPES);
const NO_TWIN = -1;
/** S13d: the bytes a tail term is counted at beyond its key (its record, its buffer's header, two map entries), and a string's per character. */
const TAIL_BYTES_PER_TERM = 160;
const UTF16_BYTES = 2;

/** One term an apply after the base inserted. */
interface TailTerm {
  id: number;
  key: string;
  bytes: Buffer;
  kind: number;
  language: string;
  datatype: string;
  literal: ColumnLiteral | null;
  /** The id of the term's other stored form held before it arrived (the base's or an earlier tail term's), or -1. */
  twin: number;
  writes: number;
  /** The key bytes the tail counted before this term ({@link DictionaryTail.bytesBetween}). */
  keyBytesBefore: number;
}

/** The literal key of `value` with `datatype` and `language`, as `termKey` writes one. */
const literalKey = (value: string, datatype: string, language: string): string => `L${JSON.stringify([value, datatype, language])}`;

/** The keys the other stored form of a literal may have: a typed string's plain form, a plain string's typed forms. */
function otherForms(key: string, datatype: string, language: string): string[] {
  if (datatype !== XSD_STRING && datatype !== RDF_LANG_STRING && datatype !== '') return [];
  const [value] = JSON.parse(key.slice(1)) as [string, string, string];
  return datatype === '' ? [literalKey(value, XSD_STRING, language), literalKey(value, RDF_LANG_STRING, language)] : [literalKey(value, '', language)];
}

/** The terms inserted after one base, in commit order (the module docblock gives the rules). */
export class DictionaryTail {
  private readonly terms: TailTerm[] = [];
  private readonly byKey = new Map<string, number>();
  /** Per id held before (the base's or the tail's), the index of the tail term that is its other form. */
  private readonly laterTwin = new Map<number, number>();

  constructor(readonly base: TermDictionary) {}

  /** How many terms the tail holds. */
  get length(): number { return this.terms.length; }

  /** S13d: the bytes the tail holds, estimated (each key twice, as a string and its bytes, and a record and two map entries). */
  get bytes(): number { return this.bytesBetween(0, this.terms.length); }
  private keyBytes = 0;

  /** S13h3: the bytes of the terms from index `a` to `b` (a snapshot counts its carried part, an overlay the part past it). */
  bytesBetween(a: number, b: number): number {
    if (b <= a) return 0;
    const end = b < this.terms.length ? this.terms[b]!.keyBytesBefore : this.keyBytes;
    return end - this.terms[a]!.keyBytesBefore + (b - a) * TAIL_BYTES_PER_TERM;
  }

  /** S13d: the terms from index `a` to `b`, ids, keys and values, in id order: what a fold adds to its dictionary or literal table (`fold.ts`). */
  termsBetween(a: number, b: number): Array<{ id: number; key: string; literal: ColumnLiteral | null }> {
    return this.terms.slice(a, b).map(t => ({ id: t.id, key: t.key, literal: t.literal }));
  }

  /** Take the term rows one apply at counter `writes` inserted, in order; false when one breaks a rule (the overlay closes). */
  add(rows: readonly TermRow[], writes: number): boolean {
    for (const row of rows) {
      const last = this.terms[this.terms.length - 1];
      const key = row.v ?? row.k;
      // S13h3: a row the carried tail already holds at its own id was added by the overlay a fold took it from.
      const held = this.byKey.get(key);
      if (held !== undefined && this.terms[held]!.id === row._id) continue;
      if (!(Number.isSafeInteger(row._id) && row._id > (last?.id ?? this.base.size - 1))) return false;
      if (this.base.idOf(key) >= 0 || this.byKey.has(key)) return false;
      const first = key[0];
      const kind = first === 'I' ? TERM_IRI : first === 'L' ? TERM_LITERAL : first === 'T' ? TERM_TRIPLE : TERM_NONE;
      if (kind === TERM_NONE) return false;
      let language = '';
      let datatype = '';
      let literal: ColumnLiteral | null = null;
      let twin = NO_TWIN;
      if (kind === TERM_LITERAL) {
        ({ language, datatype } = literalParts(key));
        if (COLUMN.has(datatype)) {
          const [value] = JSON.parse(key.slice(1)) as [string, string, string];
          const v = literalValueOf(value, datatype);
          if (v !== null) literal = { ...v, datatype };
        }
        for (const other of otherForms(key, datatype, language)) {
          const held = this.idOf(other, this.terms.length);
          if (held >= 0) { twin = held; break; }
        }
      }
      const at = this.terms.length;
      const bytes = Buffer.from(key, 'utf8');
      const keyBytesBefore = this.keyBytes;
      this.keyBytes += key.length * UTF16_BYTES + bytes.length;
      this.terms.push({ id: row._id, key, bytes, kind, language, datatype, literal, twin, writes, keyBytesBefore });
      this.byKey.set(key, at);
      if (twin >= 0 && !this.laterTwin.has(twin)) this.laterTwin.set(twin, at);
    }
    return true;
  }

  /** How many of the tail's terms came with counters up to `writes`. */
  cut(writes: number): number {
    let a = 0;
    let b = this.terms.length;
    while (a < b) { const m = (a + b) >>> 1; if (this.terms[m]!.writes <= writes) a = m + 1; else b = m; }
    return a;
  }

  /** The dictionary at counter `writes`: the base's ids and the tail's terms of counters up to it. */
  at(writes: number): ViewDictionary { return new ViewDictionary(this, this.cut(writes)); }

  /** One past the highest id among the base and the tail's first `n` terms. */
  sizeAt(n: number): number { return n === 0 ? this.base.size : this.terms[n - 1]!.id + 1; }

  /** The id of `key` among the base and the tail's first `n` terms, or -1. */
  idOf(key: string, n: number): number {
    const id = this.base.idOf(key);
    if (id >= 0) return id;
    const at = this.byKey.get(key);
    return at !== undefined && at < n ? this.terms[at]!.id : -1;
  }

  /** The tail term of `id` among the first `n`, or `undefined`. */
  termAt(id: number, n: number): TailTerm | undefined {
    let a = 0;
    let b = n;
    while (a < b) { const m = (a + b) >>> 1; if (this.terms[m]!.id < id) a = m + 1; else b = m; }
    const t = this.terms[a];
    return a < n && t !== undefined && t.id === id ? t : undefined;
  }

  /** The id of the tail term among the first `n` that is the other form of `id`, or -1. */
  laterTwinOf(id: number, n: number): number {
    const at = this.laterTwin.get(id);
    return at !== undefined && at < n ? this.terms[at]!.id : NO_TWIN;
  }

  [inspect.custom](): string { return `DictionaryTail(${this.terms.length} terms past ${this.base.size})`; }
}

/** The subjects a view numbers past the base's: how many, and the number of a term and the term of a number among them. */
export interface SubjectsAt {
  /** How many new subjects the view numbers. */
  readonly count: number;
  /** The number of new subject `term` (from the base's count up), or -1. */
  sidOf(term: number): number;
  /** The term of new subject `sid`, or `undefined`. */
  termOf(sid: number): number | undefined;
}

/**
 * The subjects the writes after a base named that the base does not number (S13b2, design s13 §3b "A new subject"): each gets the next
 * number past the base's and the new ones before it, in the order the applies named them. Only grows; a view at W reads the ones named
 * at counters up to W ({@link NewSubjects.at}).
 */
export class NewSubjects {
  private readonly terms: number[] = [];
  private readonly writes: number[] = [];
  private readonly sids = new Map<number, number>();

  constructor(private readonly baseCount: number) {}

  get length(): number { return this.terms.length; }

  /** S13d: the terms of the first `n` new subjects, in number order: the subjects a fold numbers past the base's (`fold.ts`). */
  termsUpTo(n: number): number[] { return this.terms.slice(0, n); }

  /** The number of new subject `term`, given one when it has none (named at counter `writes`). */
  numbered(term: number, writes: number): number {
    const held = this.sids.get(term);
    if (held !== undefined) return held;
    const sid = this.baseCount + this.terms.length;
    this.terms.push(term);
    this.writes.push(writes);
    this.sids.set(term, sid);
    return sid;
  }

  /** The new subjects named at counters up to `writes`. */
  at(writes: number): SubjectsAt {
    let a = 0;
    let b = this.writes.length;
    while (a < b) { const m = (a + b) >>> 1; if (this.writes[m]! <= writes) a = m + 1; else b = m; }
    const count = a;
    const end = this.baseCount + count;
    return {
      count,
      sidOf: (term) => { const sid = this.sids.get(term); return sid !== undefined && sid < end ? sid : -1; },
      termOf: (sid) => (sid >= this.baseCount && sid < end ? this.terms[sid - this.baseCount] : undefined),
    };
  }
}

/** The dictionary of a view at one counter: the base's for an id it holds, the tail's first `n` terms past it. */
export class ViewDictionary implements TermNames {
  /** `n`: how many of the tail's terms it reads (S13h3: a folded snapshot's carried tail terms, `tailTerms`). */
  constructor(readonly tail: DictionaryTail, readonly n: number) {}

  private get base(): TermDictionary { return this.tail.base; }

  get size(): number { return this.tail.sizeAt(this.n); }

  /** S13h3: the bytes of the base and of the tail's first `n` terms (a folded snapshot counts them). */
  get memoryBytes(): number { return this.base.memoryBytes + this.tail.bytesBetween(0, this.n); }

  keyOf(id: number): string | null { return id < this.base.size ? this.base.keyOf(id) : this.tail.termAt(id, this.n)?.key ?? null; }

  keySpan(id: number): KeySpan | null {
    if (id < this.base.size) return this.base.keySpan(id);
    const t = this.tail.termAt(id, this.n);
    return t === undefined ? null : { bytes: t.bytes, from: 0, to: t.bytes.length };
  }

  idOf(key: string): number { return this.tail.idOf(key, this.n); }

  termOf(id: number): RDF.Term {
    if (id < this.base.size) return this.base.termOf(id);
    const t = this.tail.termAt(id, this.n);
    if (t === undefined) throw new Error(`term ${id} is in no dictionary row: the snapshot and the dictionary disagree`);
    return toRdfJsTerm(termOfKey(t.key)) as RDF.Term;
  }

  kindOf(id: number): number { return id < this.base.size ? this.base.kindOf(id) : this.tail.termAt(id, this.n)?.kind ?? TERM_NONE; }

  languageOf(id: number): string { return id < this.base.size ? this.base.languageOf(id) : this.tail.termAt(id, this.n)?.language ?? ''; }

  datatypeOf(id: number): string { return id < this.base.size ? this.base.datatypeOf(id) : this.tail.termAt(id, this.n)?.datatype ?? ''; }

  twinOf(id: number): number {
    if (id < this.base.size) {
      const held = this.base.twinOf(id);
      return held >= 0 ? held : this.tail.laterTwinOf(id, this.n);
    }
    const t = this.tail.termAt(id, this.n);
    if (t === undefined) return NO_TWIN;
    return t.twin >= 0 ? t.twin : this.tail.laterTwinOf(id, this.n);
  }

  canonicalOf(id: number): number {
    const twin = this.twinOf(id);
    return twin >= 0 && twin < id ? twin : id;
  }

  /** The numeric or temporal literal of a tail term (its sort value and datatype), or `null`; an id the base holds is the base's to answer. */
  literalOf(id: number): ColumnLiteral | null { return id < this.base.size ? null : this.tail.termAt(id, this.n)?.literal ?? null; }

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

  [inspect.custom](): string { return `ViewDictionary(${this.n} tail terms past ${this.base.size})`; }
}
