/**
 * The local sweep that restamps a space's converted quantities (`_converted`, Q-992) when what they are computed from changes: the
 * space's quantity marks (a usual unit, a mark added or removed, a layer that arrived by sync) or this instance's UCUM table.
 *
 * Every writer states the value in its own write (`brain/converted-values.ts`), so the sweep only answers a change of the INPUTS no
 * record write saw: the key (`convertedKeyOf`) is the hash of the table's version and the canonical list of marks, and the space's marker
 * (`SpaceConfig.convertedKey`) is the key the last finished pass stamped by. A space whose marker equals its key costs a config read.
 *
 * ## What it prevents
 *
 *  - **A new version for local state.** It writes `_converted` alone, `$set` or `$unset`, never `seq`, a position or anything hashed:
 *    the field is local-only, so a peer is offered nothing and the space hash does not move.
 *  - **Overwriting a concurrent write.** Each row is written with the `seq` it was read at in its filter, so a write that landed after the
 *    read wins and keeps the value it stamped itself. A write that read the OLD meta and landed during the pass is caught by a second
 *    pass over the rows whose position is above the floor read before the first.
 *  - **A marker over a half-done space.** Through `backfillSpaceOnce` (one space) and `backfillSpacesOnce` (the boot, a restore's members):
 *    bounded per operation, one failure report per window, the marker set only when every collection finished, one space's failure never
 *    stopping the others.
 *  - **A write in flight, missed.** A pass first waits until every position held when it began is released (`waitForHeldWrites`), so the
 *    second pass's read below the settled cap reaches the rows those writes land.
 *  - **A pass nobody can see, or one nobody retries.** This module owns every pass: the meta save, the sync cycle, the boot and a restore all run
 *    through {@link restampConvertedIfStale}, which registers it (`convertedStateOf`) so a reader waits for it and a second call joins it, and a pass
 *    that does not finish schedules its own retry, 30 s doubling to 15 min, cleared when a pass finishes. No caller can start one unregistered, and
 *    a standalone space whose pass failed is never left owed until the next restart. A read never starts a pass (`a-read-never-writes-a-space`).
 *  - **One pass per space.** A call for a key that has a pass in flight joins it; a collection is restamped under a per-space lock and only
 *    while the space's key is still the pass's own, so an older pass never writes over a newer one's values or leaves its marker over them.
 *  - **A table that cannot load is not "no value".** The key is made from the loaded table (`convertedKeyOf`), the converter's refusal of the
 *    table propagates, and the pass is unfinished with every stored value and the marker as they were.
 *  - **A walk of its own.** The second pass is `readAfterPosition` (the settled cap, the tie at a position and the readiness of the space
 *    are inside it), the first is the `_id` pager, and a fork or a flagged row is left out of both by the shared clauses.
 *
 * Local state, so a boot pass is allowed (`convention-ythril-synced-data-heals-on-access-never-migrates-at-boot` restricts synced fields).
 */
import { loadedUcumTable } from '@ythril-network/schema';
import { keyedLock } from '../util/keyed-lock.js';
import { holdInBackground, trackInBackground } from '../util/background-work.js';
import { detachedFromWriteRequest } from '../util/write-request-scope.js';
import { withWriteRequest } from '../rdf/triple-index/write-request.js';
import { nextUnheldPosition } from '../util/position-clock.js';
import { recordPositions } from '../sync/record-position-stream.js';
import type { KnowledgeType, SpaceConfig, SpaceMeta } from '../config/types.js';
import { COLLECTION_SUFFIX } from '../config/types-knowledge.js';
import { getConfig } from '../config/loader.js';
import { changeSpaceEntries } from '../config/change-space-entries.js';
import { col, asBulk } from '../db/mongo.js';
import { spaceCollection, type SpacePart } from '../db/space-collection.js';
import { atReadSeq, readSeqOf } from '../db/at-read-seq.js';
import { writeInOneCommands, bulkCommandOf } from '../db/one-command.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { eachIdPage } from '../db/id-keyset-page.js';
import { resolveMetaRefs } from '../spaces/schema-validation.js';
import { readAfterPosition, type PositionStart } from '../util/position-keyset.js';
import { backfillSpaceOnce, type SpaceBackfill, type SpaceBackfillResult } from '../util/space-backfill-pass.js';
import { nominalBackoffMs } from '../util/backoff.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { notFlaggedIfFile } from '../files/live-file-row.js';
import { log, peerText } from '../util/log.js';
import { CONVERTED } from '../sync/local-only-fields.js';
import { convertedOf, convertedKeyOf } from './converted-values.js';
import { eraResolverUnder } from '../spaces/era-under-meta.js';
import { SCHEMA_FINGERPRINT_FIELD } from '../spaces/schema-stamp.js';

