/**
 * Hand out the next position of a space's stream, held until its write ends, and never at or below one handed out before.
 *
 * ## The question it answers
 *
 * "What is the next position of this space's stream, and who is held below it until the write that carries it is over?"
 * Extracted from the file tombstones' clock (`files/tombstones.ts`, Q-346) when the brain records needed the same thing: a
 * reader that pages by a position and moves its cursor to the last row it saw loses any row that lands BELOW the cursor
 * afterwards, so a position a write has taken and not yet committed must stop every reader below it until the write ends. A
 * second implementation of that rule is the one that fails quietly, and bundle-81 would otherwise have written it a third time
 * (the records stream, the file-tombstone stream, and the transaction's floor).
 *
 * ## What a stream is
 *
 * A {@link PositionStream} is a clock and a registry of open holds, built by {@link createPositionStream} and declared
 * by the module that owns what its positions mean: `sync/record-position-stream.ts` (every record family and the brain
 * tombstones, microseconds, a number) and `files/tombstones.ts` (file tombstones, milliseconds, an ISO instant). The clock imports
 * nothing from `config/` or `sync/`; a stream brings its own seed. The differences are parameters of the stream, never of a call:
 *
 *  - **the unit and so the encoding**: microseconds are a safe integer, milliseconds an ISO instant of fixed width;
 *  - **how many positions a stamp takes**: a block of `count` consecutive microseconds for the records (`withPositionHeld`'s
 *    `count`), one shared instant for a file slice.
 *
 * ## What it does that a copy would drop
 *
 *  - **A stamp and its hold are taken in one tick**, so no reader can be handed a position above the stamp between the two.
 *  - **The release is in a `finally`, inside the write bound** (`heldWhile`, `util/horizon-holds.ts`, the one primitive): a write
 *    that throws or never settles still ends the hold.
 *  - **A write whose seed could not be read is refused** (`positions_seed_unavailable`), in every stream: the stored maximum can be above
 *    the wall clock after a restore, and a stamp below a position already handed out is the one thing the clock promises never to do. So
 *    an act with a step that cannot be undone asks for the clock before it ({@link readPositionClock}).
 *  - **A seed that fails is not remembered**: the next caller reads it again.
 *  - **A clock is read again when the store or the members' records under it were replaced** ({@link rereadPositionClocks}): a rename, a restore, a
 *    config.json that another hand wrote. It rises to what stands then, and never goes back.
 *  - **A concurrent allocation never moves the bound back**: `last` only grows.
 *  - **Every reader is capped by {@link settledPositionCap}**, which is computed and never stored (a read must not move the clock).
 *  - **A transaction holds a floor, not a stamp** ({@link withPositionFloorHeld}): a write inside a session has not committed when
 *    it returns, so the stamp's own hold would be released a commit too early. The hold is taken before the session starts and
 *    released in a `finally` after it ends, commit or abort; the caller cannot take the one without the other.
 *  - **The clock band is refused below its bound**: a microsecond stream's positions must sit above the legacy band (every carried
 *    5.6 seq, at most `MAX_SYNC_SEQ`), so a wall clock reading before 2005-09-05T05:58:26.843Z refuses to stamp
 *    (`positions_clock_unusable`) instead of handing out a position a peer's carried mark already covers.
 *
 *  - **A settled write runs the stream's hook** ({@link onSettled}) before it returns (the records stream's triple index, bundle-273), and a stamp
 *    inside a floor of its space leaves it to the floor, whose transaction commits later. Its failure never fails the write. For a
 *    write given a {@link SettlesOwed} the hook runs on while its caller goes on, and the caller joins it before it answers.
 *
 * `last` is per space and per process. Tests set the wall clock through {@link setPositionClockSourceForTest}.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { HorizonHolds, heldWhile, type Hold, type HoldWording } from './horizon-holds.js';
import { log, peerText } from './log.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from './warn-once.js';
import { MAX_SYNC_SEQ } from './seq.js';
import { PositionClockTimeout, PositionClockUnusable, PositionsSeedUnavailable } from './errors.js';
import { LateClocks, waitsOnceForAClock } from './one-clock-wait.js';
import { timePhase } from '../http/phase-timer.js';
import { housekeepingLimit, outsideWriteBound, waitForShared, withinHousekeepingBound } from '../db/write-bound.js';
import { isWriteTimeout } from '../db/write-timeout.js';

/** The unit a stream counts in: microseconds are a number (the records), milliseconds an ISO instant (the file tombstones). */
export type PositionUnit = 'microseconds' | 'milliseconds';

