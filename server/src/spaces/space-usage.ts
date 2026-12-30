/**
 * What each space holds, whole and in its parts, measured once and read by both doors of the spaces list.
 *
 * ## Why this is a module and not four lines in a route
 *
 * `GET /api/spaces` computed it inline. MCP's `list_spaces` did not compute it at all, while `help()` told
 * callers *"Call list_spaces for storage/quota details"* — so a caller who read the authoritative reference and
 * believed it got counts and nothing else. That is the pair of defects this repo produces most: one rule with
 * two implementations, and a schema description that had drifted from the tool it describes.
 *
 * ## The figure is the one the limit is compared with
 *
 * It was the space's files alone, beside a limit (`maxGiB`) that refused nothing. Since a limit refuses (Q-982) the list shows what counts against
 * it: files, staged uploads, records, and what accepted writes will still derive, each by itself, so a full space says what fills it.
 *
 * ## The figure can be a FLOOR, and it has to say so
 *
 * The inline version read `dirSizeBytes` and its comment said *"falls back to 0 on error"*. A space whose files
 * directory the process cannot list then showed **0 GiB used** — which is also what an empty space shows — so
 * the Brain overview's usage bar read 0% against a quota that was in fact being approached, and nothing
 * anywhere said the number was incomplete.
 *
 * `measureDirSize` distinguishes the two: an ABSENT directory is a complete answer of zero (a space that has
 * never held a file uses no files), and anything else that fails is incompleteness with a reason. This carries
 * that through, per space, so both doors report a total or a floor and never one disguised as the other. The parts fail apart: a store that does not
 * answer takes the records from the figure and nothing else, and the reason is in our words, since every token that lists the space reads it.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  measureFilesBySpace, measureUsageWithSpaces, unreadPaths, usageInvalidations, LISTING_USAGE_MAX_AGE_MS, type DirSize, type FilesBySpace, type UsageGiB,
} from '../quota/quota.js';
import { trackInBackground } from '../util/background-work.js';
import { log, peerText } from '../util/log.js';
import { mapLimit } from '../util/map-limit.js';
import { settledWithin } from '../util/time-bound.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { measureStagedUploads, measureStoredPart } from './space-figure.js';

const GiB = 1024 ** 3;

/** GiB. `usageGiB` is the sum of the four parts, and like each of them a FLOOR when `incomplete` is non-empty. */
export interface SpaceUsage {
  usageGiB: number;
  usageFilesGiB: number;
  /** The parts of uploads that are not finished. */
  usageUploadsGiB: number;
  usageRecordsGiB: number;
  /** Vectors and text parts that accepted writes still wait for. */
  usagePendingGiB: number;
  /**
   * Why this figure is a floor, empty when it is a total.
   *
   * A list rather than a boolean because the reason is what an operator acts on — a path and an error code
   * distinguish "the disk is failing" from "the container runs as the wrong user".
   */
  incomplete: string[];
}

/** The usage fields of one space in a list, by the names both doors give them. `usageIncomplete` is there only when the figure is a floor. */
export function spaceUsageFields(usage: SpaceUsage = usageOf(NOTHING, ['usage: not measured'])): Record<string, unknown> {
  const { usageGiB, usageFilesGiB, usageUploadsGiB, usageRecordsGiB, usagePendingGiB, incomplete } = usage;
  return {
    usageGiB, usageFilesGiB, usageUploadsGiB, usageRecordsGiB, usagePendingGiB,
    ...(incomplete.length > 0 ? { usageIncomplete: incomplete } : {}),
  };
}

/** Bytes, by part. */
interface Parts { readonly files: number; readonly uploads: number; readonly records: number; readonly pending: number }
const NOTHING: Parts = { files: 0, uploads: 0, records: 0, pending: 0 };

const usageOf = ({ files, uploads, records, pending }: Parts, incomplete: string[]): SpaceUsage => ({
  usageGiB: (files + uploads + records + pending) / GiB,
  usageFilesGiB: files / GiB, usageUploadsGiB: uploads / GiB, usageRecordsGiB: records / GiB, usagePendingGiB: pending / GiB, incomplete,
});

