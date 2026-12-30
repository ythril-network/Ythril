/**
 * Is there room for an operation that makes a store bigger? The one decision behind every storage limit (Q-982).
 *
 * ## What it knows
 *
 * A figure that was measured some time ago, and what it has promised since. A promise (a hold) counts from the answer until a measurement that
 * began after its end has come back: only that one has surely seen what was written.
 *
 * ## What it prevents
 *
 * - **Many writers that each fit alone and pass the limit together.** Between two measurements every promise counts beside the figure.
 * - **A refusal by an old figure.** Somebody deletes to make room and is refused all the same. So a refusal rests on a measurement that began after
 *   the question. A pass does not need one: the kept figure with the promises is never below what is stored. What arrives from another member is the
 *   exception (`arriving`): it is offered again by itself, so the kept figure turns it away at once. Where there is none it waits for the first one, which is
 *   measured again within the same {@link ROOM_WAIT_MS} when an operation ended meanwhile, and never for room that is made. Behind either refusal room is
 *   made and the figure renewed for the next time.
 * - **A store that is measured to death.** All who wait at one moment share one measurement; the figure behind a pass is renewed after
 *   {@link RENEW_AFTER_MS} at the earliest and never sooner than {@link REST_PER_MEASURED} times what the last one took. The second holds behind a
 *   refused arrival too: a member may offer hundreds of files that do not fit.
 * - **An outage made of a missing figure.** A measurement that fails, or that a question has waited {@link ROOM_WAIT_MS} for, refuses nobody. While one
 *   hangs, nobody waits for it a second time. While one hangs, and for {@link RENEW_AFTER_MS} after one failed, however long that took, the store gives no
 *   figure: what arrives then passes at once, also where a kept figure has no room for it.
 * - **A replacement that is told as growth.** Until the next measurement a promise counts whole, so a large file sent again would show as twice its size.
 *   Where that could be told (`near`), what is replaced is read first and only the difference is promised.
 *
 * ## What it does not do
 *
 * It does not measure, does not know what a space is, and does not say what an operation writes: the caller hands in all three
 * (`quota/space-room.ts`). What a caller writes without asking is seen at the next measurement and not before, which the next question waits for
 * when somebody says that it was written (`outdate`).
 */
import { settledWithin, type SettledWithin } from '../util/time-bound.js';

/** Bytes, split as the limits are. */
export interface Amount { readonly files: number; readonly brain: number }

/** What a limit is on: `space` and `total` on the two parts together, `files` and `brain` on one of them. */
export type LimitName = 'space' | 'total' | 'files' | 'brain';
export interface RoomLimit { readonly name: LimitName; readonly bytes: number }

/**
 * What an operation adds. `replaced` reads what it takes away in the same step; it is asked only when the operation does not fit without it, or comes
 * near a limit (`AskOptions.near`).
 */
export interface Growth extends Partial<Amount> { readonly replaced?: (() => Promise<Partial<Amount>>) | undefined }

/** The room an operation was promised. Every call after the first `end` or `cancel` does nothing. */
export interface RoomHold {
  /**
   * This much is written now; the rest is still to come. It counts whole, also where less was promised: the parts of a file that brings nothing, because
   * it lies here already, take room until the upload is over.
   */
  landed(part: Partial<Amount>): void;
  /**
   * This much of what was written is written once more, in the place of what goes: the parts of an upload that become its file. It is promised without a
   * question, for the bytes are stored already; said just before the first of them go, so that a measurement in between does not miss them.
   */
  comesAgain(part: Partial<Amount>): void;
  /** The operation is over, and what was promised may be written. */
  end(): void;
  /** The operation is over and wrote nothing of what is still open. */
  cancel(): void;
}

/** A hold, and what the question was answered with: what the operation brings beyond what it had been promised before. */
export interface AnsweredHold extends RoomHold { readonly promised: Amount }

/** The limit an operation met, and what its part would take with it: stored, promised and asked together. */
export interface RoomShort { readonly limit: RoomLimit; readonly wouldTake: number }
export type RoomAnswer = { readonly held: AnsweredHold; readonly short?: undefined } | { readonly short: RoomShort; readonly held?: undefined };

export interface AskOptions {
  /** The operation asks once more, for all it brings: this much it was promised before, under these limits, and is not asked for again. */
  readonly had?: Amount | undefined;
  /** This much of the operation is written already, so it stands in the figure or beside it, and no room is promised for it a second time. */
  readonly stored?: Partial<Amount> | undefined;
  /** It comes again by itself when it is refused: the kept figure decides, however old, unless the store gives none now. Only a first one is waited for. */
  readonly arriving?: boolean | undefined;
  /** Free what can be freed; true when something was. Asked once: before a refusal, or behind it when the operation is `arriving`. */
  readonly makeRoom?: (() => Promise<boolean>) | undefined;
  /** The marks from which on somebody is told how full it is: an operation that passes one is promised only what it adds. */
  readonly near?: readonly RoomLimit[] | undefined;
}

