/**
 * A synthetic type model of any size for the layout engine's specs: `count` types joined as a tree (each type to one earlier type), then more
 * pairs between types not yet joined until there are `pairCount`, and card heights of one to nine property rows.
 *
 * The choices come from a fixed-seed linear congruential generator, so a model of a given size is the same on every run and on every machine;
 * the engine itself takes no such choices (it is deterministic without a seed).
 */
import type { DiagramModelFixture } from './yflows-model.fixture';

/** The default seed, and the generator's multiplier, increment and range (2^32): a 32-bit linear congruential generator (the glibc constants). */
const DEFAULT_SEED = 20261203, LCG_MULTIPLIER = 1103515245, LCG_INCREMENT = 12345, LCG_RANGE = 4294967296;
/** The draws tried per wanted pair before a model that cannot hold its pairs gives up. */
const DRAWS_PER_PAIR = 50;

export function syntheticModel(count: number, pairCount: number, seed = DEFAULT_SEED): DiagramModelFixture {
  if (pairCount < count - 1) throw new Error(`a model of ${count} types needs at least ${count - 1} pairs to be joined, not ${pairCount}`);
  let s = seed >>> 0;
  const next = (n: number): number => {
    s = (Math.imul(s, LCG_MULTIPLIER) + LCG_INCREMENT) >>> 0;
    return Math.floor((s / LCG_RANGE) * n);
  };
  const names = Array.from({ length: count }, (_, i) => `Type-${String(i + 1).padStart(3, '0')}`);
  const seen = new Set<string>();
  const pairs: (readonly [string, string])[] = [];
  const add = (i: number, j: number): boolean => {
    const [a, b] = i < j ? [i, j] : [j, i];
    const key = `${a}|${b}`;
    if (a === b || seen.has(key)) return false;
    seen.add(key);
    pairs.push([names[a], names[b]]);
    return true;
  };
  for (let i = 1; i < count; i++) add(i, next(i));
  for (let guard = 0; pairs.length < pairCount && guard < pairCount * DRAWS_PER_PAIR; guard++) {
    // most extra pairs join types near each other in the list, so the model has neighbourhoods as a real schema does
    const i = next(count), span = next(4) === 0 ? count : 12, j = Math.max(0, Math.min(count - 1, i + next(2 * span + 1) - span));
    add(i, j);
  }
  if (pairs.length < pairCount) throw new Error(`could not draw ${pairCount} pairs among ${count} types`);
  const heights = names.map(() => 26 + 8 + (1 + next(9)) * 15 + 4);
  return { names, pairs, heights };
}
