import fs from 'fs/promises';
import path from 'path';
import { sha256Hex } from '../util/sha256-hex.js';
import { resolveSafePathChecked, spaceRoot } from './sandbox.js';
import { hardenPath, mkdirPrivate } from '../util/fs-modes.js';
import { StringDecoder } from 'node:string_decoder';
import { Readable } from 'node:stream';
import {
  openStoredRead, writeStored, stageStored, commitStaged, statStored, moveStoredIfFree, finishInterruptedLink, DestinationOccupied, PlacedStepFailed,
  lstatIfPresent, isMissingPath, type StagedStoredFile, type PlacedStep,
} from './stored-bytes.js';
import { heldSpellingOf, storedAbsOf, storedDirOf } from './held-spelling.js';
import { markdownWindow, type MarkdownWindow } from './markdown-window.js';
import { admitSpaceWrite, assertSpaceTakesWrites, isSpaceNotWritable } from '../spaces/space-write-gate.js';
import { fsRefusalOf } from './destination.js';
import { DestinationExists, FileSystemFault, type DestinationAct } from './act-answers.js';
import { fileMoveLinkFallbackTotal } from '../metrics/registry.js';
import { getDataRoot } from '../config/loader.js';
import { PathHasAnotherRecord } from './file-meta.js';
import { toDocId } from '../util/paths.js';
import { warnOnce, SAY_ONCE_WINDOW_MS } from '../util/warn-once.js';
import { mapLimit, FILE_SYSTEM_POOL } from '../util/map-limit.js';
import { log, peerText } from '../util/log.js';

export interface FileEntry {
  name: string;
  type: 'file' | 'dir';
  size?: number;
  modifiedAt?: string;
  // ── File-level metadata, joined from the `{space}_files` FileMeta record (files only) ──
  /** Embedding lifecycle of the file, for the status pill in the merged Files list. */
  embeddingStatus?: 'pending' | 'processing' | 'complete' | 'partial' | 'failed' | 'skipped' | 'disabled';
  /** Tags on the file's metadata record. */
  tags?: string[];
  /**
   * Live stage of the file's media job — which step of THIS file's route is running, and how far in.
   * Present only while the file is in flight (`pending`/`processing`) and only once the worker has
   * reported a step; absent means "not known yet", which the UI must keep distinct from "no steps".
   */
  progress?: { step: string; steps: string[]; done?: number; total?: number };
  /** ISO8601 of the job's last sign of life, so the UI can tell "working" from "wedged". */
  progressAt?: string | null;
}

/** Ensure the space files directory exists */
export async function ensureSpaceFilesDir(spaceId: string): Promise<void> {
  // A deletion, wipe or rename standing for the space owns its tree (a wipe recreates it empty): nothing to ensure. A space not yet
  // configured is the one being created, whose tree this is.
  try { assertSpaceTakesWrites(spaceId, 'files'); } catch (err) { if (!isSpaceNotWritable(err)) throw err; if (err.code) return; }
  // Owner-only. A space's files directory holds every document uploaded to that space; it has no business being
  // world-readable, and it was — see `util/fs-modes.ts`.
  await mkdirPrivate(spaceRoot(spaceId));
}

/**
 * A WINDOW of a stored text file, read as a stream: the one function both doors that return a document's text call (`read_file`
 * and `GET …/files/extract`), so neither holds the document to answer for a page of it.
 *
 * ## What it prevents
 *
 * Both doors read the whole file into one string and cut a window out of it, so reading one page of a large document cost the
 * whole document in memory, once per page. Here the file streams through the stored-bytes door (decrypted as it goes) and only the
 * window is kept: the text from `skip` on, up to the budget plus the one character `markdownWindow` needs to know a paragraph's end
 * is past it. The rest is COUNTED, not kept, because `markdownChars` (how far a reader has read) is the document's length, so time per
 * page stays proportional to the file's size and memory does not.
 *
 * The answer is `markdownWindow`'s, character for character, on the text a whole read would have given: it is computed by that
 * function over the held prefix, and only the offsets (`skip`, `nextSkip`, `totalChars`) are put back in the document's terms.
 *
 * **An encrypted file's failure still refuses before any text is returned.** The window is returned only after the stream has been
 * read to its end, so a chunk that fails its tag (or a foreign key, found when the file is opened) is a thrown `StoredFileUnreadable`
 * and never a half answer. A path that is a directory or does not exist throws as a whole read did.
 */
