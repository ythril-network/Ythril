/**
 * The Data model scene's camera turns, pans and flies without limit, as the green-lit mockup's does (D-96, Q-1054, row C3): a left drag turns
 * and tilts with no bound and keeps up up, a right drag pans, the wheel flies along the view centre, Ctrl and the wheel zoom within the zoom's
 * bounds, the keys turn and tilt by a step, Home brings back the opening view, and with reduced motion the first frame is the opening view and
 * every move jumps.
 *
 * jsdom draws nothing: the camera is read from what the world writes on itself, and each box's screen centre from its data attributes.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  DRAG_DEGREES_PER_PX, FLY_BACK, FLY_FORWARD_CAP, FLY_FORWARD_EXTRA, HOME_MS, KEY_STEP_DEGREES, OPEN_MS, PAN_LIMIT_X, PAN_LIMIT_Y, WHEEL_NOTCH, WHEEL_STEP, ZOOM_MAX, ZOOM_MIN,
} from './look-defaults';
import { flown, limited, panned } from './camera';
import { DIST, type Camera } from './scene-geometry';
import { VIEW_H, VIEW_W, camOf, cards, expectedScene, mountScene, num, pointUnderCentre, project, stubMotion, stubSceneSize } from './scene-test-harness';

const undo: (() => void)[] = [];
/** A camera value as written: angles to 3 digits, the zoom to 4, positions to 1. */
const ANGLE_DIGITS = 2, ZOOM_DIGITS = 3, PX_SLACK = 0.6;
/** Enough pointer travel to turn two whole turns and tilt past a whole turn, px. */
const TURN_PX = 2880, TILT_PX = 1600;
const PAN_DX = 30, PAN_DY = -20;
/** A wheel delta far past what the zoom's bounds allow, either way. */
const HUGE_DELTA = 5000;
/** A left and a right mouse button. */
const LEFT = 0, RIGHT = 2;
/** A pointer move is sent in steps of this many px, as a hand moves. */
const STEP_PX = 40;

function drag(el: HTMLElement, button: number, dx: number, dy: number): void {
  const scene = el.querySelector<HTMLElement>('.scene')!;
  const at = { x: VIEW_W / 2, y: VIEW_H / 2 };
  // the buttons held while the pointer moves: the left one is bit 1, the right one bit 2
  const buttons = button === RIGHT ? 2 : 1;
  scene.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button, buttons, clientX: at.x, clientY: at.y }));
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / STEP_PX));
  for (let i = 1; i <= steps; i++) {
    scene.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, button, buttons, clientX: at.x + (dx * i) / steps, clientY: at.y + (dy * i) / steps }));
  }
  scene.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button, buttons: 0, clientX: at.x + dx, clientY: at.y + dy }));
}
const key = (k: string, shift = false): void => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey: shift, bubbles: true })); };
const wheel = (el: HTMLElement, deltaY: number, ctrlKey = false): void => {
  el.querySelector('.scene')!.dispatchEvent(new WheelEvent('wheel', { deltaY, ctrlKey, bubbles: true, cancelable: true }));
};

