/**
 * What of one file leg waits for room, on this side and at the member (Q-982).
 *
 * ## What it prevents
 *
 * - **A file sent whole to be refused, for each file of the space.** After a refusal only files of at most half the size are offered to the member in
 *   that cycle. One large file so keeps none of the small ones back, and at most twice its bytes are sent for nothing.
 * - **A line in the log per file and cycle.** A space with many files says once per window how many of them wait.
 *
 * A file that waits is no failure of the member, and nothing is recorded for it: it is asked for, or offered, again in the next cycle.
 */
import { QuotaError } from '../quota/quota.js';
import { log, peerText } from '../util/log.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { noteEveryFileIsHere, noteRoom, type RoomSide } from './waits-for-room.js';

const said = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

const SENTENCE: Readonly<Record<RoomSide, string>> = {
  here: 'not fetched because of a storage limit; asked for again next cycle',
  there: 'not taken by the member because of its storage limit; offered again next cycle',
};

export class FilesWithoutRoom {
  private readonly count: Record<RoomSide, number> = { here: 0, there: 0 };
  private why = '';
  /** The largest file still offered to the member in this cycle. */
  private offeredUpTo = Infinity;

  constructor(private readonly spaceId: string, private readonly member: { readonly instanceId: string; readonly label?: string | undefined }) {}

  /** This side has no room for a file of the member's. Takes what the question for room threw, and throws on whatever is no answer to it. */
  readonly here = (err: unknown): undefined => {
    if (!(err instanceof QuotaError)) throw err;
    this.count.here++;
    this.why = err.message;
  };

  /** Is a file of this size offered to the member? One that is not waits like one it refused. */
  offers(size: number): boolean {
    if (size <= this.offeredUpTo) return true;
    this.count.there++;
    return false;
  }

  /** The member has no room for a file of this size. */
  there(size: number): void {
    this.count.there++;
    this.offeredUpTo = Math.min(this.offeredUpTo, size / 2);
  }

  /**
   * One direction is over: note and say what waits. `complete`: it came to every file it knew of, so none waiting means that none of these does.
   * `hasEveryFileSince`: when the member was asked for its list, where every file it held then is here now (`FileLegAccumulator.hasEveryFile`).
   */
  ended(side: RoomSide, complete: boolean, hasEveryFileSince?: number): void {
    const { instanceId, label } = this.member;
    const count = this.count[side];
    const key = `${side} ${this.spaceId} ${instanceId}`;
    const files = { spaceId: this.spaceId, memberId: instanceId, side, what: 'bytes' } as const;
    // This leg fetches what comes here and sends what goes there.
    if (count > 0 || complete) noteRoom({ ...files, door: side === 'here' ? 'pull' : 'push' }, count > 0);
    if (side === 'here' && hasEveryFileSince !== undefined) noteEveryFileIsHere(this.spaceId, instanceId, hasEveryFileSince);
    if (count === 0) { if (complete) said.forget(key); return; }
    said(key, () => log.warn(`File sync with ${peerText(label ?? instanceId)}: space '${peerText(this.spaceId)}': ${count} file(s) ${SENTENCE[side]}. `
      + (side === 'here' ? peerText(this.why) : '')));
  }

  /** On which side something waits. */
  sides(): Record<RoomSide, boolean> { return { here: this.count.here > 0, there: this.count.there > 0 }; }
}
