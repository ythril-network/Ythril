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
    const spins = [150, 20, 120];
    let n = 0;
    const { result, ms } = leastThreadCpuMs(() => { spin(spins[n]!); return n++; }, spins.length);
    expect(result).toBe(spins.length - 1);
    expect(ms).toBeGreaterThan(10);
    expect(ms).toBeLessThan(80);
  });

  it('refuses a count that is not a whole number of passes', () => {
    for (const runs of [0, -1, 1.5, NaN]) expect(() => leastThreadCpuMs(() => 0, runs)).toThrow(RangeError);
  });
});
