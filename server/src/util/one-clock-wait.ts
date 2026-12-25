/**
 * Is this work a housekeeping walk's, which waits for a space's position clocks ONCE and not again before a read of the clock has worked?
 *
 * Said by the walk runner (`util/housekeeping-walk.ts`) around its work on each space, asked by the clock (`util/position-clock.ts`). A request says
 * nothing and waits as long as its own scope allows.
 *
 * ## What it prevents
 *
 * Three spaces with an unread clock end a walk as a stalled store does, and unlike a hung space they are not put aside, because their other work does not
 * need the clock. Waited for again in every walk they ended every walk, and the spaces behind them got no housekeeping at all (Q-1227).
 *
 * ## Which of the two a caller inside a walk is
 *
 *  - **The walk AWAITS the work**: say nothing. It is a step of the walk, and a refusal at once lets the walk go on to the next space.
 *  - **The walk STARTS the work and goes on** (a conversion run, a rebuild): start it through {@link outsideTheWalk}, or through `detachedWrite`
 *    (`db/write-bound.ts`), which does so. It holds up no other space, and refused at once it would spend its few tries within seconds.
 *
 * Work that forgot to say so is the walk's only until the walk's own work on the space has ended.
 *
 * A walk that nothing repeats before the next start is not under the rule at all: no later walk would find what was read, so it waits in full.
 *
 * ## The longest wait
 *
 * One wait is at most `YTHRIL_HOUSEKEEPING_OP_TIMEOUT_MS` for each operation of the read. The first clock that is late ends the space, and K such spaces in a
 * row end the walk (`util/housekeeping-walk.ts`): K waits, not one for each clock of each space. A repeated walk pays them once until those clocks are read,
 * a walk at the start each time it runs. The boot's link conversion is such a walk, and the server does not listen before it has ended.
 * With the default of 240 s and K = 3 that is about 24 minutes, since the clock of the records is two reads one after the other, and 12 when only one of
 * them hangs. Read from the code, not measured.
 *
 * A module of its own, with no import of ours: the clock's holds are watched by an interval job, which is a walk, so neither side can import the other.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** `undefined` is a stored value: outside every walk ({@link outsideTheWalk}). */
const inAWalk = new AsyncLocalStorage<{ ended: boolean } | undefined>();

/** Run `fn`, a walk's work on one space, under that rule, until it has ended. */
export async function waitingOnceForAClock<T>(fn: () => Promise<T>): Promise<T> {
  const work = { ended: false };
  try { return await inAWalk.run(work, fn); } finally { work.ended = true; }
}

/** Run `fn`, work that a walk starts and does not await, outside that rule: it waits for a clock as long as its own scope allows. */
export const outsideTheWalk = <T>(fn: () => T): T => inAWalk.run(undefined, fn);

/** Whether the caller runs under that rule. */
export const waitsOnceForAClock = (): boolean => inAWalk.getStore()?.ended === false;

/** The limit that ended the read of a clock, or a walk's wait for it. */
export interface ClockLimit { readonly ms: number; readonly env?: string }

/**
 * The clocks that were not read in time, per space and by the stream's name, until a read of the clock works.
 *
 * A space has more than one clock (its records', its file deletions'), and a walk that waited for each of them would be ended by the same three spaces once
 * for each. So streams that share one of these answer a walk by the SPACE: any clock of it that is late is the walk's one wait. A clock
 * that can be read is refused with the late one for that walk; its read is begun, and the next walk finds the answer.
 */
export class LateClocks {
  readonly #spaces = new Map<string, Map<string, ClockLimit>>();

  /** The clock `stream` of the space was not read in time. */
  add(spaceId: string, stream: string, limit: ClockLimit): void {
    const late = this.#spaces.get(spaceId);
    if (late) late.set(stream, limit); else this.#spaces.set(spaceId, new Map([[stream, limit]]));
  }

  /** It has been read. */
  remove(spaceId: string, stream: string): void {
    const late = this.#spaces.get(spaceId);
    if (late?.delete(stream) && late.size === 0) this.#spaces.delete(spaceId);
  }

  /** The limit that ended a wait for a clock of the space: the asked stream's own where it is late, else another's. */
  of(spaceId: string, stream: string): ClockLimit | undefined {
    const late = this.#spaces.get(spaceId);
    return late?.get(stream) ?? late?.values().next().value;
  }
}

/** The late clocks of the server's own streams, the records' and the file deletions'. */
export const lateSpaceClocks = new LateClocks();
