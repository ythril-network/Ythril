/**
 * The star snapshot of one space: its stored triple index (`triple-index/store.ts`) held in memory as dense subject numbers, posting
 * bitmaps, forward lists and value columns (Q-961, slice S1; design "In-memory shape per member").
 *
 * ## The question it answers
 *
 * "Which subjects state (p, o), which objects does subject s have for p, and which subjects have a value of p in [lo, hi]?" asked of
 * memory instead of `rdf_quads`, for a reader with or without the files right.
 *
 * ## The shape
 *
 * - **Dense subject numbers** (`sid`): every subject of `rdf_quads` gets a number from 0, ordered by (characteristic set, first `rdf:type`,
 *   term id), so subjects of one shape sit together and their bitmaps compress into few chunks. `sidOf` (term id to sid) is an `Int32Array`
 *   over the subject term ids, `termOf` a `Uint32Array`.
 * - **Two layers**: K holds the rows some knowledge or link record states (`nK > 0`), F the rows only file records state (`nK = 0`,
 *   `nF > 0`). A statement is in exactly one layer. A reader names the files right once, in {@link StarSnapshot.read}; without it the F
 *   layer is never consulted, so no reader can leave the files right out.
 * - **Per layer and predicate**: a forward list in CSR form (the subjects that have p, sorted, an offset each, and their object ids sorted);
 *   per (p, o) the subjects as a {@link Bitmap} when at least {@link BITMAP_MIN_SUBJECTS} state it, else as sorted (o, sid) pairs (a bitmap
 *   is built from them on demand); per p with numeric or temporal literal objects a sorted value column of (value, sid), the temporal one in
 *   two: values written with a timezone, and values without one kept apart (their order against a zoned bound is not decided by their
 *   digits, `literal-values.ts`).
 * - **The literal table** (S4): every numeric and temporal literal of the dictionary by term id, its sort value and datatype, so the evaluator
 *   tests a numeric filter without decoding a term.
 * - **The dictionary** (S4b, `dictionary.ts`): every term of `<space>_rdf_terms` in flat arrays, with each literal's language and datatype,
 *   so a warm query reads nothing from the database. Its bytes are part of the snapshot's. A folded snapshot (S13h3, `fold.ts`) holds a
 *   base dictionary and the tail of terms the writes since that base inserted (`view-dictionary.ts`), until a fold compacts the tail.
 * - **Built on first use** (S4): per reader and predicate, the subjects that have it and the single-valued column a leaf hop reads (a
 *   predicate with two objects for some subject has none, and the hop reads the forward list).
 *
 * ## The load
 *
 * `rdf_quads` is read in pages of {@link PAGE_ROWS} rows by `_id` (each page one find bounded by its limit, never one unbounded find), with
 * a yield to the event loop between pages. Before the first page the caller's admission is asked with the row count (`limits.ts`, the
 * memory limit). Then `<space>_rdf_terms` is read the same way, after the admission was asked again with the dictionary's estimated
 * bytes; read after the statements, it holds every id they name (a term is written before the statements that use it). After the last
 * page, the state row is read again and a load that a rebuild swapped under is refused. S13c: a load the writes land under (the counter
 * read before the first page, S0, below the one read after the last, S1) is accepted only when the applies it heard from before its first
 * read cover every counter of (S0, S1] with no gap (`load-window.ts`); else it is refused as before. Its rows mix states (a page read before
 * a write, another after), so the snapshot records S1 as its counter (`seq`), S0 as {@link StarSnapshot.from} and the applies it heard
 * ({@link StarSnapshot.window}); its overlay lays those over it and offers views from S1 on, never below (`overlay.ts`). A state without a
 * counter records `null`, and one whose counter appeared or went while it loaded is refused.
 *
 * Building the lists yields to the event loop every {@link LOAD_SLICE_MS} inside a predicate too (S13c): a large predicate's two orders
 * are radix sorts in slices, so a load in flight holds a query back by one slice, not by a predicate's whole sort. S13d: the subjects'
 * numbering, the dictionary's rows and the layer counts yield too, and a page arrives in replies of about {@link PAGE_REPLY_BYTES} of
 * stored rows (S13d6), so a load of LUBM 10's size holds the event loop about 30 ms at most (111 ms before). A fold (`fold.ts`) builds its lists here too
 * ({@link listsFromOrdered}).
 *
 * ## What it prevents
 *
 * - **A file statement read without the files right**: the layer split and the one `read(files)` door above.
 * - **A shared structure changed by a reader**: bitmaps handed out are frozen, forward lists are handed out as copies (`objects`); the
 *   evaluator's view without the copy (`objectsView`, S4b) is shared and only read, as the single-valued columns are.
 * - **An unbounded read**: the paging above, and the admission before it.
 */
import type { Document } from 'mongodb';
import { col, asFilter } from '../../db/mongo.js';
import { yieldToEventLoop } from '../../util/yield-to-event-loop.js';
import { spaceCollection } from '../../db/space-collection.js';
import { readTripleIndexState } from '../triple-index/store.js';
import type { TermRow } from '../triple-index/terms.js';
import { Bitmap } from './bitmap.js';
import { statementLayer, LAYER, type StatementLayer } from './layer.js';
import { COLUMN_DATATYPES, literalValueOf, type LiteralValue, type ColumnLiteral } from './literal-values.js';
import { DictionaryBuilder, DICTIONARY_BYTES_PER_TERM, type TermDictionary, type TermNames } from './dictionary.js';
import type { TripleIndexApplied } from '../triple-index/applied.js';
import { LoadWindow } from './load-window.js';
import { inspect } from 'node:util';
import { performance } from 'node:perf_hooks';

/** Rows of `rdf_quads` one page reads. */
export const PAGE_ROWS = 10_000;
/**
 * Bytes of stored rows one reply of the store carries while a page is read (S13d6). The driver decodes a reply in one go, and once more
 * when command monitoring is on: a reply of 2 000 quads (128 KiB) took 13.6 ms of main-thread CPU at the median on an idle runner and
 * 122.3 ms with every host CPU booked. A reply of this size is an eighth of that.
 */
