/**
 * The applies a star snapshot load hears while it runs (Q-961 S13c, design s13 §3c row c1 and §3e case 9).
 *
 * ## The question it answers
 *
 * "Did every write counter after the one the load read before its first page (S0), up to the one it read after its last (S1), reach this
 * process as a committed apply, each once and in order?" A load the writes land under reads some pages before a write and some after it,
 * so its rows hold no one state. They become one state at S1 once every apply of (S0, S1] is laid over them as its absolute post-state:
 * the overlay (`overlay.ts`) does that, from the applies this window kept, and offers no view below S1.
 *
 * ## The rules
 *
 * - **Heard from before the first read.** The load opens its window before it reads the state row, so no apply committed after S0 is
 *   missed; one at or below S0 is skipped by the overlay.
 * - **Kept by the load, bounded.** The window keeps the applies itself, not the engine's short list of recent ones (a 26 s load at five
 *   writes a second hears about 130 applies), and at most {@link OVERLAY_MAX_STATEMENTS} touched rows over them: past that it is spent and
 *   the load is refused, as the overlay would close full.
 * - **Coverage, never the counter alone.** {@link LoadWindow.covers} answers true only when the applies heard name S0 + 1 .. S1 each once
 *   and in order. A value no apply named (another process, a write this process did not announce) is a gap: the load is refused.
 * - **The last apply may trail its counter.** The counter commits with its apply and the event is announced after the transaction
 *   returns, so S1 can be read before its event is heard: the window waits for it up to {@link LOAD_WINDOW_WAIT_MS}.
 * - **Closed when the load ends**, accepted or not ({@link LoadWindow.close}); the load keeps going on the engine's own listener after.
 */
import { onTripleIndexApplied, type TripleIndexApplied } from '../triple-index/applied.js';
import { withinTimeBound, isTimeBoundEnded } from '../../util/time-bound.js';

/**
 * The changed statements a snapshot's write overlay holds at most (past it, it closes: `overlay.ts`), and so the touched rows a load's
 * window keeps. Spelled here, in the leaf both the load and the overlay import, so the two bounds are one number and no import cycle.
 */
export const OVERLAY_MAX_STATEMENTS = 65_536;

/** How long a load waits, after it read S1, for the applies up to S1 it has not heard yet. */
export const LOAD_WINDOW_WAIT_MS = 2_000;

/** Whether the applies heard cover a range of counters: all of them, a gap among them, or not yet the last. */
type Coverage = 'whole' | 'gap' | 'short';

/** The applies of one space heard from the window's opening until {@link LoadWindow.close} (the module docblock gives the rules). */
export class LoadWindow {
  private readonly heard: TripleIndexApplied[] = [];
  private rows = 0;
  private spentAt = false;
  private wake: (() => void) | null = null;
  private readonly unlisten: () => void;

  /** Open the window over `spaceId`'s applies: before the load reads anything. */
  constructor(readonly spaceId: string) {
    this.unlisten = onTripleIndexApplied((event) => { this.hear(event); });
  }

  /** Whether more rows were heard than an overlay holds: the applies are dropped, and no load may be accepted on them. */
  get spent(): boolean { return this.spentAt; }

  private hear(event: TripleIndexApplied): void {
    if (event.spaceId !== this.spaceId || this.spentAt) return;
    this.rows += event.quads.length;
    if (this.rows > OVERLAY_MAX_STATEMENTS) {
      this.spentAt = true;
      this.heard.length = 0;
    } else this.heard.push(event);
    this.wake?.();
  }

  /** How the applies heard cover (s0, s1]. */
  private coverage(s0: number, s1: number): Coverage {
    if (this.spentAt) return 'gap';
    let next = s0 + 1;
    for (const event of this.heard) {
      if (next > s1) break;
      if (event.writes < next) continue;
      if (event.writes !== next) return 'gap';
      next++;
    }
    return next > s1 ? 'whole' : 'short';
  }

  /**
   * Whether the applies heard name every counter of (s0, s1] once, in order, with no gap: waits up to {@link LOAD_WINDOW_WAIT_MS} for the
   * ones not heard yet. `s1` below `s0` never is.
   */
  async covers(s0: number, s1: number): Promise<boolean> {
    if (s1 < s0) return false;
    const until = Date.now() + LOAD_WINDOW_WAIT_MS;
    for (;;) {
      const now = this.coverage(s0, s1);
      if (now !== 'short') return now === 'whole';
      const left = until - Date.now();
      if (left <= 0) return false;
      try {
        await withinTimeBound(new Promise<void>((resolve) => { this.wake = resolve; }), left, 'the applies of a star snapshot load');
      } catch (err) {
        if (!isTimeBoundEnded(err)) throw err;
      } finally {
        this.wake = null;
      }
    }
  }

  /** The applies heard past `s0`, in the order heard: what the snapshot's overlay takes first. */
  after(s0: number): readonly TripleIndexApplied[] { return this.heard.filter(e => e.writes > s0); }

  /** Stop hearing: the load ended. */
  close(): void {
    this.unlisten();
    this.wake?.();
  }
}
