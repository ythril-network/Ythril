/**
 * How near a storage limit is, when that is news, and who is told: the log when it changes, the answer to each save (Q-982).
 *
 * A refusal is the first thing many an operator learns of a limit, and then it is too late to make room in peace. So a limit that is nearly used up is
 * said before.
 *
 * ## What it prevents
 *
 * - **A log line for every write.** {@link RoomLevel} answers a change once. A space that fills and empties a little around the line stays "nearly full"
 *   until it is clearly below it.
 * - **Good news nobody waited for.** That there is room again is said only after a refusal.
 * - **One large file that makes a half empty space "full".** It is refused, and the space goes on taking what fits.
 *
 * It measures nothing and keeps no figure: `quota/space-room.ts` hands in what is used, and sees to it that this is new enough to be told.
 */
import { log, peerText } from '../util/log.js';
import { SAY_ONCE_WINDOW_MS, warnOnce } from '../util/warn-once.js';
import { comparedSizes, INSTANCE_LIMIT_OF, shownIn, type QuotaError } from './quota.js';
import { TAKES, type Amount, type LimitName, type RoomLimit } from './room-ledger.js';
import { noteRoom } from './room-notes.js';

const GiB = 1024 ** 3;
const PERCENT = 100;

/** The share of a limit from which it counts as nearly used up. */
const NEARLY_FULL = 0.9;
/** The share below which it no longer does. */
const ROOM_AGAIN_BELOW = 0.85;

/** From where on something is told of these limits: a hard one that is nearly used up, a soft one that is reached. */
export const toldFrom = (limits: readonly RoomLimit[], soft: readonly RoomLimit[]): RoomLimit[] => (
  [...limits.map(({ name, bytes }) => ({ name, bytes: bytes * NEARLY_FULL })), ...soft]);

/** The part of a limit that is used: 1 is all of it. A limit of nothing is always used up. */
export const shareOf = (used: number, limit: number): number => (limit > 0 ? used / limit : 1);

/** In whole percent, and never 100 while there is room. */
export const percentOf = (share: number): number => (share < 1 ? Math.min(PERCENT - 1, Math.round(share * PERCENT)) : PERCENT);

/** `near`: it is nearly used up. `full`: then something was refused. `large`: something was refused that is too large for the room there is. `room`: after `full`, there is room again. */
type RoomNews = 'near' | 'full' | 'large' | 'room';

/** What one limit was last seen at. */
class RoomLevel {
  private state: 'roomy' | 'near' | 'full' = 'roomy';

  /** What is new since the last call, in the order it is said, now that `share` of the limit is used and a write was `refused` or passed. */
  next(share: number, refused: boolean): RoomNews[] {
    const was = this.state;
    if (share >= NEARLY_FULL) {
      if (was === 'full' || (was === 'near' && !refused)) return [];
      this.state = refused ? 'full' : 'near';
      return [this.state];
    }
    const large: RoomNews[] = refused ? ['large'] : [];
    if (share >= ROOM_AGAIN_BELOW) return was === 'full' ? [] : large;
    this.state = 'roomy';
    return was === 'full' ? ['room', ...large] : large;
  }
}

const limitWords = (kind: 'storage' | 'soft', name: LimitName): string => `${kind} limit${name === 'space' ? '' : ` ${INSTANCE_LIMIT_OF[name]}`}`;

/** `who` has used so much of a hard limit. */
function usedSentence(who: string, { name, bytes }: RoomLimit, used: number): string {
  if (used > bytes) {
    const { unit, used: held, limit } = comparedSizes(used / GiB, bytes / GiB);
    return `${who} holds more than its ${limitWords('storage', name)}: ${held} of ${limit} ${unit}. It takes only what makes it smaller.`;
  }
  const { unit, show } = shownIn(bytes / GiB);
  return `${who} has used ${percentOf(shareOf(used, bytes))} % of its ${limitWords('storage', name)}: ${show(used / GiB)} of ${show(bytes / GiB)} ${unit}.`;
}

function pastSoftSentence(who: string, { name, bytes }: RoomLimit, used: number): string {
  const { unit, show } = shownIn(bytes / GiB);
  return `${who} is past its ${limitWords('soft', name)}: ${show(used / GiB)} of ${show(bytes / GiB)} ${unit}. Writes are still taken.`;
}

const largeSaid = warnOnce<string>({ every: SAY_ONCE_WINDOW_MS });

/** Says what becomes of the limits of one space, or of the instance: `who` begins the sentence, `used` is what is taken of a limit's part, if that is known. */
export class LimitWatch {
  private readonly levels = new Map<LimitName, RoomLevel>();

  constructor(private readonly who: string, private readonly used: (limit: LimitName) => number | undefined) {}

  /** A write passed these limits, or `refusal` was its answer: log what is new. */
  log(limits: readonly RoomLimit[], refusal?: QuotaError): void {
    for (const limit of limits) {
      const used = this.used(limit.name);
      if (used === undefined) continue;
      const refused = refusal?.area === limit.name ? refusal : undefined;
      const share = shareOf(used, limit.bytes);
      for (const news of this.levelOf(limit.name).next(share, refused !== undefined)) {
        switch (news) {
          case 'near': log.warn(usedSentence(this.who, limit, used)); break;
          case 'full': log.warn(`A write was refused, and further ones are not logged until there is room again: ${peerText(refused?.message)}`); break;
          case 'large': largeSaid(`${this.who} ${limit.name}`, () => log.warn(`A write was refused: ${peerText(refused?.message)}`)); break;
          case 'room': log.info(`${this.who} has room again: ${percentOf(share)} % of its ${limitWords('storage', limit.name)} is used.`); break;
        }
      }
    }
  }

  /** Tell the answer that is being made: each hard limit on a part that `grew` which is nearly used up, and each soft one that is passed. */
  note(limits: readonly RoomLimit[], soft: readonly RoomLimit[], grew: Amount): void {
    const told = (of: readonly RoomLimit[], reached: (used: number, limit: RoomLimit) => boolean, sentence: typeof usedSentence): void => {
      for (const limit of of) {
        const used = this.used(limit.name);
        if (used === undefined || TAKES[limit.name](grew) <= 0 || !reached(used, limit)) continue;
        noteRoom(`${this.who} ${limit.name}`, sentence(this.who, limit, used));
      }
    };
    told(soft, (used, { bytes }) => used >= bytes, pastSoftSentence);
    // In the place of the soft one: that writes are still taken is no longer all there is to say.
    told(limits, (used, { bytes }) => shareOf(used, bytes) >= NEARLY_FULL, usedSentence);
  }

  private levelOf(name: LimitName): RoomLevel {
    let level = this.levels.get(name);
    if (!level) this.levels.set(name, level = new RoomLevel());
    return level;
  }
}