const PAGE_REPLY_BYTES = 16 * 1024;
/** The bytes of a row when the store gives no average: a quad's, the smallest the triple index writes (a 12-byte key, s, p, o, nK, nF). */
const PAGE_ROW_BYTES_UNKNOWN = 64;
/** Subjects of one (p, o) from which its subjects are kept as a bitmap; fewer are kept as pairs. */
export const BITMAP_MIN_SUBJECTS = 8;
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
/** The bytes a Map entry and a per-predicate object cost beyond their typed arrays (an estimate of V8's headers). */
const MAP_ENTRY_BYTES = 48;
const PREDICATE_OVERHEAD_BYTES = 512;
const NO_SID = -1;
const NO_TYPE = 0xffff_ffff;

/**
 * The state a snapshot was read from moved while it loaded in a way no overlay can bring to one state: a swap (two builds), a counter
 * value no apply this process heard named (S13c), a counter that appeared or went, or more applies than an overlay holds.
 */
export class SnapshotMoved extends Error {
  constructor(spaceId: string, why = 'was swapped') {
    super(`the triple index of space '${spaceId}' ${why} while its star snapshot loaded`);
    this.name = 'SnapshotMoved';
  }
}

/** The space has no triple index state row: nothing to load. */
export class NoTripleIndex extends Error {
  constructor(spaceId: string) {
    super(`space '${spaceId}' has no triple index to load a star snapshot from`);
    this.name = 'NoTripleIndex';
  }
}

/** A sorted (value, sid) column; {@link ValueColumn.between} answers the sids with a value in [lo, hi]. */
export interface RangeColumn {
  between(lo: number, hi: number): Bitmap;
  /** How many entries have a value in [lo, hi]: two binary searches, no bitmap built. */
  count(lo: number, hi: number): number;
}

/** The two halves of a temporal column: values with a timezone, and values without one. */
export interface TemporalColumn { zoned: RangeColumn; unzoned: RangeColumn }

class ValueColumn implements RangeColumn {
  constructor(readonly values: Float64Array, readonly sids: Uint32Array) {}

  static of(entries: Array<[number, number]>): ValueColumn | null {
    if (entries.length === 0) return null;
    entries.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    return new ValueColumn(Float64Array.from(entries, e => e[0]), Uint32Array.from(entries, e => e[1]));
  }

  between(lo: number, hi: number): Bitmap {
    if (!(lo <= hi)) return new Bitmap();
    const from = this.indexOf(lo, false);
    const to = this.indexOf(hi, true);
    // The sids of the range as a typed copy, sorted natively and made unique in place (a subject can hold two values in the range).
    const sids = this.sids.slice(from, to).sort();
    let n = 0;
    for (let i = 0; i < sids.length; i++) if (n === 0 || sids[n - 1] !== sids[i]) sids[n++] = sids[i]!;
    return Bitmap.fromSorted(sids.subarray(0, n));
  }

  count(lo: number, hi: number): number {
    return lo <= hi ? this.indexOf(hi, true) - this.indexOf(lo, false) : 0;
  }

  /** The first index whose value is not below `x`, or with `past` the first whose value is above it: a binary search. */
  private indexOf(x: number, past: boolean): number {
    let a = 0;
    let b = this.values.length;
    while (a < b) {
      const m = (a + b) >>> 1;
      const v = this.values[m]!;
      if (v < x || (past && v === x)) a = m + 1; else b = m;
    }
    return a;
  }

  bytes(): number { return this.values.byteLength + this.sids.byteLength; }
}

const unionColumn = (a: RangeColumn | null, b: RangeColumn | null): RangeColumn | null => {
  if (a === null) return b;
  if (b === null) return a;
  return { between: (lo, hi) => a.between(lo, hi).or(b.between(lo, hi)), count: (lo, hi) => a.count(lo, hi) + b.count(lo, hi) };
};

/** One predicate of one layer. */
export class PredicateLists {
  constructor(
    /** CSR: the subjects that have p (sorted), each one's objects at `objects[offsets[i] .. offsets[i + 1])`, sorted. */
    readonly fwdSids: Uint32Array, readonly fwdOffsets: Uint32Array, readonly fwdObjects: Uint32Array,
    /** The (p, o) with many subjects. */
    readonly bitmaps: Map<number, Bitmap>,
    /** The (p, o) with few subjects: pairs sorted by (o, sid). */
    readonly smallObjects: Uint32Array, readonly smallSids: Uint32Array,
    readonly numeric: ValueColumn | null, readonly zoned: ValueColumn | null, readonly unzoned: ValueColumn | null,
  ) {}

  objects(sid: number): Uint32Array { return this.view(sid).slice(); }

  /** The objects of `sid` as a view of the shared list: never write into it. */
  view(sid: number): Uint32Array {
    let a = 0;
    let b = this.fwdSids.length;
    while (a < b) { const m = (a + b) >>> 1; if (this.fwdSids[m]! < sid) a = m + 1; else b = m; }
    if (a >= this.fwdSids.length || this.fwdSids[a] !== sid) return NO_OBJECTS;
    return this.fwdObjects.subarray(this.fwdOffsets[a]!, this.fwdOffsets[a + 1]!);
  }

  subjects(o: number): Bitmap | null {
    const bm = this.bitmaps.get(o);
    if (bm) return bm;
    let a = 0;
    let b = this.smallObjects.length;
    while (a < b) { const m = (a + b) >>> 1; if (this.smallObjects[m]! < o) a = m + 1; else b = m; }
    const out: number[] = [];
    for (let i = a; i < this.smallObjects.length && this.smallObjects[i] === o; i++) out.push(this.smallSids[i]!);
    return out.length === 0 ? null : Bitmap.fromSorted(out).freeze();
  }

  bytes(): number {
    let n = PREDICATE_OVERHEAD_BYTES + this.fwdSids.byteLength + this.fwdOffsets.byteLength + this.fwdObjects.byteLength
      + this.smallObjects.byteLength + this.smallSids.byteLength;
    for (const bm of this.bitmaps.values()) n += MAP_ENTRY_BYTES + bm.memoryBytes();
    for (const c of [this.numeric, this.zoned, this.unzoned]) if (c) n += c.bytes();
    return n;
  }
}

/** The lists of one layer, by predicate. */
export type Layer = Map<number, PredicateLists>;

