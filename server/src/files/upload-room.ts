/**
 * An upload that comes in ranges: whose turn it is, and the room it is promised, which is what it still lacks (Q-982).
 *
 * ## The rules
 *
 * - **One request at a time works on an upload,** from storing its range to the end of the request that got the last one and puts the file together.
 *   The turn is taken when the body of the range is here, so a slow sender holds up nobody.
 * - **What is staged of an upload and what it is promised are together the whole file.** It asks for room before its first range is staged. A limit that is
 *   set later is asked for the rest, and what it is promised under the others stands meanwhile. When nothing of it is staged it is promised nothing.
 * - **What the file brings is worked out again when all its ranges are here,** and what goes beyond the promise is asked for.
 *
 * ## What they prevent
 *
 * - **An upload that is refused half way.** A range that fails gives back nothing the others need, so an upload that was taken is taken to its end, unless
 *   it brings more by then. Ranges that a wipe removed are asked for again: their room may be somebody else's by now.
 * - **A limit that is passed.** The promise is made smaller by what the folder of the upload holds, which is read before and after each range, never
 *   added up from what the ranges say of themselves.
 * - **A file that comes in on the room of what it was at its first range.** What it brings hangs on what stands at its path, on what lies here already and
 *   on which version it is, since two versions of one length are the same upload. Each of them can be another one at the last range, which is the one that
 *   decides where the file goes.
 * - **A file that is put together while another sender changes its ranges,** and one that two requests put together.
 * - **A range that was answered as staged and is gone.** Whoever cleans up asks here first ({@link UploadRooms.whenIdle}).
 * - **Room that is promised to nobody.** Every way in which the ranges go ends in giving it back: the end of the upload, a discard, a cleaning, and
 *   for a wipe, which knows nothing of uploads, the next look of the cleaning. A range whose sender left while it waited is not staged, since it would
 *   begin an upload that nobody goes on with.
 *
 * ## Who waits for whom
 *
 * A request waits for its turn, {@link TURN_WAIT_MS} at the longest, and few of them for one upload ({@link WAITING_AT_MOST}): the bytes of their ranges
 * would fill the memory. In its turn it may wait for a measurement, and one that finds no room has idle uploads removed. So a cleaning waits for no turn:
 * the two could wait for one another.
 *
 * In memory only. After a restart the next range asks for what is still missing.
 *
 * It knows no file system and no limit: what is staged, how to remove it and who promises room are handed in (`files/chunks.ts`).
 */
import { QuotaError } from '../quota/quota.js';
import type { Growth, RoomHold } from '../quota/room-ledger.js';
import type { HeldRoom } from '../quota/space-room.js';
import { RecordWriteRaceLost } from '../util/errors.js';
import { keyedLock } from '../util/keyed-lock.js';
import { settledWithin } from '../util/time-bound.js';

/** The longest a request waits for its turn. A large file takes longer to put together, and its sender is told to send the range again. */
export const TURN_WAIT_MS = 60_000;

/** How many requests wait for one upload. Each holds the bytes of its range in memory (`maxUploadBodyBytes` at the most) until it had its turn. */
const WAITING_AT_MOST = 8;

/** The sender is told to send the range again. */
const comesTooLate = (path: string): RecordWriteRaceLost => new RecordWriteRaceLost(path, 1, 'is still being written by another request for the same upload');

export interface UploadName { readonly id: string; readonly spaceId: string }

/** An upload as the sender of a range describes it. */
export interface UploadToStage extends UploadName {
  readonly path: string;
  readonly total: number;
  /**
   * What the whole file brings, as things stand at the call. Called only where there is a limit: before the first range, when all of them are here, and at the
   * next range after a limit was set.
   */
  readonly growth: () => Growth | Promise<Growth>;
  /** Is the sender gone, so that nobody hears an answer? Asked of a range that had to wait. */
  readonly hasLeft: () => boolean;
}

/** An upload whose ranges all came, in the hands of the one request that puts it together. The turn is that request's until it calls `end` or `cancel`. */
export interface CompleteUpload extends RoomHold {
  /** Remove its ranges. */
  discard(): Promise<void>;
}

/** A stored range: what has come so far, and with the last one the upload, which the caller ends when the file is in its place. */
export type StoredRange = { received: number; complete: false } | { received: number; complete: true; room: CompleteUpload };

export interface UploadRoomDeps {
  readonly hold: (spaceId: string, growth: () => Growth | Promise<Growth>, how?: { readonly stored: { readonly files: number } }) => Promise<HeldRoom>;
  /** The bytes staged of an upload now: 0 where it has no folder. */
  readonly stagedBytes: (upload: UploadName) => Promise<number>;
  readonly removeStaged: (upload: UploadName) => Promise<void>;
}

/** An upload that is promised room. `staged`: the bytes of its ranges that are taken out of the hold. */
interface PromisedUpload extends UploadName { readonly hold: HeldRoom; staged: number }

/** Why a request looks at its upload: its range comes next, it could not be stored, or it is stored and may have been the last one. */
type Look = 'a range follows' | 'a range failed' | 'a range is here';

export class UploadRooms {
  private readonly uploads = new Map<string, PromisedUpload>();
  private readonly turns = keyedLock();
  /** How many requests wait for their turn, by upload. */
  private readonly waiting = new Map<string, number>();

  constructor(private readonly deps: UploadRoomDeps) {}

