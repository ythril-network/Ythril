/**
 * The write overlay of one star snapshot: every statement the index's applies changed after the snapshot loaded, by write counter, and the
 * view of the snapshot at any counter it covers (Q-961 S13b1, design s13 §3b and §3d).
 *
 * ## The question it answers
 *
 * "Which statements stand at counter W, given the snapshot loaded at S <= W?" `engine.ts` feeds it every committed apply
 * (`triple-index/applied.ts`) and asks it once per query for the view at the verdict's counter ({@link StarOverlay.viewAt}).
 *
 * ## The rules
 *
 * - **Every counter, in order.** An event is taken only when its counter is the head's next; one at or below the head is already held (the
 *   load may have read its commit). Any other counter is a gap: a write this process did not announce, so the overlay closes and serves
 *   nothing until the next load. A status write announces its counter with no rows, which is what it changed of the statements.
 * - **New terms and subjects (S13b2).** The term rows an event inserted go to the dictionary tail (`view-dictionary.ts`), which refuses
 *   a row that is not past every id held. A subject the snapshot does not number gets the next number past the base's and the new ones
 *   before it (outside the base's characteristic-set order: only its bitmaps compress less until the next load). An event that names a
 *   term neither the snapshot nor the tail holds closes the overlay: a term is never guessed. The tail and the new subjects only grow;
 *   closing replaces them, so a view taken before stays whole.
 * - **Decided once, at ingest.** Each touched row's layer at its counter comes from its counts by `statementLayer`, its layer in the base
 *   from the snapshot (`layerOf`); the view adds and removes from those two alone.
 * - **Pinned and immutable.** The view at W holds the changes of counters up to W, built into its own structures when taken; later events
 *   never reach it. A counter above the head answers `ahead` (the commit landed and its event has not: since S13i the caller waits a bounded
 *   time for the event, {@link StarOverlay.reached}, and falls back past it);
 *   one below the base answers `older`. With no change up to W the view is the snapshot itself, so a space that took no write reads the
 *   snapshot's own structures.
 * - **A load the writes landed under (S13c).** Its rows were read across the counters (S0, S1] its load heard applies for
 *   (`load-window.ts`): a page may have read a statement before its write or after it. The overlay starts at S0 and takes those applies
 *   first ({@link StarSnapshot.window}); each touched statement is then decided by its post-state at its counter against what the loaded
 *   rows hold (`layerOf` of the base), never by the page that read it, and a term row the base dictionary already holds (read after the
 *   pages) is skipped by the tail. Below S1 the rows hold no one state: a counter there answers `older`.
 * - **Bounded.** Past {@link OVERLAY_MAX_STATEMENTS} changed statements the overlay closes, and the next load replaces it.
 * - **Folded long before (S13d).** Its size and estimated bytes ({@link StarOverlay.statements}, {@link StarOverlay.bytes}) decide when it
 *   is folded into a new snapshot (`fold.ts`), which takes {@link StarOverlay.foldInput} at its head; the snapshot cache counts its bytes.
 */
import type { TripleIndexApplied } from '../triple-index/applied.js';
import { statementLayer, LAYER } from './layer.js';
import { inspect } from 'node:util';
import { TERM_NONE } from './dictionary.js';
import type { StarSnapshot, StarView } from './snapshot.js';
import { OverlayView, type ChangedStatement } from './view.js';
import { DictionaryTail, NewSubjects, ViewDictionary } from './view-dictionary.js';

import { OVERLAY_MAX_STATEMENTS } from './load-window.js';

/** The changed statements an overlay holds at most; past it, it closes (spelled in `load-window.ts`, which bounds a load's window by it). */
export { OVERLAY_MAX_STATEMENTS };

/**
 * Why an overlay serves nothing: a gap in the counters, a term neither the snapshot nor the tail holds (or an inserted row out of order),
 * its bound, a snapshot with no counter, a counter no event named for too long, or (S13i fix) it left the cache: `replaced` by another
 * overlay of the space (a fold's swap), `dropped` with its snapshot.
 */
export type OverlayClosed = 'gap' | 'term' | 'full' | 'no-counter' | 'silent' | 'replaced' | 'dropped';

/** Why there is no view at a counter: the overlay is closed, the counter is past its head, or before its snapshot. */
export type NoView = 'closed' | 'ahead' | 'older';

interface Change extends ChangedStatement { writes: number }

/**
 * The most reads that may wait at once for one overlay's head to reach their counter ({@link StarOverlay.reached}, S13i); past it a read is
 * answered `false` at once and falls back. A waiter is a few small objects and a timer.
 */
export const OVERLAY_MAX_WAITERS = 1_024;

/** A read waiting for the head to reach `writes`: answered once, by the event, a close or its timer. */
interface Waiter { readonly writes: number; readonly answer: (reached: boolean) => void; readonly timer: ReturnType<typeof setTimeout> }