/** What a reader with or without the files right reads of a snapshot. */
export interface SnapshotRead {
  /** The sids that state (p, o): frozen, shared; never add to or remove from it. */
  subjects(p: number, o: number): Bitmap;
  /** The object ids of (sid, p), ascending, each once: a copy. */
  objects(sid: number, p: number): Uint32Array;
  /**
   * The object ids of (sid, p) as {@link SnapshotRead.objects} gives them, without the copy where one layer holds them (S4b: the
   * evaluator binds a row per object): shared, so never write into it.
   */
  objectsView(sid: number, p: number): Uint32Array;
  /** The numeric column of p, or `null` when p has no numeric literal object. */
  numeric(p: number): RangeColumn | null;
  /** The temporal column of p, or `null` when p has no temporal literal object. */
  temporal(p: number): TemporalColumn | null;
  /** The sids that have p at all: frozen, shared. */
  subjectsWith(p: number): Bitmap;
  /** Every statement of p as parallel arrays, by sid then object: copies. */
  pairs(p: number): { sids: Uint32Array; objects: Uint32Array };
  /**
   * The single-valued column of p (S4, leaf hops): at a sid, its one object id plus one, or 0 when it has none; `null` when some subject has
   * two objects of p, so the forward list must be read. Built on first use per predicate and reader, then shared: never write into it.
   */
  single(p: number): Uint32Array | null;
}

/**
 * What a star answer reads of one space at one write counter (S13b1): a loaded {@link StarSnapshot}, or the snapshot patched by the writes
 * after it (`view.ts`). The evaluator, `rank.ts` and the door read only this, so no step reads the base where the writes changed it.
 */
export interface StarView {
  readonly spaceId: string;
  readonly buildId: string | null;
  /** The write counter the view stands at (a snapshot's: the one it was loaded at). */
  readonly seq: number | null;
  /** The loaded snapshot under the view (a snapshot's own self): what is kept per snapshot (rank columns, compiled filters) is kept on it. */
  readonly base: StarSnapshot;
  /** The dictionary at the view's counter (S13b2: the base's, with a tail of the terms the writes after it inserted). */
  readonly dictionary: TermNames;
  /** Subjects with a dense number at the view's counter (S13b2: the base's, then the new ones past them): what a bitset over sids is sized by. */
  readonly subjectCount: number;
  sidOf(termId: number): number;
  termOf(sid: number): number;
  statements(files: boolean): number;
  literalOf(termId: number): ColumnLiteral | null;
  numericValueOf(termId: number): number;
  columnDatatypeOf(termId: number): string | null;
  read(files: boolean): SnapshotRead;
  /** Whether the base's rank column of `p` holds at this view: no write since the base changed a statement of `p`. */
  rankable(p: number): boolean;
}

/** A numeric or temporal literal of the dictionary, with its datatype (spelled in `literal-values.ts`). */
export type { ColumnLiteral };

/**
 * The numeric and temporal literals of the dictionary by term id, as parallel arrays, with each term id's place in them (S4b: a filter
 * reads a literal per row, so the lookup is one array read, not a search).
 */
export class LiteralTable {
  private constructor(private readonly at: Int32Array, private readonly values: Float64Array, private readonly datatypes: Uint8Array,
    private readonly kinds: Uint8Array) {}

  /** The table of `values`, for term ids below `size`. */
  static of(values: ReadonlyMap<number, ColumnLiteral>, size: number): LiteralTable {
    // A counted fill: a typed array made from an iterator walks it through the iterator protocol, far slower (S13d2).
    const ids = new Uint32Array(values.size);
    let filled = 0;
    for (const id of values.keys()) ids[filled++] = id;
    ids.sort();
    const at = new Int32Array(size).fill(NO_LITERAL);
    const vs = new Float64Array(ids.length);
    const dts = new Uint8Array(ids.length);
    const kinds = new Uint8Array(ids.length);
    ids.forEach((id, i) => {
      const v = values.get(id)!;
      at[id] = i;
      vs[i] = v.value;
      dts[i] = COLUMN_DATATYPES.indexOf(v.datatype);
      kinds[i] = v.kind === 'numeric' ? LITERAL_NUMERIC : v.zoned ? LITERAL_ZONED : LITERAL_UNZONED;
    });
    return new LiteralTable(at, vs, dts, kinds);
  }

  /** S13d: this table and the literals `more` (term ids past its own), for term ids below `size`; itself when `more` is empty. */
  extended(more: ReadonlyArray<readonly [number, ColumnLiteral]>, size: number): LiteralTable {
    if (more.length === 0) return this;
    const n = this.values.length;
    const at = new Int32Array(Math.max(size, this.at.length)).fill(NO_LITERAL);
    at.set(this.at);
    const vs = new Float64Array(n + more.length);
    vs.set(this.values);
    const dts = new Uint8Array(n + more.length);
    dts.set(this.datatypes);
    const kinds = new Uint8Array(n + more.length);
    kinds.set(this.kinds);
    more.forEach(([id, v], i) => {
      at[id] = n + i;
      vs[n + i] = v.value;
      dts[n + i] = COLUMN_DATATYPES.indexOf(v.datatype);
      kinds[n + i] = v.kind === 'numeric' ? LITERAL_NUMERIC : v.zoned ? LITERAL_ZONED : LITERAL_UNZONED;
    });
    return new LiteralTable(at, vs, dts, kinds);
  }

  get(id: number): ColumnLiteral | null {
    const a = id >= 0 && id < this.at.length ? this.at[id]! : NO_LITERAL;
    if (a === NO_LITERAL) return null;
    const datatype = COLUMN_DATATYPES[this.datatypes[a]!]!;
    const kind = this.kinds[a]!;
    return kind === LITERAL_NUMERIC ? { kind: 'numeric', value: this.values[a]!, datatype }
      : { kind: 'temporal', value: this.values[a]!, zoned: kind === LITERAL_ZONED, datatype };
  }

  /** The value of numeric literal `id`, or `NaN` for any other term; nothing is allocated. */
  numericValue(id: number): number {
    const a = id >= 0 && id < this.at.length ? this.at[id]! : NO_LITERAL;
    return a === NO_LITERAL || this.kinds[a] !== LITERAL_NUMERIC ? NaN : this.values[a]!;
  }

  /** The datatype of numeric or temporal literal `id`, or `null` for any other term. */
  datatype(id: number): string | null {
    const a = id >= 0 && id < this.at.length ? this.at[id]! : NO_LITERAL;
    return a === NO_LITERAL ? null : COLUMN_DATATYPES[this.datatypes[a]!]!;
  }