export interface LedgerDeps<F extends Amount> {
  /** What is stored now, read after the call. */
  readonly measure: () => Promise<F>;
  /** An operation passed because there was no figure to refuse it by. */
  readonly unmeasured: (why: unknown) => void;
  readonly now?: () => number;
  readonly within?: <T>(work: Promise<T>, ms: number) => Promise<SettledWithin<T>>;
}

/** The longest a question waits for a figure, and the age at which a running measurement counts as one that does not come back. */
export const ROOM_WAIT_MS = 5_000;
/** The youngest age at which a kept figure is renewed behind a pass, and how long a store whose measurement failed counts as one that gives no figure. */
export const RENEW_AFTER_MS = 10_000;
/** How many times its own length the store is left alone after a measurement. */
export const REST_PER_MEASURED = 10;
/** How often a question is measured again because an operation that ended meanwhile may be counted twice. */
const MEASURED_AGAIN_MAX = 3;

const NOTHING: Amount = { files: 0, brain: 0 };
export const plus = (a: Amount, b: Amount): Amount => ({ files: a.files + b.files, brain: a.brain + b.brain });
const minus = (a: Amount, b: Amount): Amount => ({ files: a.files - b.files, brain: a.brain - b.brain });
const whole = (part: Partial<Amount>): Amount => ({ files: part.files ?? 0, brain: part.brain ?? 0 });
const atLeastNothing = (a: Amount): Amount => ({ files: Math.max(0, a.files), brain: Math.max(0, a.brain) });
const lesser = (a: Amount, b: Amount): Amount => ({ files: Math.min(a.files, b.files), brain: Math.min(a.brain, b.brain) });

/**
 * What a question is about. `asked`: what the operation brings beyond what it was promised, by which a limit stops it or does not. `toCome`: the part of
 * that which is not written yet, which is what is promised.
 */
interface Wanted { readonly asked: Amount; readonly toCome: Amount }

/** The part of an amount that a limit is on. */
export const TAKES: Readonly<Record<LimitName, (a: Amount) => number>> = {
  space: (a) => a.files + a.brain,
  total: (a) => a.files + a.brain,
  files: (a) => a.files,
  brain: (a) => a.brain,
};

/** How a measurement ended: with a figure, or with the reason there is none. */
type Outcome = { readonly measured: true } | { readonly measured: false; readonly why: unknown };
const notInTime = (): Error => new Error(`the measurement did not come back within ${ROOM_WAIT_MS} ms`);

export class RoomLedger<F extends Amount = Amount> {
  /** The last figure that came back, and when its measurement began. */
  private kept: F | undefined;
  private keptFrom = Number.NEGATIVE_INFINITY;
  /** How often the kept figure was declared too low ({@link outdate}), and how often it had been when its measurement began. */
  private outdated = 0;
  private keptSince = 0;
  /** When the last measurement ended, how long it took, and why it brought no figure, if it brought none. */
  private endedAt = Number.NEGATIVE_INFINITY;
  private took = 0;
  private failed: { readonly why: unknown } | undefined;
  /** Room is being made behind a refusal. */
  private makingRoom = false;
  /** Promised to operations that still run. */
  private open: Amount = NOTHING;
  /** Promised to operations that ended before the last measurement began, and since. The first part goes when that measurement brings a figure. */
  private endedBefore: Amount = NOTHING;
  private endedSince: Amount = NOTHING;
  private running: { readonly since: number; readonly done: Promise<Outcome> } | undefined;
  /** The measurement that begins when the running one is over, shared by all who asked meanwhile. */
  private next: Promise<Outcome> | undefined;
  private readonly now: () => number;
  private readonly within: <T>(work: Promise<T>, ms: number) => Promise<SettledWithin<T>>;

  constructor(private readonly deps: LedgerDeps<F>) {
    this.now = deps.now ?? (() => Date.now());
    this.within = deps.within ?? settledWithin;
  }

  /** The last figure measured; after a refusal, the one it rests on. */
  get figure(): F | undefined { return this.kept; }

  /** Something was stored that nobody asked for. From now on nothing passes by the kept figure, until a measurement begun after this call came back. */
  outdate(): void { this.outdated++; }

  /** The kept figure, unless it was declared too low since its measurement began. */
  private get current(): F | undefined { return this.keptSince === this.outdated ? this.kept : undefined; }

  /** All that is promised and may not be in the kept figure yet. */
  private get promised(): Amount { return plus(this.open, plus(this.endedBefore, this.endedSince)); }