/** The walk step a failure is reported under. */
const STEP = 'converted values';
/** Rows read per page, and written per bulk command. */
const PAGE = 500;
/** The kinds a pass walks, each its own unit. */
const KINDS = Object.keys(COLLECTION_SUFFIX) as KnowledgeType[];
/** What a row is read for: the inputs of the value, the value, and the version it is written at. */
const READ = { type: 1, label: 1, properties: 1, seq: 1, [CONVERTED]: 1, [SCHEMA_FINGERPRINT_FIELD]: 1, pos: 1 } as const;

type Row = { _id: string; seq?: number; type?: unknown; label?: unknown; properties?: unknown; [CONVERTED]?: unknown };

/** `convertedKeyOf` lives with the value it keys (`converted-values.ts`), out of the import cycle every writer is in; the sweep and its callers read it here. */
export { convertedKeyOf };

/** Whether two stored converted values say the same: the same properties with the same numbers (absent is none). */
function sameConverted(a: unknown, b: Record<string, number> | undefined): boolean {
  if (a === undefined || a === null) return b === undefined;
  if (b === undefined || typeof a !== 'object') return false;
  const held = a as Record<string, unknown>;
  const keys = Object.keys(b);
  return Object.keys(held).length === keys.length && keys.every(k => held[k] === b[k]);
}

/**
 * Write the converted value of each of `rows` (as they were READ, with their `seq`) where it differs from what the row holds: `_converted`
 * alone, filtered by `_id` and the `seq` read, so a row that moved since is left to the writer that moved it. Returns how many rows changed.
 */
export function restampReadRows(spaceId: string, kind: KnowledgeType, rows: readonly Row[], meta: SpaceMeta | undefined): Promise<number> {
  // A page is a write request of its own: the pass runs behind whatever started it, and its writes are seen whole by the triple index (`rdf/triple-index/write-request.ts`).
  return withWriteRequest(() => restampRowsOnce(spaceId, kind, rows, meta), { own: true });
}

async function restampRowsOnce(spaceId: string, kind: KnowledgeType, rows: readonly Row[], meta: SpaceMeta | undefined): Promise<number> {
  const ops: object[] = [];
  // Q-1002: a row whose stamp is older than the usual unit holds its unit-less values in its era's unit, read once per page.
  const eraOf = await eraResolverUnder(spaceId, meta, kind, rows);
  for (const row of rows) {
    const value = convertedOf(meta, kind, row, eraOf);
    if (sameConverted(row[CONVERTED], value)) continue;
    ops.push({
      updateOne: {
        // The version this row was read at (`atReadSeq`), and never a fork row: an unchosen version carries no value of its own to restamp.
        filter: { ...atReadSeq(row._id, readSeqOf(row)), ...CHOSEN_VERSION_ROWS },
        update: value ? { $set: { [CONVERTED]: value } } : { $unset: { [CONVERTED]: '' } },
      },
    });
  }
  if (ops.length === 0) return 0;
  const part = COLLECTION_SUFFIX[kind];
  const coll = col<Row>(spaceCollection(spaceId, part));
  // Admitted as every space write is (`admitSpaceWrite`): a deletion or wipe of the space registered meanwhile stops the sweep here.
  // One wire command per slice (`writeInOneCommands`): a page of rows is bounded by what the store accepts in one command, not by `PAGE` alone.
  const answers = await admitSpaceWrite(spaceId, part, () => writeInOneCommands(ops,
    (slice, { ordered }) => coll.bulkWrite(asBulk<Row>(slice), { ordered }), { ordered: false, commandKindOf: bulkCommandOf }));
  return answers.reduce((n, r) => n + (r.modifiedCount ?? 0), 0);
}

