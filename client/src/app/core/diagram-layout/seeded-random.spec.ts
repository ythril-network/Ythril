/**
 * The seeded generator the layout engine draws from: the same seed gives the same sequence, every number is in [0, 1), and each constant set gives
 * the recurrence `next = (previous * multiplier + increment) mod 2^32` that the force layout and the router's walk were laid out with before they shared it
 * (checked here with exact integers, not with the generator's own arithmetic).
 */
import { describe, expect, it } from 'vitest';
import { GLIBC_LCG, NUMERICAL_RECIPES_LCG, seededRandom, type LcgConstants } from './seeded-random';

const RANGE = 2n ** 32n;
const DRAWS = 50;
const SEED = 20261202;

function exact(seed: number, c: LcgConstants, draws: number): number[] {
  let s = BigInt(seed) % RANGE;
  return Array.from({ length: draws }, () => {
    s = (s * BigInt(c.multiplier) + BigInt(c.increment)) % RANGE;
    return Number(s) / Number(RANGE);
  });
}

describe('the seeded generator', () => {
  it.each([['Numerical Recipes', NUMERICAL_RECIPES_LCG], ['glibc', GLIBC_LCG]])('draws the %s recurrence from its seed', (_name, c) => {
    const draw = seededRandom(SEED, c);
    expect(Array.from({ length: DRAWS }, draw)).toEqual(exact(SEED, c, DRAWS));
  });

  it('is the Numerical Recipes generator unless told otherwise, and repeats for one seed and differs for another', () => {
    const a = Array.from({ length: DRAWS }, seededRandom(SEED)), again = Array.from({ length: DRAWS }, seededRandom(SEED)), other = Array.from({ length: DRAWS }, seededRandom(SEED + 1));
    expect(a).toEqual(exact(SEED, NUMERICAL_RECIPES_LCG, DRAWS));
    expect(again).toEqual(a);
    expect(other).not.toEqual(a);
  });

  it('answers numbers in [0, 1) only', () => {
    for (const c of [NUMERICAL_RECIPES_LCG, GLIBC_LCG]) for (const x of Array.from({ length: DRAWS * DRAWS }, seededRandom(SEED, c))) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThan(1);
    }
  });
});
