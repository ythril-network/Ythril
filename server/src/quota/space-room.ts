/**
 * Every operation that makes a space bigger runs inside {@link withRoom}: is there room for it, in the space and on the instance? (Q-982)
 *
 * ## What it prevents
 *
 * - **A limit that is shown and enforced by nobody.** Each writer that asked for itself could forget to, and most did. The question stands in one
 *   place, and it is asked of the space's own limit (`maxGiB`) and the instance's (`storage`) alike.
 * - **An operation that stops half way.** One that consists of several writes asks once, before the first of them, for all of it. What it calls
 *   for the same space runs without a question of its own; a write into another space asks for that space; work it started and did not wait for asks
 *   again once the operation is over, because its room is given back then.
 * - **A price for those who set no limit.** Without one on the space and on the instance the operation runs at once: nothing is measured, and how much
 *   it would bring is not even worked out when it is handed in as a function.
 *
 * - **A limit nobody hears of before it refuses.** Whoever asks here is told by the answer when little is left, and the log says it once
 *   (`quota/room-level.ts`). Both read the figure that is kept for the question. A pass may rest on an old one, but to be told that a space is nearly full
 *   which was emptied since is wrong: so near a limit the figure is of at most {@link TOLD_NO_OLDER_MS}, and a save waits for a newer one.
 *
 * What is measured when, and how promises are counted, is `quota/room-ledger.ts`; what a space holds is `spaces/space-figure.ts`, and what a record
 * write brings is `quota/record-growth.ts`.
 *
 * ## Why the measurement is handed in
 *
 * Every writer imports this module, and what measures a space imports the writers, so an import from here would close a circle through all of them.
 * `spaces/room-sources.ts` hands both in when the server loads. A limit that nobody can measure is a fault of this server and is thrown as one, never
 * taken for a measurement that failed: that one refuses nobody.
 *
 * ## What it does not decide
 *
 * Whether a write may land at all (an act stands for the space, the caller has no right): those are asked by their own gates, after this one. And it
 * asks nothing of a write that makes nothing bigger: a delete never needs room.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { STORAGE_AREAS, getConfig, getStorageConfig, isConfigLoaded } from '../config/loader.js';
import { trackInBackground } from '../util/background-work.js';
import { log, peerText } from '../util/log.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { measureUsage, QuotaError } from './quota.js';
import { plus, RoomLedger, type Amount, type AnsweredHold, type Growth, type LimitName, type RoomHold, type RoomLimit, type RoomShort } from './room-ledger.js';
import { LimitWatch, shareOf, toldFrom } from './room-level.js';
import { noteRoom } from './room-notes.js';

const GiB = 1024 ** 3;
const MINUTE_MS = 60_000;
/** The oldest figure by which a save or the log is told that little room is left. */
const TOLD_NO_OLDER_MS = 5 * MINUTE_MS;
/** The age from which a figure that is only read is measured again behind its reader. */
const SHOWN_NO_OLDER_MS = 60 * MINUTE_MS;

/**
 * What a space holds. Of its files, how much are uploads that are not finished; of its records' part, what is stored and what is still to be computed.
 * `incomplete`: why it holds more than that, empty when the figure is whole.
 */
export interface MeasuredSpace extends Amount { readonly uploads: number; readonly records: number; readonly pending: number; readonly incomplete: readonly string[] }

/** What this module needs to know of a space and cannot import (see above). */
export interface RoomSources {
  readonly measureSpace: (spaceId: string) => Promise<MeasuredSpace>;
  /** Remove the uploads that nobody continues, of one space or (`null`) of all of them; true when that freed something. It never throws. */
  readonly dropIdleUploads: (of: string | null) => Promise<boolean>;
}

let handedIn: RoomSources | undefined;
export function defineRoomSources(sources: RoomSources): void { handedIn = sources; }
function roomSources(): RoomSources {
  if (!handedIn) throw new Error('A storage limit is set and nothing can measure a space: spaces/room-sources.ts was not loaded');
  return handedIn;
}

