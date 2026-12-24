/**
 * A client spec that holds work to a time budget measures it with leastGithubMs: never by comparing two `performance.now()` readings, and never in
 * the milliseconds of the machine it happens to run on.
 *
 * The client suite runs its files on parallel worker threads; on a host whose CPUs are all booked, a wall-clock budget counts the wait
 * for a CPU as the work's cost and fails at random (the cloud layout's 5 s budget measured 6069 ms in a full preflight, 2026-12-04).
 * A spec that names a `*_BUDGET_MS` constant and reads `performance.now()` is flagged, and so is one that subtracts two readings of it
 * (an elapsed wall time, whatever its bound is called: placement-3d's literal 1 s bound measured 2139 ms in a preflight with 14 of 20
 * CPUs booked, 2026-12-08).
 *
 * The thread's own CPU time leaves the waiting out, but a slower processor still takes longer: the same placement cost 410 to 660 ms on GitHub's machines
 * and 930 ms on another, against one bound of 1000 (2026-12-24). So a spec does not import that reader either (thread-cpu-time.ts); leastGithubMs
 * (machine-speed.ts) reads it and scales it by a fixed piece of work.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripComments } from './strip-comments';
import { CLIENT_ROOT, trackedAppSpecs } from './tracked-sources';

/** Whether a spec's text times work against a budget with the wall clock. */
export function timesABudgetByWallClock(text: string): boolean {
  return (/\b[A-Z0-9_]*BUDGET_MS\b/.test(text) && /performance\.now\(\)/.test(text)) || /performance\.now\(\)\s*-/.test(text);
}

/** Whether a spec's code imports the reader of the thread's CPU time, whose milliseconds are this machine's own. */
export function readsThisMachinesMs(text: string): boolean {
  return /\b(?:from|import)\s*\(?\s*['"`][^'"`\n]*\bthread-cpu-time['"`]/.test(stripComments(text));
}

/** The specs that may read this machine's own milliseconds, each with its reason. None of them holds a time to a limit in milliseconds of the machine's work. */
const MAY_READ_THIS_MACHINES_MS: Readonly<Record<string, string>> = {
  'src/app/testing/thread-cpu-time.spec.ts': 'the reader\'s own spec: its bounds are on time spun off by that same clock',
  'src/app/core/diagram-layout/orthogonal-router.steps.spec.ts': 'prints the time to the router\'s first state and compares it with nothing',
};

const textOf = (f: string): string => readFileSync(resolve(CLIENT_ROOT, f), 'utf8');

describe('a time budget in a client spec is measured in GitHub\'s milliseconds of CPU time', () => {
  it('flags a budget read off performance.now(), and passes one read off leastGithubMs', () => {
    expect(timesABudgetByWallClock('const LAYOUT_BUDGET_MS = 5000; const t = performance.now();')).toBe(true);
    expect(timesABudgetByWallClock('const LAYOUT_BUDGET_MS = 5000; const { ms } = leastGithubMs(run);')).toBe(false);
    expect(timesABudgetByWallClock('const t = performance.now(); // no budget')).toBe(false);
    expect(timesABudgetByWallClock('const t0 = performance.now(); run(); const ms = performance.now() - t0; expect(ms).toBeLessThanOrEqual(1000);')).toBe(true);
    expect(timesABudgetByWallClock('const end = performance.now() + SPIN_MS; while (performance.now() < end) n++;')).toBe(false);
  });

  it('flags an import of the thread\'s CPU time in every form, and not a comment that names it', () => {
    expect(readsThisMachinesMs('import { leastThreadCpuMs } from \'../../testing/thread-cpu-time\';')).toBe(true);
    expect(readsThisMachinesMs('import { threadCpuMs as t } from "./thread-cpu-time";')).toBe(true);
    expect(readsThisMachinesMs('const { threadCpuMs } = await import(\'./thread-cpu-time\');')).toBe(true);
    expect(readsThisMachinesMs('import { leastGithubMs } from \'../../testing/machine-speed\';')).toBe(false);
    expect(readsThisMachinesMs('// import { threadCpuMs } from \'./thread-cpu-time\';')).toBe(false);
  });

  it('no tracked spec times a budget by the wall clock', () => {
    const offenders = trackedAppSpecs()
      .filter((f) => !f.endsWith('budgets-are-measured-in-cpu-time.spec.ts'))
      .filter((f) => timesABudgetByWallClock(textOf(f)));
    expect(offenders, `measure these budgets with leastGithubMs (src/app/testing/machine-speed.ts): ${offenders.join(', ')}`).toEqual([]);
  });

  it('no tracked spec reads this machine\'s own milliseconds, but for the exceptions named here, which still read them', () => {
    const readers = trackedAppSpecs()
      .filter((f) => !f.endsWith('budgets-are-measured-in-cpu-time.spec.ts'))
      .filter((f) => readsThisMachinesMs(textOf(f)));
    const offenders = readers.filter((f) => !(f in MAY_READ_THIS_MACHINES_MS));
    expect(offenders, `their limits judge the machine: measure with leastGithubMs (src/app/testing/machine-speed.ts): ${offenders.join(', ')}`).toEqual([]);
    expect(Object.keys(MAY_READ_THIS_MACHINES_MS).filter((f) => !readers.includes(f)), 'an exception that reads no such time any more: take it off the list').toEqual([]);
  });

  it('the router\'s steps spec, which may read the time to its first state, expects nothing of it', () => {
    const held = stripComments(textOf('src/app/core/diagram-layout/orthogonal-router.steps.spec.ts')).split('\n').filter((l) => /\bexpect\(/.test(l) && /\bfirstMs\b/.test(l));
    expect(held, 'a limit on firstMs judges the machine: measure it with leastGithubMs').toEqual([]);
  });
});