  bytes(): number { return this.at.byteLength + this.values.byteLength + this.datatypes.byteLength + this.kinds.byteLength; }
}
const NO_LITERAL = -1;
const LITERAL_NUMERIC = 0;
const LITERAL_ZONED = 1;
const LITERAL_UNZONED = 2;

/** No objects: shared, never written. */
const NO_OBJECTS = new Uint32Array(0);
const EMPTY_COLUMN: RangeColumn ={ between: () => new Bitmap(), count: () => 0 };
const EMPTY = new Bitmap().freeze();

/** Whether the sorted `objects` hold `o`: a binary search. */
function holds(objects: Uint32Array | undefined, o: number): boolean {
  if (objects === undefined) return false;
  let a = 0;
  let b = objects.length;
  while (a < b) { const m = (a + b) >>> 1; if (objects[m]! < o) a = m + 1; else b = m; }
  return a < objects.length && objects[a] === o;
}

/** The in-memory snapshot of one space's stored triple index (the module docblock gives the shape). */
export class StarSnapshot implements StarView {
  constructor(
    readonly spaceId: string,
    /** The build the state named when the load read it (`null`: an index no rebuild wrote). */
    readonly buildId: string | null,
    /** The state's write counter when the load read it, or `null` when the state carries none. */
    readonly seq: number | null,
    /** Rows of `rdf_quads` the load read. */
    readonly rowsRead: number,
    /** Milliseconds the load took. */
    readonly loadMs: number,
    private readonly sidOfTerm: Int32Array,
    private readonly termOfSid: Uint32Array,
    private readonly k: Layer,
    private readonly f: Layer,
    private readonly counts: { k: number; f: number },
    private readonly literals: LiteralTable,
    /**
     * The space's term dictionary, in memory: constants, filter terms and names are read from it. A load's is whole; a fold's (S13h3) may
     * be a base with the tail it carries.
     */
    readonly dictionary: TermDictionary | import('./view-dictionary.js').ViewDictionary,
    /**
     * S13c: the counter the load read before its first page; below {@link StarSnapshot.seq} when writes landed under it, so its rows hold
     * no one state until the overlay laid {@link StarSnapshot.window} over them (no view below `seq` is offered).
     */
    readonly from: number | null = seq,
    /** S13c: the committed applies the load heard past {@link StarSnapshot.from}, in order: the overlay takes them first. */
    readonly window: readonly TripleIndexApplied[] = [],
    /** S13d: the counter of the snapshot this one was folded from (`fold.ts`), or `null` for a load. */
    readonly foldedFrom: number | null = null,
  ) {
    let n = sidOfTerm.byteLength + termOfSid.byteLength + literals.bytes() + dictionary.memoryBytes;
    for (const layer of [k, f]) for (const lists of layer.values()) n += MAP_ENTRY_BYTES + lists.bytes();
    this.bytes = n;
  }

  /** The bytes the snapshot holds, measured over its structures after the load. */
  readonly bytes: number;

  /** S13h3: how many tail terms its dictionary carries past its base (0 for a load and after a compaction). */
  get tailTerms(): number { return 'tail' in this.dictionary ? this.dictionary.n : 0; }

  /** How many subjects have a dense number. */
  get subjectCount(): number { return this.termOfSid.length; }

  /** The dense number of the subject with term id `termId`, or -1 when it is no subject. */
  sidOf(termId: number): number {
    return termId >= 0 && termId < this.sidOfTerm.length ? this.sidOfTerm[termId]! : NO_SID;
  }

  /** The term id of the subject numbered `sid`. */
  termOf(sid: number): number {
    const t = this.termOfSid[sid];
    if (t === undefined) throw new RangeError(`the star snapshot of '${this.spaceId}' has no subject numbered ${sid}`);
    return t;
  }

  /** How many statements a reader with (`files`) or without the files right reads. */
  statements(files: boolean): number { return this.counts.k + (files ? this.counts.f : 0); }

  /** A snapshot is its own base. */
  get base(): StarSnapshot { return this; }

  /** One line: an assertion or a log that prints a snapshot never prints its structures. */
  [inspect.custom](): string {
    return `StarSnapshot(${this.spaceId} at ${String(this.seq)}${this.from === this.seq ? '' : ` from ${String(this.from)}`}, ${this.subjectCount} subjects, ${this.counts.k + this.counts.f} statements, ${this.bytes} bytes)`;
  }

  /** S13d: how many term ids the subject index covers (one past the highest subject's term id). */
  get subjectIndexSize(): number { return this.sidOfTerm.length; }

  /** S13d: the lists of predicate `p` in layer `layer` (`k` or `f`), or `undefined`: what a fold shares or rebuilds; never written. */
  listsAt(layer: 'k' | 'f', p: number): PredicateLists | undefined { return (layer === 'k' ? this.k : this.f).get(p); }

  /** S13d: the structures a fold builds the next snapshot from (`fold.ts`); shared, never written. */
  foldParts(): { sidOfTerm: Int32Array; termOfSid: Uint32Array; k: ReadonlyMap<number, PredicateLists>; f: ReadonlyMap<number, PredicateLists>;
    counts: { readonly k: number; readonly f: number }; literals: LiteralTable } {
    return { sidOfTerm: this.sidOfTerm, termOfSid: this.termOfSid, k: this.k, f: this.f, counts: this.counts, literals: this.literals };
  }

  /** Every rank column of a snapshot holds at its own counter. */
  rankable(_p: number): boolean { return true; }

  /** The layer statement (subject `sid`, `p`, `o`) is in (S13b1: the write overlay asks it once per statement an apply touched). */
  layerOf(sid: number, p: number, o: number): StatementLayer {
    if (holds(this.k.get(p)?.view(sid), o)) return LAYER.K;
    if (holds(this.f.get(p)?.view(sid), o)) return LAYER.F;
    return LAYER.NONE;
  }

  /** The numeric or temporal literal with term id `termId` (its sort value and datatype), or `null` for any other term. */
  literalOf(termId: number): ColumnLiteral | null { return this.literals.get(termId); }

  /** The value of the numeric literal with term id `termId`, or `NaN` for any other term (no object is made: a filter reads it per row). */
  numericValueOf(termId: number): number { return this.literals.numericValue(termId); }

