/**
 * The Graph tab's read of the cloud and its Load all (bundle-443, Q-1090, Q-1101; design revision 2: A-F1, A-F2): kept out of
 * `GraphCloudComponent`, which the code-size ratchet holds at its limit.
 *
 * ## What it prevents
 *
 * - An answer read in the old shape: every read opts in with `kinds=all`, so the server sends the records of every kind with their kind counts
 *   and a cut where it left some out; only that opt-in makes the server cut instead of refusing over its ceiling.
 * - Load all given up on before the server is done: it waits `ALL_WAIT_MS`, its own bound above the server's 60 s deadline for an `all=1`
 *   read, never the 30 s every other read gives up at (`WAIT_GIVE_UP_MS`). The sums, held by
 *   testing/standalone/a-client-wait-covers-the-graph-cloud-read.test.js: a read its deadline stops counts what it did not reach for up to
 *   5 s more (`STOPPED_COUNT_MS`), so an `all=1` answer can take 60 + 5 = 65 s (Load all waits 90 s) and the default `kinds=all` read
 *   10 + 5 = 15 s (the 30 s give-up).
 * - Two Load all reads at once, or a cloud lost to a failed one: a press while one waits asks nothing, and a refusal or a give-up says so in the
 *   notice (`failed`) and leaves the cloud that is drawn as it is.
 */
import { signal } from '@angular/core';
import type { HttpClient } from '@angular/common/http';
import { timeout, type Observable, type Subscription } from 'rxjs';

/** How long Load all waits for its answer, in ms: above the server's `GRAPH_CLOUD_ALL_READ_MS` (60 s) deadline for an `all=1` read. */
export const ALL_WAIT_MS = 90_000;
/** The most records an `all=1` read shows (the server's `GRAPH_CLOUD_ALL_MAX_RECORDS`): past it, Load all cannot show the whole space. */
export const ALL_MAX_RECORDS = 1_000_000;

const cloudUrl = (space: string): string => `/api/brain/spaces/${encodeURIComponent(space)}/graph-cloud`;

/** The read of the cloud of `space`, a space or a personal view: of every kind, and with `all` the raised ceilings of Load all. */
export function cloudRead(http: HttpClient, space: string, all = false): Observable<unknown> {
  return http.get<unknown>(cloudUrl(space), { params: all ? { kinds: 'all', all: '1' } : { kinds: 'all' } });
}

/** Load all: one `all=1` read at a time, its own wait, and its state for the cut notice. */
export class LoadAll {
  /** A read is in flight: the button is disabled and busy. */
  readonly busy = signal(false);
  /** The last read was refused, failed or gave up: the notice says so, and the cloud drawn stays. */
  readonly failed = signal(false);
  /** The cloud drawn is this read's answer: a cut it still carries is the most Load all can show, so asking again would repeat the read. */
  readonly done = signal(false);
  private read: Subscription | null = null;

  /**
   * Read `read$` (`cloudRead(..., true)`), `parse` its answer and hand the result to `answered`; nothing while a read is in flight. An answer
   * `parse` throws on (a body of the wrong shape) is a failed Load all like a refused one: the notice says so and the cloud that is drawn stays.
   */
  start<T>(read$: Observable<unknown>, parse: (body: unknown) => T, answered: (parsed: T) => void): void {
    if (this.busy()) return;
    this.busy.set(true);
    this.failed.set(false);
    this.read = read$.pipe(timeout(ALL_WAIT_MS)).subscribe({
      next: (body) => {
        this.end();
        let parsed: T;
        try { parsed = parse(body); } catch { this.failed.set(true); return; }
        answered(parsed);
        // after `answered`: it loads the answer as the cloud, and loading another cloud cancels this
        this.done.set(true);
      },
      error: () => { this.end(); this.failed.set(true); },
    });
  }

  /** The read in flight, if any, is dropped and its failure forgotten: another cloud is read, or the tab goes. */
  cancel(): void {
    this.read?.unsubscribe();
    this.end();
    this.failed.set(false);
    this.done.set(false);
  }

  private end(): void {
    this.read = null;
    this.busy.set(false);
  }
}
