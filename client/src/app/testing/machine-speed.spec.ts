/**
 * leastGithubMs answers what work costs on GitHub's machines, whichever machine runs it, so a speed limit judges the code and not the machine (Q-1185).
 *
 * A reading within a third of the truth is what every limit of the client specs rests on: code at one and a half times its limit then reads over the
 * limit, and code at three quarters of it reads under it, whatever the limit is.
 *
 * This spec holds what is true on every machine up to twice as fast as GitHub's, and no figure of one machine for a kind of work: one factor does not fit
 * every kind, and GitHub hands out different machines. Its first form held two works to figures read elsewhere, and was red on GitHub over a helper that had
 * nothing wrong. The works timed here are kept in this file and never change, so that no app function turns this spec red the day it gets faster.
 */
import { describe, expect, it } from 'vitest';
import { FIXED_WORK_GITHUB_MS, fixedWork, leastGithubMs, timesSlowerThanGithub } from './machine-speed';
import { threadCpuMs } from './thread-cpu-time';

/** A reading may be off by a third of the truth, either way. */
const LEAST_SHARE = 2 / 3, MOST_SHARE = 4 / 3;
/** Holds the works' results, so none of them can be dropped as unused. */
let kept = 0;

const POINTS = 300, AXES = 3, ROUNDS = 260;
/** Arithmetic alone, as a placement's rounds: every point drawn a little toward every other. */
function relax(): void {
  const at = Float64Array.from({ length: POINTS * AXES }, (_, i) => Math.sin(i + 1) * 500);
  for (let r = 0; r < ROUNDS; r++) for (let i = 0; i < POINTS; i++) {
    let x = 0, y = 0, z = 0;
    for (let j = 0; j < POINTS; j++) {
      const dx = at[AXES * j]! - at[AXES * i]!, dy = at[AXES * j + 1]! - at[AXES * i + 1]!, dz = at[AXES * j + 2]! - at[AXES * i + 2]!;
      const w = 1 / (Math.sqrt(dx * dx + dy * dy + dz * dz) + 1);
      x += dx * w; y += dy * w; z += dz * w;
    }
    at[AXES * i]! += x / POINTS; at[AXES * i + 1]! += y / POINTS; at[AXES * i + 2]! += z / POINTS;
  }
  kept += at[0]!;
}

const NODES = 10_000, REACH = 3, WALKS = 8, SPREAD = 7_919;
/** Small objects, texts and lists alone, as a router's or a parse's: a graph made and walked from its first node, breadth first. */
function walk(): void {
  for (let w = 0; w < WALKS; w++) {
    const next = new Map<string, string[]>();
    for (let i = 0; i < NODES; i++) next.set(`n${i}`, Array.from({ length: REACH }, (_, k) => `n${(i * REACH + k * SPREAD + 1) % NODES}`));
    const seen = new Set(['n0']), queue = ['n0'];
    for (let head = 0; head < queue.length; head++) for (const n of next.get(queue[head]!)!) if (!seen.has(n)) { seen.add(n); queue.push(n); }
    kept += seen.size;
  }
}
/** Work that takes `ms` of the thread's CPU time on every machine. */
const spin = (ms: number) => (): void => { for (const end = threadCpuMs() + ms; threadCpuMs() < end;) kept++; };
const WORKS = [['the fixed work itself', fixedWork], ['arithmetic', relax], ['objects and texts', walk]] as const;

/** `read` is `truth` give or take a third. */
function expectNear(read: number, truth: number, what: string): void {
  expect(read / truth, `${what}: read ${read.toFixed(1)}, the truth is ${truth.toFixed(1)}`).toBeGreaterThan(LEAST_SHARE);
  expect(read / truth, `${what}: read ${read.toFixed(1)}, the truth is ${truth.toFixed(1)}`).toBeLessThan(MOST_SHARE);
}