/**
 * One kind of one space: every row by `_id`, then every row that landed above the floor read first. Returns the rows changed.
 *
 * Both passes read the CHOSEN, unflagged rows (`CHOSEN_VERSION_ROWS`, `notFlaggedIfFile`): a fork row is an unchosen version and a flagged
 * file row a deleted one, and neither is compared, so neither is restamped (a fork that is resolved is rewritten by the keep-writer, which
 * states the value itself).
 */
async function restampCollection(spaceId: string, kind: KnowledgeType, meta: SpaceMeta | undefined, key: string): Promise<number> {
  // Before anything is read: every write that held a position when this began is over, so what it landed is there to be read.
  await waitForHeldWrites(spaceId, COLLECTION_SUFFIX[kind]);
  // One writer per space at a time (`passes`), and each page only while the space's key is still the pass's own.
  return passes.run(spaceId, () => restampWhileCurrent(spaceId, kind, meta, key));
}

/** The two passes over one kind, for a pass whose key is still the space's: see {@link restampCollection}. */
async function restampWhileCurrent(spaceId: string, kind: KnowledgeType, meta: SpaceMeta | undefined, key: string): Promise<number> {
  const part = COLLECTION_SUFFIX[kind];
  const rows = { ...CHOSEN_VERSION_ROWS, ...notFlaggedIfFile(part) };
  if (!isCurrent(spaceId, key)) return 0;
  // The floor: the settled cap before the first pass, less one. A read above every representable position reads nothing and answers the cap
  // (`readAfterPosition`), below which no write is still in flight, so every row committed from here on holds a position above the floor.
  const floor = (await readAfterPosition<Row>(spaceId, part, { pos: Number.MAX_SAFE_INTEGER }, { limit: 1, projection: { _id: 1 } })).cap - 1;
  let changed = 0;
  await eachIdPage<Row>({ collection: spaceCollection(spaceId, part), filter: rows, projection: READ, size: PAGE },
    async (page) => { if (isCurrent(spaceId, key)) changed += await restampReadRows(spaceId, kind, page, meta); });
  // A write that read the old meta and landed during the first pass sits above the floor: read those again, a page at a time by position.
  let after: PositionStart = { pos: floor };
  for (;;) {
    if (!isCurrent(spaceId, key)) break;
    const { rows: landed } = await readAfterPosition<Row>(spaceId, part, after, { limit: PAGE, extra: rows, projection: READ });
    if (landed.length === 0) break;
    changed += await restampReadRows(spaceId, kind, landed.map(r => r.row), meta);
    const last = landed[landed.length - 1]!;
    after = { pos: last.pos, id: last.row._id };
    if (landed.length < PAGE) break;
  }
  return changed;
}

/** One writer per space at a time: a pass's collection is restamped whole before the next pass's first page, so an older pass cannot write over a newer one. */
const passes = keyedLock();

/** How long a pass waits for the writes that held a position when it began; one that holds longer leaves the pass unfinished, to be tried again. */
const HELD_WRITES_WAIT_MS = 60_000;
const HELD_WRITES_POLL_MS = 25;

