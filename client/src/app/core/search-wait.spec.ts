/**
 * The wait between a keystroke and the search it runs (bundle-441 vet g2 R1; bundle-431, design 10.2): one module both tabs import from core.
 *
 * Each case is one rule of the wait:
 * - typing runs the search once, `SEARCH_WAIT_MS` after the last keystroke, with the latest text;
 * - a text that searches nothing (blank, emptied by Escape) runs at once, and so does `now` (Enter);
 * - `cancel` and `clear` leave nothing waiting; `flush` runs a waiting text at once, and nothing when nothing waits;
 * - the module lives in core: the Graph tab imports it from there, and no copy stays under pages/graph.
 */
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_ROOT } from '../testing/tracked-sources';
import { SEARCH_WAIT_MS, SearchWait } from './search-wait';

let ran: string[] = [];
const waitFor = (): SearchWait => new SearchWait((t: string) => ran.push(t));

beforeEach(() => { ran = []; vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => vi.useRealTimers());

describe('SearchWait', () => {
  it('runs a burst of typing once, the wait after the last keystroke, with the latest text', () => {
    const w = waitFor();
    w.type('p');
    vi.advanceTimersByTime(SEARCH_WAIT_MS - 1);
    w.type('ph');
    vi.advanceTimersByTime(SEARCH_WAIT_MS - 1);
    expect(ran, 'ran before the wait after the last keystroke').toEqual([]);
    expect(w.text(), 'the field text follows the keystrokes').toBe('ph');
    vi.advanceTimersByTime(1);
    expect(ran).toEqual(['ph']);
  });

  it('runs a text that searches nothing at once, and drops what waited', () => {
    const w = waitFor();
    w.type('ph');
    w.type('  ');
    expect(ran).toEqual(['  ']);
    vi.advanceTimersByTime(SEARCH_WAIT_MS);
    expect(ran, 'the dropped text ran after all').toEqual(['  ']);
  });

  it('now runs at once and drops what waited', () => {
    const w = waitFor();
    w.type('ga');
    w.now('gate');
    expect(ran).toEqual(['gate']);
    vi.advanceTimersByTime(SEARCH_WAIT_MS);
    expect(ran).toEqual(['gate']);
    expect(w.text()).toBe('gate');
  });

  it('cancel keeps the text and runs nothing; clear empties the text and runs nothing', () => {
    const a = waitFor();
    a.type('ga');
    a.cancel();
    vi.advanceTimersByTime(SEARCH_WAIT_MS);
    expect(ran).toEqual([]);
    expect(a.text()).toBe('ga');
    const b = waitFor();
    b.type('ph');
    b.clear();
    vi.advanceTimersByTime(SEARCH_WAIT_MS);
    expect(ran).toEqual([]);
    expect(b.text()).toBe('');
  });

  it('flush runs a waiting text at once and only once, and nothing when nothing waits', () => {
    const w = waitFor();
    w.flush();
    expect(ran).toEqual([]);
    w.type('flo');
    w.flush();
    expect(ran).toEqual(['flo']);
    vi.advanceTimersByTime(SEARCH_WAIT_MS);
    w.flush();
    expect(ran).toEqual(['flo']);
  });
});

describe('the wait is one module in core (design 10.2)', () => {
  it('the Graph tab imports it from core/search-wait, and no copy stays under pages/graph', () => {
    expect(existsSync(resolve(CLIENT_ROOT, 'src/app/pages/graph/graph-search-wait.ts')), 'the old module is still there').toBe(false);
    for (const file of ['src/app/pages/graph/graph-cloud.component.ts', 'src/app/pages/graph/graph-cloud.harness.fixture.ts']) {
      const imports = [...readFileSync(resolve(CLIENT_ROOT, file), 'utf8').matchAll(/^import\s[^;]*\bfrom\s+'([^']*search-wait)'/gm)].map((m) => m[1]);
      expect(imports, file).toEqual(['../../core/search-wait']);
    }
  });
});
