/**
 * File manifest builder for sync.
 * Produces { path, sha256, size, modifiedAt } entries for all files in a space,
 * optionally filtered to only files modified since a given timestamp.
 *
 * SHA-256 hashes are cached per space (P4). A manifest is rebuilt on every sync
 * round (twice — once for the file diff, once for the Merkle root), and hashing
 * re-reads the entire file, so re-hashing an unchanged multi-GB space every cycle
 * dominated file sync. The cache (collection `<spaceId>_file_hashes`, keyed by path
 * with the (size, mtime) it was hashed at) lets an unchanged file reuse its stored
 * hash; only new or modified files (size or mtime changed) are re-read. The cache is
 * a LOCAL derived index — it is never synced, and it is dropped with the space. What forgets an entry (a remover of
 * file rows) or carries it (a move) is `files/path-keyed-cache.ts`, the one list of what is keyed by a file's path.
 */

import fs from 'fs/promises';
import type { Stats } from 'fs';
import path from 'path';
import { sha256OfStream } from '../util/sha256-tap.js';
import { getDataRoot } from '../config/loader.js';
import { col, asFilter, asBulk } from '../db/mongo.js';
import { writeInOneCommands } from '../db/one-command.js';
import { spaceCollection } from '../db/space-collection.js';
import { readStoredById } from '../db/read-by-id.js';
import { lstatIfPresent, openStoredRead, statStored, StoredFileUnreadable } from './stored-bytes.js';
import { storedAbsOf } from './held-spelling.js';
import { cacheKeysOf } from './path-keyed-cache.js';
import { cannotExist } from '../util/path-present.js';
import { isFileSystemError } from '../util/fs-failure-words.js';
import { RequestRefusal } from '../util/errors.js';
import { isInstanceLocalFile } from '../sync/file-conflict.js';
import { log, peerText } from '../util/log.js';
import { noteUnreadable, clearUnreadable } from './unreadable-files.js';
import { MAX_UNREADABLE_PATHS, UnreadablePaths } from './unreadable-paths.js';
import { spillIdFromPath } from '../brain/spill-path.js';
import { toDocId } from '../util/paths.js';
import { reportSpaceFailure } from '../util/space-failure.js';
import { declareStep } from '../util/housekeeping-signals.js';

/** Two spellings of one key on a file system that keeps both: said once per window per key. */
const TWO_SPELLINGS_STEP = declareStep('File manifest: two spellings of one file');

/**
 * Which of the on-disk spellings of one key the manifest offers: the one that IS the key, else the lexicographically smallest, so the
 * answer does not depend on the order the directory was read in. Pure.
 */
export function winningSpelling(key: string, spellings: readonly string[]): string {
  return spellings.includes(key) ? key : [...spellings].sort()[0]!;
}

export interface ManifestEntry {
  /** The file's KEY: its path relative to the space files root, as a document id (`toDocId`, NFC), e.g. "notes/2024.md". */
  path: string;
  /**
   * Where the file is on THIS instance's disk, relative to the space root, in the spelling the disk keeps (a file system that keeps a
   * decomposed name has it NFD). LOCAL ONLY: it is never sent to a peer (`api/sync/manifest.ts` projects the wire keys) and never
   * hashed (`brain/merkle.ts` hashes `path`), so two instances holding one file under two spellings advertise one key (Q-581).
   */
  diskPath: string;
  sha256: string;
  size: number;
  modifiedAt: string;  // ISO 8601
}

/** Cached hash for one file, invalidated when size or mtime changes. */
interface HashCacheDoc {
  _id: string;      // path relative to the space files root
  /** The file's size ON DISK, which is what the cache is keyed on. */
  size: number;
  mtimeMs: number;
  sha256: string;
  /**
   * The PLAINTEXT size, which the manifest publishes. It differs from `size` when the file is encrypted at rest
   * (F-43); absent on a record written before that, where the file was plaintext and the two are equal.
   */
  plainSize?: number;
}

/** Whether a cached hash is still the file's: its size and time on disk are the ones it was hashed at. */
const isStillTheFiles = (cached: HashCacheDoc, onDisk: { size: number; mtimeMs: number }): boolean =>
  cached.size === onDisk.size && cached.mtimeMs === onDisk.mtimeMs;

function spaceFilesRoot(spaceId: string): string {
  return path.resolve(getDataRoot(), 'files', spaceId);
}

/**
 * The sha256 and size of a file's PLAINTEXT, streamed. Peers compare what users stored, not what this instance
 * happens to keep on disk, so the hash is the same whether or not either side encrypts at rest (F-43).
 */
export async function hashStoredFile(absPath: string): Promise<{ sha256: string; size: number }> {
  return sha256OfStream(await openStoredRead(absPath));
}