describe('the camera (C3)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); vi.useRealTimers(); });

  it('a left drag turns and tilts without a limit, and turning keeps up up', () => {
    const { fixture, el } = mountScene();
    const c0 = camOf(el);
    drag(el, LEFT, TURN_PX, 0);
    fixture.detectChanges();
    const c1 = camOf(el);
    expect(c1.turn - c0.turn, 'the turn stopped at a limit').toBeCloseTo(TURN_PX * DRAG_DEGREES_PER_PX, ANGLE_DIGITS);
    expect(c1.tilt, 'a sideways drag tilted the scene').toBeCloseTo(c0.tilt, ANGLE_DIGITS);
    // up stays up: every box keeps its height on the screen relative to the others' order along the vertical axis of the volume
    const transform = el.querySelector<HTMLElement>('.world')!.style.transform;
    expect(transform, 'the camera rolls the picture').not.toMatch(/rotateZ|rotate\(/);
    drag(el, LEFT, 0, TILT_PX);
    fixture.detectChanges();
    expect(camOf(el).tilt - c1.tilt, 'the tilt stopped at a limit').toBeCloseTo(TILT_PX * DRAG_DEGREES_PER_PX, ANGLE_DIGITS);
  });

  it('a right drag pans', () => {
    const { fixture, el } = mountScene();
    const c0 = camOf(el), sx0 = cards(el).map((c) => num(c, 'sx'));
    drag(el, RIGHT, PAN_DX, PAN_DY);
    fixture.detectChanges();
    const c1 = camOf(el);
    expect(c1.px - c0.px).toBeCloseTo(PAN_DX, 1);
    expect(c1.py - c0.py).toBeCloseTo(PAN_DY, 1);
    expect([c1.turn, c1.tilt], 'a right drag turned the scene').toEqual([c0.turn, c0.tilt]);
    cards(el).forEach((c, i) => expect(num(c, 'sx') - sx0[i]!, `${c.dataset['node']} did not move with the pan`).toBeCloseTo(PAN_DX, 0));
  });

  it('the wheel flies along the view centre: the point under the centre stays there and every box comes nearer', () => {
    const { fixture, el } = mountScene();
    const c0 = camOf(el), under = pointUnderCentre(c0), s0 = cards(el).map((c) => num(c, 's'));
    wheel(el, -WHEEL_NOTCH);
    fixture.detectChanges();
    const c1 = camOf(el);
    expect(c1.fly - c0.fly, 'one notch does not fly one wheel step').toBeCloseTo(WHEEL_STEP, 1);
    expect(c1.zoom, 'the plain wheel zoomed').toBeCloseTo(c0.zoom, ZOOM_DIGITS);
    const p = project(under, c1);
    expect(Math.abs(p.x - VIEW_W / 2), 'the point under the view centre moved sideways').toBeLessThan(PX_SLACK);
    expect(Math.abs(p.y - VIEW_H / 2), 'the point under the view centre moved up or down').toBeLessThan(PX_SLACK);
    cards(el).forEach((c, i) => expect(num(c, 's'), `${c.dataset['node']} did not come nearer`).toBeGreaterThan(s0[i]!));
  });

  it('Ctrl and the wheel zoom, within the zoom bounds', () => {
    const { fixture, el } = mountScene();
    const fly = camOf(el).fly;
    wheel(el, -HUGE_DELTA, true);
    fixture.detectChanges();
    expect(camOf(el).zoom).toBeCloseTo(ZOOM_MAX, ZOOM_DIGITS);
    wheel(el, HUGE_DELTA, true);
    fixture.detectChanges();
    // the floor is the bound, or the opening view's zoom where a large model needed less, so the first move never jumps nearer
    expect(camOf(el).zoom).toBeCloseTo(Math.min(ZOOM_MIN, expectedScene().open.zoom), ZOOM_DIGITS);
    expect(camOf(el).fly, 'Ctrl and the wheel flew').toBe(fly);
  });

  it('[ and ] turn, PageUp and PageDown tilt, Shift and the arrows turn and tilt, each by the key step', () => {
    const { fixture, el } = mountScene();
    const cases: [string, boolean, number, number][] = [
      [']', false, 1, 0], ['[', false, -1, 0], ['PageUp', false, 0, 1], ['PageDown', false, 0, -1],
      ['ArrowRight', true, 1, 0], ['ArrowLeft', true, -1, 0], ['ArrowDown', true, 0, 1], ['ArrowUp', true, 0, -1],
    ];
    for (const [k, shift, dTurn, dTilt] of cases) {
      const c0 = camOf(el);
      key(k, shift);
      fixture.detectChanges();
      const c1 = camOf(el);
      expect(c1.turn - c0.turn, `${shift ? 'Shift+' : ''}${k} turned by the wrong step`).toBeCloseTo(dTurn * KEY_STEP_DEGREES, ANGLE_DIGITS);
      expect(c1.tilt - c0.tilt, `${shift ? 'Shift+' : ''}${k} tilted by the wrong step`).toBeCloseTo(dTilt * KEY_STEP_DEGREES, ANGLE_DIGITS);
    }
  });

  it('Home brings back the opening view after turning, panning and flying', () => {
    const { fixture, el } = mountScene();
    const { open } = expectedScene();
    drag(el, LEFT, TURN_PX, TILT_PX);
    drag(el, RIGHT, PAN_DX, PAN_DY);
    wheel(el, -WHEEL_NOTCH);
    fixture.detectChanges();
    expect(camOf(el).turn).not.toBeCloseTo(open.turn, ANGLE_DIGITS);
    key('Home');
    fixture.detectChanges();
    const c = camOf(el);
    // the opening view by the shorter way round: the same angles up to whole turns
    const FULL = 360;
    expect(((c.turn - open.turn) % FULL + FULL) % FULL, 'the turn is not the opening view').toBeCloseTo(0, ANGLE_DIGITS);
    expect(((c.tilt - open.tilt) % FULL + FULL) % FULL, 'the tilt is not the opening view').toBeCloseTo(0, ANGLE_DIGITS);
    expect(c.zoom).toBeCloseTo(open.zoom, ZOOM_DIGITS);
    expect(c.px).toBeCloseTo(open.px, 0);
    expect(c.py).toBeCloseTo(open.py, 0);
    expect(c.fly, 'Home left the camera flown in').toBe(0);
  });

  it('with reduced motion the first frame is the opening view and Home jumps', () => {
    const { fixture, el } = mountScene();
    const { open } = expectedScene();
    expect(camOf(el).turn, 'the first frame is not the opening view').toBeCloseTo(open.turn, ANGLE_DIGITS);
    expect(camOf(el).tilt).toBeCloseTo(open.tilt, ANGLE_DIGITS);
    key(']');
    fixture.detectChanges();
    expect(camOf(el).turn - open.turn, 'a key step did not jump at once').toBeCloseTo(KEY_STEP_DEGREES, ANGLE_DIGITS);
    key('Home');
    fixture.detectChanges();
    expect(camOf(el).turn, 'Home eased under reduced motion').toBeCloseTo(open.turn, ANGLE_DIGITS);
  });

  it('without reduced motion the camera eases into the opening view, and Home eases back', async () => {
    undo.pop()!();
    undo.push(stubMotion(false));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el } = mountScene();
    const { open } = expectedScene();
    expect(camOf(el).turn, 'the first frame is already the opening view').not.toBeCloseTo(open.turn, ANGLE_DIGITS);
    await vi.advanceTimersByTimeAsync(OPEN_MS * 2);
    fixture.detectChanges();
    expect(camOf(el).turn, 'the camera did not arrive at the opening view').toBeCloseTo(open.turn, ANGLE_DIGITS);
    key(']');
    key('Home');
    fixture.detectChanges();
    expect(camOf(el).turn, 'Home jumped without reduced motion').not.toBeCloseTo(open.turn, ANGLE_DIGITS);
    await vi.advanceTimersByTimeAsync(HOME_MS * 2);
    fixture.detectChanges();
    expect(camOf(el).turn, 'Home did not arrive').toBeCloseTo(open.turn, ANGLE_DIGITS);
  });
});

