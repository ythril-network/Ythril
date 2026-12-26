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
import { VIEW_H, VIEW_W, cards, clickBox, mountScene, stubMotion, stubSceneSize, traces } from './scene-test-harness';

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
/** The log's entries for the settled mark alone: a pick also writes one route-step mark per step drawn (Q-1115), which this file does not time. */
const settledOnly = (log: readonly string[]): string[] => log.filter((l) => l.endsWith(` ${SETTLED}`));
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
    clickBox(el, PICK);
    fixture.detectChanges();
    expect(settledOnly(log), 'the first pick did not clear and then mark').toEqual([`clear ${SETTLED}`, `mark ${SETTLED}`]);
    const second = otherType(el, PICK);
    clickBox(el, second);
    fixture.detectChanges();
    expect(settledOnly(log).slice(2), `the pick of ${second} did not clear and then mark once`).toEqual([`clear ${SETTLED}`, `mark ${SETTLED}`]);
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
    clickBox(el, PICK);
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

  // review-1061 finding 3: the boxes also land after a switch toggle or a resize brings the standing selection forward again. That is no pick,
  // so it writes no mark; a bench reading it would time a pick that never happened.
  it('after a pick has settled, a kind switch toggled and back writes no second mark', () => {
    undo.push(stubMotion(true));
    const { fixture, el } = mountScene();
    const log = recordMarks();
    clickBox(el, PICK);
    fixture.detectChanges();
    expect(settledMarks(log), 'premise: the pick wrote no mark').toBe(1);
    fixture.componentRef.setInput('hidden', new Set(['chrono']));
    fixture.detectChanges();
    fixture.componentRef.setInput('hidden', new Set());
    fixture.detectChanges();
    expect(routed(el), 'premise: the selection is no longer brought forward').toBeGreaterThan(0);
    expect(settledMarks(log), 'a switch toggle wrote a settled mark').toBe(1);
  });

  it('after a pick has settled, a resize of the scene writes no second mark', () => {
    undo.push(stubMotion(true));
    const { fixture, el } = mountScene();
    const log = recordMarks();
    clickBox(el, PICK);
    fixture.detectChanges();
    expect(settledMarks(log), 'premise: the pick wrote no mark').toBe(1);
    undo.push(stubSceneSize(VIEW_W - 300, VIEW_H));
    fixture.componentInstance.measure();
    fixture.detectChanges();
    expect(routed(el), 'premise: the selection is no longer brought forward').toBeGreaterThan(0);
    expect(settledMarks(log), 'a resize wrote a settled mark').toBe(1);
  });

  it('with reduced motion, the first pick writes exactly one mark though the details panel then narrows the scene', () => {
    undo.push(stubMotion(true));
    const { fixture, el } = mountScene();
    const log = recordMarks();
    clickBox(el, PICK);
    // the details panel opens beside a scene wider than 999 px and narrows it before the next frame is drawn
    undo.push(stubSceneSize(VIEW_W - 320, VIEW_H));
    fixture.componentInstance.measure();
    fixture.detectChanges();
    expect(settledOnly(log).filter((l) => l.startsWith('clear')), 'premise: the pick cleared no mark').toEqual([`clear ${SETTLED}`]);
    expect(settledMarks(log), 'the first pick wrote other than one mark').toBe(1);
  });

  it('with motion on, a resize while the boxes move still writes one mark, when they have arrived', async () => {
    undo.push(stubMotion(false));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el } = mountScene();
    await vi.advanceTimersByTimeAsync(OPEN_MS * 2);
    fixture.detectChanges();
    const log = recordMarks();
    clickBox(el, PICK);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(FOCUS_MS / 2);
    undo.push(stubSceneSize(VIEW_W - 300, VIEW_H));
    fixture.componentInstance.measure();
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(FOCUS_MS * 2);
    fixture.detectChanges();
    expect(settledMarks(log), 'the pick wrote no settled mark, or more than one').toBe(1);
  });

  // Q-1121: the bench reads this mark as the end of a large space's opening
  it('marks the model shown once, with the first picture, and a pick leaves that mark where it is', async () => {
    undo.push(stubMotion(false));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const log = recordMarks();
    const shown = (): string[] => log.filter((l) => l.endsWith(` ${DATA_MODEL_MARKS.modelShown}`));
    const { fixture, el } = mountScene();
    expect(shown(), 'marked before a picture was drawn').toEqual([]);
    await vi.advanceTimersByTimeAsync(OPEN_MS * 2);
    fixture.detectChanges();
    expect(shown()).toEqual([`mark ${DATA_MODEL_MARKS.modelShown}`]);
    clickBox(el, PICK);
    fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(FOCUS_MS * 2);
    fixture.detectChanges();
    expect(settledMarks(log), 'premise: the pick settled').toBe(1);
    expect(shown(), 'the pick wrote or cleared the opening\'s mark').toHaveLength(1);
  });
});
