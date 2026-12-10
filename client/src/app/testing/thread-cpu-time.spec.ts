/**
 * threadCpuMs counts the calling thread's own CPU work and not time it spends waiting, so a budget measured with it is the work's
 * cost and not the host's load.
 */
import { describe, expect, it } from 'vitest';
import { leastThreadCpuMs, threadCpuMs } from './thread-cpu-time';

const SPIN_MS = 300;

describe('threadCpuMs, the calling thread\'s CPU time', () => {
  it('grows by about the time a busy loop spins', () => {
    const before = threadCpuMs();
    const end = performance.now() + SPIN_MS;
    let n = 0;
    while (performance.now() < end) n++;
    const used = threadCpuMs() - before;
    expect(n).toBeGreaterThan(0);
    expect(used).toBeGreaterThan(SPIN_MS / 2);
  });

  it('does not grow while the thread waits without running', () => {
    const before = threadCpuMs();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SPIN_MS);
    const used = threadCpuMs() - before;
    expect(used).toBeLessThan(SPIN_MS / 3);
  });
});

describe('leastThreadCpuMs, the least CPU time of several passes', () => {
  const spin = (ms: number): void => { const end = performance.now() + ms; while (performance.now() < end); };

  it('answers the cheapest pass, not the first or the dearest, with the last pass\'s result', () => {
    // The cheapest pass spins 60 ms: well clear of the bounds below (40 and 120) by more than a coarse 10 ms clock tick, and 90 ms under the next.
    const spins = [200, 60, 150];
    let n = 0;
    const { result, ms } = leastThreadCpuMs(() => { spin(spins[n]!); return n++; }, spins.length);
    expect(result).toBe(spins.length - 1);
    expect(ms).toBeGreaterThan(40);
    expect(ms).toBeLessThan(120);
  });

  it('runs the untimed setup before each pass, hands its value to the pass, and leaves its cost out of the time', () => {
    // The setup spins 100 ms before every pass; the pass spins 60 ms. A time that counted the setup would read 160 ms or more.
    let setups = 0;
    const { result, ms } = leastThreadCpuMs(
      (input: number) => { spin(60); return input; },
      3,
      () => { spin(100); return ++setups; },
    );
    expect(setups).toBe(3);
    expect(result, 'the pass got the last setup\'s value').toBe(3);
    expect(ms).toBeGreaterThan(40);
    expect(ms).toBeLessThan(120);
  });

  it('reads a pass of a few ms as a few ms, not 0 or a whole 10 ms tick, when each reading times 20 passes', () => {
    // Thread CPU time ticks in 10 ms steps: one 3 ms pass reads 0 (or 10). The total of 20 passes divided by 20 reads about 3: above the tick's own error (1 ms), under 8.
    const { ms } = leastThreadCpuMs(() => spin(3), 3, undefined, 20);
    expect(ms).toBeGreaterThan(1);
    expect(ms).toBeLessThan(8);
  });

  it('runs the setup before every pass of every reading and leaves its cost out of the time', () => {
    let setups = 0, passes = 0;
    const { result, ms } = leastThreadCpuMs((input: number) => { passes++; spin(3); return input; }, 2, () => { spin(5); return ++setups; }, 10);
    expect(setups).toBe(20);
    expect(passes).toBe(20);
    expect(result, 'the last setup\'s value').toBe(20);
    expect(ms, 'a setup of 5 ms before each 3 ms pass is not counted').toBeLessThan(7);
  });

  it('refuses a number of passes per reading that is not a whole number of at least one', () => {
    for (const per of [0, -1, 2.5, NaN]) expect(() => leastThreadCpuMs(() => 0, 1, undefined, per)).toThrow(RangeError);
  });

  it('refuses a count that is not a whole number of passes', () => {
    for (const runs of [0, -1, 1.5, NaN]) expect(() => leastThreadCpuMs(() => 0, runs)).toThrow(RangeError);
  });
});