/** The operations around the running code, each with the space it has room in, for as long as it runs. */
const operations = new AsyncLocalStorage<readonly { readonly spaceId: string; open: boolean }[]>();
/**
 * Runs a measurement outside the request that happens to need it first: everybody who waits shares it, so it must not end with that request's
 * deadline or be written into that request's log lines.
 */
const outsideEveryRequest = AsyncLocalStorage.snapshot();
/** A measurement, and what is done before one, is counted as background work from its start: some are waited for by nobody, and the shutdown closes the database after them. */
const measured = <T>(of: string | null, measure: () => Promise<T>): Promise<T> => (
  trackInBackground('storage-measurement', of, outsideEveryRequest(measure)));

/** What is known of a space or of the instance: its figure with what was promised, who says how near its limits are, and how it refuses. */
interface Bounded<F extends Amount = Amount> {
  readonly ledger: RoomLedger<F>;
  readonly watch: LimitWatch;
  readonly refusal: (short: RoomShort) => QuotaError;
}
/** One per space with a limit, and one for the instance while it has any. Dropped with the limit: what is written meanwhile is held by nobody. */
const spaces = new Map<string, Bounded<MeasuredSpace>>();
let instance: Bounded | undefined;

/** How often each limit refused since this process began. */
const refusals: Record<LimitName, number> = { space: 0, total: 0, files: 0, brain: 0 };
export const storageRefusals = (): Readonly<Record<LimitName, number>> => refusals;

const unmeasuredSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });
const unmeasured = (what: string) => (why: unknown): void => {
  unmeasuredSaid(what, () => log.warn(`What ${what} holds could not be measured, so its storage limit refuses nothing until it can be: ${peerText(why)}`));
};

function boundedSpace(spaceId: string): Bounded<MeasuredSpace> {
  let known = spaces.get(spaceId);
  if (!known) {
    const configured = new Set(getConfig().spaces.map(s => s.id));
    for (const id of spaces.keys()) if (!configured.has(id)) spaces.delete(id);
    const { measureSpace } = roomSources();
    const ledger = new RoomLedger({
      measure: () => measured(spaceId, () => measureSpace(spaceId)),
      unmeasured: unmeasured(`space '${peerText(spaceId)}'`),
    });
    known = {
      ledger,
      watch: new LimitWatch(`Space '${peerText(spaceId)}'`, (limit) => ledger.used(limit)),
      refusal: ({ limit, wouldTake }) => new QuotaError(limit.name, wouldTake / GiB, limit.bytes / GiB, { id: spaceId, pendingGiB: (ledger.figure?.pending ?? 0) / GiB }),
    };
    spaces.set(spaceId, known);
  }
  return known;
}

function boundedInstance(): Bounded {
  if (!instance) {
    const ledger = new RoomLedger({ measure: () => measured(null, measureInstance), unmeasured: unmeasured('this instance') });
    instance = {
      ledger,
      watch: new LimitWatch('This instance', (limit) => ledger.used(limit)),
      refusal: ({ limit, wouldTake }) => new QuotaError(limit.name, wouldTake / GiB, limit.bytes / GiB),
    };
  }
  return instance;
}

async function measureInstance(): Promise<Amount> {
  const { files, brain } = await measureUsage();
  return { files: Math.round(files * GiB), brain: Math.round(brain * GiB) };
}

/** The space's own limit, or none. Before the first setup there is no space. */
function limitsOfSpace(spaceId: string): RoomLimit[] {
  const maxGiB = isConfigLoaded() ? getConfig().spaces.find(s => s.id === spaceId)?.maxGiB : undefined;
  return maxGiB === undefined ? [] : [{ name: 'space', bytes: maxGiB * GiB }];
}

/** The instance's limits of one kind: a hard one refuses, a soft one is only said. */
function limitsOfInstance(kind: 'hardLimitGiB' | 'softLimitGiB'): RoomLimit[] {
  const storage = getStorageConfig();
  return STORAGE_AREAS.flatMap((name) => {
    const gib = storage?.[name]?.[kind];
    return gib === undefined ? [] : [{ name, bytes: gib * GiB }];
  });
}

