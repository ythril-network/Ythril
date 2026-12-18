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
 *   so a warm query reads nothing from the database. Its bytes are part of the snapshot's.
 * - **Built on first use** (S4): per reader and predicate, the subjects that have it and the single-valued column a leaf hop reads (a
 *   predicate with two objects for some subject has none, and the hop reads the forward list).
 *
 * ## The load
 *
 * `rdf_quads` is read in pages of {@link PAGE_ROWS} rows by `_id` (each page one find bounded by its limit, never one unbounded find), with
 * a yield to the event loop between pages. Before the first page the caller's admission is asked with the row count (`limits.ts`, the
 * memory limit). Then `<space>_rdf_terms` is read the same way, after the admission was asked again with the dictionary's estimated
 * bytes; read after the statements, it holds every id they name (a term is written before the statements that use it). After the last
 * page, the state row is read again and a load that a rebuild swapped under, or whose write counter moved (S2: a change applied between
 * two pages), is refused. The snapshot records the build id and the write counter (`seq`, the state's `writes`) of the state it read; a
 * state without a counter records `null`.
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
import { COLUMN_DATATYPES, literalValueOf, type LiteralValue } from './literal-values.js';
import { DictionaryBuilder, DICTIONARY_BYTES_PER_TERM, type TermDictionary, type TermNames } from './dictionary.js';
import { inspect } from 'node:util';

/** Rows of `rdf_quads` one page reads. */
export const PAGE_ROWS = 10_000;
/** Subjects of one (p, o) from which its subjects are kept as a bitmap; fewer are kept as pairs. */
export const BITMAP_MIN_SUBJECTS = 8;
const RDF_TYPE = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#type';
/** The bytes a Map entry and a per-predicate object cost beyond their typed arrays (an estimate of V8's headers). */
const MAP_ENTRY_BYTES = 48;
const PREDICATE_OVERHEAD_BYTES = 512;
const NO_SID = -1;
const NO_TYPE = 0xffff_ffff;

/** The state a snapshot was read from swapped while it loaded: the snapshot would mix two builds. */
export class SnapshotMoved extends Error {
  constructor(spaceId: string) {
    super(`the triple index of space '${spaceId}' was swapped while its star snapshot loaded`);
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
class PredicateLists {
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

type Layer = Map<number, PredicateLists>;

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

/** A numeric or temporal literal of the dictionary, with its datatype: what a filter over it reads without the dictionary. */
export type ColumnLiteral = LiteralValue & { datatype: string };

/**
 * The numeric and temporal literals of the dictionary by term id, as parallel arrays, with each term id's place in them (S4b: a filter
 * reads a literal per row, so the lookup is one array read, not a search).
 */
class LiteralTable {
  private constructor(private readonly at: Int32Array, private readonly values: Float64Array, private readonly datatypes: Uint8Array,
    private readonly kinds: Uint8Array) {}

  /** The table of `values`, for term ids below `size`. */
  static of(values: ReadonlyMap<number, ColumnLiteral>, size: number): LiteralTable {
    const ids = Uint32Array.from(values.keys()).sort();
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
    /** The space's term dictionary, in memory: constants, filter terms and names are read from it. */
    readonly dictionary: TermDictionary,
  ) {
    let n = sidOfTerm.byteLength + termOfSid.byteLength + literals.bytes() + dictionary.memoryBytes;
    for (const layer of [k, f]) for (const lists of layer.values()) n += MAP_ENTRY_BYTES + lists.bytes();
    this.bytes = n;
  }

  /** The bytes the snapshot holds, measured over its structures after the load. */
  readonly bytes: number;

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
    return `StarSnapshot(${this.spaceId} at ${String(this.seq)}, ${this.subjectCount} subjects, ${this.counts.k + this.counts.f} statements, ${this.bytes} bytes)`;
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
}

/**
 * Load the star snapshot of `spaceId` from its stored triple index, after `admit` accepted its row count. Throws {@link NoTripleIndex}
 * for a space with no index state, {@link SnapshotMoved} when a rebuild swapped the index or its write counter moved during the load, and
 * whatever `admit` throws.
 */
export async function loadStarSnapshot(spaceId: string, admit: SnapshotAdmission, opts: SnapshotLoadOptions = {}): Promise<StarSnapshot> {
  const started = Date.now();
  const pageRows = opts.pageRows ?? PAGE_ROWS;
  if (!Number.isSafeInteger(pageRows) || pageRows < 1) throw new RangeError(`a page holds at least one row, not ${String(pageRows)}`);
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
  await eachPageByRawId<QuadRow>(quads, {}, { _id: 1, s: 1, p: 1, o: 1, nK: 1, nF: 1 }, pageRows, (page) => {
    for (const row of page) {
      rowsRead++;
      const layer = statementLayer(row.nK, row.nF);
      if (layer === LAYER.NONE) continue;
      s.push(row.s); p.push(row.p); o.push(row.o); layerOf.push(layer);
    }
  });
  admit.dictionary(await dictionaryEstimate(spaceId));
  const dictionary = await loadDictionary(spaceId, pageRows);
  const after = await readTripleIndexState(spaceId);
  // S2: the write counter too. A change applied while the pages were read may sit in some of them and not others, so the snapshot would
  // be of no one state; one whose counter moved is refused, and the next load reads a state that holds still.
  if ((after?.buildId ?? null) !== (state.buildId ?? null) || (after?.writes ?? null) !== (state.writes ?? null)) throw new SnapshotMoved(spaceId);

  const typeId = dictionary.idOf(`I${RDF_TYPE}`);
  const values = literalValues(dictionary);
  const n = s.length;

  // Subjects in `_id` order, each with its rows [start, end): its characteristic set and first type.
  const subjects: number[] = [];
  const starts: number[] = [];
  for (let i = 0; i < n; i++) if (i === 0 || s.data[i] !== s.data[i - 1]) { subjects.push(s.data[i]!); starts.push(i); }
  starts.push(n);
  const signatures: string[] = [];
  const firstType = new Uint32Array(subjects.length).fill(NO_TYPE);
  for (let j = 0; j < subjects.length; j++) {
    const preds: number[] = [];
    for (let i = starts[j]!; i < starts[j + 1]!; i++) {
      const pi = p.data[i]!;
      if (preds[preds.length - 1] !== pi) preds.push(pi);
      if (pi === typeId && o.data[i]! < firstType[j]!) firstType[j] = o.data[i]!;
    }
    signatures.push(preds.join(','));
  }
  const csRank = new Map<string, number>();
  const compareSignature = (a: string, b: string): number => {
    const x = a.split(',').map(Number);
    const y = b.split(',').map(Number);
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
    return x.length - y.length;
  };
  [...new Set(signatures)].sort(compareSignature).forEach((sig, i) => csRank.set(sig, i));
  const order = subjects.map((_, j) => j);
  order.sort((a, b) => csRank.get(signatures[a]!)! - csRank.get(signatures[b]!)! || firstType[a]! - firstType[b]! || subjects[a]! - subjects[b]!);
  const termOfSid = Uint32Array.from(order, j => subjects[j]!);
  const maxSubject = subjects.length === 0 ? -1 : subjects[subjects.length - 1]!;
  const sidOfTerm = new Int32Array(maxSubject + 1).fill(NO_SID);
  termOfSid.forEach((term, sid) => { sidOfTerm[term] = sid; });

  const counts = { k: 0, f: 0 };
  for (const l of layerOf) if (l === LAYER.K) counts.k++; else counts.f++;
  const k = await buildLayer(LAYER.K);
  const f = await buildLayer(LAYER.F);
  // The state's write counter (`writes`, bundle-378): a row without one (written before the counter existed) records null, never a number.
  const seq: unknown = state.writes;
  return new StarSnapshot(spaceId, state.buildId ?? null, typeof seq === 'number' ? seq : null, rowsRead, Date.now() - started,
    sidOfTerm, termOfSid, k, f, counts, LiteralTable.of(values, dictionary.size), dictionary);

  /** The lists of every predicate of one layer. */
  async function buildLayer(layer: number): Promise<Layer> {
    const byPredicate = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      if (layerOf[i] !== layer) continue;
      const pi = p.data[i]!;
      let rows = byPredicate.get(pi);
      if (!rows) { rows = []; byPredicate.set(pi, rows); }
      rows.push(i);
    }
    const out: Layer = new Map();
    for (const [pi, rows] of byPredicate) {
      out.set(pi, listsOf(rows));
      await yieldToEventLoop();
    }
    return out;
  }

  /** One predicate's lists over its rows (indexes into the row columns). */
  function listsOf(rows: number[]): PredicateLists {
    const sidAt = (i: number): number => sidOfTerm[s.data[i]!]!;
    // Forward: by (sid, o).
    const fwd = [...rows].sort((a, b) => sidAt(a) - sidAt(b) || o.data[a]! - o.data[b]!);
    const fwdSids: number[] = [];
    const fwdOffsets: number[] = [];
    const fwdObjects = new Uint32Array(fwd.length);
    fwd.forEach((i, at) => {
      const sid = sidAt(i);
      if (fwdSids[fwdSids.length - 1] !== sid) { fwdSids.push(sid); fwdOffsets.push(at); }
      fwdObjects[at] = o.data[i]!;
    });
    fwdOffsets.push(fwd.length);
    // Backward: by (o, sid); a run of many subjects is a bitmap, a short one stays pairs.
    const back = [...rows].sort((a, b) => o.data[a]! - o.data[b]! || sidAt(a) - sidAt(b));
    const bitmaps = new Map<number, Bitmap>();
    const smallObjects: number[] = [];
    const smallSids: number[] = [];
    const numeric: Array<[number, number]> = [];
    const zoned: Array<[number, number]> = [];
    const unzoned: Array<[number, number]> = [];
    for (let at = 0; at < back.length;) {
      const obj = o.data[back[at]!]!;
      let end = at;
      while (end < back.length && o.data[back[end]!] === obj) end++;
      const sids = back.slice(at, end).map(sidAt);
      if (sids.length >= BITMAP_MIN_SUBJECTS) bitmaps.set(obj, Bitmap.fromSorted(sids).freeze());
      else for (const sid of sids) { smallObjects.push(obj); smallSids.push(sid); }
      const v: LiteralValue | undefined = values.get(obj);
      if (v !== undefined) {
        const into = v.kind === 'numeric' ? numeric : v.zoned ? zoned : unzoned;
        for (const sid of sids) into.push([v.value, sid]);
      }
      at = end;
    }
    return new PredicateLists(Uint32Array.from(fwdSids), Uint32Array.from(fwdOffsets), fwdObjects, bitmaps,
      Uint32Array.from(smallObjects), Uint32Array.from(smallSids), ValueColumn.of(numeric), ValueColumn.of(zoned), ValueColumn.of(unzoned));
  }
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
async function loadDictionary(spaceId: string, pageRows: number): Promise<TermDictionary> {
  const builder = new DictionaryBuilder();
  await eachPageByRawId<TermRow>(spaceCollection(spaceId, 'rdfTerms'), { _id: { $gte: 0 } }, { _id: 1, k: 1, v: 1 }, pageRows, (page) => {
    for (const row of page) builder.add(row._id, row.v ?? row.k);
  });
  return builder.done();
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

/**
 * Every page of `filter` in `collection` by `_id`, ascending, `size` rows a page, each one find bounded by its limit, with a yield to
 * the event loop between pages. The triple index keys its rows by a packed statement (`Binary`) and its terms by an integer, which the
 * string cursor of `db/id-keyset-page.ts` cannot carry; this cursor is the last row's `_id` as stored.
 */
async function eachPageByRawId<T extends { _id: unknown }>(collection: string, filter: Readonly<Record<string, unknown>>,
  projection: Readonly<Record<string, 1>>, size: number, onPage: (rows: T[]) => void): Promise<void> {
  let last: unknown;
  let first = true;
  for (;;) {
    const where = first ? { ...filter } : { $and: [filter, { _id: { $gt: last } }] };
    const page = await col<Document>(collection).find(asFilter<Document>(where), { sort: { _id: 1 }, limit: size, batchSize: size, projection })
      .toArray() as unknown as T[];
    onPage(page);
    if (page.length < size) return;
    first = false;
    last = page[page.length - 1]!._id;
    await yieldToEventLoop();
  }
}
