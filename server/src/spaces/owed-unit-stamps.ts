/**
 * The unit stamps a meta change owes and no run holds yet (Q-1002, design-rev Q1; bundle-392 lens sweep B, S-B5): the mark a failed or crashed start of
 * the change follower leaves, which the boot resume and the watcher's tick read, as a passed round's `convertOwed` is read.
 *
 * ## What it prevents
 *
 * The follower (`unit-stamp-start.ts`) started its run fire-and-forget: a start that failed (the store down at that moment, the run module not yet
 * wired) left nothing, so the rows with no snapshot of their own were never stamped and read in the new unit for good. The follower writes this mark
 * BEFORE it starts, clears it once the start was taken (the run document exists), and `startOwedUnitStamps` starts every space still marked.
 *
 * ## What it keeps
 *
 * In the space's run collection (local: never synced, hashed or restored), one document `owedStamps`: the steps, the types, and the marks the steps read of
 * the schema before the change (`before`, as JSON text: only the `carries` of each property, so a type name is never a field name of the document). A second
 * change that failed too adds its steps and types; the oldest `before` stays, as the first stamp's unit is the oldest era.
 */
import { isDeepStrictEqual } from 'node:util';
import type { ConversionMeta, ConversionStep } from '@ythril-network/schema/internal';
import type { KnowledgeType } from '../config/types.js';
import { col, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { log, peerText } from '../util/log.js';

const OWED_ID = 'owedStamps';

/** What a start of the owed stamps is given: the follower's own request, minus its source. */
export interface OwedUnitStamps {
  readonly steps: readonly ConversionStep[];
  readonly types: readonly { readonly kind: KnowledgeType; readonly type: string }[];
  /** The schema before the change, reduced to what the steps read of it; absent when the change had none before. */
  readonly before?: ConversionMeta;
}

interface OwedDoc { _id: string; steps: ConversionStep[]; types: { kind: KnowledgeType; type: string }[]; beforeText?: string }

const owed = (spaceId: string) => col<OwedDoc>(spaceCollection(spaceId, 'schemaConvertRun'));

/** `before` reduced to the `carries` of the properties of the types a stamp names: the marks a rename moves and a split reads, never the whole schema. */
export function marksOfBefore(before: ConversionMeta | undefined, types: OwedUnitStamps['types']): ConversionMeta | undefined {
  if (before === undefined) return undefined;
  const kinds = (before.typeSchemas ?? {}) as Record<string, Record<string, { propertySchemas?: Record<string, { carries?: unknown } | undefined> } | undefined> | undefined>;
  const typeSchemas: Record<string, Record<string, unknown>> = {};
  for (const { kind, type } of types) {
    const ofKind = kinds[kind];
    if (!ofKind || !Object.hasOwn(ofKind, type)) continue;
    const propertySchemas = Object.fromEntries(Object.entries(ofKind[type]?.propertySchemas ?? {}).filter(([, d]) => d?.carries !== undefined).map(([p, d]) => [p, { carries: d!.carries }]));
    (typeSchemas[kind] ??= {})[type] = { propertySchemas };
  }
  return { typeSchemas } as ConversionMeta;
}

/** Mark the stamps of one change owed in `spaceId`, before its start is made. */
export async function markUnitStampsOwed(spaceId: string, stamps: OwedUnitStamps): Promise<void> {
  const reduced = marksOfBefore(stamps.before, stamps.types);
  await owed(spaceId).updateOne(
    asFilter<OwedDoc>({ _id: OWED_ID }),
    { $addToSet: { steps: { $each: [...stamps.steps] }, types: { $each: stamps.types.map(t => ({ kind: t.kind, type: t.type })) } },
      ...(reduced !== undefined ? { $setOnInsert: { beforeText: JSON.stringify(reduced) } } : {}) } as never,
    { upsert: true },
  );
}

/** Mark what `fromId` owes owed in `toId` as well, beside what that owes already: both are one space under two names, while its rename is not over. */
export async function carryOwedUnitStamps(fromId: string, toId: string): Promise<void> {
  const doc = await owed(fromId).findOne(asFilter<OwedDoc>({ _id: OWED_ID }));
  if (doc) await markUnitStampsOwed(toId, stampsOf(doc));
}

/** What a mark holds, as a start is given it. */
const stampsOf = (doc: OwedDoc): OwedUnitStamps => ({
  steps: doc.steps, types: doc.types, ...(doc.beforeText === undefined ? {} : { before: JSON.parse(doc.beforeText) as ConversionMeta }),
});

/** Clear the mark once the start was taken, but only the steps it held: a mark a later change added to stays. */
export async function clearOwedUnitStamps(spaceId: string, held: readonly ConversionStep[]): Promise<void> {
  const doc = await owed(spaceId).findOne(asFilter<OwedDoc>({ _id: OWED_ID }));
  if (!doc) return;
  const left = doc.steps.filter(s => !held.some(h => isDeepStrictEqual(h, s)));
  if (left.length === 0) await owed(spaceId).deleteOne(asFilter<OwedDoc>({ _id: OWED_ID, steps: doc.steps }));
  else await owed(spaceId).updateOne(asFilter<OwedDoc>({ _id: OWED_ID }), { $set: { steps: left } } as never);
}

/**
 * Start the run of the stamps `spaceId` still owes, once; answers whether it is still owed afterwards (the start failed again, or the store did not answer).
 * `start` is the follower's own start (`startSchemaConvertInTurn`), handed in so this leaf imports none of the conversion run.
 */
export async function startOwedUnitStamps(
  spaceId: string,
  start: (request: { spaceId: string; types: OwedUnitStamps['types']; steps: readonly ConversionStep[]; source: { kind: 'write' }; before?: ConversionMeta }) => Promise<{ ok: boolean }>,
): Promise<boolean> {
  try {
    const doc = await owed(spaceId).findOne(asFilter<OwedDoc>({ _id: OWED_ID }));
    if (!doc) return false;
    const out = await start({ spaceId, ...stampsOf(doc), source: { kind: 'write' } });
    if (!out.ok) return true;
    await clearOwedUnitStamps(spaceId, doc.steps);
    return false;
  } catch (err) {
    log.warn(`the unit stamps owed in '${peerText(spaceId)}' were not started: ${peerText(err)}`);
    return true;
  }
}