/**
 * A built manifest: the files it could read, and the paths it could not LOOK AT (Q-350 b).
 *
 * `unreadable` holds I/O look failures only: an entry whose `stat` failed, a file whose hash read failed, with anything but "cannot exist"
 * ({@link cannotExist}: ENOENT, ENOTDIR, ENAMETOOLONG, ELOOP), named by its KEY (`toDocId`, NFC); and a directory whose `readdir` failed so,
 * named as its key and a trailing `/`, once, never once per file under it (`files/unreadable-paths.ts`). A path that is gone is not named: a
 * peer is right to see it as absent. A CONTENT verdict (`StoredFileUnreadable`: a foreign key, altered bytes) is not an I/O failure and stays
 * out, as before, so a peer's good copy of such a path still arrives (as a conflict copy). A path an instance keeps to itself
 * (`isInstanceLocalFile`) is not named, as it is never offered.
 *
 * At most {@link MAX_UNREADABLE_PATHS} are named, sorted; past that the list is cut and `unreadableTruncated` is true, so a reader knows a path
 * it does not find in `unreadable` may still be one the build could not look at.
 */
export interface FileManifest {
  entries: ManifestEntry[];
  unreadable: string[];
  unreadableTruncated: boolean;
}

/**
 * Build a full or incremental file manifest for a space.
 *
 * The walk answers "could not look" apart from "not there": a `readdir` or a `stat` that failed with a cannot-exist code is a path that is
 * not there, any other failure names the path in `unreadable` ({@link FileManifest}). A SPACE ROOT that cannot be listed is thrown as it
 * came (an empty list would tell every peer the space holds nothing), a root that is absent is an empty manifest. The hash cache's prune
 * keeps the entry of every unreadable path and of everything under an unreadable directory, and is skipped when the list was cut.
 *
 * @param since  when set, only files modified at/after this time are included (the unreadable list is never narrowed by it: a path whose
 *   `stat` or `readdir` failed is named whatever its time; a file older than `since` is not hashed, so a hash failure of one is not seen).
 * @param opts.force  bypass the hash cache and re-read every file (reconciliation
 *   safety valve for the rare out-of-band edit that preserves size AND mtime).
 * @param opts.listOnly  walk and name, never hash: each entry's `sha256` is empty and its `size` the size on disk, the cache is neither read
 *   nor written. For a caller that asks only which keys are here and which could not be looked at (the absent-bytes sweep).
 * @param opts.readOnly  read the cache and never write it: no new hashes persisted, no stale entry pruned. For a caller that
 *   looks at the disk while the space is held (a restore's file report, `files/disk-against-rows.ts`) and must leave the
 *   cache exactly as it found it - a walk the bound ended keeps running, and a write from it would land after the hold.
 */
