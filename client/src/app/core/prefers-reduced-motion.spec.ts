/**
 * The one answer to "does the reader ask for reduced motion" (Q-1075): the media query's own answer, and no answer (false) where the browser
 * has no `matchMedia`, so a page that cannot ask animates as it always did.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { prefersReducedMotion } from './prefers-reduced-motion';

afterEach(() => { vi.unstubAllGlobals(); });

describe('prefersReducedMotion', () => {
  it('asks the reduced-motion media query', () => {
    const asked: string[] = [];
    vi.stubGlobal('matchMedia', (q: string) => { asked.push(q); return { matches: true }; });
    expect(prefersReducedMotion()).toBe(true);
    expect(asked).toEqual(['(prefers-reduced-motion: reduce)']);
  });

  it('is false when the reader does not ask, and when the browser cannot be asked', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(prefersReducedMotion()).toBe(false);
    vi.stubGlobal('matchMedia', undefined);
    expect(prefersReducedMotion()).toBe(false);
  });
});