export async function readFileWindow(
  spaceId: string, filePath: string, req: { skip: number; maxChars: number; maxBytes: number | null },
): Promise<MarkdownWindow> {
  // At its NFC spelling, else under the spelling its holder keeps it (`heldSpellingOf`, the lookup the REST byte door makes too, Q-581).
  const abs = await resolveSafePathChecked(spaceId, filePath);
  const source = await openStoredRead(await lstatIfPresent(abs) === null ? ((await heldSpellingOf(spaceId, filePath))?.abs ?? abs) : abs);
  try {
    const decoder = new StringDecoder('utf8');
    const keep = req.maxChars + 1;
    let total = 0;
    let head = '';
    const take = (piece: string): void => {
      const from = total;
      total += piece.length;
      const first = Math.max(0, req.skip - from);
      if (head.length >= keep || first >= piece.length) return;
      head += piece.slice(first, first + (keep - head.length));
    };
    for await (const chunk of source) take(decoder.write(chunk as Buffer));
    take(decoder.end());
    const w = markdownWindow(head, 0, req.maxChars, req.maxBytes);
    const skip = Math.min(req.skip, total);
    return { ...w, skip, totalChars: total, ...(w.nextSkip !== undefined ? { nextSkip: skip + w.nextSkip } : {}) };
  } finally {
    source.destroy();
  }
}

/**
 * What a failed WRITE of a caller's bytes says, as the `.catch` of the stored-bytes call in {@link writeFile} and {@link writeFileBytes}: a
 * failure of the FILE SYSTEM said once (`fsRefusalOf`) — a refusal about the caller's path (`PathBlocked`) or the server's fault
 * (`FileSystemFault`), never the runtime's message, which names the data path.
 *
 * ## What it prevents
 *
 * A write's failed rename reached `POST /api/write_file` and MCP as `400 Error: <the runtime's message>` and REST upload as a bare `500`,
 * three answers to one failure. The wrap is around the stored-bytes call ONLY: the admission and the path's resolution stay outside it, so
 * a path outside the space (`RangeError`), a space a standing act closed and a refusal of the gate keep the status they always had.
 * It is not in `writeStored` itself, which the chunk staging, the migration and ingest share and which must keep throwing what it threw.
 */
function saysFileSystemFault(filePath: string): (err: unknown) => never {
  return (err: unknown): never => { throw fsRefusalOf(err, [filePath], 'write'); };
}

/** Write a text file, creating parent directories as needed */
export async function writeFile(spaceId: string, filePath: string, content: string): Promise<{ sha256: string }> {
  // Through the one door for stored bytes (F-43): encrypted at rest when a master secret is set, written to a
  // temp file outside the tree and renamed, and hardened to owner-only whatever the file's history. One write unit, admitted by the gate and
  // counted for an act's drain from its check (`admitSpaceWrite`), the path's own resolution included.
  await admitSpaceWrite(spaceId, 'files', async () => writeStored(await resolveSafePathChecked(spaceId, filePath), content).catch(saysFileSystemFault(filePath)));
  const sha256 = sha256Hex(content);
  return { sha256 };
}

/** Write a Buffer to a file, replacing what is there at once: for bytes no row race touches (a conversion's extracted images). A door that records the file stages instead ({@link stageFileBytes}). */
export async function writeFileBytes(
  spaceId: string,
  filePath: string,
  data: Buffer,
): Promise<{ sha256: string }> {
  await admitSpaceWrite(spaceId, 'files', async () => writeStored(await resolveSafePathChecked(spaceId, filePath), data).catch(saysFileSystemFault(filePath)));   // see `writeFile` above
  const sha256 = sha256Hex(data);
  return { sha256 };
}

/**
 * A file's new bytes STAGED for a write and not yet in the tree: where they go (`abs`, the path resolved and symlink-checked when they were
 * staged) and the staged file itself, whose plaintext sha256 and size its holder records. What `recordStoredFile` (`files/store-file.ts`) takes.
 */
