/**
 * The Data model tab's one road to a type's statistics (bundle-431, Q-1057; design 10.4): the selection goes in, one `StatsState` comes out.
 *
 * ## Its rules
 *
 * - a request is asked 300 ms after the selection settles, never on each pick;
 * - at most one request is in flight; a newer selection is remembered and sent when the current request ends;
 * - an answer whose `type` is not the selected type is dropped;
 * - a request that has not answered in 10 s is given up (`failed`, `timeout`);
 * - a 503 is retried once, after `retryAfterSecondsOf` seconds (2 s when the answer names none, 30 s at most), and said meanwhile (`busy`);
 * - `retry` asks the selected type again at once after a `failed`, which is the reader's own Retry;
 * - a 403 is not retried (`failed`, `forbidden`);
 * - no request for `(untyped)`, `.`, `..` or a name over 200 characters (`unavailable`);
 * - every timer and request is torn down by `destroy` and by a selection in another space.
 *
 * ## What it prevents
 *
 * A burst of clicks becoming a burst of full-type scans on the server, a slow answer for the last type drawn under the next one, a retry timer
 * that outlives the tab, and a panel that waits for ever on a request nobody answers.
 */
import { signal, type Signal } from '@angular/core';
import type { Observable, Subscription } from 'rxjs';
import type { TypeStatsAnswer } from '../../../core/er-model.types';
import { retryAfterSecondsOf } from '../../../core/retry-after';
import { httpErrorReason } from '../../../core/http-error';

/** What the panel says about the selected type's statistics. */
export type StatsState =
  | { status: 'idle' }
  | { status: 'waiting' | 'loading'; type: string }
  | { status: 'busy'; type: string; retryIn: number }
  | { status: 'ready'; type: string; answer: TypeStatsAnswer }
  | { status: 'failed'; type: string; reason: 'forbidden' | 'timeout' | 'error'; message?: string }
  | { status: 'unavailable'; type: string; why: 'untyped' | 'dot' | 'long' };

/** How long a selection must settle before its statistics are asked. */
const STATS_WAIT_MS = 300;
/** How long a request may go unanswered before it is given up. */
const STATS_TIMEOUT_MS = 10_000;
/** The wait before the one retry of a 503 whose answer names no `Retry-After`. */
const STATS_DEFAULT_RETRY_S = 2;
/** The longest wait before that retry, whatever `Retry-After` names: the panel says "asking again in N s", and a day is no such wait. */
const STATS_MAX_RETRY_S = 30;
/** The longest type name the route answers (docs/integration-guide/04d-brain-ops-api.md, `:type`). */
const STATS_TYPE_MAX = 200;
/** The model's type of the records that name none: no route answers it. */
const UNTYPED = '(untyped)';

/** Why no request is made for `type`, or `null` when one may be. */
function unavailableWhy(type: string): 'untyped' | 'dot' | 'long' | null {
  if (type === UNTYPED) return 'untyped';
  if (type === '.' || type === '..') return 'dot';
  if (type.length > STATS_TYPE_MAX) return 'long';
  return null;
}

/** One request's subject: the space and the type. */
interface Ask { spaceId: string; type: string }

export class TypeStatsQueue {
  private readonly _state = signal<StatsState>({ status: 'idle' });
  /** The statistics of the selected type, as far as they are known. */
  readonly state: Signal<StatsState> = this._state.asReadonly();

