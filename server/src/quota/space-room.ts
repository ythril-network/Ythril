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
 * - **A price for those who set no limit.** Without one on the space and on the instance the operation runs at once and nothing is measured.
 *
 * What is measured when, and how promises are counted, is `quota/room-ledger.ts`; what a space holds is `spaces/space-figure.ts`.
 *
 * ## What it does not decide
 *
 * Whether a write may land at all (an act stands for the space, the caller has no right): those are asked by their own gates, after this one. And it
 * asks nothing of a write that makes nothing bigger: a delete never needs room.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { getConfig, getStorageConfig, isConfigLoaded } from '../config/loader.js';
import { dropIdleUploads } from '../files/chunks.js';
import { measureSpaceFigure, type SpaceFigure } from '../spaces/space-figure.js';
import { log, peerText } from '../util/log.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { measureUsage, QuotaError } from './quota.js';
import { RoomLedger, type Amount, type Growth, type RoomHold, type RoomLimit } from './room-ledger.js';

const GiB = 1024 ** 3;

/** The operations around the running code, each with the space it has room in, for as long as it runs. */
const operations = new AsyncLocalStorage<readonly { readonly spaceId: string; open: boolean }[]>();
/**
 * Runs a measurement outside the request that happens to need it first: everybody who waits shares it, so it must not end with that request's
 * deadline or be written into that request's log lines.
 */
const outsideEveryRequest = AsyncLocalStorage.snapshot();

/** One per space with a limit, and one for the instance while it has any. Dropped with the limit: what is written meanwhile is held by nobody. */
const spaces = new Map<string, RoomLedger<SpaceFigure>>();
let instance: RoomLedger | undefined;

const unmeasuredSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });
const unmeasured = (what: string) => (why: unknown): void => {
  unmeasuredSaid(what, () => log.warn(`What ${what} holds could not be measured, so its storage limit refuses nothing until it can be: ${peerText(why)}`));
};

function ledgerOf(spaceId: string): RoomLedger<SpaceFigure> {
  let ledger = spaces.get(spaceId);
  if (!ledger) {
    const configured = new Set(getConfig().spaces.map(s => s.id));
    for (const id of spaces.keys()) if (!configured.has(id)) spaces.delete(id);
    ledger = new RoomLedger({
      measure: () => outsideEveryRequest(() => measureSpaceFigure(spaceId)),
      unmeasured: unmeasured(`space '${peerText(spaceId)}'`),
    });
    spaces.set(spaceId, ledger);
  }
  return ledger;
}

function ledgerOfInstance(): RoomLedger {
  instance ??= new RoomLedger({ measure: () => outsideEveryRequest(measureInstance), unmeasured: unmeasured('this instance') });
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
  return (['total', 'files', 'brain'] as const).flatMap((name) => {
    const gib = storage?.[name]?.hardLimitGiB;
    return gib === undefined ? [] : [{ name, bytes: gib * GiB }];
  });
}

/**
 * Promise room for `growth` in `spaceId`, or throw the {@link QuotaError} of the limit that has none. For an operation that is not one call (an upload
 * from its first part to its last); everything else goes through {@link withRoom}, which cannot forget to give it back.
 */
export async function holdRoom(spaceId: string, growth: Growth): Promise<RoomHold> {
  const ofSpace = limitsOfSpace(spaceId), ofInstance = limitsOfInstance();
  if (ofSpace.length === 0) spaces.delete(spaceId);
  if (ofInstance.length === 0) instance = undefined;
  // Both may need to know what is replaced; it is read once.
  let replaced: Promise<Partial<Amount>> | undefined;
  const read = growth.replaced;
  const asked: Growth = { ...growth, replaced: read && (() => (replaced ??= read())) };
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
      const { held, short } = await ledger.ask(asked, ofSpace, { makeRoom });
      if (short) throw new QuotaError('space', short.wouldTake / GiB, short.limit.bytes / GiB, { id: spaceId, pendingGiB: (ledger.figure?.pending ?? 0) / GiB });
      holds.push(held);
    }
    if (ofInstance.length > 0) {
      // An upload's parts are files: they give no room to a limit on records alone.
      const { held, short } = await ledgerOfInstance().ask(asked, ofInstance, { makeRoom: ofInstance.some(l => l.name !== 'brain') ? makeRoom : undefined });
      if (short) throw new QuotaError(short.limit.name, short.wouldTake / GiB, short.limit.bytes / GiB);
      holds.push(held);
    }
  } catch (err) {
    all.cancel();
    throw err;
  }
  return all;
}

/**
 * Run `run`, which makes `spaceId` bigger by at most `growth`, when there is room for it; else throw the {@link QuotaError} before it starts. The room
 * is held while it runs and given back however it ends.
 */
export async function withRoom<T>(spaceId: string, growth: Growth, run: () => Promise<T>): Promise<T> {
  const around = operations.getStore() ?? [];
  if (around.some(o => o.open && o.spaceId === spaceId)) return run();
  const room = await holdRoom(spaceId, growth);
  const operation = { spaceId, open: true };
  try {
    return await operations.run([...around, operation], run);
  } finally {
    operation.open = false;
    room.end();
  }
}