  /** What is stored and promised of the part that `limit` is on; undefined while there is no figure that can be used. */
  used(limit: LimitName): number | undefined {
    return this.current && TAKES[limit](plus(this.current, this.promised));
  }

  /** Is there a figure that can be used, whose measurement began at most `ms` ago? */
  isYoungerThan(ms: number): boolean { return this.current !== undefined && this.now() - this.keptFrom <= ms; }

  /**
   * For who only says how full it is: wait until there is a figure of at most `noOlderThanMs`, and no longer than a question does. Behind one that stands
   * a newer begins when it is due. False when there is none: the measurement failed, or the store gives none now and is not waited for.
   */
  async known(noOlderThanMs = Number.POSITIVE_INFINITY): Promise<boolean> {
    if (this.isYoungerThan(noOlderThanMs)) { this.renewWhenDue(); return true; }
    if (this.noFigureNow) return false;
    const outcome = await this.cameWithin(() => this.running?.done ?? this.begin(), this.now() + ROOM_WAIT_MS);
    if (!outcome.measured) this.deps.unmeasured(outcome.why);
    return outcome.measured;
  }

  /** For who reads {@link used} and waits for nothing: have a figure that is older than `ms`, or none, measured behind it when that is due. */
  renewOlderThan(ms: number): void { if (!this.isYoungerThan(ms)) this.renewWhenDue(); }

  /** May an operation that adds `growth` run under `limits`? With `held`, its room is promised until the caller ends it. */
  async ask(
    growth: Growth, limits: readonly RoomLimit[], { had = NOTHING, stored = {}, arriving = false, makeRoom, near = [] }: AskOptions = {},
  ): Promise<RoomAnswer> {
    const beyond = minus(whole(growth), had);
    // What was written beyond the promise counts since then. It is part of what is asked for now, as far as that goes.
    const written = lesser(atLeastNothing(beyond), atLeastNothing(minus(whole(stored), had)));
    let wanted: Wanted = { asked: beyond, toCome: minus(beyond, written) };
    if (this.fits(wanted, limits) && (!growth.replaced || this.fits(wanted, near))) return this.passed(wanted);
    if (growth.replaced) {
      const goes = whole(await growth.replaced());
      wanted = { asked: minus(wanted.asked, goes), toCome: minus(wanted.toCome, goes) };
      if (this.fits(wanted, limits)) return this.passed(wanted);
    }
    if (arriving) {
      const none = this.noFigureNow;
      if (none) {
        this.deps.unmeasured(none.why);
        return this.passed(wanted);
      }
      const short = this.current ? this.shortOf(wanted, limits) : undefined;
      if (short) {
        this.renewBehindRefusal(makeRoom);
        return { short };
      }
    }
    let until = this.now() + ROOM_WAIT_MS;
    let again = 0;
    let mayMakeRoom = !arriving;
    for (;;) {
      const outcome = await this.measuredFromNow(until);
      if (!outcome.measured) {
        this.deps.unmeasured(outcome.why);
        return { held: this.hold(wanted) };
      }
      const short = this.shortOf(wanted, limits);
      if (!short) return { held: this.hold(wanted) };
      // An operation that ended while this was measured may stand in the figure and in the promises: only a newer figure can tell.
      if (again < MEASURED_AGAIN_MAX && !this.shortOf(wanted, limits, this.open)) { again++; continue; }
      if (mayMakeRoom) {
        mayMakeRoom = false;
        if (await makeRoom?.()) { until = this.now() + ROOM_WAIT_MS; continue; }
      } else if (arriving && makeRoom) {
        this.makeRoomBehind(makeRoom);
      }
      return { short };
    }
  }

  private passed(wanted: Wanted): RoomAnswer {
    this.renewWhenDue();
    return { held: this.hold(wanted) };
  }

  /** Does it fit by what is known now? Without a figure only what makes nothing bigger does. */
  private fits(wanted: Wanted, limits: readonly RoomLimit[]): boolean {
    return this.current ? !this.shortOf(wanted, limits) : limits.every((limit) => TAKES[limit.name](wanted.asked) <= 0);
  }

  /** The first limit that has no room for what is wanted beside the kept figure and `promised`. A limit stops only what makes its own part bigger. */
  private shortOf({ asked, toCome }: Wanted, limits: readonly RoomLimit[], promised = this.promised): RoomShort | undefined {
    const taken = plus(plus(this.kept ?? NOTHING, promised), toCome);
    for (const limit of limits) {
      const takes = TAKES[limit.name];
      if (takes(asked) > 0 && takes(taken) > limit.bytes) return { limit, wouldTake: takes(taken) };
    }
    return undefined;
  }

