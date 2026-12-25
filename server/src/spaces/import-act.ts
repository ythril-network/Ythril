/**
 * The admin import as a space act: its body lands a body the door spooled and validated, under its space's hold; its spool is the act's input
 * and lives exactly as long as the act (bundle-40 R1 as amended by 2R3, Q-267).
 *
 * ## What went wrong before it
 *
 * The import ran inline in the request: nothing closed its space to other writers while it landed, a restart half-way left nothing saying it
 * was owed, and its result existed only in the answer. As an act it registers after the body is on disk and valid (never before: a malformed
 * body is the door's 400 and no act ever stands for it), holds its space (`space_being_imported`), resumes after a crash from the spool it
 * names, and forgets what the space received when it completes, so the next sync converges with the network (D-69).
 *
 * ## The spool
 *
 * `<data root>/import-spool/<spool id>.json`, written by the door through the master secret's chunked envelope when one is configured. The
 * entry names the spool by id, never by path; the path is resolved under the spool root with a containment check when the body runs
 * ({@link spoolPathOf}). It is removed when the act completes, when it fails for good, and at the next start when no standing act names it.
 *
 * An import act never needs abandoning: its input was validated before it was registered, a store failure is retried by the runner, and a
 * resumed act whose spool is gone (410) or can no longer be read (422: corrupted on disk, or written through a master secret that was since
 * changed or removed) completes as FAILED (its completion row says so) and removes itself and its spool. A spool that cannot be read is never
 * retried: it will not read better the next time, and the act would hold its space for ever (bundle-40 pre-ship R1).
 *
 * ## One import at a time
 *
 * The door lets one import in, instance-wide, from before it spools a body until it has answered ({@link holdImportDoor}), and an import
 * registers only while no other import stands ({@link registerImport}); two doors that both passed a check made before their bodies were
 * spooled both registered (pre-ship R2).
 */
import fs from 'node:fs';
import path from 'node:path';
import { getConfig, getDataRoot } from '../config/loader.js';
import type { SpaceActEntry } from '../config/types.js';
import { mkdirPrivateSync } from '../util/fs-modes.js';
import { LruMap } from '../util/lru-map.js';
import { isMissingPath } from '../files/stored-bytes.js';
import { pathPresentSync } from '../util/path-present.js';
import { log, peerText } from '../util/log.js';
import { storedWithoutAsking } from '../quota/space-room.js';
import { ChunkedEnvelopeError } from '../config/secretbox.js';
import { ExportBodyMalformed, indexExportBody, type ExportBodyIndex } from '../sync/export-stream.js';
import { ExportBeforeFive, refuseOldExport } from '../db/before-five.js';
import { arrivalRefusal } from '../sync/arrivals.js';
import { REPLICATED_FAMILIES } from '../sync/replicated-families.js';
import { SNAPSHOTS_EXPORT_KEY } from '../sync/schema-snapshot-export.js';
import { importSpool, importTotals, restoreOriginOf, type ImportResult } from '../sync/space-import.js';
import { defineSpaceActBody, defineSpaceActBootSweep, registerOwnSpaceAct, spaceActsOfKind, type SpaceActBodyOutcome } from './space-act-runner.js';

const KIND = 'import' as const;

/** The directory under the data root that holds the bodies of standing imports. */
export const IMPORT_SPOOL_DIR = 'import-spool';

/** `<data root>/import-spool`. */
export function spoolRoot(): string {
  return path.join(getDataRoot(), IMPORT_SPOOL_DIR);
}

const SPOOL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The file of spool `id`, or null when the id is not one the door mints (so it cannot leave the spool root). */
export function spoolPathOf(id: string): string | null {
  if (!SPOOL_ID.test(id)) return null;
  const root = spoolRoot();
  const file = path.join(root, `${id}.json`);
  return path.dirname(file) === root ? file : null;
}

/** Make the spool root (0700) and answer it. */
export function ensureSpoolRoot(): string {
  const root = spoolRoot();
  mkdirPrivateSync(root);
  return root;
}

/** Remove spool `id`; a spool already gone is not a failure. */
export function removeSpool(id: string): void {
  const file = spoolPathOf(id);
  if (file) fs.rmSync(file, { force: true });
}

/** Does any import stand now, on any space: the door lets one run at a time. */
export function importStanding(): boolean {
  return spaceActsOfKind(getConfig(), KIND).length > 0;
}

/** Another import stands, or another door holds the import door: the door answers 409 `space_being_imported`, and its spool is removed. */
export class ImportBusyError extends Error {
  override readonly name = 'ImportBusyError';
}

/** A door is between its one-at-a-time check and its answer: from before its body is spooled until it answered. */
let doorHeld = false;

/**
 * Run `work` holding the import door, or answer `{ held: false }` when another door holds it or an import stands: the one-at-a-time rule,
 * held from before the body is spooled until the door answered, so two doors never both spool, register and land. Released in `finally`,
 * whatever `work` came to.
 */
export async function holdImportDoor<T>(work: () => Promise<T>): Promise<{ held: true; value: T } | { held: false }> {
  if (doorHeld || importStanding()) return { held: false };
  doorHeld = true;
  try { return { held: true, value: await work() }; }
  finally { doorHeld = false; }
}

/** Does a document take part in the repeated-id rule of a body: only one the writer would not refuse (it refuses before it collapses). */
const competes = (family: string, doc: Record<string, unknown>): boolean => arrivalRefusal(doc, { seqOptional: family === 'files' }) === null;

