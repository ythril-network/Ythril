/**
 * Which version of config.json this instance last read or wrote, and how the file is replaced without losing an edit another hand made
 * since (`Q-570`, `Q-1044`).
 *
 * The server writes the whole file from the copy it holds. Two things went wrong without one owner for "the version we know":
 * - its own writes looked foreign to the config watcher, which reloaded and re-armed every scheduler per burst (`Q-570`);
 * - an operator's edit that landed after the server last read the file was erased by the next write and recorded as the server's own, so
 *   nothing reloaded it and nothing said so (`Q-1044`, PR 1721's CI).
 * `replace` is the one step both writers of the loader end in, so neither can skip the look.
 */
import fs from 'node:fs';
import path from 'node:path';
import { log, peerList, peerText } from '../util/log.js';
import { renameOverSync } from '../util/rename-over.js';
import { mergeConfigEdit } from './merge-config-edit.js';
import { takeRepeatedSpaceRows } from './space-rows-by-id.js';
import { keepDroppedSpaceRows } from './duplicate-space-rows.js';

/**
 * What identifies one version of config.json on disk. The mtime alone is not enough: on a filesystem with coarse
 * timestamps two writes in one tick share it. Every write of ours is a rename, so the inode moves with each one too.
 */
export interface ConfigFileSignature { mtimeMs: number; size: number; ino: number }

function sameSignature(a: ConfigFileSignature, b: ConfigFileSignature): boolean {
  return a.mtimeMs === b.mtimeMs && a.size === b.size && a.ino === b.ino;
}

/**
 * Is the change the watcher saw ours, somebody else's, or not knowable yet (`Q-570`)?
 *
 * Asked of the file as it is NOW, never of the stat the poll delivered: `fs.watchFile` samples on the threadpool, so
 * after two quick writes of ours it can hand over the FIRST one's stat when the second is already recorded, and that
 * stale stat used to read as a foreign edit - a full reload and a re-arm of every cron scheduler per burst of our own
 * writes, and in CI a re-armed sync cron that held a test process until the job was cancelled.
 *
 * - `own`: the file is exactly the version this instance last wrote or read.
 * - `foreign`: it differs in any part of the signature, so somebody else wrote it; it is reloaded.
 * - `unknown`: it could not be read just now, or a write of ours is still in flight (a reload now would read our own
 *   bytes back as foreign and drop the change still waiting to be flushed). Never `own`: a failed read must not hide an
 *   operator's edit. The watcher skips it, and judges it again once that write lands (the loader's `judgeOwedChange`).
 */
export function configChangeVerdict(
  now: ConfigFileSignature | null,
  lastKnown: ConfigFileSignature | null,
  writeInFlight: boolean,
): 'own' | 'foreign' | 'unknown' {
  if (!now) return 'unknown';
  if (lastKnown && sameSignature(now, lastKnown)) return 'own';
  return writeInFlight ? 'unknown' : 'foreign';
}

/** How the file's bytes become JSON text and back (the loader's at-rest encryption). */
export interface StateFileCodec { decode(raw: string): string; encode(text: string): string }

/**
 * The version of one config file this instance knows, and the step that replaces the file keeping another hand's edit. The file's stat is
 * the caller's (`stat`, and `current` on `replace`): the loader takes it itself, so the filesystem lint sees each writer's look where it is.
 */
export interface ConfigFileIdentity {
  /** The signature last read, written or claimed; `null` until there is one. */
  lastKnown(): ConfigFileSignature | null;
  /**
   * Rises each time a text of the file is recorded, read or written. A snapshot of the memory taken at a lower number is stale: `replace`
   * would merge nothing into it, because the file is known, and the edit that was read since would be erased.
   */
  textsRecorded(): number;
  /**
   * Remember the version just produced or read, so our own writes don't look foreign. `text` is its decoded content, the base of the next
   * merge; `signature` the stat taken before a read (a stat taken after it could name a newer write than the text holds).
   */
  record(text?: string, signature?: ConfigFileSignature | null): void;
  /** The watcher takes a foreign version as known before its reload reads it; until a read records it, `replace` merges. */
  claim(signature: ConfigFileSignature): void;
  /**
   * Did another hand write the version that was just read, its decoded content and the stat taken before the read? Asked before `record` takes it in.
   * `false` for the first version a process reads: there is none to compare it with.
   */
  isAnothers(text: string, signature: ConfigFileSignature | null): boolean;
  /**
   * Put `tmp`, which holds `ours` (the config as JSON text), in place of the file. When the file is not the version known last, or a claimed
   * version was not read yet, another hand wrote it: it is read and merged three ways (`mergeConfigEdit`), each space id once, and the merged copy is written,
   * answering `'merged'` and NOT recorded as ours, so the watcher's next poll reloads it through the full reload path. Otherwise `tmp`
   * replaces the file and is recorded as ours, answering `'ours'`. A file that does not parse is copied aside as `<file>.unmerged-<time>` and named in the log before ours replaces it. The
   * stat, the read and the rename run in one synchronous step: a write landing inside it is not seen.
   */
  replace(tmp: string, ours: string, current: ConfigFileSignature | null): 'ours' | 'merged';
}

