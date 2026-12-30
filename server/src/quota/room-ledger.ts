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
 *   exception (`arriving`): it is offered again by itself, so the kept figure turns it away at once and is renewed for the next time.
 * - **A store that is measured to death.** All who wait at one moment share one measurement; the figure behind a pass is renewed after
 *   {@link RENEW_AFTER_MS} at the earliest and never sooner than {@link REST_PER_MEASURED} times what the last one took.
 * - **An outage made of a missing figure.** A measurement that fails, or that a question has waited {@link ROOM_WAIT_MS} for, refuses nobody. While one
 *   hangs, nobody waits for it a second time.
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

/** What an operation adds. `replaced` reads what it takes away in the same step; it is asked only when the operation does not fit without it. */
export interface Growth extends Partial<Amount> { readonly replaced?: (() => Promise<Partial<Amount>>) | undefined }

/** The room an operation was promised. Every call after the first `end` or `cancel` does nothing. */
export interface RoomHold {
  /** This much of it is written now; the rest is still to come. */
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

/** The limit an operation met, and what its part would take with it: stored, promised and asked together. */
export interface RoomShort { readonly limit: RoomLimit; readonly wouldTake: number }
export type RoomAnswer = { readonly held: RoomHold; readonly short?: undefined } | { readonly short: RoomShort; readonly held?: undefined };

export interface AskOptions {
  /** It comes again by itself when it is refused: the kept figure decides, however old, and only a first one is waited for. */
  readonly arriving?: boolean | undefined;
  /** Free what can be freed; true when something was. Asked once, before a refusal. */
  readonly makeRoom?: (() => Promise<boolean>) | undefined;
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
/** The youngest age at which a kept figure is renewed behind a pass. */
export const RENEW_AFTER_MS = 10_000;
/** How many times its own length the store is left alone after a measurement. */
export const REST_PER_MEASURED = 10;
/** How often a question is measured again because an operation that ended meanwhile may be counted twice. */
const MEASURED_AGAIN_MAX = 3;

const NOTHING: Amount = { files: 0, brain: 0 };
const plus = (a: Amount, b: Amount): Amount => ({ files: a.files + b.files, brain: a.brain + b.brain });
const minus = (a: Amount, b: Amount): Amount => ({ files: a.files - b.files, brain: a.brain - b.brain });
const whole = (part: Partial<Amount>): Amount => ({ files: part.files ?? 0, brain: part.brain ?? 0 });

/** The part of an amount that a limit is on. */
export const TAKES: Readonly<Record<LimitName, (a: Amount) => number>> = {
  space: (a) => a.files + a.brain,
  total: (a) => a.files + a.brain,
  files: (a) => a.files,
  brain: (a) => a.brain,
};

/** How a measurement ended: with a figure, or with the reason there is none. */
type Outcome = { readonly measured: true } | { readonly measured: false; readonly why: unknown };

export class RoomLedger<F extends Amount = Amount> {
  /** The last figure that came back. */
  private kept: F | undefined;
  /** How often the kept figure was declared too low ({@link outdate}), and how often it had been when its measurement began. */
  private outdated = 0;
  private keptSince = 0;
  /** When the last measurement ended, with or without a figure, and how long it took. */
  private endedAt = Number.NEGATIVE_INFINITY;
  private took = 0;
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
    this.now = deps.now ?? Date.now;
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

  /**
   * Wait until there is a figure that can be used, and no longer than a question does. Behind one that stands a newer begins when it is due. A
   * measurement that fails leaves none, and one that hangs is not waited for a second time.
   */
  async known(): Promise<void> {
    if (this.current) { this.renewWhenDue(); return; }
    const outcome = await this.cameWithin(() => this.running?.done ?? this.begin(), this.now() + ROOM_WAIT_MS);
    if (!outcome.measured) this.deps.unmeasured(outcome.why);
  }

  /** May an operation that adds `growth` run under `limits`? With `held`, its room is promised until the caller ends it. */
  async ask(growth: Growth, limits: readonly RoomLimit[], { arriving = false, makeRoom }: AskOptions = {}): Promise<RoomAnswer> {
    let asked = whole(growth);
    if (this.fits(asked, limits)) return this.passed(asked);
    if (growth.replaced) {
      asked = minus(asked, whole(await growth.replaced()));
      if (this.fits(asked, limits)) return this.passed(asked);
    }
    const turnedAway = arriving && this.current ? this.shortOf(asked, limits) : undefined;
    if (turnedAway) {
      void this.begunFromNow();
      return { short: turnedAway };
    }
    let until = this.now() + ROOM_WAIT_MS;
    let again = 0;
    let mayMakeRoom = makeRoom !== undefined;
    for (;;) {
      const outcome = await this.measuredFromNow(until);
      if (!outcome.measured) {
        this.deps.unmeasured(outcome.why);
        return { held: this.hold(asked) };
      }
      const short = this.shortOf(asked, limits);
      if (!short) return { held: this.hold(asked) };
      // An operation that ended while this was measured may stand in the figure and in the promises: only a newer figure can tell.
      if (again < MEASURED_AGAIN_MAX && !this.shortOf(asked, limits, this.open)) { again++; continue; }
      if (mayMakeRoom) {
        mayMakeRoom = false;
        if (await makeRoom?.()) { until = this.now() + ROOM_WAIT_MS; continue; }
      }
      return { short };
    }
  }

  private passed(asked: Amount): RoomAnswer {
    this.renewWhenDue();
    return { held: this.hold(asked) };
  }

  /** Does it fit by what is known now? Without a figure only what makes nothing bigger does. */
  private fits(asked: Amount, limits: readonly RoomLimit[]): boolean {
    return this.current ? !this.shortOf(asked, limits) : limits.every((limit) => TAKES[limit.name](asked) <= 0);
  }

  /** The first limit that has no room for `asked` beside the kept figure and `promised`. A limit stops only what makes its own part bigger. */
  private shortOf(asked: Amount, limits: readonly RoomLimit[], promised = this.promised): RoomShort | undefined {
    const taken = plus(plus(this.kept ?? NOTHING, promised), asked);
    for (const limit of limits) {
      const takes = TAKES[limit.name];
      if (takes(asked) > 0 && takes(taken) > limit.bytes) return { limit, wouldTake: takes(taken) };
    }
    return undefined;
  }

  /** Promise `asked`. What it takes away in one part is not promised as room in the other: it is still there until it is written. */
  private hold(asked: Amount): RoomHold {
    let mine: Amount = { files: Math.max(0, asked.files), brain: Math.max(0, asked.brain) };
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
      landed: (part) => { this.endedSince = plus(this.endedSince, take(whole(part))); },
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

  /** Wait for `measurement` until `until` at the longest, and not at all while one hangs. */
  private async cameWithin(measurement: () => Promise<Outcome>, until: number): Promise<Outcome> {
    const now = this.now();
    const hangs = this.running !== undefined && now - this.running.since >= ROOM_WAIT_MS;
    if (!hangs && until > now) {
      const waited = await this.within(measurement(), until - now);
      if (waited.finished) return waited.value;
    }
    return { measured: false, why: new Error(`the measurement did not come back within ${ROOM_WAIT_MS} ms`) };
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
    if (this.running || this.next) return;
    if (this.now() - this.endedAt < Math.max(RENEW_AFTER_MS, REST_PER_MEASURED * this.took)) return;
    void this.begin();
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
      return outcome;
    };
    const done = this.deps.measure().then(
      (figure) => {
        this.kept = figure;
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
