/**
 * What this process's change stream has shown of each space's records, in commit order (Q-961 S15; the barrier design's option C): the pure part of
 * the follower (`commit-stream.ts`), which the model checker drives (`testing/standalone/_ledger-model.mjs`).
 *
 * ## The questions it answers
 *
 *  - "Up to which commit time has the stream shown every event?" ({@link certifiedBelow}): a stream position `P` (a resume token's cluster time) says
 *    every event of a commit time before `P` was handed over. A position may stand INSIDE a commit time, a transaction whose events came in several
 *    batches (`a-change-stream-shows-commits-in-the-order-the-triple-index-follower-needs-db`, case 1, the probe), so the time at `P` itself is never
 *    certified: a batch ends one tick below it, and a transaction is never cut.
 *  - "Which records of a space changed after the index's applied time `A`, up to `S`?" ({@link CommitFeed.changedBetween}): the keys of every event of
 *    the space in `(A, S]`, or `null` when this feed does not hold every event after `A` (it started later, or dropped them): the follower then reads
 *    them again from the store's history (a replay) instead of guessing.
 *  - "Does the index at applied time `A` hold the records as of `T_q`?" ({@link CommitFeed.quietBetween}): when the stream certified `T_q` and the feed
 *    holds every event of the space after `A` and none of them is in `(A, T_q]`, the records of the space at `T_q` are the records at `A`.
 *
 * ## What it prevents
 *
 *  - **A transaction shown in part.** A batch ends at {@link certifiedBelow} of the position, never at the last event read, so every event of a commit
 *    time in the batch is in it.
 *  - **A write missed because the feed started after it.** The feed knows from where it holds every event (`knownFrom`); an applied time below that is
 *    a gap, never "quiet", whatever the feed holds.
 *  - **Unbounded memory.** Past {@link FEED_EVENTS_MAX} events of one space the space's events are dropped and its `knownFrom` set past them: the next
 *    apply replays from the store's history.
 *
 * Times are the store's cluster times as unsigned 64-bit integers (`timeOf` in `commit-stream.ts`: seconds in the high half, the increment in the low).
 */

/** The most events one space keeps unapplied before the feed forgets them and the follower replays the space. */
export const FEED_EVENTS_MAX = 200_000;

/** The last commit time a stream at `position` has shown every event of: one tick below it (the position's own time may be cut). */
export function certifiedBelow(position: bigint): bigint {
  return position > 0n ? position - 1n : 0n;
}

/** One space's events not yet known applied, in commit order, and the time after which the list is whole. */
interface SpaceEvents { knownFrom: bigint; times: bigint[]; keys: string[] }

/** Each space's events this process's stream has shown (the module docblock). */
export class CommitFeed {
  private readonly spaces = new Map<string, SpaceEvents>();

  /**
   * `startedAfter`: the feed holds every event of a commit time after it (the stream was opened at `startedAfter + 1`, or earlier). A space the feed has
   * not seen yet holds no events and is whole from there.
   */
  constructor(private readonly startedAfter: bigint) {}

  private of(spaceId: string): SpaceEvents {
    let s = this.spaces.get(spaceId);
    if (s === undefined) { s = { knownFrom: this.startedAfter, times: [], keys: [] }; this.spaces.set(spaceId, s); }
    return s;
  }

  /** The stream showed an event of `spaceId` on the record `key` at commit time `time` (events come in commit order). */
  noteEvent(spaceId: string, time: bigint, key: string): void {
    const s = this.of(spaceId);
    if (s.times.length >= FEED_EVENTS_MAX) {
      // Forgotten whole: the list is whole only after the last event dropped, and the next apply reads the space from the store's history.
      s.knownFrom = time > s.knownFrom ? time : s.knownFrom;
      s.times = [];
      s.keys = [];
      return;
    }
    s.times.push(time);
    s.keys.push(key);
  }

  /**
   * The space lost the events this feed would need (its collections were dropped or renamed, or its index replaced): nothing before `time` counts as
   * known any more.
   */
  forgetUpTo(spaceId: string, time: bigint): void {
    const s = this.of(spaceId);
    if (time > s.knownFrom) s.knownFrom = time;
    const keep = s.times.findIndex(t => t > time);
    if (keep === -1) { s.times = []; s.keys = []; } else { s.times = s.times.slice(keep); s.keys = s.keys.slice(keep); }
  }

  /** The keys of every event of `spaceId` in `(after, upTo]`, each once; `null` when the feed does not hold every event after `after`. */
  changedBetween(spaceId: string, after: bigint, upTo: bigint): string[] | null {
    const s = this.of(spaceId);
    if (s.knownFrom > after) return null;
    const keys = new Set<string>();
    for (let i = 0; i < s.times.length; i++) {
      const t = s.times[i]!;
      if (t > upTo) break;
      if (t > after) keys.add(s.keys[i]!);
    }
    return [...keys];
  }

  /**
   * Whether the records of `spaceId` at `readAt` are its records at `applied`: the stream certified `readAt` (`certified >= readAt`), the feed holds every
   * event after `applied`, and none of them is in `(applied, readAt]`. `applied >= readAt` needs no event at all.
   */
  quietBetween(spaceId: string, applied: bigint, readAt: bigint, certified: bigint): boolean {
    if (applied >= readAt) return true;
    if (certified < readAt) return false;
    const s = this.of(spaceId);
    if (s.knownFrom > applied) return false;
    for (const t of s.times) {
      if (t > readAt) break;
      if (t > applied) return false;
    }
    return true;
  }

  /** The index of `spaceId` stands at `applied`: its events up to it are dropped (the list stays whole after `applied`). */
  applied(spaceId: string, applied: bigint): void {
    const s = this.of(spaceId);
    if (s.knownFrom > applied) return;
    this.forgetUpTo(spaceId, applied);
  }

  /** The commit time of the oldest event of `spaceId` the feed holds, or `null` when it holds none: the space has work for the follower. */
  oldestPending(spaceId: string): bigint | null {
    return this.spaces.get(spaceId)?.times[0] ?? null;
  }

  /** The spaces that hold events (for the follower's wake and for the specs). */
  spacesWithEvents(): string[] {
    return [...this.spaces].filter(([, s]) => s.times.length > 0).map(([id]) => id);
  }

  /** Drop what the feed holds of `spaceId` (a space deleted); it is whole after the last event dropped (or from where it was whole, when it held none). */
  forget(spaceId: string): void {
    const s = this.spaces.get(spaceId);
    if (s === undefined) return;
    // The entry stays, and what it knows stays: a second `forget` on an empty list (the row wake, then the marker-end wake) must not start the space over from the
    // feed's first time, which left `changedBetween` answering [] over events a first `forget` dropped (S15 fix round 3, review F3).
    const last = s.times[s.times.length - 1];
    s.times = [];
    s.keys = [];
    if (last !== undefined && last > s.knownFrom) s.knownFrom = last;
  }
}