/** One of the two that a write into a space is held to, with its limits. `holder`: whose bytes they count, the space's or (`null`) those of all spaces. */
interface Bound<F extends Amount = Amount> {
  readonly of: Bounded<F>;
  readonly limits: readonly RoomLimit[];
  readonly soft: readonly RoomLimit[];
  readonly holder: string | null;
}

function boundOfSpace(spaceId: string): Bound<MeasuredSpace> | undefined {
  const limits = limitsOfSpace(spaceId);
  if (limits.length > 0) return { of: boundedSpace(spaceId), limits, soft: [], holder: spaceId };
  spaces.delete(spaceId);
  return undefined;
}

/** A soft limit alone is a bound too: what is written is counted then, so that a save can say it is passed without a measurement of its own. */
function boundOfInstance(): Bound | undefined {
  const limits = limitsOfInstance('hardLimitGiB'), soft = limitsOfInstance('softLimitGiB');
  if (limits.length + soft.length > 0) return { of: boundedInstance(), limits, soft, holder: null };
  instance = undefined;
  return undefined;
}

const boundsOf = (spaceId: string): readonly Bound[] => [boundOfSpace(spaceId), boundOfInstance()].filter(bound => bound !== undefined);

/** Is there a limit that a write into the space could meet? For a caller that has to add up what it brings while it does something else. */
export const isLimited = (spaceId: string): boolean => boundsOf(spaceId).length > 0;

/** What an operation brings, or how to work it out: a function is called only where there is a limit. */
export type AskedGrowth = Growth | (() => Growth | Promise<Growth>);

/** The room of an operation under every limit that was asked for it: the space's own and the instance's. */
export interface HeldRoom extends RoomHold {
  /**
   * For an operation that is not one call, of which `stored` is written by now: have `growth`, which is all that it brings, promised under each limit that
   * was set since the last question too, or throw the {@link QuotaError} of the one that has no room. With `again` every limit is asked, for what goes beyond
   * the promise it gave. What is promised stands meanwhile and afterwards, whatever the answer is. A limit that was only changed is no new one; one that was
   * taken out and set again is.
   */
  askMore(growth: AskedGrowth, how: { readonly stored: Partial<Amount>; readonly again: boolean }): Promise<void>;
}

/** Two promises to one operation under one limit. What lands is taken from the first: the second is for what is written after that. */
const joined = (first: AnsweredHold, more: AnsweredHold): AnsweredHold => ({
  ...first,
  promised: plus(first.promised, more.promised),
  end: () => { first.end(); more.end(); },
  cancel: () => { first.cancel(); more.cancel(); },
});

export interface RoomOptions {
  /** This much of it is written already (`AskOptions`). */
  readonly stored?: Partial<Amount>;
  /** It comes from another member, which offers it again (`AskOptions`, `quota/room-ledger.ts`). */
  readonly arriving?: boolean;
  /** It only moves here from another space: the instance holds it already, so the space's own limit alone is asked. */
  readonly fromAnotherSpace?: boolean;
  /** It is only tried (a dry run): refused as the write would be, and else nothing is promised. Neither is counted, logged or told. */
  readonly onlyTried?: boolean;
}

/**
 * Promise room for `growth` in `spaceId`, or throw the {@link QuotaError} of the limit that has none. For an operation that is not one call (an upload
 * from its first part to its last); everything else goes through {@link withRoom}, which cannot forget to give it back.
 */
