/**
 * A W3C User Timing mark is written for a browser bench, and a browser without the API is skipped (bundle-432, Q-1061): the guard the Graph
 * tab's marks held on their own, now in one module that the Graph tab and the Data model tab both call.
 *
 * The page's `performance` is replaced for each case by one that records what is asked of it, or by one without the API, so a case reads what
 * the module asked and not what the test environment happens to keep.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearTimings, markTiming } from './user-timing';

/** A `performance` that logs each mark and clear, in order. */
function recordingPerformance(): string[] {
  const log: string[] = [];
  vi.stubGlobal('performance', {
    now: () => 0,
    mark: (name: string) => { log.push(`mark ${name}`); },
    clearMarks: (name?: string) => { log.push(`clear ${name}`); },
  });
  return log;
}

describe('user timing marks', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('writes a mark by its name, and clears each named mark', () => {
    const log = recordingPerformance();
    markTiming('bench:one');
    clearTimings(['bench:one', 'bench:two']);
    expect(log).toEqual(['mark bench:one', 'clear bench:one', 'clear bench:two']);
  });

  it('a browser without the User Timing API is skipped: no throw, for a page with no mark or clearMarks and for one with no performance at all', () => {
    vi.stubGlobal('performance', { now: () => 0 });
    expect(() => markTiming('bench:one'), 'a performance without mark threw').not.toThrow();
    expect(() => clearTimings(['bench:one']), 'a performance without clearMarks threw').not.toThrow();
    vi.stubGlobal('performance', undefined);
    expect(() => markTiming('bench:one'), 'no performance threw').not.toThrow();
    expect(() => clearTimings(['bench:one']), 'no performance threw on clear').not.toThrow();
  });
});
