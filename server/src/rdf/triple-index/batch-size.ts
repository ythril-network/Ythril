/**
 * How many records the next batch of a triple index's writer takes: the one rule for the follower (`follow.ts`) and a rebuild (`rebuild.ts`).
 *
 * A batch is one transaction with a deadline (`db/write-bound.ts`). How long it needs depends on the statements its records make, which no
 * one knows before: a full batch of records with 200 properties each did not fit. Sent again as it is, such a batch is cut off every time
 * and the index never moves on. So a batch that failed is followed by one of half the records, and one that took less than a quarter of
 * the deadline by one of twice as many, which then still fits into half of it.
 */
import { holdDeadlineMs } from '../../db/write-bound.js';

/** The most records one batch takes, and what every writer starts with. */
export const FULL_BATCH = 500;
/** The fewest: the follower's full batch leaves the rows at its last position to the next one, so a batch of one would apply nothing. */
const SMALLEST_BATCH = 2;
/** A batch is cut down and grown back by this factor. */
const STEP = 2;
/** The share of the deadline under which a batch was quick: grown by one step it still fits into half of the deadline. */
const QUICK_SHARE = 0.25;

export class BatchSize {
  #records = FULL_BATCH;

  get records(): number { return this.#records; }
  /** Whether the next batch is cut down, so a larger one is possible. */
  get reduced(): boolean { return this.#records < FULL_BATCH; }

  /** Half as many records; false when there is no smaller batch. */
  shrink(): boolean {
    if (this.#records === SMALLEST_BATCH) return false;
    this.#records = Math.max(SMALLEST_BATCH, Math.floor(this.#records / STEP));
    return true;
  }

  /** Twice as many records, up to the full batch. */
  grow(): void { this.#records = Math.min(FULL_BATCH, this.#records * STEP); }

  /**
   * A batch of `took` records that began at `began` (ms) has landed: the next one is larger when this one was quick. One that took fewer
   * records than it could says nothing about a larger one, and an empty one before each batch that fails would undo every halving.
   */
  landed(began: number, took: number): void {
    if (took >= this.#records && Date.now() - began < holdDeadlineMs() * QUICK_SHARE) this.grow();
  }
}