export interface PositionStreamConfig<U extends PositionUnit> {
  /** Names the stream in its errors (`record position`, `file tombstone position`). */
  readonly name: string;
  readonly unit: U;
  /**
   * The highest position the stream has handed out for `spaceId` that is STORED or recorded, in the stream's unit (microseconds, or
   * epoch milliseconds), or `0` when none. Read once per space per process; a rejection is not remembered.
   */
  readonly seed: (spaceId: string) => Promise<number>;
  /** The wall clock in epoch milliseconds. Defaults to `Date.now`; a test replaces it through {@link setPositionClockSourceForTest}. */
  readonly now?: () => number;
  /** How the hold's release lines and watchdog say it; defaults to words built from `name`. */
  readonly wording?: HoldWording;
  /** Where its late clocks are kept: one for all streams of the same spaces, so a walk waits for a space once and not once for each stream. */
  readonly late?: LateClocks;
}

/**
 * What runs after a write a stream held has settled, before the write returns ({@link onSettled}). Handed the space's settled cap, read when
 * it asks. A method of an object, not a function: a method's parameters are bivariant, so a stream of numbers stays a
 * `PositionStream<number | string>` to the clock's functions.
 */
export interface SettledHook<P extends number | string> { after(spaceId: string, settledCap: () => Promise<P>): Promise<void> }
/** This instance's clock for one space: the last position it handed out, in the stream's unit. */
interface Clock { last: number }

/** Microseconds below this are inside the legacy band: a stream counting them must refuse (see the module docblock). */
const MICROSECOND_BAND_FLOOR = MAX_SYNC_SEQ;
/** The first millisecond whose microsecond count is above the legacy band: what the refusal names. */
const FIRST_USABLE_MS = Math.floor(MICROSECOND_BAND_FLOOR / 1000) + 1;

/**
 * Whether the last stamp of a microsecond stream was refused because the wall clock read before the first usable instant: what the gauge
 * `ythril_position_clock_unusable` says. One value for the process, not one per stream: the records stream is the only microsecond stream, a
 * refusal is the wall clock's and not a stream's, and the next stamp of any clock that finds the time right clears it.
 */
let lastStampRefused = false;

/** Is local writing being refused because the wall clock reads before the first usable instant? For the gauge. */
export function positionClockUnusable(): boolean {
  return lastStampRefused;
}

/**
 * A stream of positions: see the module docblock. Built by {@link createPositionStream}, never by `new` elsewhere; its fields are
 * the clock's own, and the functions below are its only readers and writers.
 */
export class PositionStream<P extends number | string = number | string> {
  /** @internal The open holds of this stream, per space. */
  readonly holds: HorizonHolds<P>;
  /** @internal One clock per space, seeded once from the store. */
  readonly clocks = new Map<string, Promise<Clock>>();
  /** @internal What a space counted with until its clock was to be read again: the next read goes on above all of them ({@link rereadPositionClocks}). */
  readonly before = new Map<string, readonly Promise<Clock>[]>();
  /** @internal The wall clock (epoch ms), replaceable for a test. */
  now: () => number;
  /** @internal What runs after a held write settles: set once, by {@link onSettled}. */
  settle: SettledHook<P> | undefined = undefined;

  constructor(
    readonly name: string,
    readonly unit: PositionUnit,
    readonly seed: (spaceId: string) => Promise<number>,
    now: () => number,
    holds: HorizonHolds<P>,
    /** @internal The clocks that were not read in time, with those of the streams that share it. */
    readonly late: LateClocks,
  ) {
    this.holds = holds;
    this.now = now;
  }

  /** @internal The wall clock in the stream's unit. */
  wall(): number {
    const ms = this.now();
    return this.unit === 'microseconds' ? ms * 1000 : ms;
  }

  /** @internal A position in the stream's unit as the stream spells it. */
  encode(units: number): P {
    return (this.unit === 'microseconds' ? units : new Date(units).toISOString()) as P;
  }

  /** @internal The one formula of "what comes next": the wall clock, or one past the last handed out when the wall clock has not moved. */
  next(clock: Clock): number {
    return Math.max(this.wall(), clock.last + 1);
  }
}

/** Default words for a stream that gives none: `<name> held …`, the floor named `position`. */
function defaultWording(name: string): HoldWording {
  return { noun: name, floorKey: 'pos', floorName: 'position', readers: `every reader of ${name}s` };
}

