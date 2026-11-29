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
 *  - **A walk of its own.** The second pass is `readAfterPosition` (the settled cap, the tie at a position and the readiness of the space
 *    are inside it), the first is the `_id` pager, and a fork or a flagged row is left out of both by the shared clauses.
 *
 * Local state, so a boot pass is allowed (`convention-ythril-synced-data-heals-on-access-never-migrates-at-boot` restricts synced fields).
 */
import { UCUM_TABLE_VERSION } from '@ythril-network/schema';
import type { KnowledgeType, SpaceConfig, SpaceMeta } from '../config/types.js';
import { COLLECTION_SUFFIX } from '../config/types-knowledge.js';
import { getConfig } from '../config/loader.js';
import { changeSpaceEntries } from '../config/change-space-entries.js';
import { col, asBulk } from '../db/mongo.js';
import { spaceCollection } from '../db/space-collection.js';
import { atReadSeq, readSeqOf } from '../db/at-read-seq.js';
import { writeInOneCommands, bulkCommandOf } from '../db/one-command.js';
import { admitSpaceWrite } from '../spaces/space-write-gate.js';
import { eachIdPage } from '../db/id-keyset-page.js';
import { resolveMetaRefs } from '../spaces/schema-validation.js';
import { readAfterPosition, type PositionStart } from '../util/position-keyset.js';
import { backfillSpaceOnce, backfillSpacesOnce, type SpaceBackfill, type SpaceBackfillResult } from '../util/space-backfill-pass.js';
import { CHOSEN_VERSION_ROWS } from './chosen-versions.js';
import { notFlaggedIfFile } from '../files/live-file-row.js';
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
async function restampCollection(spaceId: string, kind: KnowledgeType, meta: SpaceMeta | undefined): Promise<number> {
  const part = COLLECTION_SUFFIX[kind];
  const rows = { ...CHOSEN_VERSION_ROWS, ...notFlaggedIfFile(part) };
  // The floor: the settled cap before the first pass, less one. A read above every representable position reads nothing and answers the cap
  // (`readAfterPosition`), below which no write is still in flight, so every row committed from here on holds a position above the floor.
  const floor = (await readAfterPosition<Row>(spaceId, part, { pos: Number.MAX_SAFE_INTEGER }, { limit: 1, projection: { _id: 1 } })).cap - 1;
  let changed = 0;
  await eachIdPage<Row>({ collection: spaceCollection(spaceId, part), filter: rows, projection: READ, size: PAGE },
    async (page) => { changed += await restampReadRows(spaceId, kind, page, meta); });
  // A write that read the old meta and landed during the first pass sits above the floor: read those again, a page at a time by position.
  let after: PositionStart = { pos: floor };
  for (;;) {
    const { rows: landed } = await readAfterPosition<Row>(spaceId, part, after, { limit: PAGE, extra: rows, projection: READ });
    if (landed.length === 0) break;
    changed += await restampReadRows(spaceId, kind, landed.map(r => r.row), meta);
    const last = landed[landed.length - 1]!;
    after = { pos: last.pos, id: last.row._id };
    if (landed.length < PAGE) break;
  }
  return changed;
}

/**
 * What restamping `entry`'s space is, or `undefined` when nothing is owed (its marker equals its key). One answer for every caller, so the
 * unit, the marker and the line it says cannot differ between the sync cycle, the boot and a restore.
 */
function owedPass(entry: SpaceConfig): Omit<SpaceBackfill<KnowledgeType>, 'step' | 'spaceId'> | undefined {
  const spaceId = entry.id;
  const meta = entry.meta ? resolveMetaRefs(entry.meta) : undefined;
  const key = convertedKeyOf(meta);
  if (entry.convertedKey === key) return undefined;
  return {
    units: KINDS,
    unit: (kind) => restampCollection(spaceId, kind, meta),
    label: (kind) => COLLECTION_SUFFIX[kind],
    // On the live entry, read after the awaits of the units; a space deleted meanwhile has none, and nothing is said.
    markDone: () => changeSpaceEntries([spaceId], space => { space.convertedKey = key; return true; }),
    onFinished: (total) => {
      if (total > 0) log.info(`Restamped the converted quantities of ${total} record(s) of space '${peerText(spaceId)}' after its units or the UCUM table changed.`);
    },
  };
}

/**
 * Restamp `spaceId`'s converted values when its key differs from its marker, then set the marker. Never throws: a failure is reported by
 * the walk and the space is tried again at the next call (the next sync cycle, the next meta save, the next boot).
 */
export async function restampConvertedIfStale(spaceId: string): Promise<SpaceBackfillResult> {
  const entry = getConfig().spaces.find(s => s.id === spaceId);
  if (!entry) return { finished: false, changed: 0, stop: false };
  const owed = owedPass(entry);
  if (!owed) return { finished: true, changed: 0, stop: false };
  return backfillSpaceOnce({ step: STEP, spaceId, ...owed });
}

/** {@link owedPass} of the space as the config holds it when the walk reaches it (a space removed meanwhile owes nothing). */
function owedPassOf(spaceId: string): Omit<SpaceBackfill<KnowledgeType>, 'step' | 'spaceId'> | undefined {
  const entry = getConfig().spaces.find(s => s.id === spaceId);
  return entry ? owedPass(entry) : undefined;
}

/**
 * Forget the markers of `spaceIds` and restamp them in the background, in one walk: what a restore does, whose raw load lands rows without
 * their converted values (`db/restore.ts`). Forgotten first, so a pass that cannot run now is owed to the next sync cycle, meta save or boot.
 */
export function forgetConvertedKeys(spaceIds: readonly string[]): void {
  changeSpaceEntries(spaceIds, entry => {
    if (entry.convertedKey === undefined) return false;
    delete entry.convertedKey;
    return true;
  });
  void backfillSpacesOnce(STEP, spaceIds, owedPassOf);
}

/**
 * Every configured space, in one walk, after the boot: what changed while this instance was down (a new table, a new release). The walk
 * bounds and isolates each space's pass, and a store that is not answering ends it.
 */
export async function restampConvertedAtBoot(): Promise<void> {
  await backfillSpacesOnce(STEP, getConfig().spaces.map(s => s.id), owedPassOf);
}