export async function holdRoom(spaceId: string, growth: AskedGrowth, { fromAnotherSpace = false, ...how }: RoomOptions = {}): Promise<HeldRoom> {
  const holds = new Map<Bounded, AnsweredHold>();
  const askMore: HeldRoom['askMore'] = async (asked, { stored, again }) => {
    const bounds = boundsOf(spaceId).filter(({ of, holder }) => (again || !holds.has(of)) && (holder !== null || !fromAnotherSpace));
    if (bounds.length === 0) return;
    for (const [of, hold] of await promisedBy(bounds, asked, { ...how, stored }, holds)) {
      const first = holds.get(of);
      holds.set(of, first ? joined(first, hold) : hold);
    }
  };
  await askMore(growth, { stored: how.stored ?? {}, again: false });
  return {
    landed: (part) => { for (const hold of holds.values()) hold.landed(part); },
    comesAgain: (part) => { for (const hold of holds.values()) hold.comesAgain(part); },
    end: () => { for (const hold of holds.values()) hold.end(); },
    cancel: () => { for (const hold of holds.values()) hold.cancel(); },
    askMore,
  };
}

/**
 * Have `growth` promised by all of `bounds`, or by none: then the {@link QuotaError} of the first that has no room is thrown. `before`: what each promised to
 * the same operation, which is not asked for again.
 */
async function promisedBy(
  bounds: readonly Bound[], growth: AskedGrowth, { stored, arriving = false, onlyTried = false }: Pick<RoomOptions, 'stored' | 'arriving' | 'onlyTried'>,
  before: ReadonlyMap<Bounded, AnsweredHold>,
): Promise<ReadonlyMap<Bounded, AnsweredHold>> {
  const { dropIdleUploads } = roomSources();
  const grows = typeof growth === 'function' ? await growth() : growth;
  // Both may need to know what is replaced; it is read once.
  let replaced: Promise<Partial<Amount>> | undefined;
  const read = grows.replaced;
  const asked: Growth = { ...grows, replaced: read && (() => (replaced ??= read())) };

  const holds = new Map<Bounded, AnsweredHold>();
  const giveBack = (): void => { for (const hold of holds.values()) hold.cancel(); };
  try {
    for (const { of, limits, soft, holder } of bounds) {
      const { ledger, watch, refusal } = of;
      // An upload's parts are files: they give no room to a limit on records alone. What arrives may be answered before they are gone.
      const makeRoom = limits.some(l => l.name !== 'brain') ? () => measured(holder, () => dropIdleUploads(holder)) : undefined;
      const { held, short } = await ledger.ask(asked, limits, { had: before.get(of)?.promised, stored, arriving, makeRoom, near: toldFrom(limits, soft) });
      if (short) {
        const refused = refusal(short);
        if (!onlyTried) {
          refusals[refused.area]++;
          watch.log(limits, refused);
        }
        throw refused;
      }
      holds.set(of, held);
    }
    if (!onlyTried) await sayUse(bounds, { files: asked.files ?? 0, brain: asked.brain ?? 0 }, !arriving);
  } catch (err) {
    giveBack();
    throw err;
  }
  if (onlyTried) giveBack();
  return holds;
}

const EVERY_PART: Amount = { files: 1, brain: 1 };

/**
 * A write passed `bounds` or will: tell the log what is new, and the answer that is being made, if one is, each limit on a part that `grew` which is
 * nearly used up or, soft, passed. Nothing is told by a figure that is too old and cannot be renewed, or could be only by waiting where nobody may.
 * The figures are waited for together, so for no longer than one of them is.
 */
async function sayUse(bounds: readonly Bound[], grew: Amount, mayWait = true): Promise<void> {
  if (grew.files <= 0 && grew.brain <= 0) return;
  const canBeTold = await Promise.all(bounds.map(async ({ of: { ledger }, limits, soft }) => {
    // All that was promised since is counted beside the figure, so one that says there is room is right however old it is.
    const isNear = toldFrom(limits, soft).some(({ name, bytes }) => (ledger.used(name) ?? Number.POSITIVE_INFINITY) >= bytes);
    return !isNear || (mayWait ? ledger.known(TOLD_NO_OLDER_MS) : ledger.isYoungerThan(TOLD_NO_OLDER_MS));
  }));
  for (const [i, { of: { watch }, limits, soft }] of bounds.entries()) {
    if (!canBeTold[i]) continue;
    watch.log(limits);
    watch.note(limits, soft, grew);
  }
}