/** Every stream of the process: a store or a config that was replaced concerns the clocks of all of them. */
const streams = new Set<PositionStream>();

/** Build a stream. See {@link PositionStreamConfig}. */
export function createPositionStream(cfg: PositionStreamConfig<'microseconds'>): PositionStream<number>;
export function createPositionStream(cfg: PositionStreamConfig<'milliseconds'>): PositionStream<string>;
export function createPositionStream(cfg: PositionStreamConfig<PositionUnit>): PositionStream {
  // The one construction of a hold registry in the server: every instance of the hold is built here
  // (`a-horizon-hold-has-one-primitive-and-every-instance-calls-it`).
  const holds: HorizonHolds<number | string> = new HorizonHolds<number | string>(cfg.wording ?? defaultWording(cfg.name));
  const stream = new PositionStream(cfg.name, cfg.unit, cfg.seed, cfg.now ?? Date.now, holds, cfg.late ?? new LateClocks());
  streams.add(stream);
  return stream;
}

/**
 * Have the clocks of a space read again, in every stream, before their next stamp: other stored positions or other records of members stand under its id
 * now. `carriedFrom` is the id they stood under before a rename, whose clock counts too.
 *
 * The clock only rises. What it handed out may have been read by a member that pulls, and nothing here records how far: a clock that started lower
 * would place a write below that, and the member would never see it. A write that holds the clock already goes on in the same one.
 *
 * What it prevents: a position below one that was restored, or below what a member has confirmed, while the wall clock lies behind both. The member is
 * never sent such a record, and a prune takes such a deletion for a confirmed one.
 */
export function rereadPositionClocks(spaceId: string, carriedFrom: string = spaceId): void {
  for (const stream of streams) {
    const held = [spaceId, carriedFrom].flatMap(id => [...(stream.before.get(id) ?? []), ...[stream.clocks.get(id)].filter(c => c !== undefined)]);
    if (held.length === 0) continue; // never read in this process: its first read sees what stands now
    stream.before.set(spaceId, [...new Set(held)]);
    stream.clocks.delete(spaceId);
  }
}

/**
 * Run `hook` after every write `stream` holds has settled, before the write returns: the records stream's triple index follower registers
 * here at the application's start (`rdf/triple-index/follow.ts`), so a door answers after its statements are indexed or that hook's wait
 * for them is over. Not run for a stamp
 * inside a floor of the same space ({@link withPositionFloorHeld}: the transaction has not committed; the floor's own settle runs after
 * it). Its failure is logged and never fails the write. One hook per stream: registering the same one again is a no-op, another throws.
 */
export function onSettled<P extends number | string>(stream: PositionStream<P>, hook: SettledHook<P>): void {
  if (stream.settle !== undefined && stream.settle !== hook) throw new Error(`${stream.name}: a hook after a settled write is registered already`);
  stream.settle = hook;
}

/** The floors held in this async context: a stamp inside one of its space has not committed when its write returns. */
const floorsHeld = new AsyncLocalStorage<readonly { readonly stream: PositionStream; readonly spaceId: string }[]>();
/**
 * Whether the calling async context runs inside a floor of `spaceId` on `stream` ({@link withPositionFloorHeld}). A positioned write in a
 * transaction OUTSIDE one settles its stamp before its commit, so the stream's settled hook runs while its record is not yet visible: the
 * triple index's journal (`rdf/triple-index/journal.ts`) asks this to journal such a write as well (bundle-273, Q-764 S2, contract row 3).
 */
export function insideFloorOf(stream: PositionStream, spaceId: string): boolean {
  return floorsHeld.getStore()?.some(f => f.stream === stream && f.spaceId === spaceId) ?? false;
}

/** A failing settle is said once per window per stream and space, not once per write: a repeat is the same news. */
const settleFailures = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/**
 * Run the stream's `afterSettle` for `spaceId` once a held write has settled, unless the write sits inside a floor of the same space. Never
 * throws: the write has landed, and its answer is the write's.
 */
async function afterSettled<P extends number | string>(stream: PositionStream<P>, spaceId: string): Promise<void> {
  const hook = stream.settle;
  if (hook === undefined) return;
  if (floorsHeld.getStore()?.some(f => f.stream === (stream as PositionStream) && f.spaceId === spaceId)) return;
  try {
    await timePhase('index', () => hook.after(spaceId, () => settledPositionCap(stream, spaceId)));
  } catch (err) {
    settleFailures(`${stream.name}\0${spaceId}`, () => log.warn(
      `${peerText(stream.name)}: the work after a settled write of space '${peerText(spaceId)}' failed; the write stands and the next one runs it again: ${peerText(String(err))}`));
  }
}

