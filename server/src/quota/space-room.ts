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
import { RoomLedger, type Amount, type Growth, type RoomHold, type RoomLimit } from './room-ledger.js';

const GiB = 1024 ** 3;

/** What a space holds, and how much of its records' part is still to be computed. */
export interface MeasuredSpace extends Amount { readonly pending: number }

/** What this module needs to know of a space and cannot import (see above). */
export interface RoomSources {
  readonly measureSpace: (spaceId: string) => Promise<MeasuredSpace>;
  /** Remove the uploads of the space that nobody continues; true when one went. */
  readonly dropIdleUploads: (spaceId: string) => Promise<boolean>;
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
/** A measurement is counted as background work from its start: some are waited for by nobody, and the shutdown closes the database after them. */
const measured = <T>(of: string | null, measure: () => Promise<T>): Promise<T> => (
  trackInBackground('storage-measurement', of, outsideEveryRequest(measure)));

/** One per space with a limit, and one for the instance while it has any. Dropped with the limit: what is written meanwhile is held by nobody. */
const spaces = new Map<string, RoomLedger<MeasuredSpace>>();
let instance: RoomLedger | undefined;

const unmeasuredSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });
const unmeasured = (what: string) => (why: unknown): void => {
  unmeasuredSaid(what, () => log.warn(`What ${what} holds could not be measured, so its storage limit refuses nothing until it can be: ${peerText(why)}`));
};

function ledgerOf(spaceId: string): RoomLedger<MeasuredSpace> {
  let ledger = spaces.get(spaceId);
  if (!ledger) {
    const configured = new Set(getConfig().spaces.map(s => s.id));
    for (const id of spaces.keys()) if (!configured.has(id)) spaces.delete(id);
    const { measureSpace } = roomSources();
    ledger = new RoomLedger({
      measure: () => measured(spaceId, () => measureSpace(spaceId)),
      unmeasured: unmeasured(`space '${peerText(spaceId)}'`),
    });
    spaces.set(spaceId, ledger);
  }
  return ledger;
}

function ledgerOfInstance(): RoomLedger {
  instance ??= new RoomLedger({ measure: () => measured(null, measureInstance), unmeasured: unmeasured('this instance') });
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

function limitsOfInstance(): RoomLimit[] {
  const storage = getStorageConfig();
  return STORAGE_AREAS.flatMap((name) => {
    const gib = storage?.[name]?.hardLimitGiB;
    return gib === undefined ? [] : [{ name, bytes: gib * GiB }];
  });
}

/** Is there a limit that a write into the space could meet? For a caller that has to add up what it brings while it does something else. */
export const isLimited = (spaceId: string): boolean => limitsOfSpace(spaceId).length > 0 || limitsOfInstance().length > 0;

/** What an operation brings, or how to work it out: a function is called only where there is a limit. */
export type AskedGrowth = Growth | (() => Growth | Promise<Growth>);

const NOTHING_HELD: RoomHold = { landed: () => {}, end: () => {}, cancel: () => {} };

/** `arriving`: it comes from another member, which offers it again (`AskOptions`, `quota/room-ledger.ts`). */
export interface RoomOptions { readonly arriving?: boolean }

/**
 * Promise room for `growth` in `spaceId`, or throw the {@link QuotaError} of the limit that has none. For an operation that is not one call (an upload
 * from its first part to its last); everything else goes through {@link withRoom}, which cannot forget to give it back.
 */
export async function holdRoom(spaceId: string, growth: AskedGrowth, { arriving }: RoomOptions = {}): Promise<RoomHold> {
  const ofSpace = limitsOfSpace(spaceId), ofInstance = limitsOfInstance();
  if (ofSpace.length === 0) spaces.delete(spaceId);
  if (ofInstance.length === 0) instance = undefined;
  if (ofSpace.length === 0 && ofInstance.length === 0) return NOTHING_HELD;
  const { dropIdleUploads } = roomSources();
  const grows = typeof growth === 'function' ? await growth() : growth;
  // Both may need to know what is replaced; it is read once.
  let replaced: Promise<Partial<Amount>> | undefined;
  const read = grows.replaced;
  const asked: Growth = { ...grows, replaced: read && (() => (replaced ??= read())) };
  const makeRoom = (): Promise<boolean> => dropIdleUploads(spaceId);

  const holds: RoomHold[] = [];
  const all: RoomHold = {
    landed: (part) => { for (const hold of holds) hold.landed(part); },
    end: () => { for (const hold of holds) hold.end(); },
    cancel: () => { for (const hold of holds) hold.cancel(); },
  };
  try {
    if (ofSpace.length > 0) {
      const ledger = ledgerOf(spaceId);
      const { held, short } = await ledger.ask(asked, ofSpace, { arriving, makeRoom });
      if (short) throw new QuotaError('space', short.wouldTake / GiB, short.limit.bytes / GiB, { id: spaceId, pendingGiB: (ledger.figure?.pending ?? 0) / GiB });
      holds.push(held);
    }
    if (ofInstance.length > 0) {
      // An upload's parts are files: they give no room to a limit on records alone.
      const { held, short } = await ledgerOfInstance().ask(asked, ofInstance, { arriving, makeRoom: ofInstance.some(l => l.name !== 'brain') ? makeRoom : undefined });
      if (short) throw new QuotaError(short.limit.name, short.wouldTake / GiB, short.limit.bytes / GiB);
      holds.push(held);
    }
  } catch (err) {
    all.cancel();
    throw err;
  }
  return all;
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
export async function withRoom<T>(spaceId: string, growth: AskedGrowth, run: () => Promise<T>): Promise<T> {
  if (operations.getStore()?.some(o => o.open && o.spaceId === spaceId)) return run();
  const room = await holdRoom(spaceId, growth);
  try {
    return await inOperation(spaceId, run);
  } finally {
    room.end();
  }
}

/** Run the last step of an operation whose room was held with {@link holdRoom}, which takes the hold as its proof. It does not end the hold. */
export function withHeldRoom<T>(spaceId: string, _held: RoomHold, run: () => Promise<T>): Promise<T> {
  return inOperation(spaceId, run);
}

/**
 * Run an operation that must end whatever the space holds, although what it calls would ask. Each caller stands with its reason in
 * `every-write-that-makes-a-space-bigger-asks-for-room.test.js`.
 */
export function withoutAskingForRoom<T>(spaceId: string, run: () => Promise<T>): Promise<T> {
  return inOperation(spaceId, run);
}

/** Something large was stored in `spaceId` without asking (a restore, an import by the administrator): the next question waits for a new figure. */
export function storedWithoutAsking(spaceId: string): void {
  spaces.get(spaceId)?.outdate();
  instance?.outdate();
}
