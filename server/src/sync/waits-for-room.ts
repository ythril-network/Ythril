/**
 * What of a space waits for room, by the member it moves with (Q-982).
 *
 * ## What it prevents
 *
 * - **A full space that reads as a loss.** What waits makes the two sides differ, and a difference between their roots is told as possible data loss.
 *   So a side at its storage limit says so beside its root, and neither side then takes the difference for one.
 * - **A full space that keeps the others waiting.** A member re-reads one space at a time from the start. One that cannot end because its pages wait
 *   for room would keep that turn from every other space.
 *
 * ## What is known, and for how long
 *
 * The last word of each transfer: refused for room, or taken. It is in memory: a restart forgets it, and the next cycle or push says it again. What
 * a member sent and we refused may be deleted there, and then nobody ever says that it no longer waits: an entry counts for {@link COUNTS_FOR_MS}.
 */
import { LruMap } from '../util/lru-map.js';
import type { PayloadKey } from './replicated-families.js';
import type { TransferOutcome } from './watermark.js';

/** Which side has no room: this instance, or the member. */
export type RoomSide = 'here' | 'there';
/** Who began the transfer: the side that takes it asked for it, or the other one sent it. */
export type RoomDoor = 'pull' | 'push';

export interface RoomTransfer {
  readonly spaceId: string;
  readonly memberId: string;
  readonly side: RoomSide;
  /** What is fetched from a member and what the member sends are two transfers: one small page that was sent fits where the page that was asked for did not. */
  readonly door: RoomDoor;
  /** A family of records, or the bytes of files. */
  readonly what: PayloadKey | 'bytes';
  /** Of one file, where one was refused by itself ({@link notePushedFile}). */
  readonly size?: number;
}

interface Waiting { readonly memberId: string; readonly side: RoomSide; readonly since: number; readonly size: number }

/** A day: longer than the time between two cycles of a network in use, and no longer than a word that nobody takes back may stand. */
export const COUNTS_FOR_MS = 24 * 60 * 60_000;
const MAX_SPACES = 1_000;

const waiting = new LruMap<string, Map<string, Waiting>>(MAX_SPACES);

/** No network is in it: two that carry the space with one member move the same rows, so what waits in the one waits in the other. */
const keyOf = ({ side, door, what, memberId }: RoomTransfer): string => `${side} ${door} ${what} ${memberId}`;

/** The last word of one transfer: does what it brings wait for room? */
export function noteRoom(transfer: RoomTransfer, waits: boolean, now = Date.now()): void {
  const { spaceId, memberId, side, size = 0 } = transfer;
  const ofSpace = waiting.peek(spaceId) ?? new Map<string, Waiting>();
  if (waits) ofSpace.set(keyOf(transfer), { memberId, side, since: now, size }); else ofSpace.delete(keyOf(transfer));
  if (ofSpace.size > 0) waiting.set(spaceId, ofSpace); else waiting.delete(spaceId);
}

/**
 * A member's file came to the upload door here. One that was stored says that there is room again only when it is as large as the one refused before it:
 * the member offers its smaller ones meanwhile (`sync/files-without-room.ts`).
 */
export function notePushedFile(spaceId: string, memberId: string, size: number, refused: boolean): void {
  const transfer: RoomTransfer = { spaceId, memberId, side: 'here', door: 'push', what: 'bytes', size };
  if (refused || size >= (waiting.peek(spaceId)?.get(keyOf(transfer))?.size ?? 0)) noteRoom(transfer, refused);
}

/**
 * Every file is here that a member held at `asOf`. One that it had sent before then and that was refused is among them, and the member does not send it again
 * to say so. One that was refused since may be another.
 */
export function noteEveryFileIsHere(spaceId: string, memberId: string, asOf: number): void {
  const transfer: RoomTransfer = { spaceId, memberId, side: 'here', door: 'push', what: 'bytes' };
  const refused = waiting.peek(spaceId)?.get(keyOf(transfer));
  if (refused && refused.since < asOf) noteRoom(transfer, false);
}

/** The last word of a transfer, read from how that of a family ended. One that broke off for another reason says nothing about room, and the word before it stands. */
export function noteTransfer(transfer: RoomTransfer, { truncated, stoppedBy }: Pick<TransferOutcome, 'truncated' | 'stoppedBy'>): void {
  if (stoppedBy === 'room') noteRoom(transfer, true);
  else if (!truncated || stoppedBy === 'cap') noteRoom(transfer, false);
}

function waits(spaceId: string, asked: (w: Waiting) => boolean, now: number): boolean {
  return [...(waiting.peek(spaceId)?.values() ?? [])].some(w => now - w.since < COUNTS_FOR_MS && asked(w));
}

/** Does something of the space wait for room on this instance, from whatever member? */
export const waitsHere = (spaceId: string, now = Date.now()): boolean => waits(spaceId, w => w.side === 'here', now);

/** Does something of the space wait for room between this instance and the member, on either side? */
export const waitsWith = (spaceId: string, memberId: string, now = Date.now()): boolean => waits(spaceId, w => w.memberId === memberId, now);
