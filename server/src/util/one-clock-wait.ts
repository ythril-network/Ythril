/**
 * Is this work a housekeeping walk's, which waits for a space's position clock ONCE and not again before a read of the clock has worked?
 *
 * Said by the walk runner (`util/housekeeping-walk.ts`) around its work on each space, asked by the clock (`util/position-clock.ts`). A request says
 * nothing and waits as long as its own scope allows.
 *
 * ## What it prevents
 *
 * Three spaces with an unread clock end a walk as a stalled store does, and unlike a hung space they are not put aside, because their other work does not
 * need the clock. Waited for again in every walk they ended every walk, and the spaces behind them got no housekeeping at all (Q-1227).
 *
 * A module of its own, with no import of ours: the clock's holds are watched by an interval job, which is a walk, so neither side can import the other.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

const inAWalk = new AsyncLocalStorage<true>();

/** Run `fn`, a walk's work on one space, under that rule. */
export const waitingOnceForAClock = <T>(fn: () => T): T => inAWalk.run(true, fn);

/** Whether the caller runs under that rule. */
export const waitsOnceForAClock = (): boolean => inAWalk.getStore() === true;
