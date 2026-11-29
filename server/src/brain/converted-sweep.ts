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
 *  - **A marker over a half-done space.** Through `backfillSpaceOnce`: bounded per operation, one failure report per window, the marker set
 *    only when every collection finished, one space's failure never stopping the others.
 *
 * Local state, so a boot pass is allowed (`convention-ythril-synced-data-heals-on-access-never-migrates-at-boot` restricts synced fields).
 */
import { UCUM_TABLE_VERSION } from '@ythril-network/schema';
import type { KnowledgeType, SpaceMeta } from '../config/types.js';
import { COLLECTION_SUFFIX } from '../config/types-knowledge.js';
import { getConfig } from '../config/loader.js';
import { changeSpaceEntries } from '../config/change-space-entries.js';
import { col, asBulk, asFilter } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { eachIdPage } from '../db/id-keyset-page.js';
import { resolveMetaRefs } from '../spaces/schema-validation.js';
import { backfillSpaceOnce, type SpaceBackfillResult } from '../util/space-backfill-pass.js';
import { sha256Hex } from '../util/sha256-hex.js';
import { log, peerText } from '../util/log.js';
import { CONVERTED } from '../sync/local-only-fields.js';
import { convertedOf } from './converted-values.js';

/** The walk step a failure is reported under. */
const STEP = 'converted values';
/** Rows read per page, and written per bulk command. */
const PAGE = 500;
/** The kinds a pass walks, each its own unit. */
const KINDS = Object.keys(COLLECTION_SUFFIX) as KnowledgeType[];
/** What a row is read for: the inputs of the value, the value, and the version it is written at. */
const READ = { type: 1, label: 1, properties: 1, seq: 1, [CONVERTED]: 1 } as const;

type Row = { _id: string; seq?: number; type?: unknown; label?: unknown; properties?: unknown; [CONVERTED]?: unknown };

/**
 * What a space's converted values are computed from, as one key: the UCUM table's version and every quantity mark of the effective meta
 * (`$ref` types resolved), as a sorted canonical list. Two metas with the same marks share a key whatever else differs.
 */
export function convertedKeyOf(meta: SpaceMeta | undefined): string {
  const marks: string[] = [];
  const typeSchemas = meta ? resolveMetaRefs(meta).typeSchemas : undefined;
  for (const kind of KINDS) {
    for (const [type, schema] of Object.entries(typeSchemas?.[kind] ?? {})) {
      for (const [property, p] of Object.entries(schema?.propertySchemas ?? {})) {
        if (p?.carries?.kind === 'quantity') marks.push(JSON.stringify([kind, type, property, p.carries.unit]));
      }
    }
  }
  return sha256Hex(JSON.stringify([UCUM_TABLE_VERSION, marks.sort()]));
}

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
export async function restampReadRows(spaceId: string, kind: KnowledgeType, rows: readonly Row[], meta: SpaceMeta | undefined): Promise<number> {
  const ops: unknown[] = [];
  for (const row of rows) {
    const value = convertedOf(meta, kind, row);
    if (sameConverted(row[CONVERTED], value)) continue;
    ops.push({
      updateOne: {
        filter: { _id: row._id, seq: row.seq ?? null },
        update: value ? { $set: { [CONVERTED]: value } } : { $unset: { [CONVERTED]: '' } },
      },
    });
  }
  if (ops.length === 0) return 0;
  const part = COLLECTION_SUFFIX[kind];
  // Admitted as every space write is (`admitSpaceWrite`): a deletion or wipe of the space registered meanwhile stops the sweep here.
  const r = await admitSpaceWrite(spaceId, part, () => col<Row>(spaceCollection(spaceId, part)).bulkWrite(asBulk<Row>(ops), { ordered: false }));
  return r.modifiedCount ?? 0;
}