/**
 * Replace the wall clock of `stream` (or restore `Date.now` with `undefined`). For tests of a clock that went backwards across a
 * restore, a start before 2005 and a seed that fails behind a stored maximum; nothing in the server calls it.
 */
export function setPositionClockSourceForTest(stream: PositionStream, fn: (() => number) | undefined): void {
  stream.now = fn ?? Date.now;
}

/** How long the first read of a clock goes on before it is said: a healthy store answers in milliseconds, so a usual start says nothing. */
const SLOW_READ_MS = 5_000;
const slowReads = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });
/** Said while the read still runs, because its end can be minutes away and the server does not listen while the start waits for it. */
const sayClockIsSlow = (stream: string, spaceId: string): void => {
  slowReads(`${stream}\0${spaceId}`, () => log.warn(
    `The position clock of space '${peerText(spaceId)}' (${peerText(stream)}) is still being read from the database after ${SLOW_READ_MS / 1000} s; what needs it waits or is refused until then`));
};

/**
 * The space's clock, seeded ONCE from `stream.seed` — so a restart with the wall clock behind what an earlier run handed out cannot
 * stamp below a position a peer holds a mark for. A seed that fails is not remembered: the next caller reads again.
 *
 * Every caller that comes meanwhile waits for the one read, and the read and the wait are bounded apart (Q-1192). The read leaves the scope
 * of whoever came first, which would cut it off for the others, and each of its operations ends at the housekeeping figure: a space whose
 * position indexes are still being built scans, and a shorter figure would end that scan at every try. A caller waits for it only as long as
 * its own scope allows (`waitForShared`); the read goes on, and the next caller finds what it read. Either limit is said by one class, with
 * the limit it was ({@link PositionClockTimeout}).
 *
 * A housekeeping walk (`util/one-clock-wait.ts`) does not wait again for a space of which a clock was not read in time (`stream.late`): it has the
 * read begun, is refused at once while there is no answer, and a later walk finds what was read.
 */
async function clockOf(stream: PositionStream, spaceId: string): Promise<Clock> {
  const late = stream.late.of(spaceId, stream.name);
  let clock = stream.clocks.get(spaceId);
  if (!clock) {
    // Taken before the read: one more request to read again, made while this read is out, has this very read among its own.
    const before = stream.before.get(spaceId) ?? [];
    clock = outsideWriteBound(() => withinHousekeepingBound(() => stream.seed(spaceId))).then(
      (top) => { stream.late.remove(spaceId, stream.name); return raisedTo(stream, spaceId, before, top); },
      (err: unknown) => {
        if (!isWriteTimeout(err)) throw err;
        const limit = housekeepingLimit();
        stream.late.add(spaceId, stream.name, limit);
        throw new PositionClockTimeout(stream.name, spaceId, limit, { cause: err });
      });
    stream.clocks.set(spaceId, clock);
    const slow = setTimeout(() => sayClockIsSlow(stream.name, spaceId), SLOW_READ_MS);
    slow.unref();
    clock.then(() => clearTimeout(slow), () => {
      clearTimeout(slow);
      if (stream.clocks.get(spaceId) === clock) stream.clocks.delete(spaceId);
    });
  }
  const walking = waitsOnceForAClock();
  if (walking && late !== undefined && !(await answeredAlready(clock))) throw new PositionClockTimeout(stream.name, spaceId, late, { waited: false });
  const began = performance.now();
  const waited = await waitForShared(`${stream.name} of ${spaceId}`, clock);
  if (waited.finished) return waited.value;
  const limit = { ms: Math.round(performance.now() - began) };
  if (walking) stream.late.add(spaceId, stream.name, limit);
  throw new PositionClockTimeout(stream.name, spaceId, limit);
}

/**
 * The clock at or above `top` and above everything the clocks in `before` handed out. One of them where there is one, so a write that holds it already
 * counts on in the same clock and no position is handed out twice.
 */
