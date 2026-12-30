/**
 * The pass over the dates a space already stores: every date with one clear meaning is put into the standard form, in place (Q-631).
 *
 * ## The question it answers
 *
 * *"Has this space still entries that hold a date in another form?"* A write door and an arriving page turn what they take, so such entries come
 * from before 7.0: an upgrade, a backup of 6.x, a way back to 6.x and forth again. The three are one case, because the space remembers how far its
 * entries were read (`datesReadThrough` on its counter document) and every one of them leaves entries behind that mark, or no mark.
 *
 * ## What it prevents
 *
 * - **Two texts of one moment on two members.** Each member turns its own entries, without a new version and without telling anyone. An entry sent
 *   before that would meet the turned one at the same version with another text, and become an open version nobody wrote. So from the start until
 *   its pass has ended, a space takes no part in sync (`datesHeld`, asked by every door through `assertPositionsReady`): the answer is the `503`
 *   a member reads as "wait". Reads and writes of its own go on.
 * - **A change written over.** Each date is set only where it still reads as it was read here. An entry changed meanwhile keeps the change, and
 *   its other dates are turned all the same.
 * - **A mark that covers what was not read.** The mark moves after the writes it stands for, and only from where this pass found it. A restore
 *   sets it back to the beginning, and a pass that began before the restore then stops instead of moving it on.
 *
 * ## What it leaves
 *
 * A date with no clear meaning, and an open version: its id is made from its text (`brain/fork-keep.ts` turns it when somebody keeps it).
 *
 * ## The order of reading
 *
 * By position, without the cap other readers put on it (`readAfterPosition`). They hand a position on to somebody who never comes back below it.
 * Here an entry a write is about to move stands at its old position until that write lands and at a higher one afterwards, so a pass that goes
 * upwards meets it at one of the two; and a new entry was turned at its door.
 */
import { col, asFilter, asUpdate } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { writeInOneCommands } from '../db/one-command.js';
import { getConfig } from '../config/loader.js';
import type { SpaceCounterDoc } from '../config/types.js';
import { turnDates } from '../brain/stated-dates.js';
import { DATE_PATHS, dateAt } from '../brain/chrono-date-filter.js';
import { isShuttingDown } from '../lifecycle.js';
import { configuredSpaceIds } from '../spaces/space-lookup.js';
import { renameTakesAway } from '../spaces/space-op-marker.js';
import { startInBackground } from '../util/background-work.js';
import { eachSpace, walkSpaces } from '../util/housekeeping-walk.js';
import { intervalJob } from '../util/interval-job.js';
import { log, peerText } from '../util/log.js';
import { positionKeysetFilters, POSITION_KEYSET_SORT } from '../util/position-keyset.js';
import { tieThenRange } from '../util/seq-keyset.js';
import { singleFlight } from '../util/single-flight.js';
import { positionsBuildingSpaces } from '../metrics/registry.js';
import {
  COUNTERS, holdDatesOf, positionsHeldUntilDetected, positionsOwed, releaseDatesOf, spacesWithDatesHeld,
} from './positions-ready.js';
import { arrivalRow, withLandingStamp } from './record-position-stream.js';
import { MAX_FORKS_PER_RECORD } from './upsert-plan.js';

/** The walk step a failure is reported under. */
const STEP = 'stored dates';
/** Entries read, and written, at once. */
const CHUNK = 1_000;
/** Entries one space is read by before the next has its turn, so that a long space holds back no short one. */
const ROWS_A_TURN = 10 * CHUNK;
/** How often a space whose pass did not end is tried again. */
const RETRY_MS = 60_000;

/** How far a space's entries were read: the last one, in the order of position and id. */
interface Mark { pos: number; id: string }
/** Before every entry. A restore writes it instead of taking the mark away, so that a pass which found no mark does not take the restored space for its own. */
const BEGINNING: Mark = Object.freeze({ pos: 0, id: '' });
/** The space's counter document with the field of this module: a rename moves it whole (`moveCounterDoc`), and every other writer of it leaves the field alone. */
interface MarkedCounterDoc extends SpaceCounterDoc { datesReadThrough?: Mark }

/** A chrono entry as the pass reads it: where it stands, whether it is an open version, and its three dates. */
interface Row { _id: string; pos: number; seq: number; forkOf?: string; startsAt?: unknown; endsAt?: unknown; recurrence?: { until?: unknown } }
const READ: Readonly<Record<string, 1>> = Object.fromEntries([...DATE_PATHS, 'pos', 'seq', 'forkOf'].map(field => [field, 1 as const]));