/**
 * What each requested space holds, one entry per id. The files come from the instance's usage measurement (`quota/quota.ts`): ONE pooled walk
 * of the files tree split by space folder, reused while younger than {@link LISTING_USAGE_MAX_AGE_MS} (bundle-29, Q-106), else a walk of the files
 * tree alone, kept for the next listing. The rest of a space ({@link restOf}) is measured again at the same age. An act that takes files away or to another
 * place (`invalidateUsageCache`) makes the next listing measure again; of a deleted record it knows when what is kept has aged.
 *
 * A space without a folder uses no files: a complete zero. A path the walk could not read outside every space folder (the files root
 * itself) makes every space's figure a floor. A walk that THROWS outright — as opposed to reading part of its subject — is
 * reported as a floor of zero with the error as its reason. Zero is the only honest number when nothing was read, and the reason is
 * what stops it being confused with an empty space.
 */
export async function measureSpaceUsage(spaceIds: readonly string[]): Promise<Map<string, SpaceUsage>> {
  let measured;
  try {
    measured = await measureFilesBySpace(LISTING_USAGE_MAX_AGE_MS);
  } catch (err) {
    return failedUsage(spaceIds, err);
  }
  return spaceUsageOf(measured, spaceIds);
}

/** What the spaces list shows of usage: each space's figure, and the instance's when storage limits are set. */
export interface ListingUsage {
  bySpace: Map<string, SpaceUsage>;
  /** The instance's usage from the same walk as the files in `bySpace`; absent when not asked for, or when the measurement threw. */
  instance?: UsageGiB;
}

/**
 * The spaces list's usage, read from ONE walk of the files kept for {@link LISTING_USAGE_MAX_AGE_MS}: each space's figure, and with
 * `instance` (the route asks when storage limits are set) the instance's figure from the same walk, so the files' subtotals and their total in
 * one answer agree and a reload within the age walks nothing (Q-1039). Without `instance` it is {@link measureSpaceUsage}. A walk that
 * throws leaves every space a floor of zero with the reason, and no instance figure.
 */
export async function measureListingUsage(spaceIds: readonly string[], { instance }: { instance: boolean }): Promise<ListingUsage> {
  if (!instance) return { bySpace: await measureSpaceUsage(spaceIds) };
  let measured;
  try {
    measured = await measureUsageWithSpaces(LISTING_USAGE_MAX_AGE_MS);
  } catch (err) {
    return { bySpace: failedUsage(spaceIds, err) };
  }
  return { bySpace: await spaceUsageOf(measured.filesBySpace, spaceIds), instance: measured.usage };
}

/** Every space a floor of zero, naming why: nothing was read, and zero must not read as an empty space. */
function failedUsage(spaceIds: readonly string[], err: unknown): Map<string, SpaceUsage> {
  const reason = `measurement failed: ${err instanceof Error ? err.message : String(err)}`;
  return new Map(spaceIds.map(id => [id, usageOf(NOTHING, [reason])]));
}

/** How many spaces are measured at once. Each asks the store for the size of every one of its collections. */
const SPACES_AT_ONCE = 4;
/**
 * The longest a list waits for what its spaces hold beside their files. The list is what a page begins with, so a store that hangs must not hold it. A
 * measurement that has run as long hangs: until it comes back or is given up no list waits for it again, nor for one of another space, which the same store
 * would have to answer. What was not measured in time is shown as it is known from before.
 */
const LISTING_WAIT_MS = 5_000;
/** The age from which a measurement that hangs is given up: the next list begins a new one. */
const GIVEN_UP_AFTER_MS = 60_000;

