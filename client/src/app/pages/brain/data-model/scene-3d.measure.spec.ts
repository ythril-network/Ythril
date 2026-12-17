/**
 * The scene's size is read in the frame the layout changed (Q-1118 review 2, U4), and the hook follows the camera on a coarse clock (U3).
 *
 * - U4: a ResizeObserver callback runs after layout and before paint, so the canvas sized in it is drawn in that very frame; sizing it a frame
 *   later (`measureSoon`) draws one frame with the picture stretched to the new element.
 * - U3: with a clock that moves in coarse steps, the hook shows the camera as it was before a move or as it ended, never one in between.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPEN_MS } from './look-defaults';
import { camOf, expectedScene, mountScene, stubFrames, stubMotion, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';

describe('the canvas is sized in the observer\'s own frame (U4)', () => {
  const undo: (() => void)[] = [];
  let observed: (() => void) | null = null;
  beforeEach(() => {
    TestBed.resetTestingModule();
    observed = null;
    const g = globalThis as unknown as Record<string, unknown>, before = g['ResizeObserver'];
    g['ResizeObserver'] = class { constructor(cb: () => void) { observed = cb; } observe(): void { /* held by the spec */ } unobserve(): void { /* none */ } disconnect(): void { /* none */ } };
    undo.push(() => { if (before === undefined) delete g['ResizeObserver']; else g['ResizeObserver'] = before; }, stubMotion(true));
  });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('the callback sizes the canvas before the next frame', () => {
    const frames = stubFrames();
    undo.push(frames.undo, stubSceneSize(VIEW_W, VIEW_H));
    const { fixture, el } = mountScene();
    const canvas = el.querySelector('canvas')!;
    expect(canvas.width, 'the canvas was not sized at the start, so the spec proves nothing').toBe(VIEW_W);
    undo.pop();
    undo.push(stubSceneSize(VIEW_W - 300, VIEW_H));
    expect(observed, 'the scene watches no size').not.toBeNull();
    observed!();
    expect(canvas.width, 'the picture was left stretched to the new element for a frame').toBe(VIEW_W - 300);
    fixture.detectChanges();
    expect(canvas.width).toBe(VIEW_W - 300);
  });
});

describe('the hook follows the camera on a coarse clock (U3)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => {
    TestBed.resetTestingModule();
    undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(false));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); while (undo.length) undo.pop()!(); });

  it('through the opening move the hook camera is the first or the last, never between', async () => {
    const base = Date.now();
    vi.spyOn(performance, 'now').mockImplementation(() => Math.floor((Date.now() - base) / 100) * 100);
    const { fixture, el } = mountScene();
    const first = camOf(el), seen: string[] = [];
    for (let i = 0; i < OPEN_MS / 16 + 30; i++) {
      await vi.advanceTimersByTimeAsync(16);
      fixture.detectChanges();
      seen.push(JSON.stringify(camOf(el)));
    }
    const open = expectedScene().open, last = camOf(el);
    expect([last.turn, last.tilt], 'the hook did not end on the opening view').toEqual([open.turn, open.tilt]);
    const between = new Set(seen.filter((s) => s !== JSON.stringify(first) && s !== JSON.stringify(last)));
    expect([...between], 'the hook showed a camera the move was only passing through').toEqual([]);
  });
});