/** The bytes one change is counted at (an object of six fields and its slot in the list), and one new subject (two map entries). */
const OVERLAY_BYTES_PER_CHANGE = 64;
const OVERLAY_BYTES_PER_SUBJECT = 48;

/** One snapshot's overlay: the module docblock gives the rules. */
export class StarOverlay {
  private readonly changes: Change[] = [];
  private headAt: number;
  private why: OverlayClosed | null = null;
  private last: { writes: number; view: StarView } | null = null;
  private aheadSince: number | null = null;
  private tail: DictionaryTail;
  /** S13h3: how many of the tail's terms the snapshot carries (a folded snapshot's tail goes on here); the overlay's own start past them. */
  private readonly tailFrom: number;
  private subjects: NewSubjects;
  /** The reads waiting for the head ({@link StarOverlay.reached}), at most {@link OVERLAY_MAX_WAITERS}. */
  private readonly waiters = new Set<Waiter>();

  constructor(readonly base: StarSnapshot) {
    // S13c: a load the writes landed under starts at the counter it read first, and takes the applies it heard from there.
    this.headAt = base.from ?? base.seq ?? -1;
    if (base.seq === null) this.why = 'no-counter';
    this.tailFrom = base.dictionary instanceof ViewDictionary ? base.dictionary.n : 0;
    this.tail = this.firstTail();
    this.subjects = new NewSubjects(base.subjectCount);
    for (const event of base.window) this.ingest(event);
  }

  /** S13h3: the tail the snapshot carries (a folded snapshot's), else a new one over its dictionary. */
  private firstTail(): DictionaryTail {
    return this.base.dictionary instanceof ViewDictionary ? this.base.dictionary.tail : new DictionaryTail(this.base.dictionary);
  }

  [inspect.custom](): string {
    return `StarOverlay(${this.base.spaceId} from ${String(this.base.seq)} to ${this.headAt}, ${this.changes.length} changes, ${this.tail.length - this.tailFrom} terms, `
      + `${this.subjects.length} subjects${this.why === null ? '' : `, closed: ${this.why}`})`;
  }

  /** The last counter taken. */
  get head(): number { return this.headAt; }

  /** S13d: how many changed statements it holds (what `fold.ts` folds at). */
  get statements(): number { return this.changes.length; }

  /**
   * S13d: the bytes it holds, estimated: its changes, its tail's terms and its new subjects. The snapshot cache counts them beside the
   * snapshot's (`limits.ts`), and a fold is admitted with them.
   */
  get bytes(): number {
    return this.changes.length * OVERLAY_BYTES_PER_CHANGE + this.tail.bytesBetween(this.tailFrom, this.tail.length) + this.subjects.length * OVERLAY_BYTES_PER_SUBJECT;
  }

  /**
   * S13d: what a fold of the overlay at its head takes (`fold.ts`): the head, the latest change of each statement whose layer it changed,
   * the terms the overlay added past the snapshot's, the dictionary at the head (S13h3: the snapshot's base and the tail up to the head,
   * which the fold carries) and the new subjects' terms in number order. Copied now: the overlay goes on taking applies while the fold runs.
   */
  foldInput(): { writes: number; changes: ChangedStatement[]; terms: ReturnType<DictionaryTail['termsBetween']>; dictionary: ViewDictionary;
    subjects: number[]; } {
    const changes = [...latestOf(this.changes, this.changes.length)].filter(c => c.was !== c.now);
    const dictionary = this.tail.at(this.headAt);
    return { writes: this.headAt, changes, terms: this.tail.termsBetween(this.tailFrom, dictionary.n), dictionary,
      subjects: this.subjects.termsUpTo(this.subjects.length) };
  }

  /** Why the overlay serves nothing, or `null` while it serves. */
  get closed(): OverlayClosed | null { return this.why; }

  /** Close the overlay for `why`; views already taken stay as they are. */
  close(why: OverlayClosed): void {
    this.why ??= why;
    this.changes.length = 0;
    this.last = null;
    // Replaced, never truncated: a view taken before reads the old ones (a carried tail is the snapshot's own, kept as it is).
    this.tail = this.firstTail();
    this.subjects = new NewSubjects(this.base.subjectCount);
    // A closed overlay serves no counter: every read waiting for one is answered now, never at its timer.
    for (const w of [...this.waiters]) this.answer(w, false);
  }

