/**
 * A size change in the middle of a selection's camera move retargets the move (D-96, Q-1054 review of the first fix round): the plane is built again
 * for the new size, and the camera, still on its way to the old size's camera, goes on to the new plane's.
 *
 * jsdom lays nothing out, so the scene's size is stubbed as the spec sets it now, and time is the fake clock's.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { FOCUS_MS, OPEN_MS } from './look-defaults';
import { sceneModelOf } from './er-scene-model';
import { yflowsErModel } from './er-model.fixture';
import { focusOf } from './selection';
import { placeScene } from './scene-geometry';
import { VIEW_H, VIEW_W, camOf, cardOf, mountScene, stubMotion } from './scene-test-harness';

const undo: (() => void)[] = [];
const PICK = 'Phase';
const ZOOM_DIGITS = 3, PAN_DIGITS = 1;
/** A smaller scene than the specs' usual one, px: the selection's plane needs another zoom there. */
const SMALL = { w: 700, h: 420 };
/** The scene's size as the spec sets it now. */
const size = { w: VIEW_W, h: VIEW_H };

function stubSize(): () => void {
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return (this as HTMLElement).classList?.contains('scene') ? size.w : 0; } });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get() { return (this as HTMLElement).classList?.contains('scene') ? size.h : 0; } });
  return () => { delete proto['clientWidth']; delete proto['clientHeight']; };
}

/** A ResizeObserver the spec drives. */
const observer = { callbacks: [] as (() => void)[] };
function stubObserver(): () => void {
  const g = globalThis as unknown as Record<string, unknown>, before = g['ResizeObserver'];
  observer.callbacks = [];
  g['ResizeObserver'] = class { constructor(cb: () => void) { observer.callbacks.push(cb); } observe(): void { /* unused */ } unobserve(): void { /* unused */ } disconnect(): void { /* unused */ } };
  return () => { if (before === undefined) delete g['ResizeObserver']; else g['ResizeObserver'] = before; };
}

describe('a size change in the middle of the selection\'s camera move (Q-1054)', () => {
  beforeEach(() => {
    TestBed.resetTestingModule(); size.w = VIEW_W; size.h = VIEW_H;
    undo.push(stubSize(), stubMotion(false), stubObserver());
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
  });
  afterEach(() => { vi.useRealTimers(); while (undo.length) undo.pop()!(); });

  it('retargets the move: the camera ends facing the new size\'s plane', async () => {
    const { fixture, el } = mountScene();
    const scene = sceneModelOf(yflowsErModel()), home = placeScene(scene), sel = { kind: 'type', id: PICK } as const;
    const planeAt = (w: number, h: number) => focusOf(scene, home, sel, { width: w, height: h }).camera;
    expect(planeAt(SMALL.w, SMALL.h).zoom, 'the spec\'s sizes give the plane the same zoom, so it proves nothing').not.toBeCloseTo(planeAt(VIEW_W, VIEW_H).zoom, ZOOM_DIGITS);
    await vi.advanceTimersByTimeAsync(OPEN_MS * 2);
    fixture.detectChanges();
    cardOf(el, PICK).dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(FOCUS_MS / 2);
    fixture.detectChanges();
    size.w = SMALL.w; size.h = SMALL.h;
    observer.callbacks.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(FOCUS_MS * 3);
    fixture.detectChanges();
    const want = planeAt(SMALL.w, SMALL.h), got = camOf(el);
    expect(got.zoom, 'the move went on to the old size\'s zoom').toBeCloseTo(want.zoom, ZOOM_DIGITS);
    expect([got.px, got.py], 'the move went on to the old size\'s pan').toEqual([expect.closeTo(want.px, PAN_DIGITS), expect.closeTo(want.py, PAN_DIGITS)]);
  });
});
