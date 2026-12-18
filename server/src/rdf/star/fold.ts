/**
 * The in-memory fold of a star snapshot and its write overlay into a new snapshot (Q-961 S13d, design s13 §3c row c2).
 *
 * ## The question it answers
 *
 * "When is a snapshot's overlay folded, and what snapshot does the fold make?" The engine (`engine.ts`) asks {@link foldDue} after each
 * apply its overlay takes, and starts one fold through the snapshot cache (`limits.ts` `SnapshotCache.fold`), which runs
 * {@link foldSnapshot} with its admission and its swap.
 *
 * ## The rules
 *
 * - **When.** Once the overlay holds more than {@link FOLD_MIN_STATEMENTS} changed statements, or, from {@link FOLD_FLOOR_STATEMENTS} on,
 *   bytes over one {@link FOLD_BASE_SHARE}th of its snapshot's. Without a fold the overlay grows to its hard bound and forces a full reload.
 * - **At the head it started from.** The fold takes the overlay's changes, terms and new subjects up to its head H at its start, and hears
 *   every apply after H from then on (`load-window.ts`): the new snapshot stands at H, and its overlay takes those applies first.
 * - **Admitted before anything is built.** The estimate (the snapshot's bytes, the overlay's, and the growth of the subject index) is
 *   asked of the cache's admission before the first step; a refusal throws and nothing was built. The overlay keeps serving.
 * - **Only touched predicates.** A predicate of a layer no change touched is the old snapshot's own lists, shared by reference; a touched
 *   one is rebuilt from the old lists less the statements that left the layer plus the ones that entered it, with its rank column built
 *   again on its first ORDER BY (a new snapshot has no rank column yet, `rank.ts`).
 * - **The numbers new subjects had.** A subject the overlay numbered past the snapshot's keeps its number, so the ids of a view taken
 *   before the swap stay valid; a subject whose statements all went keeps its number too (it states nothing).
 * - **The dictionary carried, compacted past an eighth (S13h3, design s13h §3 a).** The new snapshot's dictionary is the old base with
 *   the tail up to H (`view-dictionary.ts`), shared, not rebuilt: a fold's dictionary work is its new terms' literals alone. Once the tail
 *   holds more than one {@link COMPACT_TAIL_SHARE}th of the base's terms ({@link compactionDue}), the fold builds a new base from every term
 *   and the next overlay starts a new tail. A load builds a whole dictionary.
 * - **In slices.** Each step that loops over rows yields every few milliseconds (`snapshot.ts` `Slicer`), so reads go on during a fold.
 * - **Swapped by one assignment, or abandoned.** When the overlay closed (a gap, its bound) or more applies were heard than an overlay
 *   holds while the fold ran, the fold is abandoned ({@link FoldAbandoned}) and the next read starts the reload as before. Else the cache's
 *   swap installs the new snapshot and its overlay synchronously, so no apply falls between the window and the new overlay.
 */
import { DictionaryBuilder, type TermDictionary } from './dictionary.js';
import type { ViewDictionary } from './view-dictionary.js';
import { LAYER, type StatementLayer } from './layer.js';
import { LoadWindow } from './load-window.js';
import type { StarOverlay } from './overlay.js';
import { StarSnapshot, Slicer, listsFromOrdered, type Layer, type ColumnLiteral } from './snapshot.js';
import type { ChangedStatement } from './view.js';
import { performance } from 'node:perf_hooks';
import { countFoldTimes } from '../../metrics/star-metrics.js';

/** The changed statements an overlay holds past which it is folded. */
export const FOLD_MIN_STATEMENTS = 8_192;
/** The share of its snapshot's bytes past which an overlay is folded (one sixteenth)... */
export const FOLD_BASE_SHARE = 16;
/** ...once it holds at least this many changed statements: a small space does not fold at every few writes. */
export const FOLD_FLOOR_STATEMENTS = 1_024;
/** S13h3: the share of the base dictionary's terms past which a fold compacts the carried tail into a new base (one eighth, design s13h §3 a). */
export const COMPACT_TAIL_SHARE = 8;
/** The bytes a subject index entry takes (`Int32Array` by term id, `Uint32Array` by number). */
const SUBJECT_INDEX_BYTES = 4;

/** The steps of a fold, in order; a spec's hook is awaited before each. */
export type FoldStep = 'subjects' | 'dictionary' | 'lists';

/** A fold that cannot finish: its overlay closed or was replaced, or more applies came than an overlay holds. */
export class FoldAbandoned extends Error {
  constructor(spaceId: string, why: string) {
    super(`the fold of the star snapshot of space '${spaceId}' was abandoned: ${why}`);
    this.name = 'FoldAbandoned';
  }
}

