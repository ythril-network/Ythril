/**
 * The stats queue's rules (bundle-431, Q-1057; design 10.4), each case on fake timers and each asserting the requests actually sent, by space
 * and type, never a count alone:
 * - 300 ms after the selection settles, and a new pick restarts the wait;
 * - one request in flight; the newest selection is sent when it ends, the ones between are never sent;
 * - an answer whose type is not the selected one is dropped;
 * - a request unanswered for 10 s is given up and let go;
 * - a 503 is retried once after Retry-After (2 s when none is named, 30 s at most), and said meanwhile; a 403 is not retried;
 * - `retry()` asks the selected type again after a failure;
 * - no request for `(untyped)`, `.`, `..` or a name over 200 characters (200 is still asked);
 * - `destroy` and a selection in another space tear down the waits and the retry.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Subject, type Observable } from 'rxjs';
import type { TypeStatsAnswer } from '../../../core/er-model.types';
import { TypeStatsQueue } from './type-stats-queue';

const WAIT_MS = 300, TIMEOUT_MS = 10_000, DEFAULT_RETRY_MS = 2_000, MAX_RETRY_MS = 30_000, LONG = 200;

const answerOf = (spaceId: string, type: string): TypeStatsAnswer => ({
  spaceId, members: [{ spaceId, type, count: 3, scanned: 3, fieldsSampled: 3, fields: [], newest: null, lastChanged: null, truncated: null }],
});
const refusal = (status: number, retryAfter?: string): HttpErrorResponse => new HttpErrorResponse({
  status, statusText: 'refused', url: '/api/spaces/s/entity-types/A/stats',
  headers: retryAfter === undefined ? new HttpHeaders() : new HttpHeaders({ 'Retry-After': retryAfter }),
  error: status === 503 ? { error: 'busy', code: 'type_stats_busy', retryable: true } : { error: 'refused' },
});

/** Every request the queue sent, in order, each with the answer the spec gives it. */
interface Sent { spaceId: string; type: string; answer: Subject<TypeStatsAnswer> }

