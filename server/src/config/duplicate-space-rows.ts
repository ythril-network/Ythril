/**
 * What happens to a space row that was dropped because its id was already listed (`space-rows-by-id.ts`): it is kept beside config.json, said
 * in the log and audited (Q-1122).
 *
 * ## Why one function
 *
 * A row is dropped at two places: where the loader takes a config in or writes one out, and where a write merges another hand's edit
 * (`config-file-identity.ts`). The merge writes a clean file, so a row it dropped without a word would leave no trace at all. Both hand
 * their rows to {@link keepDroppedSpaceRows}, so neither can forget the copy, the line or the audit row.
 *
 * ## What is inside so no caller drops it
 *
 * - **The copy** is `<config file>.duplicate-spaces-<hash of the rows>`, encoded as config.json is (encrypted when it is), mode 0600, and
 *   written once for the same rows however often they come back.
 * - **It never throws.** A copy that cannot be written is said in the line and the caller goes on: a boot that stopped here would bring back
 *   the outage the drop prevents.
 * - **The audit row waits for a database.** The loader reads config.json before the database is connected, and it cannot import the audit
 *   writer, which imports the loader. So a drop is queued here, and the audit side registers the writer ({@link onSpaceRowsDropped}).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import type { SpaceConfig } from './types.js';
import { takeRepeatedSpaceRows } from './space-rows-by-id.js';
import { log, peerText } from '../util/log.js';
import { pathPresentSync } from '../util/path-present.js';
import { renameOverSync } from '../util/rename-over.js';
import { warnOnce } from '../util/warn-once.js';

/** Where a repeated id was met: taking the file in at start or on a reload, writing the config out, or merging another hand's edit. */
export type DropSite = 'load' | 'reload' | 'save' | 'merge';

/** One dropped id, for its audit row. */
export interface DroppedSpaceId { spaceId: string; site: DropSite }

/** Writes the audit row of one drop; answers false while it cannot (no database yet), and the drop is offered again. */
export type DroppedSpaceWriter = (drop: DroppedSpaceId) => boolean;

/** How many drops wait for a writer. Past it the oldest is forgotten: its log line and its copy stand. */
const WAITING_MAX = 1_000;
const waiting: DroppedSpaceId[] = [];
let writer: DroppedSpaceWriter | null = null;

/** Register the audit writer, once at module load; it is offered every drop that waited for it. */
export function onSpaceRowsDropped(write: DroppedSpaceWriter): void {
  writer = write;
  writeWaitingDrops();
}

/** Offer the waiting drops to the writer, oldest first, until it answers that it cannot. Run again once the database is there. */
export function writeWaitingDrops(): void {
  while (writer && waiting.length > 0 && writer(waiting[0]!)) waiting.shift();
}

const said = warnOnce<string>();

/** Write the copy unless one of the same rows stands. Answers its name. Throws what the file system throws. */
function keepCopy(file: string, encode: (text: string) => string, text: string): string {
  const copy = `${file}.duplicate-spaces-${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
  if (!pathPresentSync(copy)) {
    const tmp = `${copy}.tmp`;
    try {
      fs.writeFileSync(tmp, encode(text), { encoding: 'utf8', mode: 0o600 });
      renameOverSync(tmp, copy);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* the write's own failure is the one said */ }
      throw err;
    }
  }
  return path.basename(copy);
}

/**
 * Keep, say and audit the rows `dropped` from the config whose file is `file`. Nothing happens for an empty list. Never throws.
 * `encode` turns the copy's JSON text into the bytes a state file holds (the loader's at-rest encryption).
 */
export function keepDroppedSpaceRows(file: string, encode: (text: string) => string, dropped: readonly SpaceConfig[], site: DropSite): void {
  if (dropped.length === 0) return;
  const text = JSON.stringify(dropped, null, 2);
  let kept: string;
  try {
    kept = `the other is kept in ${peerText(keepCopy(file, encode, text))}`;
  } catch (err) {
    kept = `the other could not be kept beside the file and is lost: ${peerText(err)}`;
  }
  // A repeated id met at a save was made by this process, which no writer may do: an error. Anywhere else another hand wrote it.
  const say = site === 'save' ? log.error : log.warn;
  for (const id of new Set(dropped.map(row => row.id))) {
    said(`${site}\0${id}`, () => say(`config.json lists space '${peerText(id)}' more than once (met at ${site}); one row is used, and ${kept}`), text);
    waiting.push({ spaceId: id, site });
    if (waiting.length > WAITING_MAX) waiting.shift();
  }
  try { writeWaitingDrops(); } catch (err) { log.warn(`Could not audit a dropped space row: ${peerText(err)}`); }
}

/** The config in memory lists a space id once where the file it was read from listed it twice, and no save has written that yet. */
let owesSave = false;
/** The loader wrote config.json: the file lists each id once now. */
export function droppedSpaceRowsSaved(): void { owesSave = false; }

/** The loader's step on every config object it takes in or writes out: each space id once in `config`, and what was dropped kept, said and audited. */
export function dropRepeatedSpaceRows(config: { spaces?: unknown }, file: string, encode: (text: string) => string, site: DropSite): void {
  const dropped = takeRepeatedSpaceRows(config);
  if (dropped.length > 0 && (site === 'load' || site === 'reload')) owesSave = true;
  keepDroppedSpaceRows(file, encode, dropped, site);
}

/** The step of a start and of a reload: write the list with each id once through `saveConfig`, when owed. A failed save is said and tried again, never fatal. */
export function saveDroppedSpaceRows<C>(config: C, saveConfig: (c: C) => void): void {
  if (!owesSave) return;
  try {
    saveConfig(config);
  } catch (err) {
    log.warn(`Could not persist config.json with each space id listed once (tried again at the next reload or start): ${peerText(err)}`);
  }
}