/** Each space's figure from one walk split by space folder and what the space holds beside its files. */
async function spaceUsageOf(measured: FilesBySpace, spaceIds: readonly string[]): Promise<Map<string, SpaceUsage>> {
  forgetWhatIsOver();
  const came = new Map<string, Rest>();
  if (![...running].some(({ since }) => Date.now() - since >= LISTING_WAIT_MS)) {
    await settledWithin(mapLimit(spaceIds, SPACES_AT_ONCE, async (id) => { came.set(id, await restOf(id)); }), LISTING_WAIT_MS);
  }
  return new Map(spaceIds.map((id): [string, SpaceUsage] => {
    const own = measured.bySpace.get(id) ?? { bytes: 0, unreadable: [] };
    const { uploads, stored } = came.get(id) ?? knownOf(id)?.rest ?? NOT_IN_TIME;
    return [id, usageOf({ files: own.bytes, uploads: uploads.bytes, records: stored?.records ?? 0, pending: stored?.pending ?? 0 }, [
      ...unreadPaths([...measured.unreadableOutside, ...own.unreadable, ...uploads.unreadable]),
      ...(stored?.incomplete ?? [came.has(id) ? 'records: the database did not say how much it holds' : 'records and uploads: not measured in time']),
    ])];
  }));
}

/** What a space holds beside its files; without `stored` the store did not answer. */
interface Rest { readonly uploads: DirSize; readonly stored: Awaited<ReturnType<typeof measureStoredPart>> | undefined }
const NOT_IN_TIME: Rest = { uploads: { bytes: 0, unreadable: [] }, stored: undefined };
/** `begunUnder`: how many acts on files had been told (`usageInvalidations`) when the measurement began. One more makes what it says wrong. */
interface Begun { readonly begunUnder: number }
/** `at`: when it came. */
interface KnownRest extends Begun { readonly rest: Rest; readonly at: number }
interface RunningRest extends Begun { readonly spaceId: string; readonly since: number; readonly rest: Promise<Rest> }

/** What is known of each space. It stays, however old it is, until something newer has come or an act on files made it wrong. */
const known = new Map<string, KnownRest>();
/** The measurements that have not come back and are not given up. Every listing that needs one shares it. */
const running = new Set<RunningRest>();
/** Runs a measurement outside the listing that needs it first: others share it, so it must not end with that request or be written into its log lines. */
const outsideEveryRequest = AsyncLocalStorage.snapshot();
const storeSilent = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

const isRight = ({ begunUnder }: Begun): boolean => begunUnder === usageInvalidations();
const knownOf = (spaceId: string): KnownRest | undefined => {
  const last = known.get(spaceId);
  return last && isRight(last) ? last : undefined;
};

/** What is wrong by now, and the measurements that are given up. A space that is gone leaves nothing behind: its removal is such an act on files. */
function forgetWhatIsOver(): void {
  for (const [id, last] of known) if (!isRight(last)) known.delete(id);
  for (const one of running) if (Date.now() - one.since >= GIVEN_UP_AFTER_MS) running.delete(one);
}

/**
 * What is known of the space while it is new enough, or a measurement of it. One in which the store did not answer is not kept: the next listing asks again.
 * It is counted as background work, since a listing that has waited long enough goes on without it.
 */
async function restOf(spaceId: string): Promise<Rest> {
  const last = knownOf(spaceId);
  if (last && Date.now() - last.at < LISTING_USAGE_MAX_AGE_MS) return last.rest;
  const shared = [...running].find(one => one.spaceId === spaceId && isRight(one));
  if (shared) return shared.rest;
  const measure = async (): Promise<Rest> => {
    const rest = await measureRest(spaceId);
    // One that was given up says nothing any more: a newer one may have come before it.
    if (running.delete(mine) && rest.stored && isRight(mine)) known.set(spaceId, { rest, begunUnder: mine.begunUnder, at: Date.now() });
    return rest;
  };
  const mine: RunningRest = {
    spaceId, begunUnder: usageInvalidations(), since: Date.now(), rest: trackInBackground('storage-measurement', spaceId, outsideEveryRequest(measure)),
  };
  running.add(mine);
  return mine.rest;
}

/** It never rejects: `measureDirSize` says what it could not read, and a store that does not answer leaves its part out. */
async function measureRest(spaceId: string): Promise<Rest> {
  const [uploads, stored] = await Promise.all([
    measureStagedUploads(spaceId),
    measureStoredPart(spaceId).catch((err: unknown) => {
      storeSilent(spaceId, () => log.warn(`What the records of space '${peerText(spaceId)}' take could not be measured, so the list of spaces shows less than `
        + `it holds: ${peerText(err instanceof Error ? err.message : err)}`));
      return undefined;
    }),
  ]);
  return { uploads, stored };
}
