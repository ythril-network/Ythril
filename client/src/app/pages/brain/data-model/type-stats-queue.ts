/**
 * The Data model tab's one road to a type's statistics (bundle-431, Q-1057; design 10.4): the selection goes in, one `StatsState` comes out.
 *
 * ## Its rules
 *
 * - a request is asked 300 ms after the selection settles, never on each pick;
 * - at most one request is in flight; a newer selection is remembered and sent when the current request ends;
 * - an answer whose `type` is not the selected type is dropped;
 * - a request that has not answered in 10 s is given up (`failed`, `timeout`);
 * - a 503 is retried once, after `retryAfterSecondsOf` seconds (2 s when the answer names none), and said meanwhile (`busy`);
 * - a 403 is not retried (`failed`, `forbidden`);
 * - no request for `(untyped)`, `.`, `..` or a name over 200 characters (`unavailable`);
 * - every timer and request is torn down by `destroy` and by a selection in another space.
 *
 * ## What it prevents
 *
 * A burst of clicks becoming a burst of full-type scans on the server, a slow answer for the last type drawn under the next one, a retry timer
 * that outlives the tab, and a panel that waits for ever on a request nobody answers.
 */
import type { Signal } from '@angular/core';
import type { Observable } from 'rxjs';
import type { TypeStatsAnswer } from '../../../core/er-model.types';

/** What the panel says about the selected type's statistics. */
export type StatsState =
  | { status: 'idle' }
  | { status: 'waiting' | 'loading'; type: string }
  | { status: 'busy'; type: string; retryIn: number }
  | { status: 'ready'; type: string; answer: TypeStatsAnswer }
  | { status: 'failed'; type: string; reason: 'forbidden' | 'timeout' | 'error'; message?: string }
  | { status: 'unavailable'; type: string; why: 'untyped' | 'dot' | 'long' };

export class TypeStatsQueue {
  /** The statistics of the selected type, as far as they are known. */
  readonly state: Signal<StatsState>;

  constructor(private readonly fetch: (spaceId: string, type: string) => Observable<TypeStatsAnswer>) {
    void this.fetch;
    this.state = (() => { throw new Error('not built: TypeStatsQueue.state'); }) as unknown as Signal<StatsState>;
  }

  /** The selected type of `spaceId`, or `null` when no type is selected. */
  select(spaceId: string, type: string | null): void {
    void spaceId; void type;
    throw new Error('not built: TypeStatsQueue.select');
  }

  /** Tear down every timer and the request in flight. */
  destroy(): void {
    throw new Error('not built: TypeStatsQueue.destroy');
  }
}
