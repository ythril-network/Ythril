/**
 * What to do with a peer's copy of a file, and where a conflicting copy is written.
 *
 * Extracted from `syncFiles` in `sync/engine.ts` (god-file split, slice 2b). Both decisions are pure;
 * the engine keeps the downloads and the disk writes.
 *
 * ── The naming half handles peer-controlled input ────────────────────────────────────────────────
 *
 * A conflict copy's filename embeds the PEER'S LABEL, and a peer's label is whatever that instance's
 * operator typed. It reaches a filesystem path, so it is untrusted input in the only sense that
 * matters here: a label containing `../`, a drive letter, a colon, or a NUL would otherwise produce a
 * path that escapes the space directory or simply cannot be created on Windows.
 *
 * The sanitiser is an ALLOWLIST — `[A-Za-z0-9_-]`, everything else becomes `_` — rather than a list of
 * dangerous characters to strip. Same reasoning as the audit change allowlist: forgetting an entry in
 * a denylist is a hole, forgetting one in an allowlist is a slightly uglier filename.
 *
 * The timestamp is a parameter rather than read from the clock, so the result is a pure function of
 * its inputs and a test can assert the exact name.
 */
import path from 'node:path';
import { boundedPrefix, utf8Bytes } from '../util/bounded-text.js';
import { spillIdFromPath } from '../brain/spill-path.js';
import { CONVERTED_ROOT, EXTRACTED_ROOT } from '../files/moved-paths.js';
import { MAX_STORED_NAME_BYTES } from '../files/stored-name.js';

/** The minimum a manifest entry needs for this decision. */
export interface ManifestEntry {
  path: string;
  sha256: string;
}

/**
 * What a peer's version of a file means for us.
 *
 *   skip           we already have exactly these bytes
 *   write          we do not have this file — take it
 *   conflict-copy  we have this path with DIFFERENT bytes; keep ours, save theirs alongside
 *
 * The third case is the whole reason this is a decision rather than an overwrite. Sync elsewhere is
 * last-writer-wins by `seq`, but a file has no seq — there is no way to tell which side is newer, so
 * silently taking the peer's bytes would destroy local work with nothing to recover from.
 */
export type FilePullAction = 'skip' | 'write' | 'replace' | 'conflict-copy';

/**
 * What to do with a peer's file. `base` is the hash this instance and that peer last both held (`syncBase` on the
 * local file's metadata): when ours still IS that version, only the peer changed it and theirs replaces ours (`Q-66`).
 * Without a base — nothing agreed yet — a difference cannot be told from an edit on both sides, so it stays a conflict.
 * Owner, 2026-09-27: auto-accept the incoming copy when the local one was not touched since.
 */
export function decideFilePull(local: ManifestEntry | undefined, remote: ManifestEntry, base?: string): FilePullAction {
  if (!local) return 'write';
  if (local.sha256 === remote.sha256) return 'skip';
  if (base !== undefined && local.sha256 === base) return 'replace';   // only the peer changed it
  if (base !== undefined && remote.sha256 === base) return 'skip';     // only WE changed it: our push carries it
  return 'conflict-copy';
}

/**
 * Whether to push our file over the peer's: the same question as `decideFilePull`, asked from the other side. With a
 * base, only when the PEER's copy is still the agreed version — otherwise the peer edited it too, and its own pull
 * raises the conflict instead of our push erasing its edit. The push decided by modification time alone, so which of
 * two edits survived depended on whose clock was later. Without a base (nothing agreed yet, e.g. data from before
 * this rule) the old newer-wins order stands, so an upgrade does not turn every existing file into a conflict.
 *
 * `toldTombstoned` is the peer's own answer to an earlier upload of exactly these bytes (`200 { tombstoned: true }`,
 * `sync/told-tombstoned.ts`): it holds a tombstone that erased them, so they are not sent again while our hash for the path
 * and the one the peer lists are unchanged. It is read FIRST, because the peer having no copy of the path — what sends the
 * push below — is exactly what that tombstone is the reason for.
 */
export function decideFilePush(
  local: ManifestEntry & { modifiedAt: string },
  peer: (ManifestEntry & { modifiedAt: string }) | undefined,
  base?: string,
  toldTombstoned = false,
): 'push' | 'skip' {
  if (toldTombstoned) return 'skip';
  if (!peer) return 'push';
  if (local.sha256 === peer.sha256) return 'skip';
  if (base !== undefined) return peer.sha256 === base ? 'push' : 'skip';
  return local.modifiedAt > peer.modifiedAt ? 'push' : 'skip';
}

/**
 * Make a peer label safe to embed in a filename.
 *
 * Allowlist, not denylist. Capped at 20 characters so a long label cannot push the whole filename past
 * a filesystem's limit, which would turn a conflict copy into a write error.
 */