  /** The datatype of the numeric or temporal literal with term id `termId`, or `null` for any other term. */
  columnDatatypeOf(termId: number): string | null { return this.literals.datatype(termId); }

  /** Columns built on first use (the single-valued columns, the subjects of a predicate), keyed by reader and predicate. */
  private readonly built = new Map<string, Uint32Array | Bitmap | null>();

  /** The reads of a caller with (`files: true`) or without the files right: without it, only the K layer is read. */
  read(files: boolean): SnapshotRead {
    const layers = files ? [this.k, this.f] : [this.k];
    return {
      subjects: (p, o) => {
        let out: Bitmap | null = null;
        for (const layer of layers) {
          const got = layer.get(p)?.subjects(o) ?? null;
          if (got !== null) out = out === null ? got : out.or(got).freeze();
        }
        return out ?? EMPTY;
      },
      objects: (sid, p) => {
        const parts = layers.map(layer => layer.get(p)?.objects(sid) ?? new Uint32Array(0)).filter(a => a.length > 0);
        if (parts.length <= 1) return parts[0] ?? new Uint32Array(0);
        const all = new Uint32Array(parts.reduce((n, a) => n + a.length, 0));
        let at = 0;
        for (const a of parts) { all.set(a, at); at += a.length; }
        return all.sort();
      },
      objectsView: (sid, p) => {
        const k = this.k.get(p)?.view(sid) ?? NO_OBJECTS;
        if (!files) return k;
        const f = this.f.get(p)?.view(sid) ?? NO_OBJECTS;
        if (f.length === 0) return k;
        if (k.length === 0) return f;
        const all = new Uint32Array(k.length + f.length);
        all.set(k);
        all.set(f, k.length);
        return all.sort();
      },
      numeric: (p) => layers.map(layer => layer.get(p)?.numeric ?? null).reduce(unionColumn, null),
      temporal: (p) => {
        const zoned = layers.map(layer => layer.get(p)?.zoned ?? null).reduce(unionColumn, null);
        const unzoned = layers.map(layer => layer.get(p)?.unzoned ?? null).reduce(unionColumn, null);
        return zoned === null && unzoned === null ? null : { zoned: zoned ?? EMPTY_COLUMN, unzoned: unzoned ?? EMPTY_COLUMN };
      },
      subjectsWith: (p) => {
        const key = `s${files ? 'F' : 'K'}${p}`;
        const hit = this.built.get(key);
        if (hit instanceof Bitmap) return hit;
        let out = EMPTY;
        for (const layer of layers) {
          const lists = layer.get(p);
          if (lists) out = out.or(Bitmap.fromSorted(lists.fwdSids));
        }
        out.freeze();
        this.built.set(key, out);
        return out;
      },
      pairs: (p) => {
        const parts = layers.map(layer => layer.get(p)).filter((l): l is PredicateLists => l !== undefined);
        const n = parts.reduce((sum, l) => sum + l.fwdObjects.length, 0);
        const order: Array<[number, number]> = [];
        for (const l of parts) {
          for (let i = 0; i < l.fwdSids.length; i++) for (let j = l.fwdOffsets[i]!; j < l.fwdOffsets[i + 1]!; j++) order.push([l.fwdSids[i]!, l.fwdObjects[j]!]);
        }
        if (parts.length > 1) order.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const sids = new Uint32Array(n);
        const objects = new Uint32Array(n);
        order.forEach(([s, o], i) => { sids[i] = s; objects[i] = o; });
        return { sids, objects };
      },
      single: (p) => {
        const key = `1${files ? 'F' : 'K'}${p}`;
        const hit = this.built.get(key);
        if (hit !== undefined) return hit instanceof Bitmap ? null : hit;
        const column = new Uint32Array(this.subjectCount);
        let single = true;
        for (const layer of layers) {
          const l = layer.get(p);
          if (!l) continue;
          for (let i = 0; i < l.fwdSids.length && single; i++) {
            const sid = l.fwdSids[i]!;
            if (l.fwdOffsets[i + 1]! - l.fwdOffsets[i]! > 1 || column[sid] !== 0) single = false;
            else column[sid] = l.fwdObjects[l.fwdOffsets[i]!]! + 1;
          }
        }
        const out = single ? column : null;
        this.built.set(key, out);
        return out;
      },
    };
  }
}

/** A row column's first capacity, and the factor it grows by when full. */
const U32_FIRST_CAPACITY = 1_024;
const U32_GROWTH = 2;
/** A growable column of uint32 values. */
class U32 {
  data = new Uint32Array(U32_FIRST_CAPACITY);
  length = 0;
  push(x: number): void {
    if (this.length === this.data.length) { const grown = new Uint32Array(this.data.length * U32_GROWTH); grown.set(this.data); this.data = grown; }
    this.data[this.length++] = x;
  }
}

interface QuadRow { _id: unknown; s: number; p: number; o: number; nK: number; nF: number }

/** How a load asks its admission (`limits.ts`); a refusal throws. */
export interface SnapshotAdmission {
  /** Asked with the row count of `rdf_quads` before its first row is read. */
  rows(rows: number): void;
  /** Asked with the dictionary's estimated bytes before its first row is read. */
  dictionary(bytes: number): void;
}

export interface SnapshotLoadOptions {
  /** Rows per page; {@link PAGE_ROWS} when absent. */
  pageRows?: number;
  /**
   * For the specs (S13c): awaited after each page of `rdf_quads` was taken and before the next is read, with the pages read so far, so a
   * write can land between two pages.
   */
  betweenPages?: (pages: number) => Promise<void>;
}

/** The longest a load builds its order and lists before it yields to the event loop (S13c). */
export const LOAD_SLICE_MS = 4;
/** Steps of a loop between two looks at the clock. */
const SLICE_CHECK_EVERY = 4_096;
/** The bits of one radix pass, and from how many rows a radix sort replaces the native one (below it, the buckets cost more). */
const RADIX_BITS = 16;
/** The bits of a key a radix sort orders (a uint32). */
const KEY_BITS = 32;
const RADIX_MIN_ROWS = 16_384;

/**
 * The time a load (or a fold, `fold.ts`) has run since it last yielded: each loop counts its steps, and awaits {@link Slicer.pause} when
 * {@link Slicer.due}. It sums the time from each resume to the next pause ({@link Slicer.busyMs}, S13h0): the main thread's time inside
 * the slices, so a fold's wall time less it is the time others ran.
 */
