/**
 * Lays a working list of a space together when both names of an unfinished rename hold it: the collection under the old id into the one under the new.
 *
 * ## Why both names can hold it
 *
 * An earlier attempt moved the list, and a scan or a job made it again under the old id since: the writers of these lists do not ask the write gate
 * (`WORKING_COLLECTIONS`, `db/space-collection.ts`). The store moves no collection onto one that stands, so without this the rename could never end. Only the
 * REPEAT of a rename asks for it: on a first attempt the collection under the new name is not the rename's.
 *
 * ## What becomes of a row both hold
 *
 * - **A finding, a job, a hash:** the moved one stays, because only that one can carry what somebody decided about it.
 * - **A run over the records** has one row per space, always under the same id, so "the same row" says nothing about it: the one under the old id was asked
 *   for LATER, while part of the records was away. It read none of them (`renameTakesAway` holds each sweep), so it is due for the whole space. A reindex takes
 *   the place of the earlier one, since each goes over everything. A conversion is joined to an earlier one that is not through, as a second start is
 *   (`restartedSchemaConvertRun`), and replaces one that is.
 * - **The unit stamps still owed** of both are owed (`owed-unit-stamps.ts`).
 *
 * Every step can be made twice: a failure between the write and the drop leaves both, and the next repeat lays them together again.
 */
import { isDeepStrictEqual } from 'node:util';
import { asBulk, asFilter, col } from '../db/mongo.js';
import { writeInOneCommands } from '../db/one-command.js';
import { spaceCollection, SPACE_COLLECTIONS, WORKING_COLLECTIONS } from '../db/space-collection.js';
import type { ConversionMeta } from '@ythril-network/schema/internal';
import { ROWS_PER_BULK_COMMAND } from '../util/chunks.js';
import { carryOwedUnitStamps } from './owed-unit-stamps.js';
import { unfinished } from './schema-convert-run-write.js';
import { restartedSchemaConvertRun, type SchemaConvertRunDoc } from './schema-convert-restart.js';

/** A row of any working list: its id is all that is known here. */
type Row = { _id: string; [field: string]: unknown };

/** Lay the working list `suffix` of `oldId` into the one of `newId`, and drop the old one. `schemaNow`: the schema of the space, for a conversion joined. */
export async function layWorkingList(oldId: string, newId: string, suffix: string, schemaNow: () => ConversionMeta | undefined): Promise<void> {
  // A record collection must never come here: its rows carry positions, stamps and versions that this knows nothing of.
  if (!WORKING_COLLECTIONS.has(suffix)) throw new Error(`layWorkingList: '${suffix}' is not a working list`);
  if (suffix === SPACE_COLLECTIONS.reindexRun) await joinReindexRuns(oldId, newId);
  if (suffix === SPACE_COLLECTIONS.schemaConvertRun) {
    await joinConversionRuns(oldId, newId, schemaNow);
    await carryOwedUnitStamps(oldId, newId);
  }
  const from = col<Row>(`${oldId}_${suffix}`);
  const into = col<Row>(`${newId}_${suffix}`);
  const layIn = async (rows: Row[]): Promise<void> => {
    const missing = rows.map(({ _id, ...row }) => ({ updateOne: { filter: { _id }, update: { $setOnInsert: row }, upsert: true } }));
    await writeInOneCommands(missing, (slice, { ordered }) => into.bulkWrite(asBulk<Row>(slice), { ordered }), { ordered: true });
  };
  let page: Row[] = [];
  for await (const row of from.find({}, { batchSize: ROWS_PER_BULK_COMMAND })) {
    page.push(row as Row);
    if (page.length < ROWS_PER_BULK_COMMAND) continue;
    await layIn(page);
    page = [];
  }
  await layIn(page);
  await from.drop();
}

/**
 * The reindex asked for under the old id takes the place of the earlier one. Recall stays closed until it is through when either run asked for that: the
 * later run is told so first, where it stands, and is then carried over as it is, so nothing is written back from an older reading.
 */
async function joinReindexRuns(oldId: string, newId: string): Promise<void> {
  const from = col<Row>(spaceCollection(oldId, 'reindexRun'));
  const into = col<Row>(spaceCollection(newId, 'reindexRun'));
  if (await into.findOne({ _id: 'run', flagged: true }, { projection: { _id: 1 } })) await from.updateOne({ _id: 'run' }, { $set: { flagged: true } });
  const later = await from.findOne({ _id: 'run' });
  if (later) await into.replaceOne({ _id: 'run' }, later, { upsert: true });
}

/** The conversion asked for under the old id, made due under the new one, joined to an earlier one that is not through. Nothing asked for: nothing changes. */
async function joinConversionRuns(oldId: string, newId: string, schemaNow: () => ConversionMeta | undefined): Promise<void> {
  const from = col<SchemaConvertRunDoc>(spaceCollection(oldId, 'schemaConvertRun'));
  const into = col<SchemaConvertRunDoc>(spaceCollection(newId, 'schemaConvertRun'));
  const itsRun = asFilter<SchemaConvertRunDoc>({ _id: 'run' });
  const later = await from.findOne(itsRun) as SchemaConvertRunDoc | null;
  if (!later) return;
  const moved = await into.findOne(itsRun) as SchemaConvertRunDoc | null;
  // Whatever it says of a type, a part of the records was not there.
  const whole: SchemaConvertRunDoc = { ...later, types: later.types.map(t => ({ ...t, done: false })) };
  const toward = { toFp: later.toFp, after: schemaNow(), at: later.startedAt };
  let due: SchemaConvertRunDoc;
  if (unfinished(moved)) {
    due = restartedSchemaConvertRun(moved, { ...toward, start: { ...whole, source: whole.sources[0] ?? { kind: 'write' } } });
    // A start names one source; a run that was itself joined has several, and one laid together twice names none of them twice.
    due.sources = [...moved.sources, ...whole.sources.filter(s => !moved.sources.some(m => isDeepStrictEqual(m, s)))];
    due.owed = due.sources.some(s => s.kind === 'round');
  } else {
    due = restartedSchemaConvertRun(whole, toward);
  }
  due.generation = Math.max(moved?.generation ?? 0, later.generation ?? 0) + 1;
  due.failures = 0;
  due.sweepLeaseAt = 0;
  delete due.retryAt;
  delete due.error;
  await into.replaceOne(itsRun, due, { upsert: true });
}