/** What a fold asks of the cache that holds the snapshot, and what a spec may hook. */
export interface FoldRun {
  /** Asked with the fold's estimated bytes before its first step; a refusal throws. */
  admit(bytes: number): void;
  /** Installs the new snapshot and its overlay, synchronously; may refuse (throws), and then nothing is installed. */
  swap(snapshot: StarSnapshot): void;
  /** For the specs: awaited before each step, so a read or a write can land during the fold. */
  betweenSteps?: (step: FoldStep) => Promise<void>;
}

/**
 * S13h3: whether a fold compacts the dictionary tail it carries (`tailTerms` past a base of `baseTerms` ids) into a new base: once the tail
 * holds more than one {@link COMPACT_TAIL_SHARE}th of the base's terms. Asked by {@link foldSnapshot} alone, so no caller can carry a tail
 * past its bound; a load always builds a whole dictionary.
 */
export function compactionDue(tailTerms: number, baseTerms: number): boolean {
  return tailTerms * COMPACT_TAIL_SHARE > baseTerms;
}

/** Whether `overlay` is to be folded now (the module docblock gives the rule). */
export function foldDue(overlay: StarOverlay): boolean {
  if (overlay.closed !== null) return false;
  const n = overlay.statements;
  return n > FOLD_MIN_STATEMENTS || (n >= FOLD_FLOOR_STATEMENTS && overlay.bytes * FOLD_BASE_SHARE > overlay.base.bytes);
}

/** The bytes a fold of `overlay` is admitted at: its snapshot's, its own, and the subject index grown to the new subjects. */
export function foldEstimate(overlay: StarOverlay, newSubjects: readonly number[]): number {
  const base = overlay.base;
  let top = base.subjectIndexSize - 1;
  for (const t of newSubjects) if (t > top) top = t;
  return base.bytes + overlay.bytes + (top + 1 - base.subjectIndexSize + newSubjects.length) * SUBJECT_INDEX_BYTES;
}

/** One predicate of one layer as the fold changes it: the statements that leave it (by subject) and the ones that enter it. */
interface Touched { remove: Map<number, Set<number>>; add: Array<[number, number]>; removed: number }

/**
 * Fold `overlay` into a new snapshot at its head (the module docblock gives the rules): admitted by `run.admit` before any step, built
 * in slices, installed by `run.swap`. Throws what the admission throws, and {@link FoldAbandoned}.
 */
export async function foldSnapshot(overlay: StarOverlay, run: FoldRun): Promise<StarSnapshot> {
  const started = Date.now();
  const startedAt = performance.now();
  const base = overlay.base;
  if (overlay.closed !== null) throw new FoldAbandoned(base.spaceId, `its overlay closed (${overlay.closed})`);
  const input = overlay.foldInput();
  // Heard from the moment the input was taken: every apply past its head reaches the new snapshot's overlay.
  const heard = new LoadWindow(base.spaceId);
  try {
    run.admit(foldEstimate(overlay, input.subjects));
    const slicer = new Slicer();
    const parts = base.foldParts();
    const abandoned = (): void => {
      if (overlay.closed !== null) throw new FoldAbandoned(base.spaceId, `its overlay closed (${overlay.closed})`);
      if (heard.spent) throw new FoldAbandoned(base.spaceId, 'it heard more applies than an overlay holds');
    };

    await run.betweenSteps?.('subjects');
    const baseCount = parts.termOfSid.length;
    const termOfSid = new Uint32Array(baseCount + input.subjects.length);
    termOfSid.set(parts.termOfSid);
    let top = parts.sidOfTerm.length - 1;
    input.subjects.forEach((t, x) => { termOfSid[baseCount + x] = t; if (t > top) top = t; });
    let sidOfTerm = parts.sidOfTerm;
    if (input.subjects.length > 0) {
      sidOfTerm = new Int32Array(top + 1).fill(-1);
      sidOfTerm.set(parts.sidOfTerm);
      input.subjects.forEach((t, x) => { sidOfTerm[t] = baseCount + x; });
    }

    await run.betweenSteps?.('dictionary');
    abandoned();
    // S13h3: the tail at the head is carried as it is; only past its bound is it compacted into a new base, from every term.
    let dictionary: TermDictionary | ViewDictionary = base.dictionary;
    let literals = parts.literals;
    const carried = input.dictionary;
    if (carried.n > 0 && compactionDue(carried.n, carried.tail.base.size)) {
      const builder = new DictionaryBuilder();
      const whole = carried.tail.base;
      for (let id = 0; id < whole.size; id++) {
        const key = whole.keyOf(id);
        if (key !== null) builder.add(id, key);
        if (slicer.due()) await slicer.pause();
      }
      for (const t of carried.tail.termsBetween(0, carried.n)) builder.add(t.id, t.key);
      dictionary = await builder.doneYielding(() => slicer.pause());
    } else if (carried.n > 0) {
      dictionary = carried;
    }
    if (input.terms.length > 0) {
      literals = literals.extended(input.terms.filter(t => t.literal !== null).map(t => [t.id, t.literal!] as [number, ColumnLiteral]), dictionary.size);
      await slicer.pause();
    }

    await run.betweenSteps?.('lists');
    abandoned();
    const touched = touchedOf(input.changes);
    const k: Layer = new Map(parts.k);
    const f: Layer = new Map(parts.f);
    const counts = { k: parts.counts.k, f: parts.counts.f };
    for (const [layer, byPredicate] of touched) {
      const into = layer === LAYER.K ? k : f;
      for (const [p, change] of byPredicate) {
        const lists = await rebuilt(base.listsAt(layer === LAYER.K ? 'k' : 'f', p), change, slicer, (o) => literals.get(o));
        if (lists === null) into.delete(p); else into.set(p, lists);
        const moved = change.add.length - change.removed;
        if (layer === LAYER.K) counts.k += moved; else counts.f += moved;
        await slicer.pause();
        abandoned();
      }
    }

    abandoned();
    const snapshot = new StarSnapshot(base.spaceId, base.buildId, input.writes, base.rowsRead, Date.now() - started, sidOfTerm, termOfSid, k, f,
      counts, literals, dictionary, input.writes, heard.after(input.writes), base.seq);
    run.swap(snapshot);
    // S13h0: counted at the swap, the only place a fold is known to have swapped.
    countFoldTimes(performance.now() - startedAt, slicer.busyMs);
    return snapshot;
  } finally {
    heard.close();
  }
}

