/**
 * A client spec that holds work to a time budget measures it with threadCpuMs, never by comparing two `performance.now()` readings.
 *
 * The client suite runs its files on parallel worker threads; on a host whose CPUs are all booked, a wall-clock budget counts the wait
 * for a CPU as the work's cost and fails at random (the cloud layout's 5 s budget measured 6069 ms in a full preflight, 2026-12-04).
 * A spec that names a `*_BUDGET_MS` constant and reads `performance.now()` is flagged, and so is one that subtracts two readings of it
 * (an elapsed wall time, whatever its bound is called: placement-3d's literal 1 s bound measured 2139 ms in a preflight with 14 of 20
 * CPUs booked, 2026-12-08); threadCpuMs (thread-cpu-time.ts) is the answer.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CLIENT_ROOT, trackedAppSpecs } from './tracked-sources';

/** Whether a spec's text times work against a budget with the wall clock. */
export function timesABudgetByWallClock(text: string): boolean {
  return (/\b[A-Z0-9_]*BUDGET_MS\b/.test(text) && /performance\.now\(\)/.test(text)) || /performance\.now\(\)\s*-/.test(text);
}

describe('a time budget in a client spec is measured in the thread\'s CPU time', () => {
  it('flags a budget read off performance.now(), and passes one read off threadCpuMs', () => {
    expect(timesABudgetByWallClock('const LAYOUT_BUDGET_MS = 5000; const t = performance.now();')).toBe(true);
    expect(timesABudgetByWallClock('const LAYOUT_BUDGET_MS = 5000; const t = threadCpuMs();')).toBe(false);
    expect(timesABudgetByWallClock('const t = performance.now(); // no budget')).toBe(false);
    expect(timesABudgetByWallClock('const t0 = performance.now(); run(); const ms = performance.now() - t0; expect(ms).toBeLessThanOrEqual(1000);')).toBe(true);
    expect(timesABudgetByWallClock('const end = performance.now() + SPIN_MS; while (performance.now() < end) n++;')).toBe(false);
  });

  it('no tracked spec times a budget by the wall clock', () => {
    const offenders = trackedAppSpecs()
      .filter((f) => !f.endsWith('budgets-are-measured-in-cpu-time.spec.ts'))
      .filter((f) => timesABudgetByWallClock(readFileSync(resolve(CLIENT_ROOT, f), 'utf8')));
    expect(offenders, `measure these budgets with threadCpuMs (src/app/testing/thread-cpu-time.ts): ${offenders.join(', ')}`).toEqual([]);
  });
});