export class Slicer {
  private since = performance.now();
  private steps = 0;
  private busy = 0;
  /** The milliseconds spent inside slices so far: each from its resume to the next pause, the running one included. */
  get busyMs(): number { return this.busy + performance.now() - this.since; }
  /** Count `n` steps; true when the slice is spent. */
  due(n = 1): boolean {
    this.steps += n;
    if (this.steps < SLICE_CHECK_EVERY) return false;
    this.steps = 0;
    return performance.now() - this.since >= LOAD_SLICE_MS;
  }
  async pause(): Promise<void> {
    this.busy += performance.now() - this.since;
    await yieldToEventLoop();
    this.since = performance.now();
  }
}

/**
 * The positions 0 .. `m` - 1 in order, filled a slice at a time. `Uint32Array.from(x.keys())` walks an iterator in one go, which no slice
 * cuts: the order of LUBM 10's largest predicate held the event loop 55.7 ms that way during a load (S13d2).
 */
async function identityOrder(m: number, slicer: Slicer): Promise<Uint32Array> {
  const out = new Uint32Array(m);
  for (let i = 0; i < m; i++) {
    out[i] = i;
    if (slicer.due()) await slicer.pause();
  }
  return out;
}

/**
 * `order` (positions) sorted by `key[position]`, ascending, ties kept in their order: a radix sort of {@link RADIX_BITS} bits a pass, a
 * pass only while the largest key has bits left, yielding a slice at a time. `order` is left as it was.
 */
async function sortedByKey(order: Uint32Array, key: Uint32Array, slicer: Slicer): Promise<Uint32Array> {
  const buckets = 1 << RADIX_BITS;
  let max = 0;
  for (let i = 0; i < order.length; i++) {
    if (key[order[i]!]! > max) max = key[order[i]!]!;
    if (slicer.due()) await slicer.pause();
  }
  let src: Uint32Array = order;
  let dst: Uint32Array = new Uint32Array(order.length);
  for (let shift = 0; shift < KEY_BITS &&(shift === 0 || max >>> shift !== 0); shift += RADIX_BITS) {
    const at = new Uint32Array(buckets + 1);
    for (let i = 0; i < src.length; i++) {
      at[((key[src[i]!]! >>> shift) & (buckets - 1)) + 1]!++;
      if (slicer.due()) await slicer.pause();
    }
    for (let b = 0; b < buckets; b++) at[b + 1]! += at[b]!;
    for (let i = 0; i < src.length; i++) {
      const pos = src[i]!;
      dst[at[(key[pos]! >>> shift) & (buckets - 1)]!++] = pos;
      if (slicer.due()) await slicer.pause();
    }
    [src, dst] = [dst, src === order ? new Uint32Array(order.length) : src];
  }
  return src;
}

/**
 * Load the star snapshot of `spaceId` from its stored triple index, after `admit` accepted its row count. Throws {@link NoTripleIndex}
 * for a space with no index state, {@link SnapshotMoved} when a rebuild swapped the index during the load or the applies it heard do not
 * cover the counters its writes raised (S13c), and whatever `admit` throws.
 */
export async function loadStarSnapshot(spaceId: string, admit: SnapshotAdmission, opts: SnapshotLoadOptions = {}): Promise<StarSnapshot> {
  const started = Date.now();
  const pageRows = opts.pageRows ?? PAGE_ROWS;
  if (!Number.isSafeInteger(pageRows) || pageRows < 1) throw new RangeError(`a page holds at least one row, not ${String(pageRows)}`);
  // S13c: heard from before the state row is read, so every apply committed after the counter read there is in the window.
  const heard = new LoadWindow(spaceId);
  try {
    return await loadHearing(spaceId, admit, pageRows, opts, heard, started);
  } finally {
    heard.close();
  }
}

/** The counter of a state row's `writes`: a row without one (written before the counter existed) has `null`, never a number. */
const counterOf = (writes: unknown): number | null => (typeof writes === 'number' ? writes : null);