/**
 * Wait until every position of `spaceId` handed out before this call is released: the barrier is a position taken now (above every earlier one),
 * and the settled cap reaches it when no write that held an older position is still open. A write in flight lands ABOVE the floor the pass
 * reads from, but below no cap until it ends, so a pass that read at once would end on an empty read and leave the row it lands with the value
 * of the meta it read.
 * @throws when a held position is not released within {@link HELD_WRITES_WAIT_MS}: the pass is unfinished and no marker is set.
 */
async function waitForHeldWrites(spaceId: string, part: SpacePart): Promise<void> {
  const barrier = await nextUnheldPosition(recordPositions, spaceId);
  const until = Date.now() + HELD_WRITES_WAIT_MS;
  for (;;) {
    // The cap is `readAfterPosition`'s own (a read above every position reads nothing and answers it), never one taken here.
    const { cap } = await readAfterPosition<Row>(spaceId, part, { pos: Number.MAX_SAFE_INTEGER }, { limit: 1, projection: { _id: 1 } });
    if (cap >= barrier) return;
    if (Date.now() >= until) throw new Error(`a write holding an older position of space '${peerText(spaceId)}' did not end within ${HELD_WRITES_WAIT_MS} ms`);
    await new Promise<void>(resolve => setTimeout(resolve, HELD_WRITES_POLL_MS));
  }
}

/** The key of the space as its live entry holds it now, or `undefined` when the space is gone or its table cannot be read. */
function liveKeyOf(entry: SpaceConfig | undefined): string | undefined {
  if (!entry) return undefined;
  try { return convertedKeyOf(entry.meta ? resolveMetaRefs(entry.meta) : undefined); } catch { return undefined; }
}

/** Whether `key` is still the key of `spaceId`: a pass whose meta moved on writes nothing more and sets no marker (a newer pass owes the space). */
const isCurrent = (spaceId: string, key: string): boolean => liveKeyOf(getConfig().spaces.find(s => s.id === spaceId)) === key;

/** A pass a space owes: the key it restamps to and the plan the walk runs. */
type PassPlan = Omit<SpaceBackfill<KnowledgeType>, 'step' | 'spaceId'>;
interface OwedPass { readonly key: string; readonly plan: PassPlan }

/**
 * What restamping `entry`'s space is, or `undefined` when nothing is owed (its marker equals its key). One answer for every caller, so the
 * unit, the marker and the line it says cannot differ between the sync cycle, the boot and a restore.
 */
function owedPass(entry: SpaceConfig): OwedPass | undefined {
  const spaceId = entry.id;
  const meta = entry.meta ? resolveMetaRefs(entry.meta) : undefined;
  let key: string;
  try {
    key = convertedKeyOf(meta);
  } catch (err) {
    // A table that cannot be read: no key, so no marker and no write. The failure is the pass's own unit, said by the walk like any other.
    return { key: '', plan: { units: KINDS.slice(0, 1), unit: () => Promise.reject(err), label: () => 'UCUM table', markDone: () => false } };
  }
  if (entry.convertedKey === key) return undefined;
  return { key, plan: planOf(spaceId, meta, key) };
}

/** The pass of `spaceId` for `key` (the key of `meta`): each kind restamped, the marker set at the end. */
function planOf(spaceId: string, meta: SpaceMeta | undefined, key: string): Omit<SpaceBackfill<KnowledgeType>, 'step' | 'spaceId'> {
  return {
    units: KINDS,
    unit: (kind) => restampCollection(spaceId, kind, meta, key),
    label: (kind) => COLLECTION_SUFFIX[kind],
    // On the live entry, read after the awaits of the units, and only while the space's key is still this pass's: a meta that moved on while it
    // ran leaves the space owed to the pass of the newer key. A space deleted meanwhile has no entry, and nothing is said.
    markDone: () => changeSpaceEntries([spaceId], space => {
      if (liveKeyOf(space) !== key) return false;
      space.convertedKey = key;
      return true;
    }),
    onFinished: (total) => {
      if (total > 0) log.info(`Restamped the converted quantities of ${total} record(s) of space '${peerText(spaceId)}' after its units or the UCUM table changed.`);
    },
  };
}

