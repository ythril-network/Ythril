/**
 * `watchMedia` (Q-1060): the one guarded read of a CSS media query, and its change listener.
 *
 * - A browser with no `matchMedia` answers false and watches nothing, so a page that cannot ask draws as it always did.
 * - An old MediaQueryList with only `addListener` (Safari before 14) is followed through it; one with no listener method at all is read and not
 *   followed, never thrown on.
 * - A change is reported to the caller, and `stop()` removes the very function it added (a different one would leave it listening).
 * - With no `onChange` nothing is listened to at all.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { watchMedia } from './media-query';

const QUERY = '(max-width: 599.98px)';

/** A MediaQueryList that records what is added and removed, and fires `change` with a given answer. */
function fakeList(matches: boolean) {
  const added: unknown[] = [], removed: unknown[] = [];
  const list = {
    matches,
    media: QUERY,
    addEventListener: (type: string, fn: unknown) => { if (type === 'change') added.push(fn); },
    removeEventListener: (type: string, fn: unknown) => { if (type === 'change') removed.push(fn); },
  };
  const fire = (m: boolean): void => { for (const fn of added) (fn as (e: { matches: boolean }) => void)({ matches: m }); };
  return { list, added, removed, fire };
}

describe('watchMedia (Q-1060)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('where the browser has no matchMedia it answers false, and stop() is safe', () => {
    vi.stubGlobal('matchMedia', undefined);
    const seen: boolean[] = [];
    const w = watchMedia(QUERY, (m) => seen.push(m));
    expect(w.matches).toBe(false);
    expect(() => w.stop()).not.toThrow();
    expect(seen).toEqual([]);
  });

  it('reads the query it is given and answers its matches', () => {
    const asked: string[] = [];
    vi.stubGlobal('matchMedia', (q: string) => { asked.push(q); return fakeList(true).list; });
    expect(watchMedia(QUERY).matches).toBe(true);
    expect(asked).toEqual([QUERY]);
  });

  it('a list with no listener methods is read and not followed, and stop() does not throw', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    const w = watchMedia(QUERY, () => undefined);
    expect(w.matches).toBe(true);
    expect(() => w.stop()).not.toThrow();
  });

  it('reports each change, and stop() removes the same function it added', () => {
    const f = fakeList(false);
    vi.stubGlobal('matchMedia', () => f.list);
    const seen: boolean[] = [];
    const w = watchMedia(QUERY, (m) => seen.push(m));
    expect(f.added).toHaveLength(1);
    f.fire(true);
    f.fire(false);
    expect(seen).toEqual([true, false]);
    w.stop();
    expect(f.removed).toEqual(f.added);
  });

  it('Safari before 14: a list with only addListener is followed through it, and stop() removes the same function through removeListener (review 1060 #8)', () => {
    const added: unknown[] = [], removed: unknown[] = [];
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addListener: (fn: unknown) => added.push(fn),
      removeListener: (fn: unknown) => removed.push(fn),
    }));
    const seen: boolean[] = [];
    const w = watchMedia(QUERY, (m) => seen.push(m));
    expect(added, 'an old list is not followed, so the view never switches').toHaveLength(1);
    (added[0] as (e: { matches: boolean }) => void)({ matches: true });
    expect(seen).toEqual([true]);
    w.stop();
    expect(removed).toEqual(added);
  });

  it('a list with both kinds of listener is followed once, through addEventListener', () => {
    const f = fakeList(false), old: unknown[] = [];
    vi.stubGlobal('matchMedia', () => ({ ...f.list, addListener: (fn: unknown) => old.push(fn), removeListener: () => undefined }));
    watchMedia(QUERY, () => undefined).stop();
    expect(f.added).toHaveLength(1);
    expect(old).toEqual([]);
  });

  it('with no onChange it adds no listener at all', () => {
    const f = fakeList(false);
    vi.stubGlobal('matchMedia', () => f.list);
    watchMedia(QUERY).stop();
    expect(f.added).toEqual([]);
    expect(f.removed).toEqual([]);
  });
});