export async function buildFileManifest(
  spaceId: string,
  since?: Date,
  opts: { force?: boolean; readOnly?: boolean; listOnly?: boolean } = {},
): Promise<FileManifest> {
  const root = spaceFilesRoot(spaceId);
  const cacheColl = col<HashCacheDoc>(spaceCollection(spaceId, 'fileHashes'));

  // Load the existing hash cache once (empty on a forced rebuild, unread for a listing).
  const cache = new Map<string, HashCacheDoc>();
  if (!opts.force && !opts.listOnly) {
    const docs = await cacheColl.find(asFilter<HashCacheDoc>({})).toArray() as HashCacheDoc[];
    for (const d of docs) cache.set(d._id, d);
  }

  const results: ManifestEntry[] = [];
  const seen = new Set<string>();
  const updates: HashCacheDoc[] = [];
  /** Every file the walk found, by KEY, then by the spelling it is held under. */
  const byKey = new Map<string, Map<string, { abs: string; stat: Stats }>>();
  /** What the build could not look at, by key ({@link FileManifest}); bounded, and `unreadableCut` says when it was cut. */
  const unreadable = new Set<string>();
  let unreadableCut = false;
  const nameUnreadable = (name: string): void => {
    if (isInstanceLocalFile(name) || unreadable.has(name)) return;
    if (unreadable.size >= MAX_UNREADABLE_PATHS) { unreadableCut = true; return; }
    unreadable.add(name);
  };

  async function walk(dir: string): Promise<void> {
    let names: string[];
    try {
      names = await fs.readdir(dir);
    } catch (err) {
      if (cannotExist(err)) return; // directory doesn't exist — no files
      // The root cannot be listed: the whole space cannot be looked at, and "no files" would be told to every peer as the truth.
      if (dir === root) throw err;
      // A directory that cannot be listed is named by its prefix (and its files are not named one by one), said once as a file is.
      const rel = path.relative(root, dir).replace(/\\/g, '/');
      const prefix = `${toDocId(rel)}/`;
      nameUnreadable(prefix);
      if (noteUnreadable(spaceId, prefix, String((err as NodeJS.ErrnoException).code))) {
        log.warn(`manifest: skipped the files under '${peerText(prefix)}' in ${peerText(spaceId)}: it cannot be listed: ${peerText(err)}`);
      }
      return;
    }
    for (const name of names) {
      const abs = path.join(dir, name);
      // Gone since the listing: nothing to offer. A file that cannot be looked at is left out too — offering it
      // would advertise bytes this instance cannot serve — but named in `unreadable` and said once, as an unreadable file is (preship-4 P4-5).
      const stat = await fs.stat(abs).catch((err: unknown) => {
        if (cannotExist(err)) return null;
        const rel = path.relative(root, abs).replace(/\\/g, '/');
        nameUnreadable(toDocId(rel));
        if (noteUnreadable(spaceId, rel, String((err as NodeJS.ErrnoException).code))) {
          log.warn(`manifest: skipped '${peerText(rel)}' in ${peerText(spaceId)}: it cannot be looked at: ${peerText(err)}`);
        }
        return null;
      });
      if (!stat) continue;
      if (stat.isDirectory()) {
        await walk(abs);
      } else if (stat.isFile()) {
        if (since && stat.mtimeMs < since.getTime()) continue;
        const relPath = path.relative(root, abs).replace(/\\/g, '/');
        // A spill an older version wrote into the space (Q-92) is one caller's search result, not content:
        // never offered to a peer, and so never counted in the space hash either. The sweep removes it.
        if (spillIdFromPath(relPath)) continue;
        seen.add(relPath);
        const key = toDocId(relPath);
        const spellings = byKey.get(key);
        if (spellings) spellings.set(relPath, { abs, stat }); else byKey.set(key, new Map([[relPath, { abs, stat }]]));
      }
    }
  }

  await walk(root);

  // A file is advertised by its KEY (the NFC document id) and held under whatever spelling the disk keeps (Q-581): a peer asks for the
  // key, and the byte door finds the file under either spelling. Two spellings of one key can both exist only on a file system that
  // tells them apart; one is offered, and the other said once per window.
  for (const [key, spellings] of byKey) {
    const relPath = winningSpelling(key, [...spellings.keys()]);
    const { abs, stat } = spellings.get(relPath)!;
    if (spellings.size > 1) {
      reportSpaceFailure(TWO_SPELLINGS_STEP, spaceId, new Error(`${spellings.size} spellings on disk: ${[...spellings.keys()].map(k => peerText(k)).join(', ')}`), { unit: key, when: 'never: the file system holds both' });
    }
    // A LISTING (the absent-bytes sweep's walk, Q-337) asks which keys are here and what could not be looked at: nothing is hashed or cached.
    if (opts.listOnly) {
      results.push({ path: key, diskPath: relPath, sha256: '', size: stat.size, modifiedAt: stat.mtime.toISOString() });
      continue;
    }
    const cached = cache.get(relPath);
    let sha256: string;
    let plainSize: number;
    if (cached && isStillTheFiles(cached, stat)) {
      sha256 = cached.sha256; // unchanged — reuse the cached hash
      plainSize = cached.plainSize ?? stat.size;
    } else {
      try {
        ({ sha256, size: plainSize } = await hashStoredFile(abs));
      } catch (err) {
        /*
         * ONE unreadable file is left out, never the manifest. A file under a foreign key or with altered
         * bytes throwing out of here would fail the manifest route, file sync and the Merkle root for the
         * whole space on every cycle — a whole space stopped over one file. It is logged, and the refusal
         * reaches anyone who reads the file itself. That is a CONTENT verdict: it is not named in `unreadable`.
         *
         * A file the read could not LOOK at (a permission refused at the open, an I/O error) is left out the same way, and named in
         * `unreadable`: to a peer it must not look absent. A file that is gone since the listing is neither offered nor named.
         */
        if (err instanceof StoredFileUnreadable) {
          if (noteUnreadable(spaceId, relPath, `${stat.size}:${stat.mtimeMs}`)) log.warn(`manifest: skipped '${peerText(relPath)}' in ${peerText(spaceId)}: ${peerText(err.message)}`);
          continue;
        }
        if (cannotExist(err)) continue;
        if (isFileSystemError(err)) {
          nameUnreadable(key);
          if (noteUnreadable(spaceId, relPath, `${stat.size}:${stat.mtimeMs}`)) log.warn(`manifest: skipped '${peerText(relPath)}' in ${peerText(spaceId)}: it cannot be read: ${peerText(err)}`);
          continue;
        }
        throw err;
      }
      clearUnreadable(spaceId, relPath);
      updates.push({ _id: relPath, size: stat.size, mtimeMs: stat.mtimeMs, sha256, plainSize });
    }
    results.push({
      path: key,
      diskPath: relPath,
      sha256,
      size: plainSize,
      modifiedAt: stat.mtime.toISOString(),
    });
  }

  // Persist newly-computed / changed hashes so the next round reuses them.
  if (updates.length > 0 && !opts.readOnly) {
    await writeInOneCommands(
      updates.map(u => ({ replaceOne: { filter: { _id: u._id }, replacement: u, upsert: true } })),
      (slice, { ordered }) => cacheColl.bulkWrite(asBulk<HashCacheDoc>(slice), { ordered }),
      { ordered: true },
    );
  }
  // Prune cache entries for files that no longer exist (only on a full walk, where
  // `seen` is complete). Bounded by the number of deletions since the last build.
  // A path the walk could not look at is not a path that is gone: its entry stays (and every entry under an unreadable directory),
  // until the path reads again or is really gone. When the unreadable list was cut the walk does not know every such path, so nothing is pruned.
  if (!since && !opts.force && !opts.readOnly && !opts.listOnly && !unreadableCut) {
    const unlooked = new UnreadablePaths(unreadable);
    const stale = [...cache.keys()].filter(p => !seen.has(p) && !unlooked.covers(toDocId(p)));
    if (stale.length > 0) {
      await cacheColl.deleteMany(asFilter<HashCacheDoc>({ _id: { $in: stale } }));
    }
  }

  return { entries: results, unreadable: [...unreadable].sort(), unreadableTruncated: unreadableCut };
}