async function raisedTo(stream: PositionStream, spaceId: string, before: readonly Promise<Clock>[], top: number): Promise<Clock> {
  const read = await Promise.all(before.map(c => c.catch(() => undefined)));
  if (stream.before.get(spaceId) === before) stream.before.delete(spaceId);
  const held = read.filter((c): c is Clock => c !== undefined);
  const clock = held[0] ?? { last: 0 };
  clock.last = Math.max(0, top, ...held.map(c => c.last));
  return clock;
}

/** Whether the read of a clock has an answer by now: the clock, or a failure that is not one more timeout. Waits for nothing. */
const answeredAlready = (clock: Promise<Clock>): Promise<boolean> => Promise.race([
  clock.then(() => true, (err: unknown) => !(err instanceof PositionClockTimeout)),
  new Promise<boolean>(resolve => { setImmediate(resolve, false); }),
]);

/**
 * The clock for a WRITE: one that could not be read refuses it (`positions_seed_unavailable`), and the cause is what the doors classify, so a
 * store that is down is the store's 503.
 */
async function clockForWrite(stream: PositionStream, spaceId: string): Promise<Clock> {
  try {
    return await clockOf(stream, spaceId);
  } catch (err) {
    throw new PositionsSeedUnavailable(stream.name, spaceId, err);
  }
}

/**
 * Have the space's clock read, and take nothing from it: for an act that will need a position AFTER a step that cannot be undone. Once this has
 * returned, no stamp of the space is refused for want of the first read in this process.
 */
export async function readPositionClock(stream: PositionStream, spaceId: string): Promise<void> {
  await clockForWrite(stream, spaceId);
}

/**
 * Refuse a microsecond stream whose wall clock reads inside the legacy band, and say so in the gauge: set while refusing, cleared by
 * the next stamp that finds the clock right. Nothing is remembered and nothing is handed out. A millisecond stream has no band.
 */
function assertUsable(stream: PositionStream): void {
  if (stream.unit !== 'microseconds') return;
  if (stream.wall() <= MICROSECOND_BAND_FLOOR) {
    lastStampRefused = true;
    throw new PositionClockUnusable(stream.name, new Date(FIRST_USABLE_MS).toISOString());
  }
  lastStampRefused = false;
}

/**
 * Take `count` positions from the space's clock and run `write` holding the first — registered in the same tick that takes it, so no
 * reader can be handed a position above it between the two — and release when the write ENDS, whichever way, inside the write bound
 * ({@link heldWhile}). `write` receives the first position; a block is `first … first + count - 1` (microseconds: consecutive, so
 * positions are distinct with no tie inside the clock band; milliseconds: one stamp shared by the slice, `count` is 1).
 *
 * `write` should be the position-writing operation and nothing else: everything awaited inside it holds every reader of the space
 * below the stamp. `holder` names who holds (one word), for the release line, the watchdog and the gauge — REQUIRED, because a stalled
 * hold nobody can name is the defect `Q-200` fixed.
 */
export async function withPositionHeld<P extends number | string, T>(
  stream: PositionStream<P>, spaceId: string, write: (first: P) => Promise<T>, holder: string,
  /** `settleInto`: let the settled hook run on and hold it there, for a caller that joins it before it answers ({@link SettlesOwed}). */
  opts: { count?: number; settleInto?: SettlesOwed } = {},
): Promise<T> {
  const count = opts.count ?? 1;
  if (!Number.isInteger(count) || count < 1) throw new Error(`withPositionHeld: count must be a positive integer, got ${count}`);
  if (stream.unit === 'milliseconds' && count !== 1) throw new Error('withPositionHeld: a millisecond stream hands out one shared stamp per call');
  stream.holds.requireHolder(holder);
  const clock = await clockForWrite(stream as PositionStream, spaceId);
  assertUsable(stream as PositionStream);
  // Synchronous from here to the hold's registration: nothing is awaited between the stamp and the hold.
  const first = stream.next(clock);
  clock.last = first + count - 1;
  const holds = stream.holds;
  const hold = holds.enter(spaceId, stream.encode(first), holder);
  const result = await heldWhile(holds, spaceId, hold, () => write(stream.encode(first)));
  const settling = afterSettled(stream, spaceId);
  if (opts.settleInto) opts.settleInto.owe(settling); else await settling;
  return result;
}