/** The space's own limit was set: tell the answer, and the log, when it leaves little room or none. */
export async function noteLimitOfSpace(spaceId: string): Promise<void> {
  const bound = boundOfSpace(spaceId);
  if (bound) await sayUse([bound], EVERY_PART);
}

/** The space's records are given an index of their own now, which is built after the answer: tell it, where there is a limit, that this takes room. */
export function noteRdfIndex(spaceId: string): void {
  if (isLimited(spaceId)) noteRoom(`rdf ${spaceId}`, `The RDF index of space '${peerText(spaceId)}' is built in the background, and what it takes counts towards the storage limit.`);
}

/** What the space holds of its own limit, for the lines at the start; undefined without a limit, or when it could not be measured. The first write finds the figure. */
export async function holdingOfSpace(spaceId: string): Promise<{ readonly figure: MeasuredSpace; readonly limit: number } | undefined> {
  const bound = boundOfSpace(spaceId);
  if (!bound) return undefined;
  const { of: { ledger, watch }, limits } = bound;
  await ledger.known();
  watch.log(limits);
  return ledger.used('space') === undefined || !ledger.figure || !limits[0] ? undefined : { figure: ledger.figure, limit: limits[0].bytes };
}

/**
 * The used share of each space's own limit, for every space that was written to or measured since the start. It waits for nothing. A figure that is older
 * than {@link SHOWN_NO_OLDER_MS} is measured again behind it: nobody else does it for a space that is only deleted from.
 */
export function usedShares(): ReadonlyMap<string, number> {
  const shares = new Map<string, number>();
  for (const [spaceId, { ledger }] of spaces) {
    const [limit] = limitsOfSpace(spaceId);
    if (limit) ledger.renewOlderThan(SHOWN_NO_OLDER_MS);
    const used = ledger.used('space');
    if (limit && used !== undefined) shares.set(spaceId, shareOf(used, limit.bytes));
  }
  return shares;
}

/** Run `run` as an operation of `spaceId` that has its room already: what it calls for that space asks nothing. */
async function inOperation<T>(spaceId: string, run: () => Promise<T>): Promise<T> {
  const operation = { spaceId, open: true };
  try {
    return await operations.run([...(operations.getStore() ?? []), operation], run);
  } finally {
    operation.open = false;
  }
}

/**
 * Run `run`, which makes `spaceId` bigger by at most `growth`, when there is room for it; else throw the {@link QuotaError} before it starts. The room
 * is held while it runs and given back however it ends.
 */
export async function withRoom<T>(spaceId: string, growth: AskedGrowth, run: () => Promise<T>, options?: RoomOptions): Promise<T> {
  if (operations.getStore()?.some(o => o.open && o.spaceId === spaceId)) return run();
  const room = await holdRoom(spaceId, growth, options);
  try {
    return await inOperation(spaceId, run);
  } finally {
    room.end();
  }
}

/** Run the last step of an operation whose room was held with {@link holdRoom}, which takes the hold as its proof. It does not end the hold. */
export async function withHeldRoom<T>(spaceId: string, _held: RoomHold, run: () => Promise<T>): Promise<T> {
  // Its answer is another one than the one its room was asked in.
  await sayUse(boundsOf(spaceId), EVERY_PART);
  return inOperation(spaceId, run);
}

/**
 * Run an operation that must end whatever the space holds, although what it calls would ask. Each caller stands with its reason in
 * `every-write-that-makes-a-space-bigger-asks-for-room.test.js`.
 */
export function withoutAskingForRoom<T>(spaceId: string, run: () => Promise<T>): Promise<T> {
  return inOperation(spaceId, run);
}

/** Something was stored in `spaceId` without asking (a restore, an import by the administrator, the backup of a schema): the next question waits for a new figure. */
export function storedWithoutAsking(spaceId: string): void {
  spaces.get(spaceId)?.ledger.outdate();
  instance?.ledger.outdate();
}