/** The pass a space has in flight, by its key: a call for the same key joins it, so one meta save, sync cycle and boot never run it twice at once. */
const inFlight = new Map<string, { readonly key: string; readonly pass: Promise<SpaceBackfillResult> }>();

/** The wait before the first retry of a pass that did not finish; it doubles per failure up to {@link RETRY_CAP_MS}. */
export const RETRY_FIRST_MS = 30_000;
/** The longest wait between two retries of a space whose pass keeps failing. */
export const RETRY_CAP_MS = 15 * 60_000;

/** A space's pending retry: the failure it is on (the back-off step) and its timer while one is armed. */
const retries = new Map<string, { attempt: number; timer: NodeJS.Timeout | undefined }>();

/** A pass finished (or nothing is owed any more, or the space is gone): the back-off starts over and no retry is armed. */
function forgetRetry(spaceId: string): void {
  const state = retries.get(spaceId);
  if (state?.timer) clearTimeout(state.timer);
  retries.delete(spaceId);
}

/**
 * Arm the retry of a space whose pass did not finish, unless one is armed: a retry is a call of {@link restampConvertedIfStale}, so it joins a
 * pass that runs, does nothing for a space that is current or gone (and forgets it), and arms the next, longer one when it fails again. The timer
 * never keeps the process alive.
 */
function scheduleRetry(spaceId: string): void {
  const state = retries.get(spaceId) ?? { attempt: 0, timer: undefined };
  retries.set(spaceId, state);
  if (state.timer) return;
  const wait = nominalBackoffMs(state.attempt++, RETRY_FIRST_MS, RETRY_CAP_MS);
  state.timer = setTimeout(() => { state.timer = undefined; void restampConvertedIfStale(spaceId); }, wait);
  state.timer.unref?.();
}

/**
 * Restamp `spaceId`'s converted values when its key differs from its marker, then set the marker: the ONE door every pass runs through (meta save,
 * sync cycle, boot, restore, rename, the retry). Never throws: a failure is reported by the walk and the pass is retried on its back-off. A space with
 * a pass in flight for the same key answers that pass; a newer key starts its own, whose writes wait for the older pass's page in hand.
 */
export function restampConvertedIfStale(spaceId: string): Promise<SpaceBackfillResult> {
  const entry = getConfig().spaces.find(s => s.id === spaceId);
  if (!entry) { forgetRetry(spaceId); return Promise.resolve({ finished: false, changed: 0, stop: false }); }
  const owed = owedPass(entry);
  if (!owed) { forgetRetry(spaceId); return Promise.resolve({ finished: true, changed: 0, stop: false }); }
  const running = inFlight.get(spaceId);
  if (running && running.key === owed.key) return running.pass;
  // Held as the space's background work of kind `converted-restamp` (`util/background-work.ts`) whoever asked for it, so a test and the shutdown
  // wait for the pass itself; its result stays the caller's.
  const pass: Promise<SpaceBackfillResult> = trackInBackground('converted-restamp', spaceId, detachedFromWriteRequest(() => backfillSpaceOnce({ step: STEP, spaceId, ...owed.plan })
    .then((result) => {
      if (result.finished) forgetRetry(spaceId); else scheduleRetry(spaceId);
      return result;
    })))
    .finally(() => {
      if (inFlight.get(spaceId)?.pass === pass) inFlight.delete(spaceId);
    });
  inFlight.set(spaceId, { key: owed.key, pass });
  return pass;
}

/** What a reader finds of a space's converted values: current, or owed, with the restamp for the space's current key already running when there is one. */
export type ConvertedState = { readonly current: true } | { readonly current: false; readonly running?: Promise<SpaceBackfillResult> };