/** What one call did: whether the space was read to its end, and how many entries held a date to turn. */
export interface StoredDatesRead { readonly finished: boolean; readonly changed: number }

const counters = () => col<MarkedCounterDoc>(COUNTERS);

async function markOf(spaceId: string): Promise<Mark | undefined> {
  return (await counters().findOne(asFilter<MarkedCounterDoc>({ _id: spaceId }), { projection: { datesReadThrough: 1 } }))?.datesReadThrough;
}

/**
 * Move the mark from `from` to `to`, and answer whether it was still at `from`. A space without a counter document has nowhere to keep one: its
 * pass goes on, and the next start reads it again. No document is made here, because one without the position fields reads as left by 5.6.
 */
async function moveMark(spaceId: string, from: Mark | undefined, to: Mark): Promise<boolean> {
  const moved = await counters().updateOne(
    asFilter<MarkedCounterDoc>({ _id: spaceId, datesReadThrough: from ?? { $exists: false } }),
    asUpdate<MarkedCounterDoc>({ $set: { datesReadThrough: to } }),
  );
  return moved.matchedCount > 0 || await counters().countDocuments(asFilter<MarkedCounterDoc>({ _id: spaceId }), { limit: 1 }) === 0;
}

/** The first `limit` entries after `mark`. */
function rowsAfter(spaceId: string, mark: Mark, limit: number): Promise<Row[]> {
  const chrono = col<Row>(spaceCollection(spaceId, 'chrono'));
  const { tie, range } = positionKeysetFilters(mark, Infinity);
  return tieThenRange<Row, number>(
    (filter, n) => chrono.find(asFilter<Row>(filter), { projection: READ }).sort({ ...POSITION_KEYSET_SORT }).limit(n).toArray(), tie, range, limit,
  );
}

/**
 * Give those of `rows` that have open versions a new position, so that the members are offered them again: which of two contents is the entry and
 * which the open version goes by their texts, and turned texts can order the other way round.
 */
async function offerAgain(spaceId: string, rows: readonly Row[]): Promise<void> {
  const chrono = col<Row>(spaceCollection(spaceId, 'chrono'));
  const versions = await chrono.find(asFilter<Row>({ forkOf: { $in: rows.map(r => r._id) } }), { projection: { forkOf: 1 } })
    .limit(rows.length * MAX_FORKS_PER_RECORD).toArray();
  const withVersions = new Set(versions.map(v => v.forkOf));
  const again = rows.filter(r => withVersions.has(r._id));
  if (again.length === 0) return;
  await withLandingStamp(spaceId, again.map(r => arrivalRow(r.seq)), patches => writeInOneCommands(again.map((r, i) => ({
    updateOne: { filter: asFilter<Row>({ _id: r._id, seq: r.seq }), update: asUpdate<Row>({ $set: patches[i]! }) },
  })), (slice, { ordered }) => chrono.bulkWrite(slice, { ordered }), { ordered: false }), 'stored-dates.offer-again');
}

/** Turn the dates of `rows`, and answer how many of them held one to turn. */
async function turnRows(spaceId: string, rows: readonly Row[]): Promise<number> {
  const turned = rows.filter(row => row.forkOf === undefined).map(row => ({ row, ...turnDates(row) })).filter(t => t.turned !== undefined);
  if (turned.length === 0) return 0;
  // First, so that a pass that ends between the two writes finds the entry above its mark, with its dates still to turn.
  await offerAgain(spaceId, turned.map(t => t.row));
  const chrono = col<Row>(spaceCollection(spaceId, 'chrono'));
  await writeInOneCommands(turned.flatMap(({ row, entry, turned: asSent }) => Object.entries(asSent!).map(([path, sent]) => ({
    updateOne: { filter: asFilter<Row>({ _id: row._id, [path]: sent }), update: asUpdate<Row>({ $set: { [path]: dateAt(entry, path) } }) },
  }))), (slice, { ordered }) => chrono.bulkWrite(slice, { ordered }), { ordered: false });
  return turned.length;
}

/** How one turn of a space ended: read to its end, with more to read, or waiting for something this pass does not do. */
interface Turn { readonly ended: 'finished' | 'more' | 'waits'; readonly changed: number }