export interface StagedFile {
  abs: string;
  file: StagedStoredFile;
}

/**
 * Stage a Buffer for a write at a space path: resolved inside the space, written (encrypted at rest with a master secret) to a temporary file
 * OUTSIDE the tree, and nothing at the path touched. The holder commits it after the file's row write committed (`recordStoredFile`), or
 * discards it.
 *
 * ## What it prevents
 *
 * `writeFileBytes` replaces the bytes at the path at once. A door that wrote them before its row write left, when that write lost its race or was
 * refused, the new bytes under the old row and the old bytes gone (bundle-380, Q-979). Nothing is admitted here, because nothing in the tree is
 * written; the commit is the counted write unit. A failure of the file system is said as {@link writeFileBytes} says it.
 */
export async function stageFileBytes(spaceId: string, filePath: string, data: Buffer): Promise<StagedFile> {
  const abs = await resolveSafePathChecked(spaceId, filePath);
  const file = await stageStored(abs, Readable.from([data])).catch(saysFileSystemFault(filePath));
  return { abs, file };
}

/**
 * Rename a {@link stageFileBytes} file into the tree, under the path lock, only while `stillValid` (asked under that lock) says so: one counted
 * write unit of the space (`admitSpaceWrite`), and `false` with the staged file still its holder's when the re-check says no.
 *
 * A failure of the rename is said as {@link writeFileBytes} says it (`saysFileSystemFault`); a failure of `stillValid` itself is rethrown as it
 * was, because it is not the file system's.
 */
export async function commitStagedFile(
  spaceId: string, filePath: string, staged: StagedFile, stillValid: () => Promise<boolean>,
): Promise<boolean> {
  let recheckFailed = false;
  const asked = async (): Promise<boolean> => {
    try { return await stillValid(); } catch (err) { recheckFailed = true; throw err; }
  };
  return admitSpaceWrite(spaceId, 'files', () => commitStaged(staged.abs, staged.file, { stillValid: asked }).catch((err: unknown) => {
    if (recheckFailed) throw err;
    return saysFileSystemFault(filePath)(err);
  }));
}

/** A listing entry whose size could not be read for a reason other than being gone: said once per window per errno code. */
const saidUnreadableEntry = warnOnce<string>({ max: 16, every: SAY_ONCE_WINDOW_MS });

/**
 * List entries in a directory (non-recursive), in the order the directory reads.
 *
 * Each file's size is read with {@link FILE_SYSTEM_POOL} reads in flight (bundle-29, Q-106): the size read opens the file to tell
 * ciphertext from plaintext, and one after the other a 4 000-entry folder took 3 884 ms, pooled 477 ms (`testing/bench/overview-cost.mjs`).
 */
export async function listDir(spaceId: string, dirPath: string): Promise<FileEntry[]> {
  const abs = await storedDirOf(spaceId, dirPath);
  const entries = (await fs.readdir(abs, { withFileTypes: true })).filter(e => e.isDirectory() || e.isFile());
  return mapLimit(entries, FILE_SYSTEM_POOL, async (e): Promise<FileEntry> => {
    if (e.isDirectory()) return { name: e.name, type: 'dir' };
    let size: number | undefined;
    let modifiedAt: string | undefined;
    try {
      // The PLAINTEXT size: with a master secret a stored file is ciphertext on disk (F-43).
      const stat = await statStored(path.join(abs, e.name));
      size = stat.size;
      modifiedAt = stat.mtime.toISOString();
    } catch (err) {
      // The folder stays listable: ONE entry that cannot be read is listed without its size (a vanished one is no news). A fault of the storage is
      // said, once per window, so an unreadable disk is seen rather than read as files that have no size.
      if (!isMissingPath(err)) saidUnreadableEntry((err as NodeJS.ErrnoException | null)?.code ?? 'unknown', () => log.warn(
        `A file in a listing could not be read for its size (${peerText((err as NodeJS.ErrnoException | null)?.code ?? err)}); it is listed without one. The reason is in the file system under the data root.`));
    }
    return { name: e.name, type: 'file', size, modifiedAt };
  });
}

