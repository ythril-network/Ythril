/**
 * A star snapshot read at a later write counter: the loaded snapshot (the base) patched by the statements the writes after it changed (Q-961
 * S13b1, design s13 §3b, pick b1). `overlay.ts` builds one per counter from the applies it took; the evaluator reads it as it reads a
 * snapshot, through the {@link StarView} it implements.
 *
 * ## The question it answers
 *
 * "What would a snapshot loaded at counter W answer?" asked of the base loaded at S <= W and the statements whose layer the applies
 * S + 1 .. W changed, each given with its layer in the base (`was`) and its layer at W (`now`).
 *
 * ## How a read is patched
 *
 * Per reader (without the files right a statement is read in K alone, with it in K or F), a changed statement is **added** when the reader
 * reads it at W and did not in the base, **removed** in the reverse case, and nothing when both agree (a statement moved from K to F is
 * removed for a reader without the files right and nothing for one with it). Since an added statement is in no base read and a removed one
 * is, a read is the base's read less the removed plus the added, each statement once:
 *
 * - `subjects(p, o)`: the base's bitmap `andNot` the removed subjects `or` the added ones.
 * - `objects` and `objectsView(sid, p)`: the base's list less the removed objects plus the added ones, sorted.
 * - `numeric(p)` and `temporal(p)`: a column over the base's that counts entries as the base counts them (base less removed plus added in
 *   range) and answers `between` as the base's less each removed subject that holds no other value of p in range, plus the added subjects.
 * - `subjectsWith(p)`, `pairs(p)`, `single(p)`: rebuilt for a changed predicate from the patched lists, once per view and reader.
 *
 * A predicate no change touched is answered by the base's own structures, so a view costs nothing on it (its single-valued column is
 * only grown to the view's subject count, zeros past the base's, when new subjects are numbered).
 *
 * ## New subjects and terms (S13b2)
 *
 * A subject the base does not number has the number the overlay gave it, past the base's (`view-dictionary.ts` `NewSubjects`): `sidOf`,
 * `termOf` and `subjectCount` are the view's. A term past the base's dictionary is read from the view's dictionary, whose tail holds the
 * terms the applies up to W inserted, and its number or time from that tail: `literalOf`, `numericValueOf` and `columnDatatypeOf` are the
 * view's too, and the patches take their value columns from them.
 *
 * ## What it prevents
 *
 * - **A statement read twice or not at all.** Added and removed are decided once per statement and reader from its two layers, which the
 *   overlay took from the base at ingest (`layerOf`) and from the apply's counts (`statementLayer`).
 * - **A changed view.** Everything is built in the constructor from the list it is given; later applies never reach it.
 * - **A rank walk over a column the writes made wrong.** {@link OverlayView.rankable} is false for every changed predicate, so `rank.ts`
 *   answers no column and the evaluator sorts.
 */
import { Bitmap } from './bitmap.js';
import { LAYER, type StatementLayer } from './layer.js';
import type { StarSnapshot, StarView, SnapshotRead, RangeColumn, TemporalColumn, ColumnLiteral } from './snapshot.js';
import { inspect } from 'node:util';
import type { TermDictionary, TermNames } from './dictionary.js';
import { ViewDictionary, type SubjectsAt } from './view-dictionary.js';

/** A statement the writes after the base changed: its subject's dense number, its predicate and object ids, its layer in the base and at the view's counter. */
export interface ChangedStatement { sid: number; p: number; o: number; was: StatementLayer; now: StatementLayer }

/** Which value column a literal sits in. */
type ColumnKind = 'numeric' | 'zoned' | 'unzoned';
/** A value column's entry: the value and the subject. */
type Entry = readonly [number, number];

const EMPTY = new Bitmap().freeze();
const EMPTY_COLUMN: RangeColumn = { between: () => new Bitmap(), count: () => 0 };

/** Whether a reader with (`files`) or without the files right reads a statement in `layer`. */
const readBy = (layer: StatementLayer, files: boolean): boolean => layer === LAYER.K || (files && layer === LAYER.F);

