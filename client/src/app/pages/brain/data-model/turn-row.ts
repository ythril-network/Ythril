/**
 * The Data model tab's row of turns (Q-1121): each part of a large space is made in a turn of its own, whoever makes it.
 *
 * - `TurnRow.ask(work)` puts `work` at the end of the row, once however often it is asked while it waits. It answers a function that takes it back.
 * - `NEXT_TURN` says when a turn begins, `afterDrawn` by default: in a task right after the browser has drawn a frame. What a turn changes is laid out in
 *   the next frame, and the next turn begins only after that one. So no frame lays out the parts of two turns.
 *
 * What it prevents: two parts in one layout of the page. A list, a panel and the scene each made one part a task, and the browser runs several tasks
 * before it draws, so on 2,000 types it laid out two parts of 200 rows at once and answered nobody for a quarter of a second.
 */
import { ErrorHandler, Injectable, InjectionToken, inject } from '@angular/core';
import { nextTask } from '../../../core/diagram-layout';

/** Calls `begin` once, when the page may make its next part. */
export type NextTurn = (begin: () => void) => void;

/** The next turn begins in a task after the next frame. A page out of sight draws no frame, so it goes on without one, also when it goes out of sight meanwhile. */
export const afterDrawn: NextTurn = (begin) => {
  if (typeof requestAnimationFrame !== 'function' || document.hidden) { void nextTask().then(begin); return; }
  const go = (): void => {
    cancelAnimationFrame(frame);
    document.removeEventListener('visibilitychange', ifHidden);
    void nextTask().then(begin);
  };
  const ifHidden = (): void => { if (document.hidden) go(); };
  const frame = requestAnimationFrame(go);
  document.addEventListener('visibilitychange', ifHidden);
};

export const NEXT_TURN = new InjectionToken<NextTurn>('NEXT_TURN', { providedIn: 'root', factory: () => afterDrawn });

@Injectable({ providedIn: 'root' })
export class TurnRow {
  private readonly nextTurn = inject(NEXT_TURN);
  private readonly faults = inject(ErrorHandler);
  private readonly row: (() => void)[] = [];
  /** A turn is asked for and has not begun. */
  private due = false;

  ask(work: () => void): () => void {
    if (!this.row.includes(work)) this.row.push(work);
    this.askForTurn();
    return () => { const at = this.row.indexOf(work); if (at >= 0) this.row.splice(at, 1); };
  }

  private askForTurn(): void {
    if (this.due || !this.row.length) return;
    this.due = true;
    this.nextTurn(() => {
      this.due = false;
      const work = this.row.shift();
      // before the part is made: its own frame is the next one, and the turn after it waits for that frame
      this.askForTurn();
      try { work?.(); } catch (e) { this.faults.handleError(e); }
    });
  }
}