describe('TypeStatsQueue (Q-1057, design 10.4)', () => {
  let sent: Sent[];
  let queue: TypeStatsQueue;
  const asked = (): [string, string][] => sent.map((s) => [s.spaceId, s.type]);
  const fetch = (spaceId: string, type: string): Observable<TypeStatsAnswer> => {
    const answer = new Subject<TypeStatsAnswer>();
    sent.push({ spaceId, type, answer });
    return answer;
  };
  const answerLast = (a: TypeStatsAnswer): void => { const s = sent.at(-1)!; s.answer.next(a); s.answer.complete(); };

  beforeEach(() => {
    vi.useFakeTimers();
    sent = [];
    queue = new TypeStatsQueue(fetch);
  });
  afterEach(() => { try { queue.destroy(); } finally { vi.useRealTimers(); } });

  it('asks 300 ms after the selection, not before, and says it waits meanwhile', () => {
    queue.select('s', 'A');
    expect(queue.state()).toEqual({ status: 'waiting', type: 'A' });
    vi.advanceTimersByTime(WAIT_MS - 1);
    expect(asked()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(asked()).toEqual([['s', 'A']]);
    expect(queue.state()).toEqual({ status: 'loading', type: 'A' });
    answerLast(answerOf('s', 'A'));
    expect(queue.state()).toEqual({ status: 'ready', type: 'A', answer: answerOf('s', 'A') });
  });

  it('a new pick inside the wait starts it again and only the last pick is asked', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS - 100);
    queue.select('s', 'B');
    vi.advanceTimersByTime(WAIT_MS - 1);
    expect(asked()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(asked()).toEqual([['s', 'B']]);
  });

  it('holds one request in flight: the newest selection is sent when it ends, the ones between never', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    queue.select('s', 'B');
    vi.advanceTimersByTime(WAIT_MS);
    queue.select('s', 'C');
    vi.advanceTimersByTime(WAIT_MS);
    expect(asked(), 'a second request left while the first was in flight').toEqual([['s', 'A']]);
    sent[0]!.answer.next(answerOf('s', 'A'));
    sent[0]!.answer.complete();
    vi.advanceTimersByTime(0);
    expect(asked()).toEqual([['s', 'A'], ['s', 'C']]);
    expect(queue.state(), 'the answer for A was shown while C is selected').toEqual({ status: 'loading', type: 'C' });
  });

  it('drops an answer whose type is not the selected type', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    expect(asked()).toEqual([['s', 'A']]);
    answerLast(answerOf('s', 'Z'));
    expect(queue.state().status, 'an answer for Z was shown for A').not.toBe('ready');
  });

  it('gives a request up after 10 s, says so, and lets it go', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    expect(asked()).toEqual([['s', 'A']]);
    vi.advanceTimersByTime(TIMEOUT_MS - 1);
    expect(queue.state()).toEqual({ status: 'loading', type: 'A' });
    vi.advanceTimersByTime(1);
    expect(queue.state()).toMatchObject({ status: 'failed', type: 'A', reason: 'timeout' });
    expect(sent[0]!.answer.observed, 'the timed-out request is still listened to').toBe(false);
  });

  it('retries a 503 once after its Retry-After, saying it is busy meanwhile, and not a second time', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    sent[0]!.answer.error(refusal(503, '5'));
    expect(queue.state()).toEqual({ status: 'busy', type: 'A', retryIn: 5 });
    vi.advanceTimersByTime(5_000 - 1);
    expect(asked()).toEqual([['s', 'A']]);
    vi.advanceTimersByTime(1);
    expect(asked()).toEqual([['s', 'A'], ['s', 'A']]);
    sent[1]!.answer.error(refusal(503, '5'));
    vi.advanceTimersByTime(60_000);
    expect(asked(), 'a 503 was retried twice').toEqual([['s', 'A'], ['s', 'A']]);
    expect(queue.state()).toMatchObject({ status: 'failed', type: 'A' });
  });

  it('retries a 503 that names no wait after 2 s', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    sent[0]!.answer.error(refusal(503));
    expect(queue.state()).toEqual({ status: 'busy', type: 'A', retryIn: DEFAULT_RETRY_MS / 1000 });
    vi.advanceTimersByTime(DEFAULT_RETRY_MS - 1);
    expect(asked()).toEqual([['s', 'A']]);
    vi.advanceTimersByTime(1);
    expect(asked()).toEqual([['s', 'A'], ['s', 'A']]);
    answerLast(answerOf('s', 'A'));
    expect(queue.state()).toMatchObject({ status: 'ready', type: 'A' });
  });

  it('retries after at most 30 s, whatever Retry-After names: 86400 is 30 s', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    sent[0]!.answer.error(refusal(503, '86400'));
    expect(queue.state(), 'the panel says it waits a day').toEqual({ status: 'busy', type: 'A', retryIn: MAX_RETRY_MS / 1000 });
    vi.advanceTimersByTime(MAX_RETRY_MS - 1);
    expect(asked()).toEqual([['s', 'A']]);
    vi.advanceTimersByTime(1);
    expect(asked(), 'the retry did not run after 30 s').toEqual([['s', 'A'], ['s', 'A']]);
  });

  it('retry() asks the selected type again at once after a failure, and does nothing in any other state', () => {
    queue.retry();
    expect(asked(), 'a retry with nothing selected asked').toEqual([]);
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    queue.retry();
    expect(asked(), 'a retry while the request is in flight asked a second time').toEqual([['s', 'A']]);
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(queue.state()).toMatchObject({ status: 'failed', type: 'A', reason: 'timeout' });
    queue.retry();
    expect(asked(), 'the failed type was not asked again at once').toEqual([['s', 'A'], ['s', 'A']]);
    expect(queue.state()).toEqual({ status: 'loading', type: 'A' });
    answerLast(answerOf('s', 'A'));
    expect(queue.state()).toMatchObject({ status: 'ready', type: 'A' });
    queue.retry();
    expect(asked(), 'a retry of a ready answer asked').toEqual([['s', 'A'], ['s', 'A']]);
  });

  it('does not retry a 403 and says the records may not be read', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    sent[0]!.answer.error(refusal(403));
    vi.advanceTimersByTime(60_000);
    expect(asked()).toEqual([['s', 'A']]);
    expect(queue.state()).toMatchObject({ status: 'failed', type: 'A', reason: 'forbidden' });
  });

  it('says another failure as an error with its reason', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    sent[0]!.answer.error(refusal(400));
    vi.advanceTimersByTime(60_000);
    expect(asked()).toEqual([['s', 'A']]);
    expect(queue.state()).toMatchObject({ status: 'failed', type: 'A', reason: 'error' });
  });

  for (const [type, why] of [['(untyped)', 'untyped'], ['.', 'dot'], ['..', 'dot'], ['x'.repeat(LONG + 1), 'long']] as const) {
    it(`asks nothing for ${type.length > 20 ? `a name of ${type.length} characters` : `"${type}"`} and says why`, () => {
      queue.select('s', type);
      vi.advanceTimersByTime(TIMEOUT_MS);
      expect(asked()).toEqual([]);
      expect(queue.state()).toEqual({ status: 'unavailable', type, why });
      queue.select('s', 'x'.repeat(LONG));
      vi.advanceTimersByTime(WAIT_MS);
      expect(asked(), 'a name of 200 characters is a type the server answers').toEqual([['s', 'x'.repeat(LONG)]]);
    });
  }

  it('no selection: nothing is asked and the state is idle', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS - 1);
    queue.select('s', null);
    vi.advanceTimersByTime(TIMEOUT_MS);
    expect(asked()).toEqual([]);
    expect(queue.state()).toEqual({ status: 'idle' });
  });

  it('destroy tears down the wait and the retry: nothing is asked after it', () => {
    queue.select('s', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    sent[0]!.answer.error(refusal(503, '1'));
    queue.destroy();
    vi.advanceTimersByTime(60_000);
    expect(asked(), 'the retry ran after destroy').toEqual([['s', 'A']]);
    const second = new TypeStatsQueue(fetch);
    second.select('s', 'B');
    second.destroy();
    vi.advanceTimersByTime(60_000);
    expect(asked(), 'the wait ran after destroy').toEqual([['s', 'A']]);
  });

  it('a selection in another space tears down the old space\'s retry and request', () => {
    queue.select('s1', 'A');
    vi.advanceTimersByTime(WAIT_MS);
    sent[0]!.answer.error(refusal(503, '1'));
    queue.select('s2', 'A');
    vi.advanceTimersByTime(60_000);
    expect(asked(), 'the old space was asked again').toEqual([['s1', 'A'], ['s2', 'A']]);
    queue.select('s3', 'B');
    vi.advanceTimersByTime(WAIT_MS);
    expect(asked(), 'the new space waited on the old space\'s request').toEqual([['s1', 'A'], ['s2', 'A'], ['s3', 'B']]);
    expect(sent[1]!.answer.observed, 'the old space\'s request is still listened to').toBe(false);
  });
});