/** Read `spaceId` on from its mark, at most `rows` entries, and end its hold when that was the rest. */
async function readOn(spaceId: string, rows: number): Promise<Turn> {
  let changed = 0;
  // An entry without a position is found by no reader, so what the space owes there comes first.
  if (positionsHeldUntilDetected() || await positionsOwed(spaceId) !== undefined) return { ended: 'waits', changed };
  let mark = await markOf(spaceId);
  for (let left = rows; left > 0;) {
    if (isShuttingDown()) return { ended: 'waits', changed };
    const size = Math.min(CHUNK, left);
    const read = await rowsAfter(spaceId, mark ?? BEGINNING, size);
    changed += await turnRows(spaceId, read);
    // Asked after the read: the entries a rename has moved are missing under this id, and a space that looks empty is not read to its end.
    if (renameTakesAway(getConfig(), spaceId)) return { ended: 'waits', changed };
    const last = read.at(-1);
    const next: Mark = last === undefined ? mark ?? BEGINNING : { pos: last.pos, id: last._id };
    if (!(await moveMark(spaceId, mark, next))) return { ended: 'waits', changed };
    mark = next;
    if (read.length < size) {
      releaseDatesOf(spaceId);
      return { ended: 'finished', changed };
    }
    left -= read.length;
  }
  return { ended: 'more', changed };
}

/** The held spaces this instance serves: one deleted meanwhile is held for nobody. */
function heldSpaces(): string[] {
  const configured = new Set(configuredSpaceIds());
  return spacesWithDatesHeld().filter(id => configured.has(id));
}

const countHeld = (): void => { positionsBuildingSpaces.labels({ kind: 'dates' }).set(heldSpaces().length); };

/** Hold every space of this instance until its stored dates were read: at a start, before anything is sent or taken. A space made later holds no older entry. */
export function holdStoredDatesUntilRead(): void {
  holdDatesOf(configuredSpaceIds());
  countHeld();
}

/** Go on with the pass of one space, for at most `rows` entries or to its end. Never throws: a failure is reported by the walk, and the job tries again. */
export async function finishStoredDatesOf(spaceId: string, { rows = Infinity }: { rows?: number } = {}): Promise<StoredDatesRead> {
  let done: StoredDatesRead = { finished: false, changed: 0 };
  await eachSpace(STEP, [spaceId], async () => {
    const { ended, changed } = await readOn(spaceId, rows);
    done = { finished: ended === 'finished', changed };
  }, { when: 'next tick' });
  countHeld();
  return done;
}

/** Read a space whose entries a restore has replaced from their beginning. Held first: the backup can be one of 6.x. */
export async function readStoredDatesAnew(spaceId: string): Promise<void> {
  holdDatesOf([spaceId]);
  await counters().updateOne(asFilter<MarkedCounterDoc>({ _id: spaceId }), asUpdate<MarkedCounterDoc>({ $set: { datesReadThrough: BEGINNING } }));
  await finishStoredDatesOf(spaceId);
}

/** Read the held spaces in turns of {@link ROWS_A_TURN} entries until each has ended or failed. */
async function readHeldSpaces(): Promise<void> {
  const changed = new Map<string, number>();
  for (let open = heldSpaces(); open.length > 0 && !isShuttingDown();) {
    const walk = await walkSpaces(STEP, open, spaceId => readOn(spaceId, ROWS_A_TURN), { when: 'next tick' });
    countHeld();
    for (const { spaceId, value } of walk.outcomes) if (value) changed.set(spaceId, (changed.get(spaceId) ?? 0) + value.changed);
    if (walk.storeDown || walk.stalled) break;
    // A space that failed or waits is left to the next tick.
    open = walk.outcomes.filter(o => o.value?.ended === 'more').map(o => o.spaceId);
  }
  for (const [spaceId, n] of changed) {
    if (n > 0) log.info(`Space '${peerText(spaceId)}': the dates of ${n} chrono entries were put into the standard form.`);
  }
}

const flight = singleFlight(STEP);

/** One pass over the held spaces, to its end. The first one begins with the job, so a tick that meets it has nothing to add. */
export async function runStoredDatesTick(): Promise<void> {
  if (!flight.isRunning()) await flight.run(readHeldSpaces);
}

const storedDatesJob = intervalJob('Stored dates', RETRY_MS, () => runStoredDatesTick());

/** Hold every space, begin their passes now, and try again every minute what did not end. Before the sync scheduler starts. */
export function startStoredDatesJob(): void {
  if (storedDatesJob.armed) return;
  holdStoredDatesUntilRead();
  storedDatesJob.start();
  startInBackground('boot-resume', null, () => runStoredDatesTick());
}

/** Stop the job: before the drain, so no tick starts over a closing connection. A pass under way ends with its chunk. */
export function stopStoredDatesJob(): void {
  storedDatesJob.stop();
}