/**
 * The settled hooks a caller let run on while it went on, and the one wait for all of them (bundle-378, Q-976 S3).
 *
 * ## What it is for
 *
 * The records stream's hook is the triple index's follower, the largest part of a record save (about 84 ms of 130 at BSBM 1 000). The work a
 * commit owes after its write (the link rows, the embedding job) needs the landed write and not the follower, so a commit
 * (`brain/write-plan/commit.ts`) hands one of these to its writes ({@link withPositionHeld}'s `settleInto`) and the two overlap.
 *
 * ## What it prevents
 *
 * **An answer before the index has the write.** The holder calls {@link SettlesOwed.joined} in the `finally` of the work that wrote, before it
 * answers; a hook never rejects ({@link afterSettled} logs its own failure), so the wait cannot replace the work's own outcome.
 */
export class SettlesOwed {
  private readonly owed: Promise<void>[] = [];
  /** Hold one hook that is still running. */
  owe(settling: Promise<void>): void { this.owed.push(settling); }
  /** Resolves when every hook held so far has ended. */
  async joined(): Promise<void> { await Promise.all(this.owed); }
}

/**
 * Hold a FLOOR for the whole of `fn`: no stamp, a floor. Every position stamped while it runs is at or above it, so
 * {@link settledPositionCap} stays below the floor until `fn` settles. For a TRANSACTION: inside a session a write that returns has not
 * committed — the commit is the session's — so a stamp's own hold, released when its write returns, would hand a reader a position whose
 * record is not yet visible, and the reader would step past it (Q-346's shape). Reached through `brain/held-transaction.ts`, which
 * gives the transaction's session the hold's deadline.
 *
 * The floor is also registered as handed out, so a wall clock that is set back while the transaction runs cannot take a stamp below it.
 */
export async function withPositionFloorHeld<P extends number | string, T>(
  stream: PositionStream<P>, spaceId: string, fn: () => Promise<T>, holder: string,
): Promise<T> {
  stream.holds.requireHolder(holder);
  const clock = await clockForWrite(stream as PositionStream, spaceId);
  assertUsable(stream as PositionStream);
  const floor = stream.next(clock);
  clock.last = Math.max(clock.last, floor - 1);
  const holds = stream.holds;
  const inside = [...(floorsHeld.getStore() ?? []), { stream: stream as PositionStream, spaceId }];
  const result = await floorsHeld.run(inside, () => heldWhile(holds, spaceId, holds.enter(spaceId, stream.encode(floor), holder), fn));
  await afterSettled(stream, spaceId);
  return result;
}

/**
 * The next position of the space's clock, taken WITHOUT a hold: for a stamp that orders this instance's own writes against positions and that
 * no reader pages by (a pending file tombstone's `writtenAt`, which the one-per-path rule compares with positions). It is handed out like any
 * other — never equal to or below one handed out before — so a stamp taken here and a position taken later always order.
 *
 * Not for a position a reader can be handed: that needs its write held until it settles ({@link withPositionHeld}), or a reader pages past it.
 */
export async function nextUnheldPosition<P extends number | string>(stream: PositionStream<P>, spaceId: string): Promise<P> {
  const clock = await clockForWrite(stream as PositionStream, spaceId);
  assertUsable(stream as PositionStream);
  const first = stream.next(clock);
  clock.last = first;
  return stream.encode(first);
}

/**
 * The position strictly below which a reader of the stream may read: the lowest stamp (or floor) whose write has not settled, or — with
 * none open — the next position the clock would hand out, COMPUTED and never stored (a read must not move the clock, and any stamp taken
 * later is at or above this). THE one way a reader of a position is capped: a reader that bounds itself by a clock read of its own reads
 * straight through an open hold. Async because the clock is seeded from the store once, so a restart cannot cap below a position already
 * handed out.
 */
export async function settledPositionCap<P extends number | string>(stream: PositionStream<P>, spaceId: string): Promise<P> {
  const clock = await clockOf(stream as PositionStream, spaceId);
  // Read after the await, in one tick with the hold registry: a hold entered while the seed was out is below this answer or equal to it.
  return stream.holds.lowest(spaceId) ?? stream.encode(stream.next(clock));
}

/** The lowest open hold of `spaceId` on `stream`, or undefined when none is open: what a page is capped below. For tests. */
export function lowestOpenPosition<P extends number | string>(stream: PositionStream<P>, spaceId: string): P | undefined {
  return stream.holds.lowest(spaceId);
}

/** How long the oldest open hold of `spaceId` on `stream` has been held, in seconds — 0 when none. For the gauge. */
export function oldestPositionHoldSeconds(stream: PositionStream, spaceId: string): number {
  return stream.holds.oldestAgeSeconds(spaceId);
}

export type { Hold };
