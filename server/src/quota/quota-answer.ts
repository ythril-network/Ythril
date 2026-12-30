/**
 * What every door answers when there is no room for a write (Q-982): one status and one body, on REST and on MCP.
 *
 * What it prevents: a limit that is refused with five different answers. Each door that asked for itself said it in its own words, one with a code and
 * another without, and a client could not tell a full space from any other failure. The doors ask for this through `writeRefusalAnswer`
 * (`brain/write-validation.ts`), where every other refusal of a write is answered.
 */
import { QuotaError } from './quota.js';
import type { LimitName } from './room-ledger.js';

/** Insufficient Storage. */
export const NO_ROOM_STATUS = 507;
export const NO_ROOM_CODE = 'storage_exceeded';

/** A type and no interface: the acts hand it on as a body with any other fields. */
export type NoRoomBody = {
  error: string;
  code: typeof NO_ROOM_CODE;
  /** The older flag, which clients read before there was a code. */
  storageExceeded: true;
  /** Which limit has no room: the space's own, or one of the instance's. */
  limit: LimitName;
  /** What would be in use with the refused write, above what is allowed. */
  usedGiB: number;
  limitGiB: number;
};

/** The answer to a write there was no room for, or `null` for any other failure. */
export function quotaAnswer(err: unknown): { status: typeof NO_ROOM_STATUS; body: NoRoomBody } | null {
  if (!(err instanceof QuotaError)) return null;
  const { message, area, usedGiB, limitGiB } = err;
  return { status: NO_ROOM_STATUS, body: { error: message, code: NO_ROOM_CODE, storageExceeded: true, limit: area, usedGiB, limitGiB } };
}

/** The same for a member that sends its records or files: it learns that they wait, and not how much this instance holds. */
export function quotaBodyForMember({ area }: QuotaError): Omit<NoRoomBody, 'usedGiB' | 'limitGiB'> {
  return { error: 'There is no room for this here: a storage limit is reached. Offer it again later.', code: NO_ROOM_CODE, storageExceeded: true, limit: area };
}
