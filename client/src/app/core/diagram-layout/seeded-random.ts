/**
 * The layout engine's one source of seeded numbers (Q-1072, D-97 review): a generator of numbers in [0, 1) from a seed, the same seed giving the
 * same sequence on every machine.
 *
 * What it prevents: a layout that is not repeatable. Every choice the engine makes by chance (the start positions of the force layout, the nudge
 * that parts two records at one place, the router's walk over port patterns) draws from here and from nowhere else (`Math.random` is never
 * called), so one seed fixes the whole picture. It also prevents a second copy of the generator: there were three, each with its own constants.
 *
 * The two constant sets are the two linear congruential generators the engine already used, kept as they were so no layout changed when the copies
 * became one.
 */

/** The multiplier and increment of a 32-bit linear congruential generator. */
export interface LcgConstants {
  readonly multiplier: number;
  readonly increment: number;
}

/** Numerical Recipes' constants: the force layout's. */
export const NUMERICAL_RECIPES_LCG: LcgConstants = Object.freeze({ multiplier: 1664525, increment: 1013904223 });
/** The glibc constants: the router's walk and the synthetic model of the specs. */
export const GLIBC_LCG: LcgConstants = Object.freeze({ multiplier: 1103515245, increment: 12345 });
/** The generator's range, 2^32. */
const LCG_RANGE = 4294967296;

/** A generator of numbers in [0, 1) from `seed`: the same seed, the same sequence. */
export function seededRandom(seed: number, constants: LcgConstants = NUMERICAL_RECIPES_LCG): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, constants.multiplier) + constants.increment) >>> 0;
    return s / LCG_RANGE;
  };
}