const columnOf = (lit: ColumnLiteral | null): ColumnKind | null => (lit === null ? null : lit.kind === 'numeric' ? 'numeric' : lit.zoned ? 'zoned' : 'unzoned');

/** One predicate's changes for one reader. */
class PredicatePatch {
  readonly addBySid = new Map<number, number[]>();
  readonly removeBySid = new Map<number, Set<number>>();
  readonly addByObject = new Map<number, number[]>();
  readonly removeByObject = new Map<number, number[]>();
  readonly added: Record<ColumnKind, Entry[]> = { numeric: [], zoned: [], unzoned: [] };
  readonly removed: Record<ColumnKind, Entry[]> = { numeric: [], zoned: [], unzoned: [] };

  change(sid: number, o: number, lit: ColumnLiteral | null, add: boolean): void {
    if (add) {
      push(this.addBySid, sid, o);
      push(this.addByObject, o, sid);
    } else {
      let set = this.removeBySid.get(sid);
      if (!set) { set = new Set(); this.removeBySid.set(sid, set); }
      set.add(o);
      push(this.removeByObject, o, sid);
    }
    const kind = columnOf(lit);
    if (kind !== null) (add ? this.added : this.removed)[kind].push([lit!.value, sid]);
  }

  /** Sort the lists once every change is in. */
  done(): void {
    for (const m of [this.addBySid, this.addByObject, this.removeByObject]) for (const xs of m.values()) xs.sort((a, b) => a - b);
  }
}

function push(m: Map<number, number[]>, k: number, v: number): void {
  const xs = m.get(k);
  if (xs) xs.push(v); else m.set(k, [v]);
}

/** A value column of a changed predicate over the base's (see the module docblock). */
class PatchedColumn implements RangeColumn {
  constructor(private readonly base: RangeColumn | null, private readonly added: readonly Entry[], private readonly removed: readonly Entry[],
    /** Whether `sid` still holds a value of the predicate in [lo, hi] in this column, read from the patched forward list. */
    private readonly holds: (sid: number, lo: number, hi: number) => boolean) {}

  between(lo: number, hi: number): Bitmap {
    if (!(lo <= hi)) return new Bitmap();
    let out = this.base?.between(lo, hi) ?? new Bitmap();
    const drop: number[] = [];
    for (const [v, sid] of this.removed) if (v >= lo && v <= hi && !this.holds(sid, lo, hi)) drop.push(sid);
    if (drop.length > 0) out = out.andNot(Bitmap.from(drop));
    const plus: number[] = [];
    for (const [v, sid] of this.added) if (v >= lo && v <= hi) plus.push(sid);
    if (plus.length > 0) out = out.or(Bitmap.from(plus));
    return out;
  }

  count(lo: number, hi: number): number {
    if (!(lo <= hi)) return 0;
    let n = this.base?.count(lo, hi) ?? 0;
    for (const [v] of this.removed) if (v >= lo && v <= hi) n--;
    for (const [v] of this.added) if (v >= lo && v <= hi) n++;
    return n;
  }
}

/** The base at a later counter: the module docblock gives the rules. */
export class OverlayView implements StarView {
  /** Per reader (0: without the files right, 1: with it), the changed predicates' patches. */
  private readonly patches: [Map<number, PredicatePatch>, Map<number, PredicatePatch>] = [new Map(), new Map()];
  /** Per reader, statements added less statements removed. */
  private readonly moved: [number, number] = [0, 0];
  /** Every predicate a change names. */
  private readonly touched = new Set<number>();
  private readonly reads: [SnapshotRead | null, SnapshotRead | null] = [null, null];

  readonly dictionary: TermNames;
  private readonly subjects: SubjectsAt;
  private readonly baseTerms: number;
  private readonly baseSubjects: number;

