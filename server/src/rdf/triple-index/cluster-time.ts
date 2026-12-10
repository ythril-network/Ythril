/**
 * The store's cluster times as numbers (Q-961 S15): the one place a `Timestamp` becomes an unsigned 64-bit integer and back.
 *
 * ## The question it answers
 *
 * "Which of two cluster times is later?" A cluster time is a `Timestamp` of seconds (high half) and an increment (low half); the change stream's feed
 * (`commit-feed.ts`), the stream (`commit-stream.ts`), the follower's apply range (`store.ts`) and the open-write markers (`open-writes.ts`) compare them,
 * and every one of them reads the same integer: `high * 2^32 + low`, unsigned.
 *
 * ## What it prevents
 *
 * A second spelling of the conversion that reads the halves as signed (a `Timestamp`'s `high` and `low` are signed 32-bit numbers in the driver), so a time
 * past 2038 (or an increment past 2^31) compares below an earlier one.
 */
import { Timestamp } from 'mongodb';

/** A cluster time as an unsigned 64-bit integer: seconds in the high half, the increment in the low. */
export const timeOf = (ts: Timestamp): bigint => (BigInt(ts.high >>> 0) << 32n) | BigInt(ts.low >>> 0);
/** The cluster time of `t` ({@link timeOf}'s inverse). */
export const timestampOf = (t: bigint): Timestamp => new Timestamp({ t: Number(t >> 32n), i: Number(t & 0xffff_ffffn) });