/**
 * The array keys an import reads: every replicated family and the schema snapshots. `schemaSnapshots` is indexed and paged like a family, so it is
 * never named unknown, but it is never one of `REPLICATED_FAMILIES`, which drives sync.
 */
const IMPORT_KEYS: readonly string[] = [...REPLICATED_FAMILIES.map(f => f.collection), SNAPSHOTS_EXPORT_KEY];

/**
 * Index a spooled body for an import: the door's validation and the body's resume read it the same way. A body in the form from before 5.0 is
 * refused here (`db/before-five.ts`), so nothing of it is registered or written.
 */
export function indexSpool(file: string, maxDocuments: number): Promise<ExportBodyIndex> {
  return indexExportBody(file, { maxDocuments, competes, families: IMPORT_KEYS, check: refuseOldExport });
}

/** The index the door read, kept for the body's first run so the body is not read whole a third time. A resume reads it again. */
const indexes = new Map<string, ExportBodyIndex>();
/** The result each completed import's body came to, by entry id, for the door that waits for it; bounded, the oldest first out. */
const results = new LruMap<string, ImportResult>(32);

/**
 * Register the import of the body spooled as `spoolId` (validated whole, `index`) into `spaceId`, in a config write of its own, and answer its
 * entry id. THROWS `SpaceActsClosedError` once shutdown closed the runner, and {@link ImportBusyError} when an import stands already: the check
 * and the registration are one synchronous step, so no other import registers between them.
 */
export function registerImport(spaceId: string, spoolId: string, index: ExportBodyIndex): string {
  if (importStanding()) throw new ImportBusyError('another import stands');
  indexes.set(spoolId, index);
  try { return registerOwnSpaceAct({ kind: KIND, localId: spaceId, spoolId }); }
  catch (err) { indexes.delete(spoolId); throw err; }
}

/** The result the body of entry `entryId` came to, once; undefined when it has not completed (or was read already). */
export function takeImportResult(entryId: string): ImportResult | undefined {
  const r = results.get(entryId);
  results.delete(entryId);
  return r;
}

/** The import's body: land the spool in pages, then (after the completion write) remove it. */
async function importBody({ entry }: { entry: Readonly<SpaceActEntry> }): Promise<SpaceActBodyOutcome> {
  const spoolId = entry.spoolId ?? '';
  const file = spoolPathOf(spoolId);
  const forget = (): void => { indexes.delete(spoolId); removeSpool(spoolId); };
  // Only a spool that is not there is the final verdict (and is removed with the act): one the process may not look at throws, so the act retries
  // and the body the person gave is neither declared gone nor deleted by `forget`.
  if (!file || !pathPresentSync(file)) {
    return {
      failedFinally: {
        status: 410,
        message: `The import into space '${entry.localId}' cannot complete: the body it was given is no longer on disk. Nothing was written; import the export again.`,
      },
      afterCompletion: forget,
    };
  }
  // The door's index serves the first run only: a retry or a resume reads the spool again, so a spool that changed under it is found.
  const held = indexes.get(spoolId);
  indexes.delete(spoolId);
  let result: ImportResult;
  try {
    const index = held ?? await indexSpool(file, Number.MAX_SAFE_INTEGER);
    const cfg = getConfig();
    result = await importSpool(entry.localId, file, index, { origin: restoreOriginOf(index.envelope, cfg.instanceId, entry.localId) });
  } catch (err) {
    const why = unreadableSpool(err);
    if (why === null) throw err;
    return {
      failedFinally: {
        status: 422,
        // A body from before 5.0 is met here only when an earlier version registered the act, and the same body is refused at the door.
        message: `The import into space '${entry.localId}' cannot complete: `
          + (err instanceof ExportBeforeFive ? `${why}. What it landed before stays.`
            : `the body it was given can no longer be read (${why}). What it landed before stays; import the export again.`),
      },
      afterCompletion: forget,
    };
  } finally {
    // An administrator's import is never refused for want of room; the next write is measured against what it left.
    storedWithoutAsking(entry.localId);
  }
  results.set(entry.id, result);
  return { counts: { ...importTotals(result) }, afterCompletion: forget };
}

/**
 * Why a spool cannot be read, or null when `err` is not about the spool (a store failure, which the runner retries): a body that no longer
 * parses (corrupted on disk), or an envelope the configured master secret does not open (changed, removed, or the file tampered with).
 */
function unreadableSpool(err: unknown): string | null {
  if (err instanceof ExportBodyMalformed) return peerText(err.message);
  if (err instanceof ChunkedEnvelopeError) return `its encryption: ${peerText(err.message)}`;
  return null;
}

/** The start's sweep: every spool no standing import names is removed (a door that died between the spool and the act left it). */
function sweepOrphanSpools(standing: readonly SpaceActEntry[]): void {
  const named = new Set(standing.map(e => e.spoolId).filter((id): id is string => typeof id === 'string'));
  let names: string[];
  try { names = fs.readdirSync(spoolRoot()); } catch (err) { if (isMissingPath(err)) return; throw err; }
  for (const name of names) {
    if (named.has(name.replace(/\.json$/, ''))) continue;
    try { fs.rmSync(path.join(spoolRoot(), name), { force: true, recursive: true }); log.info(`removed an import spool no standing import names: ${peerText(name)}`); }
    catch (err) { log.warn(`an import spool no standing import names could not be removed (${peerText(name)}): ${peerText(err)}`); }
  }
}

defineSpaceActBody(KIND, importBody);
defineSpaceActBootSweep(KIND, sweepOrphanSpools);
