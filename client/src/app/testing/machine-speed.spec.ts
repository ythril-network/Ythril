/**
 * leastGithubMs answers what work costs on GitHub's machines, whichever machine runs it, so a speed limit judges the code and not the machine (Q-1185).
 *
 * A reading within a third of the truth is what every limit of the client specs rests on: code at one and a half times its limit then reads over the
 * limit, and code at three quarters of it reads under it, whatever the limit is.
 *
 * The works timed here are kept in this file and never change: an app function would turn this spec red the day it gets faster, with a message that blames
 * the helper. Each is of one kind only, where the fixed work is a mix, so a machine that slows the mix and the works apart is seen.
 */
import { describe, expect, it } from 'vitest';
import { leastGithubMs, timesSlowerThanGithub } from './machine-speed';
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
/** What each costs on GitHub's machines, ms: read through `leastGithubMs` on another machine, until this file's lines from GitHub's own say better. */
const RELAX_GITHUB_MS = 145, WALK_GITHUB_MS = 105;
const WORKS = [['arithmetic', RELAX_GITHUB_MS, relax], ['objects and texts', WALK_GITHUB_MS, walk]] as const;

describe('leastGithubMs, the least time of several passes in GitHub\'s milliseconds', () => {
  it.each(WORKS)('reads %s, %d ms on GitHub, within a third of that on any machine', (_, onGithub, work) => {
    const { ms } = leastGithubMs(work);
    const say = `read ${ms.toFixed(0)} ms: if both works are off the same way, measure FIXED_WORK_GITHUB_MS again`;
    expect(ms / onGithub, say).toBeGreaterThan(LEAST_SHARE);
    expect(ms / onGithub, say).toBeLessThan(MOST_SHARE);
    expect(kept, 'premise: the works did run').toBeGreaterThan(0);
  }, 60_000);

  it.each(WORKS)('puts %s (%d ms) over its limit once it costs one and a half times the limit, and leaves it under at three quarters', (_, onGithub, work) => {
    // at three quarters of its limit as it is, so twice the work is at one and a half times the limit
    const limit = onGithub / 0.75;
    expect(leastGithubMs(work).ms).toBeLessThan(limit);
    expect(leastGithubMs(() => { work(); work(); }).ms).toBeGreaterThan(limit);
  }, 60_000);

  it('takes a machine that is twice as slow for what it is: the same work reads half when the fixed work beside it takes twice as long', () => {
    // spun off by the clock itself, so a busy moment between the two calls is in neither: this case holds the scaling, the works above hold the machine
    let calls = 0;
    const plain = leastGithubMs(spin(200), undefined, undefined, undefined, () => { calls++; spin(150)(); }).ms;
    const slowMachine = leastGithubMs(spin(200), undefined, undefined, undefined, spin(300)).ms;
    expect(calls, 'the fixed work is timed before each of the five readings').toBe(5);
    expect(slowMachine / plain).toBeGreaterThan(LEAST_SHARE / 2);
    expect(slowMachine / plain).toBeLessThan(MOST_SHARE / 2);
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
    expect(ms / 200, 'scaled by the least of the three').toBeGreaterThan(LEAST_SHARE);
  });

  it('refuses a fixed work so short that a step of the clock (10 ms) is more than an eighth of it, which would make the scale a guess', () => {
    expect(() => leastGithubMs(() => 0, 1, undefined, 1, spin(60))).toThrow(/fixed work/);
    expect(() => leastGithubMs(() => 0, 1, undefined, 1, () => undefined)).toThrow(/fixed work/);
  });
});

describe('timesSlowerThanGithub, for a spec whose code reads a clock itself', () => {
  it('answers the least of three readings of the fixed work over what it costs on GitHub, and refuses one too short', () => {
    const costs = [900, 300, 300];
    let calls = 0;
    const slower = timesSlowerThanGithub(() => spin(costs[calls++]!)());
    expect(calls).toBe(costs.length);
    expect(slower / 2, 'a fixed work of 300 ms, 150 ms on GitHub: twice as slow').toBeGreaterThan(LEAST_SHARE);
    expect(slower / 2).toBeLessThan(MOST_SHARE);
    expect(() => timesSlowerThanGithub(spin(60))).toThrow(/fixed work/);
  }, 60_000);
});