  /** The selection now: its space, and its type when a type is selected. */
  private spaceId: string | null = null;
  private selected: string | null = null;
  /** The settle wait of the newest selection. */
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  /** The request in flight, its subject and its 10 s bound. */
  private inFlight: { ask: Ask; sub: Subscription | null; timer: ReturnType<typeof setTimeout> } | null = null;
  /** The newest settled selection, sent when the request in flight ends. */
  private pending: Ask | null = null;
  /** The wait before the one retry of a 503. */
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly fetch: (spaceId: string, type: string) => Observable<TypeStatsAnswer>) {}

  /** The selected type of `spaceId`, or `null` when no type is selected. */
  select(spaceId: string, type: string | null): void {
    // the same selection again (a caller re-running for another reason) changes nothing: no second wait, no second request
    if (spaceId === this.spaceId && type === this.selected) return;
    if (this.spaceId !== null && spaceId !== this.spaceId) this.tearDown();
    this.spaceId = spaceId;
    this.selected = type;
    this.clearWait();
    this.clearRetry();
    this.pending = null;
    if (type === null) { this._state.set({ status: 'idle' }); return; }
    const why = unavailableWhy(type);
    if (why) { this._state.set({ status: 'unavailable', type, why }); return; }
    this._state.set({ status: 'waiting', type });
    this.waitTimer = setTimeout(() => {
      this.waitTimer = null;
      this.ask({ spaceId, type }, false);
    }, STATS_WAIT_MS);
  }

  /** The reader's Retry: after a `failed` of the selected type, ask for it again at once; in any other state nothing is asked. */
  retry(): void {
    if (this._state().status !== 'failed' || this.spaceId === null || this.selected === null) return;
    this.clearWait();
    this.clearRetry();
    this.ask({ spaceId: this.spaceId, type: this.selected }, false);
  }

  /** Tear down every timer and the request in flight. */
  destroy(): void {
    this.tearDown();
    this.spaceId = null;
    this.selected = null;
  }

  /** Send `ask` now, or remember it for when the request in flight ends. */
  private ask(ask: Ask, isRetry: boolean): void {
    if (this.inFlight) {
      const same = this.inFlight.ask.spaceId === ask.spaceId && this.inFlight.ask.type === ask.type;
      this.pending = same ? null : ask;
      if (same) this._state.set({ status: 'loading', type: ask.type });
      return;
    }
    this._state.set({ status: 'loading', type: ask.type });
    const timer = setTimeout(() => {
      this.end();
      if (this.isSelected(ask)) this._state.set({ status: 'failed', type: ask.type, reason: 'timeout' });
      this.sendPending();
    }, STATS_TIMEOUT_MS);
    const flight: { ask: Ask; sub: Subscription | null; timer: ReturnType<typeof setTimeout> } = { ask, sub: null, timer };
    this.inFlight = flight;
    const sub = this.fetch(ask.spaceId, ask.type).subscribe({
      next: (answer) => {
        if (this.inFlight !== flight) return;
        this.end();
        if (this.isSelected(ask)) {
          const member = answer.members.find((m) => m.spaceId === ask.spaceId) ?? answer.members[0];
          this._state.set(member?.type === ask.type
            ? { status: 'ready', type: ask.type, answer }
            : { status: 'failed', type: ask.type, reason: 'error' });
        }
        this.sendPending();
      },
      error: (err: unknown) => {
        if (this.inFlight !== flight) return;
        this.end();
        if (this.isSelected(ask)) this.failed(ask, err, isRetry);
        this.sendPending();
      },
      complete: () => {
        // An answer with no value: nothing to show; the request has ended all the same.
        if (this.inFlight !== flight) return;
        this.end();
        if (this.isSelected(ask)) this._state.set({ status: 'failed', type: ask.type, reason: 'error' });
        this.sendPending();
      },
    });
    // A fetch that answered synchronously has already ended the flight: its subscription is closed.
    if (this.inFlight === flight) flight.sub = sub;
  }

  /** Say a refusal of the selected type, and retry a first 503 once. */
  private failed(ask: Ask, err: unknown, isRetry: boolean): void {
    const status = (err as { status?: unknown } | null)?.status;
    if (status === 403) { this._state.set({ status: 'failed', type: ask.type, reason: 'forbidden' }); return; }
    if (status === 503 && !isRetry) {
      const seconds = Math.min(retryAfterSecondsOf(err) ?? STATS_DEFAULT_RETRY_S, STATS_MAX_RETRY_S);
      this._state.set({ status: 'busy', type: ask.type, retryIn: seconds });
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (this.isSelected(ask)) this.ask(ask, true);
      }, seconds * 1000);
      return;
    }
    const message = httpErrorReason(err);
    this._state.set(message ? { status: 'failed', type: ask.type, reason: 'error', message } : { status: 'failed', type: ask.type, reason: 'error' });
  }

  /** Is `ask` the selection now? */
  private isSelected(ask: Ask): boolean {
    return ask.spaceId === this.spaceId && ask.type === this.selected;
  }

  /** The request in flight has ended: let it go and drop its bound. */
  private end(): void {
    const f = this.inFlight;
    if (!f) return;
    this.inFlight = null;
    clearTimeout(f.timer);
    f.sub?.unsubscribe();
  }

  /** Send the selection that settled while a request was in flight. */
  private sendPending(): void {
    const next = this.pending;
    this.pending = null;
    if (next && this.isSelected(next)) this.ask(next, false);
  }

  private clearWait(): void {
    if (this.waitTimer !== null) clearTimeout(this.waitTimer);
    this.waitTimer = null;
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private tearDown(): void {
    this.clearWait();
    this.clearRetry();
    this.end();
    this.pending = null;
  }
}