/**
 * Whether `spaceId`'s converted values are current, and when they are not, the restamp that is running for them. **It starts nothing**: the
 * read doors (`recall`, `filter`) ask here and never reach a write (`a-read-never-writes-a-space`). A restamp is started by what makes the values
 * stale (a meta save, `restampConvertedIfStale`; the sync cycle; a restore; the boot), so a space owed a pass with none running is answered as
 * building and waits for the next of those. A space that is gone, or whose table cannot be read, is owed with nothing running.
 */
export function convertedStateOf(spaceId: string): ConvertedState {
  const entry = getConfig().spaces.find(s => s.id === spaceId);
  const key = liveKeyOf(entry);
  if (key === undefined) return { current: false };
  if (entry?.convertedKey === key) return { current: true };
  const running = inFlight.get(spaceId);
  return running && running.key === key ? { current: false, running: running.pass } : { current: false };
}

/**
 * The passes of `spaceIds` that are owed, one space at a time, each through {@link restampConvertedIfStale} so each is registered while it runs.
 * Only the spaces that owe a pass are walked (decided before this returns). Each owing space is held as background work of kind
 * `converted-restamp` from the moment this returns until its own pass ended, so a wait for a space later in the turn waits for the passes before
 * it too, and never ends before its own began. Each is a walk of its own (`backfillSpaceOnce`: bounded, one failure report per window), so one
 * space's failure never stops the others; a store that is not answering fails each pass at once and every failed pass is retried on its own
 * back-off, so no space is left owed with nothing scheduled.
 */
function restampOwedInTurn(spaceIds: readonly string[]): Promise<void> {
  const owing = spaceIds.filter((id) => {
    const entry = getConfig().spaces.find(s => s.id === id);
    return entry !== undefined && owedPass(entry) !== undefined;
  });
  // The first pass is begun here, not a microtask later, so a reader asking right after this returns finds it running (`convertedStateOf`).
  let turn: Promise<unknown> | undefined;
  for (const spaceId of owing) {
    const pass = detachedFromWriteRequest(() => (turn === undefined ? restampConvertedIfStale(spaceId) : turn.then(() => restampConvertedIfStale(spaceId))));
    turn = trackInBackground('converted-restamp', spaceId, pass);
  }
  return (turn ?? Promise.resolve()).then(() => undefined);
}

/**
 * Forget the markers of `spaceIds` and restamp them in the background, one space at a time: what a restore does, whose raw load lands rows without
 * their converted values (`db/restore.ts`). Forgotten first, so a pass that cannot finish is retried on its back-off.
 */
export function forgetConvertedKeys(spaceIds: readonly string[]): void {
  changeSpaceEntries(spaceIds, entry => {
    if (entry.convertedKey === undefined) return false;
    delete entry.convertedKey;
    return true;
  });
  holdInBackground('converted-restamp', null, detachedFromWriteRequest(() => restampOwedInTurn(spaceIds)));
}

/**
 * The pass of `spaceId` for a caller that does not wait for it (a stored meta write's follower): begun in the caller's turn, so a reader that
 * asks right after the write finds it running (`convertedStateOf`), and held as the space's background work until it ended. Never rejects.
 */
export function restampConvertedBehind(spaceId: string): void {
  holdInBackground('converted-restamp', spaceId, detachedFromWriteRequest(() => restampConvertedIfStale(spaceId)));
}

/**
 * Every configured space, one at a time, after the boot: what changed while this instance was down (a new table, a new release). Each pass is
 * bounded and isolated by its walk, and a pass that fails (a store that is not answering included) is retried on its back-off.
 */
export async function restampConvertedAtBoot(): Promise<void> {
  // The table is read once, here, before any space: a table that cannot load stops the boot pass with its own refusal (the boot says so once),
  // and every later write, sync arrival and pass meets the same refusal instead of a record with no value.
  loadedUcumTable();
  await restampOwedInTurn(getConfig().spaces.map(s => s.id));
}