/**
 * Files an instance derives for ITSELF, which never travel in either direction (`Q-66`):
 * - a CONFLICT COPY, named by `conflictCopyPath` (`<base>_<ISO time>_<peer label><ext>`): it is this instance's half of
 *   an open conflict, and replicated it landed on the peer as a copy of the peer's own conflict;
 * - a RETIRED PER-TYPE SCHEMA FILE, `schemas/<space>_<entity|fact|edge|chrono>_<type>.json` ({@link RETIRED_SCHEMA_FILE}): 6.5 wrote one
 *   from each instance's OWN effective meta after every schema save, so every schema change conflicted on every member. 6.6.0 writes none
 *   (a schema version is kept privately, `<space>_schema_snapshots`, while a record here carries it, or while it is current, a layer, or
 *   linked by a kept version) and the housekeeping cycle removes what 6.5 left
 *   (`files/retired-schema-file-sweep.ts`); the pattern stays here so a leftover never STARTS travelling.
 * - a LEGACY READ SPILL, `_tmp/graph-<uuid>.json` / `_tmp/results-<uuid>.json` at the root (`Q-92`): one caller's
 *   search result, written into the space by versions before 5.6.0. Spills now live outside every space; the copies
 *   older versions wrote are swept locally, and the ones older peers still offer are refused here.
 * - a SIDECAR of a conversion, anything under the root `_converted/` or `_extracted/` (bundle-48, Q-260): each instance converts
 *   a file by ITS OWN configuration (a receiver "applies its rules"), and a pdf, a docx or an epub converts differently by
 *   mode, so a publisher's sidecar is not the receiver's. Travelling, it gave the receiver a conflict copy of its own conversion,
 *   or pushed the receiver's over the publisher's. Anchored at the ROOT, as the pipeline writes it: `a/_converted/x` is a user's
 *   file. The two roots are `files/moved-paths.ts`'s, so the place the pipeline writes and the place sync refuses are one fact.
 * Matched by name, so a copy an older peer still offers is refused on pull as well.
 */
const CONFLICT_COPY = /_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z_[A-Za-z0-9_-]{1,20}(\.[^/]*)?$/;
/** The path the retired 6.5 per-type schema writer wrote, anchored at the space root. */
export const RETIRED_SCHEMA_FILE = /^schemas\/[a-z0-9][a-z0-9-]*_(entity|fact|edge|chrono)_[A-Za-z0-9_-]+\.json$/;
export function isInstanceLocalFile(relPath: string): boolean {
  return CONFLICT_COPY.test(relPath) || RETIRED_SCHEMA_FILE.test(relPath) || isLegacyReadSpill(relPath) || isInDerivedTree(relPath);
}

/**
 * Is this path inside a tree the conversion pipeline writes (`_converted/…`, `_extracted/…`, at the root)? The sidecar half of
 * {@link isInstanceLocalFile}, for the file-METADATA and file-TOMBSTONE arrivals as well as the bytes: a peer's row or
 * tombstone at such a path is ignored as its bytes are. Takes a resolved key (`peerFileKey`), never a peer's spelling.
 */
export function isInDerivedTree(relPath: string): boolean {
  return relPath.startsWith(CONVERTED_ROOT) || relPath.startsWith(EXTRACTED_ROOT);
}

/**
 * The spill half of `isInstanceLocalFile`: a path a legacy read spill (Q-92) wrote. Named for its question, so the three
 * near-copies that spelled `spillIdFromPath` at a writer are one predicate (bundle-30 `R8`).
 *
 * Asked ALONE by one door: a RESTORE (an import of this instance's own export, `sync/arrivals.ts`), which is never judged by
 * the peer rules and leaves out only the spill, which no instance keeps any more. Every PEER's file-metadata arrival
 * (push, pull) asks the whole {@link isInstanceLocalFile}: a conflict copy's, a retired per-type schema file's, a sidecar's and a spill's
 * row are all ignored, never stored, and counted (`ythril_sync_file_arrivals_total{door="metadata",
 * outcome="ignored_instance_local"}`), as their bytes and tombstones are.
 */
export function isLegacyReadSpill(relPath: string): boolean {
  return spillIdFromPath(relPath) !== null;
}

export function safePeerLabel(label: string): string {
  return label.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 20);
}

/** What follows the last dot is the ending of a file up to this length, dot included, and beyond it a part of the name. */
const MAX_ENDING_BYTES = 64;

/**
 * Where a conflicting incoming file is written, relative to the space's file root.
 *
 * `<dir>/<base>_<timestamp>_<peer><ext>` — the original extension is preserved so the copy still opens
 * in whatever the file is, and the directory is preserved so it lands beside the file it conflicts
 * with rather than in some quarantine nobody looks in.
 *
 * Colons and dots are replaced in the timestamp because a colon is illegal in a Windows filename and a
 * bare ISO string would otherwise make every conflict copy unwritable there.
 *
 * The base is shortened where the store could not write the whole (`MAX_STORED_NAME_BYTES`): a copy that cannot be written is a version
 * nobody can choose. The marker and the ending stay whole, because the marker is what `isInstanceLocalFile` knows a copy by.
 */
export function conflictCopyPath(remotePath: string, peerLabel: string, when: Date): string {
  const ending = path.extname(remotePath);
  const ext = utf8Bytes(ending) <= MAX_ENDING_BYTES ? ending : '';
  const dir = path.dirname(remotePath);
  const ts = when.toISOString().replace(/:/g, '-').replace(/\./g, '-');
  const marker = `_${ts}_${safePeerLabel(peerLabel)}${ext}`;
  const base = boundedPrefix(path.basename(remotePath, ext), MAX_STORED_NAME_BYTES - utf8Bytes(marker)).text;
  return dir === '.' ? `${base}${marker}` : `${dir}/${base}${marker}`;
}