async function loadHearing(spaceId: string, admit: SnapshotAdmission, pageRows: number, opts: SnapshotLoadOptions, heard: LoadWindow,
  started: number): Promise<StarSnapshot> {
  const state = await readTripleIndexState(spaceId);
  if (state === null) throw new NoTripleIndex(spaceId);
  const quads = spaceCollection(spaceId, 'rdfQuads');
  admit.rows(await col<QuadRow>(quads).estimatedDocumentCount());

  // The rows, in `_id` order: subject, then predicate, then object, each ascending.
  const s = new U32();
  const p = new U32();
  const o = new U32();
  const layerOf: number[] = [];
  let rowsRead = 0;
  let pages = 0;
  await eachPageByRawId<QuadRow>(quads, {}, { _id: 1, s: 1, p: 1, o: 1, nK: 1, nF: 1 }, pageRows, async (page) => {
    for (const row of page) {
      rowsRead++;
      const layer = statementLayer(row.nK, row.nF);
      if (layer === LAYER.NONE) continue;
      s.push(row.s); p.push(row.p); o.push(row.o); layerOf.push(layer);
    }
    await opts.betweenPages?.(++pages);
  });
  admit.dictionary(await dictionaryEstimate(spaceId));
  const slicer = new Slicer();
  const dictionary = await loadDictionary(spaceId, pageRows, slicer);
  const after = await readTripleIndexState(spaceId);
  if ((after?.buildId ?? null) !== (state.buildId ?? null)) throw new SnapshotMoved(spaceId);
  // S13c: a counter that moved is no refusal by itself. The rows then mix the states of (S0, S1]; the snapshot is accepted only when the
  // applies heard cover every counter between, each the absolute post-state its overlay lays over the rows (`load-window.ts`).
  const s0 = counterOf(state.writes);
  const s1 = counterOf(after?.writes);
  if (s0 === null || s1 === null) {
    if (s0 !== s1) throw new SnapshotMoved(spaceId, 'gained or lost its write counter');
  } else if (s1 !== s0 && !(await heard.covers(s0, s1))) {
    throw new SnapshotMoved(spaceId, `moved from write ${s0} to ${s1} past the applies this process heard`);
  }

  const typeId = dictionary.idOf(`I${RDF_TYPE}`);
  const values = literalValues(dictionary);
  const n = s.length;

  // S13d: every loop over the rows or the subjects below yields within a slice (LUBM 10's load held the event loop 111 ms between its
  // last page and its first list, numbering its subjects in one go).
  // Subjects in `_id` order, each with its rows [start, end): its characteristic set and first type.
  const subjects: number[] = [];
  const starts: number[] = [];
  for (let i = 0; i < n; i++) {
    if (i === 0 || s.data[i] !== s.data[i - 1]) { subjects.push(s.data[i]!); starts.push(i); }
    if (slicer.due()) await slicer.pause();
  }
  starts.push(n);
  // Each subject's characteristic set, as the index of its text among the distinct ones.
  const signatureOf = new Uint32Array(subjects.length);
  const distinct = new Map<string, number>();
  const firstType = new Uint32Array(subjects.length).fill(NO_TYPE);
  for (let j = 0; j < subjects.length; j++) {
    const preds: number[] = [];
    for (let i = starts[j]!; i < starts[j + 1]!; i++) {
      const pi = p.data[i]!;
      if (preds[preds.length - 1] !== pi) preds.push(pi);
      if (pi === typeId && o.data[i]! < firstType[j]!) firstType[j] = o.data[i]!;
    }
    const sig = preds.join(',');
    let at = distinct.get(sig);
    if (at === undefined) { at = distinct.size; distinct.set(sig, at); }
    signatureOf[j] = at;
    if (slicer.due(starts[j + 1]! - starts[j]!)) await slicer.pause();
  }
  const compareSignature = (a: string, b: string): number => {
    const x = a.split(',').map(Number);
    const y = b.split(',').map(Number);
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return x.length - y.length;
  };
  // The rank of each distinct characteristic set in signature order, by its index.
  const csRankOf = new Uint32Array(distinct.size);
  [...distinct.keys()].sort(compareSignature).forEach((sig, rank) => { csRankOf[distinct.get(sig)!] = rank; });
  const order = await subjectOrder();
  const termOfSid = new Uint32Array(order.length);
  const maxSubject = subjects.length === 0 ? -1 : subjects[subjects.length - 1]!;
  const sidOfTerm = new Int32Array(maxSubject + 1).fill(NO_SID);
  for (let sid = 0; sid < order.length; sid++) {
    const term = subjects[order[sid]!]!;
    termOfSid[sid] = term;
    sidOfTerm[term] = sid;
    if (slicer.due()) await slicer.pause();
  }

  const counts = { k: 0, f: 0 };
  for (let i = 0; i < layerOf.length; i++) {
    if (layerOf[i] === LAYER.K) counts.k++; else counts.f++;
    if (slicer.due()) await slicer.pause();
  }
  const k = await buildLayer(LAYER.K);
  const f = await buildLayer(LAYER.F);
  // Taken last: the applies heard while the lists were built are the overlay's too (more than the engine's recent list keeps).
  if (heard.spent) throw new SnapshotMoved(spaceId, 'took more writes than an overlay holds');
  return new StarSnapshot(spaceId, state.buildId ?? null, s1, rowsRead, Date.now() - started,
    sidOfTerm, termOfSid, k, f, counts, LiteralTable.of(values, dictionary.size), dictionary, s0, s0 === null ? [] : heard.after(s0));

  /** The subjects (indexes into `subjects`) by characteristic set, then first type, then term id. */
  async function subjectOrder(): Promise<Uint32Array> {
    const byTerm = await identityOrder(subjects.length, slicer);
    const rank = new Uint32Array(subjects.length);
    for (let j = 0; j < subjects.length; j++) {
      rank[j] = csRankOf[signatureOf[j]!]!;
      if (slicer.due()) await slicer.pause();
    }
    if (subjects.length < RADIX_MIN_ROWS) return byTerm.sort((a, b) => rank[a]! - rank[b]! || firstType[a]! - firstType[b]! || subjects[a]! - subjects[b]!);
    // `subjects` is in term order already: two sorts that keep ties' order, the last by the first key.
    return sortedByKey(await sortedByKey(byTerm, firstType, slicer), rank, slicer);
  }

  /** The lists of every predicate of one layer. */
  async function buildLayer(layer: number): Promise<Layer> {
    const byPredicate = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      if (slicer.due()) await slicer.pause();
      if (layerOf[i] !== layer) continue;
      const pi = p.data[i]!;
      let rows = byPredicate.get(pi);
      if (!rows) { rows = []; byPredicate.set(pi, rows); }
      rows.push(i);
    }
    const out: Layer = new Map();
    for (const [pi, rows] of byPredicate) {
      out.set(pi, await listsOf(Uint32Array.from(rows)));
      await slicer.pause();
    }
    return out;
  }

  /** One predicate's lists over its rows (indexes into the row columns, in `_id` order). */
  async function listsOf(rows: Uint32Array): Promise<PredicateLists> {
    const m = rows.length;
    // By position in `rows`: each row's subject number and object.
    const sidAt = new Uint32Array(m);
    const objAt = new Uint32Array(m);
    for (let at = 0; at < m; at++) {
      sidAt[at] = sidOfTerm[s.data[rows[at]!]!]!;
      objAt[at] = o.data[rows[at]!]!;
      if (slicer.due()) await slicer.pause();
    }
    const positions = await identityOrder(m, slicer);
    // In `_id` order a subject's rows are together with their objects ascending: ordered by subject number, they are in (sid, o) order.
    const fwd = m < RADIX_MIN_ROWS ? positions.sort((a, b) => sidAt[a]! - sidAt[b]! || objAt[a]! - objAt[b]!) : await sortedByKey(positions, sidAt, slicer);
    const sids = new Uint32Array(m);
    const objects = new Uint32Array(m);
    for (let at = 0; at < m; at++) {
      sids[at] = sidAt[fwd[at]!]!;
      objects[at] = objAt[fwd[at]!]!;
      if (slicer.due()) await slicer.pause();
    }
    return listsFromOrdered(sids, objects, (obj) => values.get(obj) ?? null, slicer);
  }
}

/**
 * One predicate's lists over its statements given in (sid, o) order, each once (`sids[i]`, `objects[i]`): the forward list as they come,
 * the (p, o) subjects and value columns from their (o, sid) order. `literalOf` answers an object's number or time. The load and the
 * fold (`fold.ts`) build every list here, so a list has one shape whichever made it.
 */
