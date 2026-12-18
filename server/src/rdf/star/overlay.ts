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
 * - **Only what the snapshot names (this slice).** An event that inserts a term, or names a subject or term the snapshot does not hold,
 *   closes the overlay: a new subject or term is never guessed (S13b2 serves them).
 * - **Decided once, at ingest.** Each touched row's layer at its counter comes from its counts by `statementLayer`, its layer in the base
 *   from the snapshot (`layerOf`); the view adds and removes from those two alone.
 * - **Pinned and immutable.** The view at W holds the changes of counters up to W, built into its own structures when taken; later events
 *   never reach it. A counter above the head answers `ahead` (the commit landed and its event has not: the caller falls back and waits);
 *   one below the base answers `older`. With no change up to W the view is the snapshot itself, so a space that took no write reads the
 *   snapshot's own structures.
 * - **Bounded.** Past {@link OVERLAY_MAX_STATEMENTS} changed statements the overlay closes, and the next load replaces it.
 */
import type { TripleIndexApplied } from '../triple-index/applied.js';
import { statementLayer, LAYER } from './layer.js';
import { TERM_NONE } from './dictionary.js';
import type { StarSnapshot, StarView } from './snapshot.js';
import { OverlayView, type ChangedStatement } from './view.js';

/** The changed statements an overlay holds at most; past it, it closes. */
export const OVERLAY_MAX_STATEMENTS = 65_536;

/** Why an overlay serves nothing: a gap in the counters, a subject or term the snapshot lacks, its bound, a snapshot with no counter, or a counter no event named for too long. */
export type OverlayClosed = 'gap' | 'subject' | 'term' | 'full' | 'no-counter' | 'silent';

/** Why there is no view at a counter: the overlay is closed, the counter is past its head, or before its snapshot. */
export type NoView = 'closed' | 'ahead' | 'older';

interface Change extends ChangedStatement { writes: number }

/** One snapshot's overlay: the module docblock gives the rules. */
export class StarOverlay {
  private readonly changes: Change[] = [];
  private headAt: number;
  private why: OverlayClosed | null = null;
  private last: { writes: number; view: StarView } | null = null;
  private aheadSince: number | null = null;

  constructor(readonly base: StarSnapshot) {
    this.headAt = base.seq ?? -1;
    if (base.seq === null) this.why = 'no-counter';
  }

  /** The last counter taken. */
  get head(): number { return this.headAt; }

  /** Why the overlay serves nothing, or `null` while it serves. */
  get closed(): OverlayClosed | null { return this.why; }

  /** Close the overlay for `why`; views already taken stay as they are. */
  close(why: OverlayClosed): void {
    this.why ??= why;
    this.changes.length = 0;
    this.last = null;
  }

  /** Take one committed apply of the snapshot's space (the module docblock gives what closes the overlay instead). */
  ingest(event: TripleIndexApplied): void {
    if (this.why !== null || event.spaceId !== this.base.spaceId || event.writes <= this.headAt) return;
    if (event.writes !== this.headAt + 1) { this.close('gap'); return; }
    if (event.terms.length > 0) { this.close('term'); return; }
    const dictionary = this.base.dictionary;
    const taken: Change[] = [];
    for (const q of event.quads) {
      if (dictionary.kindOf(q.s) === TERM_NONE || dictionary.kindOf(q.p) === TERM_NONE || dictionary.kindOf(q.o) === TERM_NONE) { this.close('term'); return; }
      const sid = this.base.sidOf(q.s);
      if (sid < 0) { this.close('subject'); return; }
      const now = q.deleted ? LAYER.NONE : statementLayer(q.nK, q.nF);
      taken.push({ writes: event.writes, sid, p: q.p, o: q.o, was: this.base.layerOf(sid, q.p, q.o), now });
    }
    if (this.changes.length + taken.length > OVERLAY_MAX_STATEMENTS) { this.close('full'); return; }
    for (const c of taken) this.changes.push(c);
    this.headAt = event.writes;
    this.aheadSince = null;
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
    const view = a === 0 ? this.base : new OverlayView(this.base, writes, latestOf(this.changes, a));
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