/** A camera straight on, not zoomed, panned or flown. */
const STILL: Camera = { turn: 0, tilt: 0, zoom: 1, px: 0, py: 0, fly: 0, fx: 0, fy: 0 };
const FAR = 1e6;
/** How far the flight may go forward: the camera distance, capped, and the extra. */
const FLY_FORWARD = Math.min(DIST, FLY_FORWARD_CAP) + FLY_FORWARD_EXTRA;

describe('the camera stays inside its bounds', () => {
  it('a pan stops at the pan limits, either way, and a pan inside them goes the whole way', () => {
    const far = panned(STILL, FAR, -FAR);
    expect([far.px, far.py], 'a pan went past its limit').toEqual([PAN_LIMIT_X, -PAN_LIMIT_Y]);
    const back = panned(STILL, -FAR, FAR);
    expect([back.px, back.py]).toEqual([-PAN_LIMIT_X, PAN_LIMIT_Y]);
    expect([panned(STILL, PAN_DX, PAN_DY).px, panned(STILL, PAN_DX, PAN_DY).py]).toEqual([PAN_DX, PAN_DY]);
  });

  it('a flight stops at its limits: back at most FLY_BACK, forward at most the camera distance (capped) and a little more', () => {
    expect(flown(STILL, -FAR).fly, 'the flight went back past its limit').toBe(-FLY_BACK);
    expect(flown(STILL, FAR).fly, 'the flight went forward past its limit').toBe(FLY_FORWARD);
  });

  it('a flight that is already at its limit changes nothing, not even the sideways shift', () => {
    const atLimit = flown({ ...STILL, px: 200 }, FAR);
    expect(flown(atLimit, FAR), 'a flight past the limit moved the camera').toBe(atLimit);
  });

  it('a flight keeps the point under the view centre there: the sideways shift follows the pan by the flight over the zoom times the distance', () => {
    const c = flown({ ...STILL, px: 200, py: -100, zoom: 2 }, WHEEL_STEP);
    expect(c.fx).toBeCloseTo((200 * WHEEL_STEP) / (2 * DIST), ZOOM_DIGITS);
    expect(c.fy).toBeCloseTo((-100 * WHEEL_STEP) / (2 * DIST), ZOOM_DIGITS);
  });

  it('every move goes through the limits: the zoom, the pan and the flight are all clamped at once, and the zoom floor may be lowered', () => {
    const c = limited({ ...STILL, zoom: FAR, px: FAR, py: FAR, fly: FAR });
    expect([c.zoom, c.px, c.py, c.fly]).toEqual([ZOOM_MAX, PAN_LIMIT_X, PAN_LIMIT_Y, FLY_FORWARD]);
    expect(limited({ ...STILL, zoom: 0.1 }).zoom).toBe(ZOOM_MIN);
    expect(limited({ ...STILL, zoom: 0.1 }, 0.2).zoom, 'a lowered floor was not honoured').toBe(0.2);
    expect(limited({ ...STILL, zoom: 0.1 }, FAR).zoom, 'a floor above the bound raised the bound').toBe(ZOOM_MIN);
  });
});
