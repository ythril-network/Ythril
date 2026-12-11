/**
 * The 3D scene says when a pick has settled (bundle-432, Q-1061): one W3C User Timing mark, `DATA_MODEL_MARKS.selectionSettled`, written when
 * the boxes of a new selection have arrived on the focus plane (the moment its routes are drawn), so testing/data-model-3d-bench.mjs can time a
 * pick from the pointer press to the settled scene. Each new selection clears the mark first, so a mark from an earlier pick is never read as
 * this one's; leaving the selection (Escape) writes none, so the bench times picks only.
 *
 * The page's `performance` keeps its clock (the scene's moves run on it, faked where motion is on) and records each mark and clear asked of it.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOCUS_MS, OPEN_MS } from './look-defaults';
import { DATA_MODEL_MARKS } from './data-model-marks';
import { VIEW_H, VIEW_W, cardOf, cards, mountScene, stubMotion, stubSceneSize, traces } from './scene-test-harness';

const undo: (() => void)[] = [];
const PICK = 'Phase';
const SETTLED = DATA_MODEL_MARKS.selectionSettled;

/** Record every mark and clear asked of the page's current `performance`, keeping the rest of it (its clock); returns the log. */
function recordMarks(): string[] {
  const perf = globalThis.performance as unknown as Record<string, unknown>;
  const own = { mark: Object.getOwnPropertyDescriptor(perf, 'mark'), clearMarks: Object.getOwnPropertyDescriptor(perf, 'clearMarks') };
  const log: string[] = [];
  Object.defineProperty(perf, 'mark', { configurable: true, writable: true, value: (name: string) => { log.push(`mark ${name}`); } });
  Object.defineProperty(perf, 'clearMarks', { configurable: true, writable: true, value: (name?: string) => { log.push(`clear ${name}`); } });
  undo.push(() => {
    for (const k of ['mark', 'clearMarks'] as const) {
      const d = own[k];
      if (d) Object.defineProperty(perf, k, d); else delete perf[k];
    }
  });
  return log;
}

const settledMarks = (log: readonly string[]): number => log.filter((l) => l === `mark ${SETTLED}`).length;
const escape = (): void => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); };
const routed = (el: HTMLElement): number => traces(el).filter((t) => t.dataset['route'] === '1').length;
/** A type box other than `id`, to pick second. */
const otherType = (el: HTMLElement, id: string): string => cards(el).map((c) => c.dataset['type']).find((t): t is string => !!t && t !== id)!;

describe('the scene marks a settled pick (Q-1061)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H)); });
  afterEach(() => { while (undo.length) undo.pop()!(); vi.useRealTimers(); });

  it('with reduced motion: each pick clears the mark and writes it once as its boxes land; Escape writes none', () => {
    undo.push(stubMotion(true));
    const { fixture, el } = mountScene();
    const log = recordMarks();
    cardOf(el, PICK).click();
    fixture.detectChanges();
    expect(log, 'the first pick did not clear and then mark').toEqual([`clear ${SETTLED}`, `mark ${SETTLED}`]);
    const second = otherType(el, PICK);
    cardOf(el, second).click();
    fixture.detectChanges();
    expect(log.slice(2), `the pick of ${second} did not clear and then mark once`).toEqual([`clear ${SETTLED}`, `mark ${SETTLED}`]);
    escape();
    fixture.detectChanges();
    expect(settledMarks(log), 'Escape wrote a settled mark').toBe(2);
  });

  it('with motion on: no mark while the boxes move, one when they have arrived and the routes are drawn; Escape writes none', async () => {
    undo.push(stubMotion(false));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el } = mountScene();
    await vi.advanceTimersByTimeAsync(OPEN_MS * 2);
    fixture.detectChanges();
    const log = recordMarks();
    cardOf(el, PICK).click();
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(FOCUS_MS / 2);
    fixture.detectChanges();
    expect(settledMarks(log), 'the mark came while the boxes were still moving').toBe(0);
    expect(routed(el), 'premise: routes drawn while the boxes move').toBe(0);
    await vi.advanceTimersByTimeAsync(FOCUS_MS * 2);
    fixture.detectChanges();
    expect(routed(el), 'premise: the boxes never arrived').toBeGreaterThan(0);
    expect(settledMarks(log), 'the pick wrote no settled mark, or more than one').toBe(1);
    escape();
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(FOCUS_MS * 2);
    fixture.detectChanges();
    expect(settledMarks(log), 'Escape wrote a settled mark').toBe(1);
  });
});
