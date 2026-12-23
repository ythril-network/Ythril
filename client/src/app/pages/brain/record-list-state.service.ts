import { Injectable, inject, signal } from '@angular/core';
import { TranslocoService } from '@jsverse/transloco';
import { loadFailureText } from '../../core/load-failure-text';

/**
 * Singleton interaction state shared by every record tab (memories/entities/edges/chrono/filemeta).
 *
 * Extracted from BrainComponent (A17.9b-6c) as the keystone before the tabs become their own
 * components. These signals are singleton by nature — only one list is being loaded, and one record
 * delete-confirmed, at a time — so a single shared instance is faithful to today's behaviour and
 * lets the shell's unified loading overlay and each future tab component read the same state without
 * duplication. The per-tab FILTERS and pagination (`recordFilter`, `filterEntity`, `skip*`) are NOT
 * here — those are genuinely per-tab and move to each tab component as it is extracted.
 *
 * Provided by BrainComponent (not root): one instance per mounted page.
 */
@Injectable()
export class RecordListState {
  /** True while the active tab's list is loading (drives the shell's content overlay). */
  loading = signal(false);
  /** Failure reason for the active tab's last load; null when it succeeded (or hasn't run). */
  loadError = signal<string | null>(null);

  /** The tab's list load failed: say it in the reader's language when the client has words for the refusal's code. */
  failLoad(failure: unknown): void { this.loadError.set(loadFailureText(this.transloco, failure)); }

  /** The `_id` of the row whose delete is awaiting confirmation (empty = none). */
  confirmDeleteId = signal('');

  /**
   * Why the last delete did not happen, empty when nothing is wrong.
   *
   * All four record tabs answered a failed delete with `error: () => {}`. The row stayed on screen
   * and nothing said anything, so the operator's own click looked like it had not registered —
   * reported by the owner against entities, where the server refuses a delete that would orphan an
   * edge and says so in detail.
   *
   * It lives HERE rather than in each tab because it was the same omission four times, and the four
   * already share this state. A fifth tab gets the surface by using the signal that is already
   * there.
   */
  deleteError = signal('');

  private readonly transloco = inject(TranslocoService);
}