/**
 * The sha256 of the plaintext of the ONE stored file at `key`, when it holds `size` bytes: from the cache while the file is unchanged, else read.
 * `undefined` for a file of another size, and for one that is not there, cannot be looked at or cannot be read: whoever asks takes that for "not
 * known". A failure of the database is thrown. It writes nothing: the next manifest puts a hash it had to read into the cache.
 */
export async function storedHashOf(spaceId: string, key: string, size: number): Promise<string | undefined> {
  try {
    const abs = await storedAbsOf(spaceId, key);
    const stat = await statStored(abs);
    if (stat.size !== size) return undefined;
    const relPath = path.relative(spaceFilesRoot(spaceId), abs).replace(/\\/g, '/');
    const cached = await col<HashCacheDoc>(spaceCollection(spaceId, 'fileHashes')).findOne(asFilter<HashCacheDoc>({ _id: relPath }));
    if (cached && isStillTheFiles(cached, { size: stat.onDiskSize, mtimeMs: stat.mtimeMs })) return cached.sha256;
    return (await hashStoredFile(abs)).sha256;
  } catch (err) {
    if (err instanceof StoredFileUnreadable || err instanceof RequestRefusal || isFileSystemError(err)) return undefined;
    throw err;
  }
}

/**
 * The sha256 of the file at each of `keys` as the last manifest listed it, while the file on the disk is still the one that was read. A key that no
 * manifest listed, or whose file is gone or has changed since, is left out: "not known". One whose file could not be looked at stands in `unlooked` with
 * the failure, which says nothing of the others. No file is read. A failure of the database is thrown.
 */
export async function listedHashesOf(spaceId: string, keys: readonly string[]): Promise<{ hashes: Map<string, string>; unlooked: Map<string, unknown> }> {
  const hashes = new Map<string, string>(), unlooked = new Map<string, unknown>();
  if (keys.length === 0) return { hashes, unlooked };
  const cached = await readStoredById<HashCacheDoc>(spaceCollection(spaceId, 'fileHashes'), keys.flatMap(cacheKeysOf), { size: 1, mtimeMs: 1, sha256: 1 });
  for (const [relPath, entry] of cached) {
    try {
      const onDisk = await lstatIfPresent(path.join(spaceFilesRoot(spaceId), relPath));
      if (onDisk?.isFile() && isStillTheFiles(entry, onDisk)) hashes.set(toDocId(relPath), entry.sha256);
    } catch (err) {
      if (!isFileSystemError(err)) throw err;
      unlooked.set(toDocId(relPath), err);
    }
  }
  return { hashes, unlooked };
}

/**
 * Record a hash this process already knows, so the next manifest does not re-read the file to learn it. The
 * migration computes the plaintext hash while it encrypts; without this every migrated file — which has a new
 * size on disk — would be streamed and decrypted a second time on the next sync cycle.
 */
export async function seedFileHash(
  spaceId: string, relPath: string, entry: { size: number; mtimeMs: number; sha256: string; plainSize: number },
): Promise<void> {
  await col<HashCacheDoc>(spaceCollection(spaceId, 'fileHashes')).replaceOne(
    asFilter<HashCacheDoc>({ _id: relPath }), { ...entry }, { upsert: true });
}