/** `stat` answers the file as it is now, or `null` when it cannot be read (removed, mid-rename, a bind mount that blinked); never throws. */
export function configFileIdentity(file: string, codec: StateFileCodec, stat: () => ConfigFileSignature | null): ConfigFileIdentity {
  // The file's name comes from the environment (CONFIG_PATH), so a line says it bounded.
  const name = peerText(path.basename(file));
  let lastKnown: ConfigFileSignature | null = null;
  // Kept as text and parsed only when a merge needs it, so an ordinary save pays nothing for it.
  let lastKnownText: string | null = null;
  let claimedUnread = false;
  let textsRecorded = 0;
  /** The file as another hand left it, parsed, and its raw bytes; `theirs` is undefined when it does not parse or decode. */
  const readTheirs = (): { raw?: string; theirs?: unknown } => {
    let raw: string | undefined;
    try {
      raw = fs.readFileSync(file, 'utf8');
      return { raw, theirs: JSON.parse(codec.decode(raw)) };
    } catch {
      return { raw };
    }
  };
  return {
    lastKnown: () => lastKnown,
    textsRecorded: () => textsRecorded,
    record(text, signature = stat()) {
      if (signature) lastKnown = signature;
      if (text !== undefined) {
        textsRecorded++;
        lastKnownText = text;
        claimedUnread = false;
      }
    },
    claim(signature) {
      lastKnown = signature;
      claimedUnread = true;
    },
    isAnothers(text, signature) {
      if (lastKnownText === null) return false;
      return claimedUnread || text !== lastKnownText || (signature !== null && lastKnown !== null && !sameSignature(signature, lastKnown));
    },
    replace(tmp, ours, current) {
      const foreign = current !== null && lastKnown !== null && (claimedUnread || !sameSignature(current, lastKnown));
      if (foreign && lastKnownText !== null) {
        const { raw, theirs } = readTheirs();
        if (theirs !== null && typeof theirs === 'object' && !Array.isArray(theirs)) {
          // Each space id once on every side first: a list with a repeated id is not merged row by row but kept whole from the server's side, and
          // every space edit the other hand made would be lost with it (Q-1122). A row taken out of the base was dropped when it was read.
          const base = JSON.parse(lastKnownText);
          takeRepeatedSpaceRows(base);
          const dropped = takeRepeatedSpaceRows(theirs);
          const { merged, conflicts } = mergeConfigEdit(base, theirs, JSON.parse(ours));
          dropped.push(...takeRepeatedSpaceRows(merged));
          keepDroppedSpaceRows(file, codec.encode, dropped, 'merge');
          fs.writeFileSync(tmp, codec.encode(JSON.stringify(merged, null, 2)), { encoding: 'utf8', mode: 0o600 });
          renameOverSync(tmp, file);
          log.info(`${name} was changed by another hand while the server wrote it; both changes are kept, and the file is reloaded`);
          if (conflicts.length > 0) log.warn(`${name}: the server and another hand both changed ${peerList(conflicts, ', ')}; the server's value was kept there`);
          return 'merged';
        }
        if (raw !== undefined) {
          const aside = `${file}.unmerged-${new Date().toISOString().replace(/[:.]/g, '-')}`;
          fs.writeFileSync(aside, raw, { encoding: 'utf8', mode: 0o600 });
          log.warn(`${name} was changed by another hand into a file that does not parse; it is kept as ${peerText(path.basename(aside))} and the server's copy is written in its place`);
        }
      }
      renameOverSync(tmp, file);
      this.record(ours);
      return 'ours';
    },
  };
}