  /**
   * S13i: whether the head reaches `writes` within `waitMs` (the commit landed and its event has not, `ahead`): `true` at once when it has,
   * else when the event that reaches it is taken; `false` when the overlay is closed or closes meanwhile (a gap, its bound, a swap or a drop
   * that took it out of the cache), when `waitMs` passes first (or is not positive), when `signal` aborts (the caller went: S13i fix), and at
   * once past {@link OVERLAY_MAX_WAITERS} waiting reads. The bound is here, so no caller can wait unbounded or pile up waiters. The read then
   * takes the view at `writes` itself: the barrier's counter, so the answer holds every write acknowledged before the query.
   */
  reached(writes: number, waitMs: number, signal?: AbortSignal): Promise<boolean> {
    if (this.why !== null) return Promise.resolve(false);
    if (writes <= this.headAt) return Promise.resolve(true);
    if (!(waitMs > 0) || signal?.aborted === true || this.waiters.size >= OVERLAY_MAX_WAITERS) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const onAbort = (): void => this.answer(waiter, false);
      const waiter: Waiter = {
        writes,
        answer: (reached) => { signal?.removeEventListener('abort', onAbort); resolve(reached); },
        timer: setTimeout(() => this.answer(waiter, false), waitMs),
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiters.add(waiter);
    });
  }

  /** Answer `w` once: taken off the list, its timer cleared. */
  private answer(w: Waiter, reached: boolean): void {
    if (!this.waiters.delete(w)) return;
    clearTimeout(w.timer);
    w.answer(reached);
  }

  /** Take one committed apply of the snapshot's space (the module docblock gives what closes the overlay instead). */
  ingest(event: TripleIndexApplied): void {
    if (this.why !== null || event.spaceId !== this.base.spaceId || event.writes <= this.headAt) return;
    if (event.writes !== this.headAt + 1) { this.close('gap'); return; }
    // S13c: a term row the base dictionary holds at its own id was read by a load after its pages; the tail takes only the others.
    const terms = event.terms.filter(row => this.base.dictionary.idOf(row.v ?? row.k) !== row._id);
    if (!this.tail.add(terms, event.writes)) { this.close('term'); return; }
    const held = this.tail.at(event.writes);
    const baseTerms = this.base.dictionary.size;
    const baseSubjects = this.base.subjectCount;
    const taken: Change[] = [];
    for (const q of event.quads) {
      if (held.kindOf(q.s) === TERM_NONE || held.kindOf(q.p) === TERM_NONE || held.kindOf(q.o) === TERM_NONE) { this.close('term'); return; }
      let sid = this.base.sidOf(q.s);
      if (sid < 0) sid = this.subjects.numbered(q.s, event.writes);
      const now = q.deleted ? LAYER.NONE : statementLayer(q.nK, q.nF);
      // A new subject or a term past the base's is in no base statement.
      const was = sid >= baseSubjects || q.p >= baseTerms || q.o >= baseTerms ? LAYER.NONE : this.base.layerOf(sid, q.p, q.o);
      taken.push({ writes: event.writes, sid, p: q.p, o: q.o, was, now });
    }
    if (this.changes.length + taken.length > OVERLAY_MAX_STATEMENTS) { this.close('full'); return; }
    for (const c of taken) this.changes.push(c);
    this.headAt = event.writes;
    this.aheadSince = null;
    for (const w of [...this.waiters]) if (w.writes <= this.headAt) this.answer(w, true);
  }

  /** The view at counter `writes`, or why there is none (the module docblock). `now`: epoch ms, for {@link StarOverlay.aheadFor}. */
  viewAt(writes: number, now = Date.now()): StarView | NoView {
    if (this.why !== null) return 'closed';
    if (this.base.seq === null || writes < this.base.seq) return 'older';
    if (writes > this.headAt) { this.aheadSince ??= now; return 'ahead'; }
    if (this.last?.writes === writes) return this.last.view;
    let a = 0;
    let b = this.changes.length;
    while (a < b) { const m = (a + b) >>> 1; if (this.changes[m]!.writes <= writes) a = m + 1; else b = m; }
    // S13h3: terms past the snapshot's carried ones are the overlay's own.
    const own = this.tail.cut(writes) > this.tailFrom;
    const view = a === 0 && !own ? this.base
      : new OverlayView(this.base, writes, latestOf(this.changes, a), { dictionary: own ? this.tail.at(writes) : this.base.dictionary, subjects: this.subjects.at(writes) });
    this.last = { writes, view };
    return view;
  }

  /** How long, at `now`, a counter past the head has been asked for with no event since (0 when none is). */
  aheadFor(now: number): number { return this.aheadSince === null ? 0 : now - this.aheadSince; }
}

/** The latest change of each statement among the first `cut` changes (a later one of a statement replaces the earlier). */
function latestOf(changes: readonly Change[], cut: number): Iterable<ChangedStatement> {
  const latest = new Map<string, Change>();
  for (let i = 0; i < cut; i++) {
    const c = changes[i]!;
    latest.set(`${c.sid},${c.p},${c.o}`, c);
  }
  return latest.values();
}
