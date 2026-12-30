/**
 * At each start, one log line for every space with a storage limit: what it holds, by part, and how much of the limit that is (Q-982).
 *
 * A limit refused nothing before 7.0, so a space may hold more than its own on the day it is upgraded, and its first save would be the first to say it.
 * The measurement behind a line is the figure the first save finds, so no save waits for one. Where a part could not be read the line says "at least" and why:
 * a space of which half is unread would else be told as half empty.
 *
 * Not awaited by the start. A space that cannot be measured is named by the question for room itself, which refuses nothing until it can be.
 */
import { percentOf, shareOf } from '../quota/room-level.js';
import { shownIn } from '../quota/quota.js';
import { holdingOfSpace } from '../quota/space-room.js';
import { declareStep } from '../util/housekeeping-signals.js';
import { eachSpace } from '../util/housekeeping-walk.js';
import { log, peerList, peerText } from '../util/log.js';
import { configuredSpaces } from './space-lookup.js';

const STEP = declareStep('Storage limits at the start');
const GiB = 1024 ** 3;

export async function sayWhatLimitedSpacesHold(): Promise<void> {
  await eachSpace(STEP, configuredSpaces().filter(s => s.maxGiB !== undefined), async ({ id }) => {
    const holding = await holdingOfSpace(id);
    if (!holding) return;
    const { figure: { files, uploads, brain, records, pending, incomplete }, limit } = holding;
    const { unit, show } = shownIn(limit / GiB);
    const size = (bytes: number): string => show(bytes / GiB);
    const isWhole = incomplete.length === 0;
    log.info(`Space '${peerText(id)}' holds ${isWhole ? '' : 'at least '}${size(files + brain)} of the ${size(limit)} ${unit} it may (${percentOf(shareOf(files + brain, limit))} %): `
      + `files ${size(files - uploads)}, records ${size(records)}, unfinished uploads ${size(uploads)}, vectors still to be computed ${size(pending)}`
      + (isWhole ? '' : `. Not measured: ${peerList(incomplete, '; ')}`));
  }, { when: 'next boot' });
}