/** Create a directory (including parents) */
export async function createDir(spaceId: string, dirPath: string): Promise<void> {
  await admitSpaceWrite(spaceId, 'files', async () => {
    const abs = await resolveSafePathChecked(spaceId, dirPath);
    // The filesystem's refusal is the caller's path or the server's fault, said once (`fsRefusalOf`), never the raw errno text.
    await mkdirPrivate(abs).catch((err: unknown) => { throw fsRefusalOf(err, [dirPath], 'write'); });
  });
}

/** An hour, not the ten minutes of `SAY_ONCE_WINDOW_MS`: a hard-link refusal is a property of the file system, so it does not change between moves and ten minutes of silence would repeat it all day. */
const LINK_FALLBACK_WINDOW_MS = 60 * 60_000;

/**
 * A move onto a file system that refuses a hard link is said ONCE per data root: the no-overwrite guarantee of a move needs hard-link
 * support, and what a move does without it (a rename, with a foreign writer's window) is the operator's to know, not every move's to repeat.
 * Operator log only; no door answer carries it.
 */
const saidLinkFallback = warnOnce<string>({ max: 16, every: LINK_FALLBACK_WINDOW_MS });

/** A move fell back to a rename: counted every time, said once. */
function linkFellBack(err: unknown): void {
  fileMoveLinkFallbackTotal.inc();
  const root = getDataRoot();
  saidLinkFallback(root, () => log.warn(`The file system under ${peerText(root)} refused a hard link (${peerText((err as NodeJS.ErrnoException | null)?.code ?? err)}), so file moves there fall back to a rename: `
    + 'a move still refuses a destination that exists when it looks, but a foreign process writing at the destination in that instant can be overwritten. '
    + 'Counted by ythril_file_move_link_fallback_total; a data volume that supports hard links closes the window.'));
}

/**
 * Place a stored file or directory at a path NOTHING stands at, and NEVER replace what does: the one step that puts bytes under a name for
 * an act that must not clobber — the move (`moveFile`) and the placing of a conflict's incoming copy (`api/conflicts.ts`, keep-both with
 * a rename and save-to-space).
 *
 * ## What it prevents
 *
 * A rename replaces. The two acts above each wrote their own way of putting bytes down, and the one that wrote `moveStored` replaced a
 * file, a replicated one, whose loss travelled to every instance. Here the destination is classified UNDER the locks and the bytes are
 * placed by a step the kernel refuses on an existing name (`moveStoredIfFree`), so something that appears between a caller's check and
 * this placing is refused too, and what is refused is {@link DestinationExists} (`409 destination_exists`, answered by every door through
 * `fileActAnswer`), the occupant untouched. The parent directories are made here, so a caller cannot create them before it has asked
 * whether the placing may happen; every failure of the file system is said once (`fsRefusalOf`), never in its own words.
 *
 * `dstDocId` is the destination as the caller named it, space-relative: it is what the refusal names. `begun` is the caller's reading of
 * whether it holds evidence that a half-made link at the destination is its OWN (a move's begun-move marker; an open conflict record for
 * the copy being placed), taken before it started: without it the same inode under two names is somebody's hard link and is refused. An
 * explicit argument at every call. `act` says whose sentence a refusal carries (`DestinationExists`). `step` is what has to be done for the
 * file before its old name goes (`PlacedStep`); its failure is thrown as it was, because it is the store's or the space's and not the path's,
 * except a record that another writer made at the name meanwhile, which is a name that is taken.
 *
 * The mode of what was placed is hardened here (a rename carries the source's mode, so placing a file that predates the hardening would
 * reintroduce an 0644 file into a tightened tree), by `hardenPath` and not `harden(dstAbs, FILE_MODE)`: a DIRECTORY is placed too, and
 * `0600` on a directory removes the execute bit that makes it openable at all (see the note on `hardenPath`).
 */