  /**
   * `tails` (S13b2): the dictionary at `seq` (the base's when no apply up to it inserted a term, else one with the tail of those terms) and
   * the subjects numbered past the base's up to `seq`.
   */
  constructor(readonly base: StarSnapshot, readonly seq: number, changes: Iterable<ChangedStatement>,
    tails: { dictionary: TermDictionary | ViewDictionary; subjects: SubjectsAt }) {
    this.dictionary = tails.dictionary;
    this.subjects = tails.subjects;
    this.baseTerms = base.dictionary.size;
    this.baseSubjects = base.subjectCount;
    for (const c of changes) {
      if (c.was === c.now) continue;
      this.touched.add(c.p);
      for (const at of [0, 1] as const) {
        const before = readBy(c.was, at === 1);
        const after = readBy(c.now, at === 1);
        if (before === after) continue;
        let patch = this.patches[at].get(c.p);
        if (!patch) { patch = new PredicatePatch(); this.patches[at].set(c.p, patch); }
        patch.change(c.sid, c.o, this.literalOf(c.o), after);
        this.moved[at] += after ? 1 : -1;
      }
    }
    for (const m of this.patches) for (const patch of m.values()) patch.done();
  }

  get spaceId(): string { return this.base.spaceId; }
  get buildId(): string | null { return this.base.buildId; }
  get subjectCount(): number { return this.baseSubjects + this.subjects.count; }
  sidOf(termId: number): number { const sid = this.base.sidOf(termId); return sid >= 0 ? sid : this.subjects.sidOf(termId); }
  termOf(sid: number): number {
    if (sid < this.baseSubjects) return this.base.termOf(sid);
    const t = this.subjects.termOf(sid);
    if (t === undefined) throw new RangeError(`the star view of '${this.base.spaceId}' at ${this.seq} has no subject numbered ${sid}`);
    return t;
  }
  /** A term the base holds is read from its literal table; one past it from the dictionary's tail (a new number or time). */
  literalOf(termId: number): ColumnLiteral | null {
    if (termId < this.baseTerms) return this.base.literalOf(termId);
    return this.dictionary instanceof ViewDictionary ? this.dictionary.literalOf(termId) : null;
  }
  numericValueOf(termId: number): number {
    if (termId < this.baseTerms) return this.base.numericValueOf(termId);
    const lit = this.literalOf(termId);
    return lit !== null && lit.kind === 'numeric' ? lit.value : NaN;
  }
  columnDatatypeOf(termId: number): string | null {
    return termId < this.baseTerms ? this.base.columnDatatypeOf(termId) : this.literalOf(termId)?.datatype ?? null;
  }
  statements(files: boolean): number { return this.base.statements(files) + this.moved[files ? 1 : 0]; }
  rankable(p: number): boolean { return !this.touched.has(p); }

  read(files: boolean): SnapshotRead {
    const at = files ? 1 : 0;
    return this.reads[at] ??= patchedRead(this, this.base.read(files), this.patches[at]);
  }

  /** One line: an assertion or a log that prints a view never prints the snapshot under it. */
  [inspect.custom](): string {
    return `OverlayView(${this.base.spaceId} at ${this.seq} over ${String(this.base.seq)}, ${this.touched.size} predicates changed, `
      + `${this.subjects.count} new subjects, ${this.dictionary.size - this.baseTerms} new term ids)`;
  }
}

