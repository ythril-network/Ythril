/**
 * leastGithubMs answers what work costs on GitHub's machines, whichever machine runs it, so a speed limit judges the code and not the machine (Q-1185).
 *
 * The two works below were timed by seven Full runs on GitHub (2026-12-18 to 2026-12-24); the numbers are the medians. A reading within a third of the
 * truth is what every limit of the client specs rests on: code at one and a half times its limit then reads over the limit, and code at three quarters
 * of it reads under it, whatever the limit is. A machine that takes 930 ms for the placement (GitHub: 570) reads it as about 570 here.
 */
import { describe, expect, it } from 'vitest';
import { createForceLayout3d, placeTypes3d } from '../core/diagram-layout';
import { syntheticModel } from '../core/diagram-layout/synthetic-model.fixture';
import { parseGraphCloud } from '../core/graph-cloud/cloud';
import yflows from '../core/graph-cloud/yflows-cloud.fixture.json';
import { FIXED_WORK_GITHUB_MS, fixedWork, leastGithubMs } from './machine-speed';

/** A reading may be off by a third of the truth, either way. */
const LEAST_SHARE = 2 / 3, MOST_SHARE = 4 / 3;
/** The limit placement-3d.spec.ts holds 300 types to, in GitHub's milliseconds. */
const PLACEMENT_LIMIT_MS = 1000;

const model = syntheticModel(300, 600), cloud = parseGraphCloud(yflows);
const place = (): unknown => placeTypes3d(model, { cardWidth: 208 });
const layOut = (): unknown => createForceLayout3d(cloud.ids.length, cloud.src, cloud.dst, { seed: 7, ticks: 300 }).run();

describe('leastGithubMs, the least time of several passes in GitHub\'s milliseconds', () => {
  it.each([['the placement of 300 types', 570, place, 3], ['the force layout of 1946 records', 1560, layOut, 2]] as const)(
    'reads %s, %d ms on GitHub, within a third of that on any machine', (_, onGithub, work, runs) => {
      const { ms } = leastGithubMs(work, runs);
      expect(ms / onGithub, `read ${ms.toFixed(0)} ms: if both works are off the same way, measure FIXED_WORK_GITHUB_MS again`).toBeGreaterThan(LEAST_SHARE);
      expect(ms / onGithub, `read ${ms.toFixed(0)} ms: if both works are off the same way, measure FIXED_WORK_GITHUB_MS again`).toBeLessThan(MOST_SHARE);
    }, 60_000);

  it('puts code that costs one and a half times its limit over that limit: the placement three times in a pass against its 1000 ms', () => {
    const { ms } = leastGithubMs(() => { place(); place(); place(); }, 2);
    expect(ms).toBeGreaterThan(PLACEMENT_LIMIT_MS);
  }, 60_000);

  it('takes a machine that is twice as slow for what it is: the same work reads half when the fixed work beside it takes twice as long', () => {
    const plain = leastGithubMs(fixedWork).ms;
    const slowMachine = leastGithubMs(fixedWork, undefined, undefined, undefined, () => { fixedWork(); fixedWork(); }).ms;
    expect(plain / FIXED_WORK_GITHUB_MS, 'the fixed work itself reads as what it costs on GitHub').toBeGreaterThan(LEAST_SHARE);
    expect(plain / FIXED_WORK_GITHUB_MS).toBeLessThan(MOST_SHARE);
    expect(slowMachine / plain).toBeGreaterThan(LEAST_SHARE / 2);
    expect(slowMachine / plain).toBeLessThan(MOST_SHARE / 2);
  });

  it('hands the pass the value of the untimed setup before it, and answers the last pass\'s result', () => {
    let setups = 0;
    const { result } = leastGithubMs((input: number) => input * 10, 2, () => ++setups, 3);
    expect(setups, 'one setup per pass: two readings of three').toBe(6);
    expect(result).toBe(60);
  });

  it('refuses a fixed work too short to be read, which would make the scale a guess', () => {
    expect(() => leastGithubMs(() => 0, 1, undefined, 1, () => undefined)).toThrow(/fixed work/);
  });
});