describe('leastGithubMs, the least time of several passes in GitHub\'s milliseconds', () => {
  it('reads the fixed work as what it costs on GitHub', () => {
    expectNear(leastGithubMs(fixedWork).ms, FIXED_WORK_GITHUB_MS, 'the fixed work');
  }, 60_000);

  it.each(WORKS)('reads twice the work as about twice the time: %s', (what, work) => {
    // one scale for both readings: within this spec's run on GitHub the fixed work itself read 70 to 110 ms, and scales so far apart say nothing about the work
    // one reading alone can come out too high, and on GitHub one also came out too low: both are read in turn, each round stands for itself, so no reading of
    // an earlier round is kept, and the last of four rounds is judged as it is
    let once = 0, twice = 0;
    const near = (): boolean => twice / (2 * once) > LEAST_SHARE && twice / (2 * once) < MOST_SHARE;
    for (let round = 0; round < 4 && !near(); round++) {
      once = leastGithubMs(work, undefined, undefined, undefined, spin(100)).ms;
      twice = leastGithubMs(() => { work(); work(); }, undefined, undefined, undefined, spin(100)).ms;
    }
    expectNear(twice, 2 * once, `${what}, twice`);
    expect(kept, 'premise: the works did run').toBeGreaterThan(0);
  }, 60_000);

  it('puts work over its limit once it costs one and a half times the limit, and leaves it under at three quarters', () => {
    // at three quarters of its limit as it is, so twice the work is at one and a half times the limit
    const limit = FIXED_WORK_GITHUB_MS / 0.75;
    expect(leastGithubMs(fixedWork).ms).toBeLessThan(limit);
    expect(leastGithubMs(() => { fixedWork(); fixedWork(); }).ms).toBeGreaterThan(limit);
  }, 60_000);

  it('takes a machine that is twice as slow for what it is: the same work reads half when the fixed work beside it takes twice as long', () => {
    // spun off by the clock itself, so a busy moment between the two calls is in neither: this case holds the scaling, the works above hold the machine
    let calls = 0;
    const plain = leastGithubMs(spin(200), undefined, undefined, undefined, () => { calls++; spin(150)(); }).ms;
    const slowMachine = leastGithubMs(spin(200), undefined, undefined, undefined, spin(300)).ms;
    expect(calls, 'the fixed work is timed before each of the five readings').toBe(5);
    expectNear(slowMachine, plain / 2, 'on the machine that is twice as slow');
  }, 60_000);

  it('takes a machine too fast for one pass of the fixed work to be a scale: it repeats the work, and one pass is the scale', () => {
    // 40 ms are four steps of the clock: twice that, 80 ms, is long enough to scale by
    let calls = 0;
    const { ms } = leastGithubMs(spin(200), 1, undefined, undefined, () => { calls++; spin(40)(); });
    expect(calls, 'two passes in each of the three readings').toBe(6);
    expectNear(ms, (200 * FIXED_WORK_GITHUB_MS) / 40, 'beside a fixed work of 40 ms');
  }, 60_000);

  it('hands the pass the value of the untimed setup before it, and answers the last pass\'s result', () => {
    let setups = 0;
    const { result } = leastGithubMs((input: number) => input * 10, 2, () => ++setups, 3);
    expect(setups, 'one setup per pass: two readings of three').toBe(6);
    expect(result).toBe(60);
  });

  it('times the fixed work three times also beside a single pass, so one busy moment of the host is not the scale', () => {
    const costs = [300, 150, 150];
    let passes = 0, calls = 0;
    const { ms } = leastGithubMs(() => { passes++; spin(200)(); }, 1, undefined, undefined, () => spin(costs[calls++]!)());
    expect(passes, 'the work itself runs once').toBe(1);
    expect(calls).toBe(costs.length);
    expectNear(ms, (200 * FIXED_WORK_GITHUB_MS) / 150, 'scaled by the least of the three');
  });

  it('refuses a fixed work that takes no time however often it is repeated, instead of repeating it for ever', () => {
    expect(() => leastGithubMs(() => 0, 1, undefined, 1, () => undefined)).toThrow(/fixed work/);
  });
});

describe('timesSlowerThanGithub, for a spec whose code reads a clock itself', () => {
  it('answers the least of three readings of the fixed work over what it costs on GitHub, also on a machine too fast for one pass', () => {
    const costs = [900, 300, 300];
    let calls = 0;
    const slower = timesSlowerThanGithub(() => spin(costs[calls++]!)());
    expect(calls).toBe(costs.length);
    expectNear(slower, 300 / FIXED_WORK_GITHUB_MS, 'a fixed work of 300 ms');
    expectNear(timesSlowerThanGithub(spin(40)), 40 / FIXED_WORK_GITHUB_MS, 'a fixed work of 40 ms');
    expect(() => timesSlowerThanGithub(() => undefined)).toThrow(/fixed work/);
  }, 60_000);
});
