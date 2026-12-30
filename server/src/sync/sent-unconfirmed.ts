/**
 * What this instance sent to a member without learning what became of it: by member, space and path, the hashes of the versions.
 *
 * ## The question it answers
 *
 * "The member lists this version of the file. Is it one that came from us?" The agreed hash (`syncBase`, `sync/file-agreement.ts`) says so only once the
 * member's answer was read. An answer can be lost after the member stored the file, and then only this memory knows it. {@link agreedVersions} asks it
 * where a cycle reads the agreed hashes: a version the member lists and we sent is the agreed one from then on, whatever our own file became meanwhile.
 *
 * ## What it prevents
 *
 * The next edit here stood against a version at the member that nobody had agreed on, so it was kept as a conflict: our own earlier version came back
 * beside the file, and a member that is only sent files stayed on that version for good.
 *
 * ## The rule
 *
 * - The listed version is noted before its first byte goes, so a deletion made while the member still takes it names it. The file may change between the list
 *   and the upload, so the bytes that LEFT are noted too, before the answer is known: no way in which the answer is lost is left out.
 * - A confirmed agreement takes the path's notes away (`recordSyncBase`), and so does a member that lists a version
 *   which is neither one of them nor the agreed one: it has moved on. A newer version of ours that lands there after that ends in a conflict copy.
 * - A member that lists the agreed version, or none, takes nothing away: what was sent can still be on its way into its store.
 *
 * ## Why in memory, and when it ends
 *
 * After a restart it is empty, and a lost answer then ends in a conflict copy, never in an overwrite. It is bounded: {@link MAX_SENT_PATHS} for each member
 * and space, {@link MAX_SENT_HASHES} for each path, the oldest out first. The notes of a space count only for the files it held then: they end with a wipe or
 * a restore of its files, with a rename and with the space ({@link forgetSentOf}). They stay when a member leaves, as the agreed hash does, and when the file is deleted
 * here: the deletion takes a copy along (`alsoErases`, `files/tombstone-store.ts`), which outlives a restart.
 */
import { LruMap } from '../util/lru-map.js';

/** The most paths remembered for one member in one space. By member, so that one which answers nothing does not push out another's. */
export const MAX_SENT_PATHS = 1_000;

/** The most hashes remembered for one path. More than one, because two answers in a row can be lost, and the member may list the older version. */
export const MAX_SENT_HASHES = 4;

/** The notes, by space, member and path. */
const bySpace = new Map<string, Map<string, LruMap<string, readonly string[]>>>();

/** Remember that bytes with this hash were sent to the member for `path`. */
export function noteSent(memberId: string, spaceId: string, path: string, sha256: string): void {
  let byMember = bySpace.get(spaceId);
  if (byMember === undefined) bySpace.set(spaceId, byMember = new Map());
  let paths = byMember.get(memberId);
  if (paths === undefined) byMember.set(memberId, paths = new LruMap(MAX_SENT_PATHS));
  paths.set(path, [...(paths.peek(path) ?? []).filter(h => h !== sha256), sha256].slice(-MAX_SENT_HASHES));
}

/** What was sent to the member for `path` without a confirmed agreement since, the newest last. */
export function sentTo(memberId: string, spaceId: string, path: string): readonly string[] {
  return bySpace.get(spaceId)?.get(memberId)?.peek(path) ?? [];
}

/** What was sent for `path` to any member without a confirmed agreement since: the versions a member may hold unknown to us, which a deletion here takes along. */
export function sentToAnyMember(spaceId: string, path: string): string[] {
  const all = new Set<string>();
  for (const paths of bySpace.get(spaceId)?.values() ?? []) for (const sha256 of paths.peek(path) ?? []) all.add(sha256);
  return [...all];
}

/** Whether anything of the space is noted for the member: what a cycle asks before it looks at each file. */
export function sentAnythingTo(memberId: string, spaceId: string): boolean {
  return (bySpace.get(spaceId)?.get(memberId)?.size ?? 0) > 0;
}

/** Forget what was sent to the member for `path`. */
export function forgetSent(memberId: string, spaceId: string, path: string): void {
  bySpace.get(spaceId)?.get(memberId)?.delete(path);
}

/** Forget what was sent of a space: its files were wiped or restored, or it is gone or renamed, and one made later under its id is another one. */
export function forgetSentOf(spaceId: string): void { bySpace.delete(spaceId); }