  /**
   * Stage one range of an upload with `stage`, once there is room for the whole of it.
   *
   * @throws QuotaError when there is no room. What was staged of the upload before goes too, since nothing can complete it.
   * @throws RecordWriteRaceLost when other requests worked on the upload for longer than this one waits, at once when enough of them wait already, and to a
   *   sender that left meanwhile.
   */
  async storeRange(sent: UploadToStage, stage: () => Promise<void>): Promise<StoredRange> {
    const leave = await this.takeTurn(sent);
    let endsLater = false;
    try {
      await this.haveTheRestPromised(sent, 'a range follows');
      try {
        await stage();
      } catch (err) {
        // The sender is told why its range failed. Room that this look cannot give back is given back by the cleaning.
        await this.haveTheRestPromised(sent, 'a range failed').catch(() => undefined);
        throw err;
      }
      const upload = await this.haveTheRestPromised(sent, 'a range is here');
      const received = upload?.staged ?? 0;
      if (!upload || received < sent.total) return { received, complete: false };
      endsLater = true;
      return { received, complete: true, room: this.handOver(upload, leave) };
    } finally {
      if (!endsLater) leave();
    }
  }

  /**
   * Remove what is staged of an upload that nobody works on, and give back its room. Where somebody does, the ranges are theirs, and this answers `false`.
   * Ranges that cannot be removed keep their room, and this throws.
   */
  discard(name: UploadName): Promise<boolean> {
    return this.whenIdle(name, async () => {
      await this.deps.removeStaged(name);
      return true;
    });
  }

  /**
   * Run `look` on an upload that no request works on, or answer `false` at once: this never waits for a turn. `look` answers whether nothing is staged
   * of the upload any more, and then its room goes back. A range that comes meanwhile waits for it.
   */
  async whenIdle(name: UploadName, look: () => Promise<boolean>): Promise<boolean> {
    if (this.turns.isHeld(name.id)) return false;
    return this.turns.run(name.id, async () => {
      const isGone = await look();
      if (isGone) this.giveBack(name);
      return isGone;
    });
  }

  /** The uploads that are promised room now. */
  promised(): UploadName[] {
    return [...this.uploads.values()];
  }

  private async takeTurn({ id, path, hasLeft }: UploadToStage): Promise<() => void> {
    const ahead = this.waiting.get(id) ?? 0;
    if (this.turns.isHeld(id) && ahead >= WAITING_AT_MOST) throw comesTooLate(path);
    this.waiting.set(id, ahead + 1);
    try {
      const until = Date.now() + TURN_WAIT_MS;
      while (this.turns.isHeld(id)) {
        const waited = await settledWithin(this.turns.idle(id), until - Date.now());
        if (!waited.finished || hasLeft()) throw comesTooLate(path);
      }
      return await this.turns.take(id);
    } finally {
      this.stopsWaiting(id);
    }
  }

  private stopsWaiting(id: string): void {
    const others = (this.waiting.get(id) ?? 1) - 1;
    if (others > 0) this.waiting.set(id, others);
    else this.waiting.delete(id);
  }

  /** Look at what is staged, and have exactly the rest promised. Answers the upload, or nothing when nothing of it is staged and no range follows. */
  private async haveTheRestPromised(sent: UploadToStage, look: Look): Promise<PromisedUpload | undefined> {
    const staged = await this.deps.stagedBytes(sent);
    if (staged === 0 && look !== 'a range follows') {
      this.giveBack(sent);
      return undefined;
    }
    try {
      return await this.promise(sent, staged, look === 'a range is here' && staged >= sent.total);
    } catch (err) {
      if (err instanceof QuotaError) {
        this.giveBack(sent);
        // The refusal is the answer. Ranges that cannot be removed are left to the cleaning, which says so.
        await this.deps.removeStaged(sent).catch(() => undefined);
      }
      throw err;
    }
  }

  private async promise({ id, spaceId, growth }: UploadToStage, staged: number, isWhole: boolean): Promise<PromisedUpload> {
    const stored = { files: staged };
    const known = this.uploads.get(id);
    if (!known) {
      const upload: PromisedUpload = { id, spaceId, hold: await this.deps.hold(spaceId, growth, { stored }), staged };
      this.uploads.set(id, upload);
      return upload;
    }
    if (staged < known.staged) {
      // Ranges were removed. It keeps what it is promised while it asks for them again, or a save beside it could take that too.
      const removed = { files: known.staged - staged };
      const again = await this.deps.hold(spaceId, () => removed);
      again.cancel();
      known.hold.comesAgain(removed);
    } else {
      known.hold.landed({ files: staged - known.staged });
    }
    known.staged = staged;
    // A limit that was set since has not heard of it, and the others heard what it brought at its first range.
    await known.hold.askMore(growth, { stored, again: isWhole });
    return known;
  }

  private giveBack({ id }: UploadName): void {
    this.uploads.get(id)?.hold.cancel();
    this.uploads.delete(id);
  }

  /** Give the upload, with its room and the turn on it, to the request that puts it together. */
  private handOver(upload: PromisedUpload, leave: () => void): CompleteUpload {
    this.uploads.delete(upload.id);
    const { hold } = upload;
    return {
      ...hold,
      end: () => { hold.end(); leave(); },
      cancel: () => { hold.cancel(); leave(); },
      discard: () => this.deps.removeStaged(upload),
    };
  }
}