  /** Promise what is to come. What the operation takes away in one part is not promised as room in the other: it is still there until it is written. */
  private hold({ asked, toCome }: Wanted): AnsweredHold {
    let mine = atLeastNothing(toCome);
    this.open = plus(this.open, mine);
    /** Take `part` out of what is still promised here, never more than that. */
    const take = (part: Amount): Amount => {
      const taken = { files: Math.min(mine.files, part.files), brain: Math.min(mine.brain, part.brain) };
      mine = minus(mine, taken);
      this.open = minus(this.open, taken);
      return taken;
    };
    let isOver = false;
    return {
      promised: atLeastNothing(asked),
      landed: (part) => {
        if (isOver) return;
        take(whole(part));
        this.endedSince = plus(this.endedSince, whole(part));
      },
      comesAgain: (part) => {
        if (isOver) return;
        mine = plus(mine, whole(part));
        this.open = plus(this.open, whole(part));
      },
      end: () => { isOver = true; this.endedSince = plus(this.endedSince, take(mine)); },
      cancel: () => { isOver = true; take(mine); },
    };
  }

  /** A figure whose measurement begins after this call, waited for until `until` at the longest. */
  private measuredFromNow(until: number): Promise<Outcome> { return this.cameWithin(() => this.begunFromNow(), until); }

  /** A measurement runs that was waited for in vain already, or could have been. */
  private get hangs(): boolean { return this.running !== undefined && this.now() - this.running.since >= ROOM_WAIT_MS; }

  /** Why the store gives no figure now: a measurement hangs, or the last one failed a moment ago. Undefined when nothing says that it gives none. */
  private get noFigureNow(): { readonly why: unknown } | undefined {
    if (this.hangs) return { why: notInTime() };
    return this.now() - this.endedAt < RENEW_AFTER_MS ? this.failed : undefined;
  }

  /** Wait for `measurement` until `until` at the longest, and not at all while one hangs. */
  private async cameWithin(measurement: () => Promise<Outcome>, until: number): Promise<Outcome> {
    const now = this.now();
    if (!this.hangs && until > now) {
      const waited = await this.within(measurement(), until - now);
      if (waited.finished) return waited.value;
    }
    return { measured: false, why: notInTime() };
  }

  /** The measurement that begins now or, while one runs, right after it. */
  private begunFromNow(): Promise<Outcome> {
    if (this.next) return this.next;
    if (!this.running) return this.begin();
    this.next = this.running.done.then(() => {
      this.next = undefined;
      // One that a pass began in between began after everybody who waits here asked.
      return this.running?.done ?? this.begin();
    });
    return this.next;
  }

  private renewWhenDue(): void {
    if (this.isMeasuredOrRests(RENEW_AFTER_MS)) return;
    void this.begin();
  }

  /** Behind a refusal that the kept figure decided: make room, then measure, so that the next one is judged by what is stored then. */
  private renewBehindRefusal(makeRoom: AskOptions['makeRoom']): void {
    if (this.makingRoom || this.isMeasuredOrRests(0)) return;
    if (makeRoom) this.makeRoomBehind(makeRoom);
    else void this.begin();
  }

  /** Make room while nobody waits for it, once at a time, and then measure. Where nothing was freed the store keeps its rest. */
  private makeRoomBehind(makeRoom: () => Promise<boolean>): void {
    if (this.makingRoom) return;
    this.makingRoom = true;
    const isOver = (freed: boolean): void => {
      this.makingRoom = false;
      if (freed || !this.isMeasuredOrRests(0)) void this.begunFromNow();
    };
    void makeRoom().then(isOver, () => isOver(false));
  }

  /**
   * A measurement runs, or the store has its rest: `atLeast` ms and {@link REST_PER_MEASURED} times what the last one took. After one that failed it is
   * {@link RENEW_AFTER_MS}, for as long as that failure stands for a store that gives no figure.
   */
  private isMeasuredOrRests(atLeast: number): boolean {
    const rest = this.failed ? RENEW_AFTER_MS : Math.max(atLeast, REST_PER_MEASURED * this.took);
    return this.running !== undefined || this.next !== undefined || this.now() - this.endedAt < rest;
  }

  /** Start a measurement; none runs. It never rejects. */
  private begin(): Promise<Outcome> {
    this.endedBefore = plus(this.endedBefore, this.endedSince);
    this.endedSince = NOTHING;
    const since = this.now();
    const outdated = this.outdated;
    const over = (outcome: Outcome): Outcome => {
      this.running = undefined;
      this.endedAt = this.now();
      this.took = this.endedAt - since;
      this.failed = outcome.measured ? undefined : outcome;
      return outcome;
    };
    const done = this.deps.measure().then(
      (figure) => {
        this.kept = figure;
        this.keptFrom = since;
        this.keptSince = outdated;
        this.endedBefore = NOTHING;
        return over({ measured: true });
      },
      (why: unknown) => over({ measured: false, why }),
    );
    this.running = { since, done };
    return done;
  }
}