/** The highest position a row of the collection holds now (-1 for none): the floor the second pass reads above. */
async function positionFloor(spaceId: string, kind: KnowledgeType): Promise<number> {
  const top = await col<Row & { pos?: number }>(spaceCollection(spaceId, COLLECTION_SUFFIX[kind]))
    .find(asFilter<Row>({ pos: { $type: 'number' } }), { projection: { pos: 1 } }).sort({ pos: -1, _id: -1 }).limit(1).next();
  return typeof top?.pos === 'number' ? top.pos : -1;
}

/** One kind of one space: every row by `_id`, then every row that landed above the floor read first. Returns the rows changed. */
async function restampCollection(spaceId: string, kind: KnowledgeType, meta: SpaceMeta | undefined): Promise<number> {
  const collection = spaceCollection(spaceId, COLLECTION_SUFFIX[kind]);
  const floor = await positionFloor(spaceId, kind);
  let changed = 0;
  await eachIdPage<Row>({ collection, filter: {}, projection: READ, size: PAGE }, async (rows) => { changed += await restampReadRows(spaceId, kind, rows, meta); });
  // A write that read the old meta and landed during the first pass sits above the floor: read those again, a page at a time by position.
  let after = floor;
  for (;;) {
    const rows = await col<Row & { pos: number }>(collection).find(asFilter<Row>({ pos: { $gt: after } }), { projection: { ...READ, pos: 1 } })
      .sort({ pos: 1, _id: 1 }).limit(PAGE).toArray();
    if (rows.length === 0) break;
    changed += await restampReadRows(spaceId, kind, rows, meta);
    after = rows[rows.length - 1]!.pos;
    if (rows.length < PAGE) break;
  }
  return changed;
}

/**
 * Restamp `spaceId`'s converted values when its key differs from its marker, then set the marker. Never throws: a failure is reported by
 * the walk and the space is tried again at the next call (the next sync cycle, the next meta save, the next boot).
 */
export async function restampConvertedIfStale(spaceId: string): Promise<SpaceBackfillResult> {
  const entry = getConfig().spaces.find(s => s.id === spaceId);
  if (!entry) return { finished: false, changed: 0, stop: false };
  const meta = entry.meta ? resolveMetaRefs(entry.meta) : undefined;
  const key = convertedKeyOf(meta);
  if (entry.convertedKey === key) return { finished: true, changed: 0, stop: false };
  return backfillSpaceOnce({
    step: STEP,
    spaceId,
    units: KINDS,
    unit: (kind) => restampCollection(spaceId, kind, meta),
    label: (kind) => COLLECTION_SUFFIX[kind],
    // On the live entry, read after the awaits of the units; a space deleted meanwhile has none, and nothing is said.
    markDone: () => changeSpaceEntries([spaceId], space => { space.convertedKey = key; return true; }),
    onFinished: (total) => {
      if (total > 0) log.info(`Restamped the converted quantities of ${total} record(s) of space '${peerText(spaceId)}' after its units or the UCUM table changed.`);
    },
  });
}

/**
 * Forget the markers of `spaceIds` and restamp them, one after another, in the background: what a restore does, whose raw load lands rows
 * without their converted values (`db/restore.ts`). Forgotten first, so a pass that cannot run now is owed to the next sync cycle,
 * meta save or boot.
 */
export function forgetConvertedKeys(spaceIds: readonly string[]): void {
  changeSpaceEntries(spaceIds, entry => {
    if (entry.convertedKey === undefined) return false;
    delete entry.convertedKey;
    return true;
  });
  void (async () => {
    for (const spaceId of spaceIds) if ((await restampConvertedIfStale(spaceId)).stop) break;
  })();
}

/**
 * Every configured space, one after another, after the boot: what changed while this instance was down (a new table, a new release). Each
 * space's pass is a walk of its own under the housekeeping bound; a store that is not answering stops the loop.
 */
export async function restampConvertedAtBoot(): Promise<void> {
  for (const spaceId of getConfig().spaces.map(s => s.id)) {
    if ((await restampConvertedIfStale(spaceId)).stop) break;
  }
}