export async function placeIfFree(
  srcAbs: string,
  dstAbs: string,
  dstDocId: string,
  { begun, act = 'move', step }: { begun: boolean; act?: DestinationAct; step?: PlacedStep },
): Promise<void> {
  await mkdirPrivate(path.dirname(dstAbs)).catch((err: unknown) => { throw fsRefusalOf(err, [dstDocId], 'move'); });
  // Under both paths' locks (F-43). The occupied destination is the placing's own refusal and is answered BEFORE `fsRefusalOf` sees it:
  // the kernel's ENOTEMPTY or EISDIR of a rename is a name that is taken, not a path that cannot be created.
  await moveStoredIfFree(srcAbs, dstAbs, { begun, onLinkFallback: linkFellBack, step }).catch((err: unknown) => {
    // Another writer recorded a file at this name in the same moment: the name is taken, as it would have been an instant earlier.
    if (err instanceof PlacedStepFailed) throw err.cause instanceof PathHasAnotherRecord ? new DestinationExists(dstDocId, 'record', { act }) : err.cause;
    if (err instanceof DestinationOccupied) throw new DestinationExists(dstDocId, 'bytes', { act });
    throw fsRefusalOf(err, [dstDocId], 'move');
  });
  await hardenPath(dstAbs);
}

/**
 * Move/rename a file or directory — and NEVER replace what stands at the destination: something there is {@link DestinationExists}
 * (`409 destination_exists`, answered by every door through `fileActAnswer`), whether it was there when the move was asked
 * (`assertDestinationFree`) or appeared in the instant between that check and the bytes being placed ({@link placeIfFree}).
 *
 * `begun` is the cascade's reading, taken before its own marker was written, of whether a begun-move marker names this very pair: it is
 * what tells a half-made link of this move from an operator's hard link. An explicit argument at every call.
 */
export async function moveFile(
  spaceId: string,
  srcPath: string,
  dstPath: string,
  { begun }: { begun: boolean },
): Promise<void> {
  await admitSpaceWrite(spaceId, 'files', async () => {
    const srcAbs = await storedAbsOf(spaceId, srcPath);   // where the bytes are held, under whichever spelling (Q-581)
    const dstAbs = await resolveSafePathChecked(spaceId, dstPath);
    await placeIfFree(srcAbs, dstAbs, toDocId(dstPath), { begun });
  });
}

/**
 * Finish the bytes of a begun move whose two names a crash left: remove the source's name when the pair is the half-made link of that
 * move (`finishInterruptedLink`). Housekeeping and the finishing branch of the cascade ask it before they carry the records, so a move
 * that stopped between its link and the removal is finished and not refused as an occupied destination. A pair that is anything else
 * is left as it is. Asked only of a move whose begun-move marker exists: that is the evidence.
 *
 * @returns whether a name was removed.
 */
export async function finishHalfLinkedMove(spaceId: string, srcPath: string, dstPath: string): Promise<boolean> {
  return finishInterruptedLink(await storedAbsOf(spaceId, srcPath), await resolveSafePathChecked(spaceId, dstPath));
}

/**
 * Recursively list every file under a space-relative directory, returning
 * space-relative forward-slash paths (e.g. `notes/2024/jan.md`). Returns [] if the
 * directory does not exist. Used to enumerate a subtree before deleting it so a sync
 * tombstone can be written for each removed file, and before a move so each file's old path gets one.
 *
 * ## What it prevents
 *
 * A directory that could not be read was skipped, so the list was SHORTER than the tree and a delete or a move acted on the part it was
 * told about: the unlisted files got no tombstone, and the directory went with them (or stayed half moved). A directory that is not
 * there ({@link isMissingPath}) is an empty branch; any other failure to read one is a {@link FileSystemFault} (`500 file_system_fault`
 * on every door, words that name no path), and nothing is listed.
 */
export async function listFilesRecursive(spaceId: string, dirPath: string): Promise<string[]> {
  const root = spaceRoot(spaceId);
  let absDir: string;
  try {
    absDir = await resolveSafePathChecked(spaceId, dirPath);
  } catch {
    return [];
  }
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (isMissingPath(err)) return; // not there: nothing to list
      throw new FileSystemFault(err);
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        out.push(path.relative(root, full).replace(/\\/g, '/'));
      }
    }
  }
  await walk(absDir);
  return out;
}