/** Per layer and predicate, the statements the changes move out of the layer and into it (`was` and `now` differ for each). */
function touchedOf(changes: readonly ChangedStatement[]): Map<StatementLayer, Map<number, Touched>> {
  const out = new Map<StatementLayer, Map<number, Touched>>();
  const of = (layer: StatementLayer, p: number): Touched => {
    let m = out.get(layer);
    if (!m) { m = new Map(); out.set(layer, m); }
    let t = m.get(p);
    if (!t) { t = { remove: new Map(), add: [], removed: 0 }; m.set(p, t); }
    return t;
  };
  for (const c of changes) {
    if (c.was === c.now) continue;
    if (c.was !== LAYER.NONE) {
      const t = of(c.was, c.p);
      let set = t.remove.get(c.sid);
      if (!set) { set = new Set(); t.remove.set(c.sid, set); }
      set.add(c.o);
      t.removed++;
    }
    if (c.now !== LAYER.NONE) of(c.now, c.p).add.push([c.sid, c.o]);
  }
  for (const m of out.values()) for (const t of m.values()) t.add.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  return out;
}

/**
 * One predicate's lists after the fold: the old lists' statements in (sid, o) order less `change.remove`, merged with `change.add` (sorted,
 * none of them in the old lists), built as a load builds them; `null` when none is left.
 */
async function rebuilt(old: ReturnType<StarSnapshot['listsAt']>, change: Touched, slicer: Slicer, literalOf: (o: number) => ColumnLiteral | null) {
  const size = (old?.fwdObjects.length ?? 0) - change.removed + change.add.length;
  if (size === 0) return null;
  const sids = new Uint32Array(size);
  const objects = new Uint32Array(size);
  let n = 0;
  let j = 0;
  const add = change.add;
  if (old !== undefined) {
    for (let a = 0; a < old.fwdSids.length; a++) {
      const sid = old.fwdSids[a]!;
      const gone = change.remove.get(sid);
      for (let x = old.fwdOffsets[a]!; x < old.fwdOffsets[a + 1]!; x++) {
        const o = old.fwdObjects[x]!;
        while (j < add.length && (add[j]![0] < sid || (add[j]![0] === sid && add[j]![1] < o))) { sids[n] = add[j]![0]; objects[n++] = add[j++]![1]; }
        if (gone?.has(o)) continue;
        sids[n] = sid;
        objects[n++] = o;
      }
      if (slicer.due(old.fwdOffsets[a + 1]! - old.fwdOffsets[a]!)) await slicer.pause();
    }
  }
  while (j < add.length) { sids[n] = add[j]![0]; objects[n++] = add[j++]![1]; }
  if (n !== size) throw new Error(`a fold counted ${size} statements of a predicate and built ${n}: a change was not in the lists it was taken from`);
  return listsFromOrdered(sids, objects, literalOf, slicer);
}