/** The reads of `view`'s base (`b`, one reader's) patched by `patches` (the module docblock). */
function patchedRead(view: OverlayView, b: SnapshotRead, patches: ReadonlyMap<number, PredicatePatch>): SnapshotRead {
  const built = new Map<string, unknown>();
  const once = <T>(key: string, make: () => T): T => {
    if (built.has(key)) return built.get(key) as T;
    const v = make();
    built.set(key, v);
    return v;
  };
  const objectsView = (sid: number, p: number): Uint32Array => {
    const patch = patches.get(p);
    const objects = b.objectsView(sid, p);
    if (!patch) return objects;
    const add = patch.addBySid.get(sid);
    const remove = patch.removeBySid.get(sid);
    if (!add && !remove) return objects;
    const out: number[] = [];
    for (const o of objects) if (!remove?.has(o)) out.push(o);
    if (add) out.push(...add);
    return Uint32Array.from(out).sort();
  };
  const subjectsWith = (p: number): Bitmap => {
    const patch = patches.get(p);
    if (!patch) return b.subjectsWith(p);
    return once(`w${p}`, () => {
      let out = b.subjectsWith(p);
      const gone = [...patch.removeBySid.keys()].filter(sid => objectsView(sid, p).length === 0);
      if (gone.length > 0) out = out.andNot(Bitmap.from(gone));
      if (patch.addBySid.size > 0) out = out.or(Bitmap.from(patch.addBySid.keys()));
      return out.freeze();
    });
  };
  const column = (p: number, from: RangeColumn | null, kind: ColumnKind): RangeColumn | null => {
    const patch = patches.get(p);
    if (!patch || (patch.added[kind].length === 0 && patch.removed[kind].length === 0)) return from;
    const holds = (sid: number, lo: number, hi: number): boolean => {
      for (const o of objectsView(sid, p)) {
        const lit = view.literalOf(o);
        if (columnOf(lit) === kind && lit!.value >= lo && lit!.value <= hi) return true;
      }
      return false;
    };
    return new PatchedColumn(from, patch.added[kind], patch.removed[kind], holds);
  };
  return {
    subjects: (p, o) => {
      const patch = patches.get(p);
      const add = patch?.addByObject.get(o);
      const remove = patch?.removeByObject.get(o);
      if (!add && !remove) return b.subjects(p, o);
      return once(`s${p},${o}`, () => {
        let out = b.subjects(p, o);
        if (remove) out = out.andNot(Bitmap.fromSorted(remove));
        if (add) out = out.or(Bitmap.fromSorted(add));
        return out.isEmpty() ? EMPTY : out.freeze();
      });
    },
    objects: (sid, p) => (patches.has(p) ? objectsView(sid, p).slice() : b.objects(sid, p)),
    objectsView,
    numeric: (p) => (patches.has(p) ? once(`n${p}`, () => column(p, b.numeric(p), 'numeric')) : b.numeric(p)),
    temporal: (p) => {
      if (!patches.has(p)) return b.temporal(p);
      return once(`t${p}`, (): TemporalColumn | null => {
        const t = b.temporal(p);
        const zoned = column(p, t?.zoned ?? null, 'zoned');
        const unzoned = column(p, t?.unzoned ?? null, 'unzoned');
        return zoned === null && unzoned === null ? null : { zoned: zoned ?? EMPTY_COLUMN, unzoned: unzoned ?? EMPTY_COLUMN };
      });
    },
    subjectsWith,
    pairs: (p) => {
      if (!patches.has(p)) return b.pairs(p);
      const sids: number[] = [];
      const objects: number[] = [];
      subjectsWith(p).forEach(sid => { for (const o of objectsView(sid, p)) { sids.push(sid); objects.push(o); } });
      return { sids: Uint32Array.from(sids), objects: Uint32Array.from(objects) };
    },
    single: (p) => {
      if (!patches.has(p)) {
        const held = b.single(p);
        // A column the evaluator reads at every sid it holds: with new subjects (none of which has p), grown to the view's count, zeros past the base's.
        if (held === null || held.length >= view.subjectCount) return held;
        return once(`1${p}`, () => { const out = new Uint32Array(view.subjectCount); out.set(held); return out; });
      }
      return once(`1${p}`, (): Uint32Array | null => {
        const out = new Uint32Array(view.subjectCount);
        let single = true;
        subjectsWith(p).forEach(sid => {
          const objects = objectsView(sid, p);
          if (objects.length > 1) single = false;
          else if (objects.length === 1) out[sid] = objects[0]! + 1;
        });
        return single ? out : null;
      });
    },
  };
}
