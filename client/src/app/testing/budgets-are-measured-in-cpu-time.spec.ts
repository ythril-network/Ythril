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
import { CLIENT_ROOT, trackedAppSources, trackedAppSpecs } from './tracked-sources';

/**
 * Whether a spec's code times work with a clock that counts the waiting too: a named budget beside `performance.now()`, an elapsed time made of two
 * readings of `performance.now()` or `Date.now()`, each kept in a name or read in place, a reading expected to be under a deadline, the clock kept
 * under another name (`performance.now.bind(performance)`), `process.hrtime`, or `process.cpuUsage()` (the whole process, every worker thread of the pool
 * together). A wait that gives up (`if (Date.now() - t0 > ms) throw`) times no work: it keeps no elapsed time and expects nothing of it. Neither does a
 * date some time ago (`Date.now() - DAY_MS`). It reads text, so it catches
 * the usual ways to write these, not every one, and not a clock handed through a helper of another file.
 */
export function timesABudgetByWallClock(text: string): boolean {
  const code = stripComments(text).replace(/\bnew Date\(\)\.getTime\(\)/g, 'Date.now()');
  if ((/\b[A-Z0-9_]*BUDGET_MS\b/.test(code) && /performance\.now\(\)/.test(code)) || /performance\.now\(\)\s*-/.test(code) || /\b(?:cpuUsage\s*\(|hrtime\b)/.test(code)) return true;
  if (/\bperformance\.now\.bind\b|=\s*(?:performance|Date)\.now\s*[;,]/.test(code)) return true;
  if (/\bexpect\(\s*(?:performance|Date)\.now\(\)\s*\)\s*\.toBeLess/.test(code)) return true;
  const readings = new Set([...code.matchAll(/\b(\w+)\s*(?::\s*number(?:\s*\|\s*\w+)*\s*)?[=:]\s*\[?\s*(?:performance|Date)\.now\(\)/g)].map((m) => m[1]!));
  const isReading = (path: string): boolean => path.split(/\W+/).some((name) => readings.has(name));
  if ([...code.matchAll(/(?:=|\bexpect\()[\s(]*Date\.now\(\)\s*-\s*([\w.!?[\]]+)/g)].some(([, earlier]) => isReading(earlier!))) return true;
  // a sort's comparator (`(a, b) => b.createdAt - a.createdAt`) times nothing: its call is left out here, up to three parentheses deep
  const unsorted = code.replace(/\.(?:sort|toSorted)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, '');
  return [...unsorted.matchAll(/([\w.!?[\]]+)\s*-\s*([\w.!?[\]]+)/g)].some(([, later, earlier]) => isReading(later!) && isReading(earlier!));
}

/** The specs that may hold something to the wall clock, each with its reason. */
const MAY_READ_THE_WALL_CLOCK: Readonly<Record<string, string>> = {
  'src/app/core/diagram-layout/route-steps.perf.spec.ts': 'the code it times reads the clock itself, so that clock runs in GitHub\'s milliseconds (timesSlowerThanGithub); the best of five runs counts',
};

/** Whether a file's code imports the reader of the thread's CPU time, whose milliseconds are this machine's own. */
export function readsThisMachinesMs(text: string): boolean {
  return /\b(?:from|import|importActual)\s*(?:<[^\n]*>)?\s*\(?\s*['"`][^'"`\n]*\bthread-cpu-time(?:\.[jt]s)?['"`]/.test(stripComments(text));
}

/** The statements of a spec that expect something of `name`, whatever lines they are broken over. */
export function expectationsOf(name: string, text: string): string[] {
  return stripComments(text).split(';').map((s) => s.slice(Math.max(0, s.search(/\bexpect\s*\(/)))).filter((s) => /^expect\s*\(/.test(s) && new RegExp(`\\b${name}\\b`).test(s));
}

/** The one module that turns this machine's milliseconds into GitHub's: another that read them would hand them on to a spec under its own name. */
const THE_HELPER = 'src/app/testing/machine-speed.ts';

/** The specs that may read this machine's own milliseconds, each with its reason. None of them holds a time to a limit in milliseconds of the machine's work. */
const MAY_READ_THIS_MACHINES_MS: Readonly<Record<string, string>> = {
  'src/app/testing/thread-cpu-time.spec.ts': 'the reader\'s own spec: its bounds are on time spun off by that same clock',
  'src/app/testing/machine-speed.spec.ts': 'the helper\'s own spec: it spins off a known time by that clock and times nothing with it',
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

  it('flags an elapsed time whichever clock it is read off and wherever its two readings are kept, and passes a wait that gives up', () => {
    expect(timesABudgetByWallClock('const t0 = performance.now(); run(); const t1 = performance.now(); expect(t1 - t0).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const from = Date.now(); run(); const to = Date.now(); const ms = to - from;')).toBe(true);
    expect(timesABudgetByWallClock('const t0 = Date.now(); run(); const ms = Date.now() - t0; expect(ms).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0 = Date.now(); run(); expect(Date.now() - t0).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const t = process.cpuUsage(); run(); expect(process.cpuUsage(t).user).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0 = Date.now(); for (;;) { if (Date.now() - t0 > ms) throw new Error(what); }')).toBe(false);
    expect(timesABudgetByWallClock('// const ms = performance.now() - t0;')).toBe(false);
  });

  it('flags a clock under another name, a deadline, a time in seconds and process.hrtime, and passes a date some time ago', () => {
    expect(timesABudgetByWallClock('const real = performance.now.bind(performance), t0 = real(); run(); expect(real() - t0).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const now = Date.now; const t0 = now(); run(); expect(now() - t0).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0 = Date.now(); run(); expect(Date.now()).toBeLessThan(t0 + 9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0 = Date.now(); run(); const s = (Date.now() - t0) / 1000; expect(s).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0 = process.hrtime.bigint(); run(); expect(process.hrtime.bigint() - t0).toBeLessThan(9n);')).toBe(true);
    expect(timesABudgetByWallClock('const now = performance.now; const t0 = now(); run(); expect(now() - t0).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0 = performance.now(); run(); expect(performance.now()).toBeLessThan(t0 + 9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0: number = Date.now(); run(); expect(Date.now() - t0).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const start = { at: Date.now() }; run(); expect(Date.now() - start.at).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0 = new Date().getTime(); run(); expect(new Date().getTime() - t0).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const start = { at: Date.now() }; run(); const end = Date.now(); expect(end - start!.at).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const a = { at: Date.now() }; run(); const b = { at: Date.now() }; expect(b.at - a.at).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const s = [Date.now()]; run(); expect(Date.now() - s[0]).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('const t0: number | undefined = Date.now(); run(); expect(Date.now() - t0!).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('interface Row { at: number }\nconst t0 = Date.now(); run(); expect(Date.now() - t0).toBeLessThan(9);')).toBe(true);
    expect(timesABudgetByWallClock('f(() => { rows.sort((a) => a.split("(")[0]); const t0 = Date.now(); run(); expect(Date.now() - t0).toBeLessThan(9); });')).toBe(true);
    expect(timesABudgetByWallClock('const rows = [{ createdAt: Date.now() }]; rows.sort((a, b) => b.createdAt! - a.createdAt!);')).toBe(false);
    expect(timesABudgetByWallClock('const yesterday = Date.now() - oneDayMs; expect(rowOf(yesterday)).toBe(1);')).toBe(false);
  });

  it('flags an import of the thread\'s CPU time in every form, and not a comment that names it', () => {
    expect(readsThisMachinesMs('import { leastThreadCpuMs } from \'../../testing/thread-cpu-time\';')).toBe(true);
    expect(readsThisMachinesMs('import { threadCpuMs as t } from "./thread-cpu-time";')).toBe(true);
    expect(readsThisMachinesMs('const { threadCpuMs } = await import(\'./thread-cpu-time\');')).toBe(true);
    expect(readsThisMachinesMs('import { threadCpuMs } from \'./thread-cpu-time.js\';')).toBe(true);
    expect(readsThisMachinesMs('const real = await vi.importActual<typeof import(\'./x\')>(\'./thread-cpu-time\');')).toBe(true);
    expect(readsThisMachinesMs('export { threadCpuMs } from \'./thread-cpu-time\';')).toBe(true);
    expect(readsThisMachinesMs('import { leastGithubMs } from \'../../testing/machine-speed\';')).toBe(false);
    expect(readsThisMachinesMs('// import { threadCpuMs } from \'./thread-cpu-time\';')).toBe(false);
  });

  it('no tracked spec times a budget by the wall clock, but for the exceptions named here, which still read it', () => {
    const readers = trackedAppSpecs()
      .filter((f) => !f.endsWith('budgets-are-measured-in-cpu-time.spec.ts'))
      .filter((f) => timesABudgetByWallClock(textOf(f)));
    const offenders = readers.filter((f) => !(f in MAY_READ_THE_WALL_CLOCK));
    expect(offenders, `measure these budgets with leastGithubMs (src/app/testing/machine-speed.ts): ${offenders.join(', ')}`).toEqual([]);
    expect(Object.keys(MAY_READ_THE_WALL_CLOCK).filter((f) => !readers.includes(f)), 'an exception that reads no wall clock any more: take it off the list').toEqual([]);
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
    expect(expectationsOf('firstMs', 'const { firstMs } = run();\nexpect(\n  run().firstMs,\n).toBeLessThan(9);'), 'premise: an expectation broken over lines is seen').toHaveLength(1);
    expect(expectationsOf('firstMs', textOf('src/app/core/diagram-layout/orthogonal-router.steps.spec.ts')), 'a limit on firstMs judges the machine: measure it with leastGithubMs').toEqual([]);
  });

  it('no module but the helper reads this machine\'s own milliseconds, so none hands them to a spec under another name', () => {
    const readers = trackedAppSources().filter((f) => readsThisMachinesMs(textOf(f)));
    expect(readers, 'measure through leastGithubMs instead').toEqual([THE_HELPER]);
  });
});