export async function listsFromOrdered(sids: Uint32Array, objects: Uint32Array, literalOf: (o: number) => LiteralValue | null, slicer: Slicer): Promise<PredicateLists> {
  const m = sids.length;
  const positions = await identityOrder(m, slicer);
  // The (sid, o) order ordered by object, ties kept, is (o, sid). Each statement is once in a layer, so the order is total.
  const back = m < RADIX_MIN_ROWS ? positions.sort((a, b) => objects[a]! - objects[b]! || sids[a]! - sids[b]!) : await sortedByKey(positions, objects, slicer);
  // Forward: by (sid, o).
  const fwdSids: number[] = [];
  const fwdOffsets: number[] = [];
  for (let at = 0; at < m; at++) {
    if (fwdSids[fwdSids.length - 1] !== sids[at]) { fwdSids.push(sids[at]!); fwdOffsets.push(at); }
    if (slicer.due()) await slicer.pause();
  }
  fwdOffsets.push(m);
  // Backward: by (o, sid); a run of many subjects is a bitmap, a short one stays pairs.
  const bitmaps = new Map<number, Bitmap>();
  const smallObjects: number[] = [];
  const smallSids: number[] = [];
  const numeric: Array<[number, number]> = [];
  const zoned: Array<[number, number]> = [];
  const unzoned: Array<[number, number]> = [];
  for (let at = 0; at < m;) {
    const obj = objects[back[at]!]!;
    let end = at;
    while (end < m && objects[back[end]!] === obj) end++;
    const run = new Uint32Array(end - at);
    for (let x = at; x < end; x++) run[x - at] = sids[back[x]!]!;
    if (run.length >= BITMAP_MIN_SUBJECTS) bitmaps.set(obj, Bitmap.fromSorted(run).freeze());
    else for (const sid of run) { smallObjects.push(obj); smallSids.push(sid); }
    const v = literalOf(obj);
    if (v !== null) {
      const into = v.kind === 'numeric' ? numeric : v.zoned ? zoned : unzoned;
      for (const sid of run) into.push([v.value, sid]);
    }
    if (slicer.due(end - at)) await slicer.pause();
    at = end;
  }
  return new PredicateLists(Uint32Array.from(fwdSids), Uint32Array.from(fwdOffsets), objects, bitmaps,
    Uint32Array.from(smallObjects), Uint32Array.from(smallSids), ValueColumn.of(numeric), ValueColumn.of(zoned), ValueColumn.of(unzoned));
}

/** The estimated bytes of `spaceId`'s dictionary in memory: its stored size (every key, and more) and the arrays per term. */
async function dictionaryEstimate(spaceId: string): Promise<number> {
  const [stats] = await col<Document>(spaceCollection(spaceId, 'rdfTerms')).aggregate([{ $collStats: { storageStats: {} } }]).toArray();
  const storage = (stats?.['storageStats'] ?? {}) as { size?: unknown; count?: unknown };
  const size = typeof storage.size === 'number' ? storage.size : 0;
  const count = typeof storage.count === 'number' ? storage.count : 0;
  return size + count * DICTIONARY_BYTES_PER_TERM;
}

/** The dictionary of `spaceId`: every row of `<space>_rdf_terms` but the counter, in pages by `_id`; a key stored by its hash is held whole. */
async function loadDictionary(spaceId: string, pageRows: number, slicer: Slicer): Promise<TermDictionary> {
  const builder = new DictionaryBuilder();
  await eachPageByRawId<TermRow>(spaceCollection(spaceId, 'rdfTerms'), { _id: { $gte: 0 } }, { _id: 1, k: 1, v: 1 }, pageRows, async (page) => {
    for (const row of page) {
      builder.add(row._id, row.v ?? row.k);
      if (slicer.due()) await slicer.pause();
    }
  });
  return builder.doneYielding(() => slicer.pause());
}

/** The sort value of every numeric and temporal literal of the dictionary, by term id. */
function literalValues(dictionary: TermDictionary): Map<number, ColumnLiteral> {
  const out = new Map<number, ColumnLiteral>();
  for (const [id, value, datatype] of dictionary.literalsOfType(new Set(COLUMN_DATATYPES))) {
    const v = literalValueOf(value, datatype);
    if (v !== null) out.set(id, { ...v, datatype });
  }
  return out;
}

/** The average bytes of a stored row of `collection` (`$collStats`), or {@link PAGE_ROW_BYTES_UNKNOWN} for a store that gives none. */
async function averageRowBytes(collection: string): Promise<number> {
  const [stats] = await col<Document>(collection).aggregate([{ $collStats: { storageStats: {} } }]).toArray();
  const avg = (stats?.['storageStats'] as { avgObjSize?: unknown } | undefined)?.avgObjSize;
  return typeof avg === 'number' && avg > 0 ? avg : PAGE_ROW_BYTES_UNKNOWN;
}

/**
 * Every page of `filter` in `collection` by `_id`, ascending, `size` rows a page, each one find bounded by its limit, with a yield to
 * the event loop between pages; `onPage` is awaited before the next page is read (S13c: the specs land a write there). The triple
 * index keys its rows by a packed statement (`Binary`) and its terms by an integer, which the string cursor of `db/id-keyset-page.ts`
 * cannot carry; this cursor is the last row's `_id` as stored.
 */
export async function eachPageByRawId<T extends { _id: unknown }>(collection: string, filter: Readonly<Record<string, unknown>>,
  projection: Readonly<Record<string, 1>>, size: number, onPage: (rows: T[]) => void | Promise<void>): Promise<void> {
  let last: unknown;
  let first = true;
  // S13d: a page arrives in replies, each decoded between two reads of the socket (a whole page of LUBM 10 at once held the event loop
  // 40 to 70 ms). S13d6: a reply holds about PAGE_REPLY_BYTES of stored rows, sized from the collection's average row.
  const batchSize = Math.min(size, Math.max(1, Math.floor(PAGE_REPLY_BYTES / await averageRowBytes(collection))));
  for (;;) {
    const where = first ? { ...filter } : { $and: [filter, { _id: { $gt: last } }] };
    const page = await col<Document>(collection).find(asFilter<Document>(where), { sort: { _id: 1 }, limit: size, batchSize, projection })
      .toArray() as unknown as T[];
    await onPage(page);
    if (page.length < size) return;
    first = false;
    last = page[page.length - 1]!._id;
    await yieldToEventLoop();
  }
}
