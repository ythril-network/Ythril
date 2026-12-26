/**
 * The file acts at work in this process, by space: the stamp that an act's deletion notes carry (`writtenAt`, one for each act), and the move it is.
 *
 * ## What it prevents
 *
 * The settle pass takes a note that is older than ten minutes for one its act left behind, and lets the disk decide about it. An act that is still at
 * work by then would lose the notes of the files it has yet to remove. Until it ends, a member could bring such a file back; and a restart before its
 * end, or a move that looks for its notes by its marker, would find none, so nobody would be told.
 *
 * ## The rule
 *
 * An act is entered before its notes are stored and leaves when it has ended, in whatever way (`withPendingTombstones`, `files/tombstones.ts`, the one
 * caller). The pass asks the store for notes that belong to none of them, so a large act neither loses its notes nor fills the pass.
 *
 * In memory only: after a restart no act is at work, and the disk decides. A space that is renamed while an act runs leaves the act behind under the old
 * name: its files have moved away from it, so it removes nothing more, and the disk decides about the notes under the new name.
 */
import { moveKey } from './moved-paths.js';

/** The two paths of a move. */
interface MovedPair { from: string; to: string }

/** By space, the acts at work: stamp to move, `undefined` for a delete. */
const atWork = new Map<string, Map<string, MovedPair | undefined>>();

/** Enter an act under the stamp of its notes, before the first of them is stored. The answer takes it out again. */
export function enterAct(spaceId: string, stamp: string, move?: MovedPair): () => void {
  const acts = atWork.get(spaceId) ?? new Map<string, MovedPair | undefined>();
  atWork.set(spaceId, acts);
  acts.set(stamp, move);
  return () => {
    acts.delete(stamp);
    if (acts.size === 0 && atWork.get(spaceId) === acts) atWork.delete(spaceId);
  };
}

/** The stamps of the acts at work in the space. */
export const stampsAtWork = (spaceId: string): string[] => [...(atWork.get(spaceId)?.keys() ?? [])];

/** Whether the move is at work in the space. */
export const moveAtWork = (spaceId: string, move: MovedPair): boolean =>
  [...(atWork.get(spaceId)?.values() ?? [])].some(m => m !== undefined && moveKey(m) === moveKey(move));
