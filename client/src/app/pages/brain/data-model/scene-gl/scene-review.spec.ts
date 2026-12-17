/**
 * The adversarial review's findings on the painted scene (Q-1118 review 1, R1 to R6, W1, W2): each case is red for its trigger.
 *
 * - R1: a box outside the view is asked no face of the atlas;
 * - R2 (W1): of two boxes at one depth the pointer, the hover and the click go to the one drawn last, read from the frame's draw order, not
 *   from the pick the scene answers with;
 * - R3: boxes that move under a still pointer (no camera move) are picked again;
 * - R4: a route held under a hovered line asks for no frame while the hover lasts;
 * - R5: a device pixel ratio that changes at one CSS size resizes the canvas;
 * - R6: the digits of the line counts are drawn again once the fonts have loaded;
 * - W2: a press and a release on two boxes select neither.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { WritableSignal } from '@angular/core';
import type { RoutedPlane } from '../../../../core/diagram-layout';
import type { Camera } from '../scene-geometry';
import type { Vec3 } from '../vec3';
import { VIEW_H, VIEW_W, clickAt, frameOf } from '../scene-test-harness';
import { lastCallOf } from '../route-steps-harness';
import { PICK, canvasOf, endScene, fakeClock, mountGl, pickType, pointerTo, snap, tick, wheel, type SnapBox } from './scene-gl.harness.fixture';

const FRAME_MS = 16, IDLE_MS = 1000, CROSSFADE_MS = 600;
const LAND_MS = 700 + 1500;
/** What the specs reach into the scene for: the signals the reader's moves write. */
interface Inner { moved: WritableSignal<ReadonlyMap<string, Vec3> | null>; userCam: WritableSignal<Camera | null>; home(): ReadonlyMap<string, Vec3> }
const innerOf = (f: { componentInstance: unknown }): Inner => f.componentInstance as Inner;
const FACING: Camera = { turn: 0, tilt: 0, zoom: 1, px: 0, py: 0, fly: 0, fx: 0, fy: 0 };
const FAR = 9000;

const settle = async (fixture: Parameters<typeof tick>[0]): Promise<void> => { for (let i = 0; i < 3; i++) await tick(fixture, 50); };
const centre = (b: SnapBox): [number, number] => [b.x + b.w / 2, b.y + b.h / 2];
const inside = (b: SnapBox, x: number, y: number): boolean => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;

/** The boxes `a` and `b` stand at the given scene points at view depth 0, facing the viewer; every other box stands far off to the side. */
async function place(fixture: Parameters<typeof tick>[0] & { componentInstance: unknown }, a: [string, Vec3], b: [string, Vec3]): Promise<void> {
  const inner = innerOf(fixture);
  inner.userCam.set(FACING);
  inner.moved.set(new Map([...inner.home()].map(([id, p]) => [id, id === a[0] ? a[1] : id === b[0] ? b[1] : ([p[0] + FAR, p[1] + FAR, p[2]] as Vec3)] as const)));
  await settle(fixture);
}

describe('R1: no face is drawn for a box outside the view', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('a scene whose boxes are all off the screen asks the atlas for no face; with the boxes in view they are drawn (the control)', async () => {
    fakeClock();
    const { fixture, gpu } = mountGl(true);
    await tick(fixture, 50);
    expect(gpu.ctx2d.drawsOf(PICK), 'the control: a box in view was not drawn').toBeGreaterThan(0);
    TestBed.resetTestingModule();
    endScene();
    fakeClock();
    const off = mountGl(true);
    innerOf(off.fixture).userCam.set({ ...FACING, px: 100000 });
    await tick(off.fixture, 50);
    expect(off.gpu.ctx2d.texts().filter((t) => t === PICK), 'a box outside the view was drawn a face').toEqual([]);
  });
});

describe('R2, W1: of two boxes at one depth the one drawn last is the one picked', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('hover and click go to the box that is drawn on top, derived from the frame\'s draw order', async () => {
    fakeClock();
    const { fixture, el } = mountGl(true);
    await settle(fixture);
    const [A, B] = snap(fixture)!.boxes.map((b) => b.id);
    await place(fixture, [A!, [-30, -10, 0]], [B!, [30, 10, 0]]);
    const s = snap(fixture)!, rectA = s.boxes.find((b) => b.id === A)!, rectB = s.boxes.find((b) => b.id === B)!;
    const x = (centre(rectA)[0] + centre(rectB)[0]) / 2, y = (centre(rectA)[1] + centre(rectB)[1]) / 2;
    expect(inside(rectA, x, y) && inside(rectB, x, y), 'the two boxes do not overlap at the middle of their centres').toBe(true);
    const order = frameOf(fixture).boxIds, top = order.indexOf(A!) > order.indexOf(B!) ? A : B;
    pointerTo(el, x, y);
    await settle(fixture);
    expect(snap(fixture)!.boxes.filter((b) => b.hover).map((b) => b.id), 'the pointer is on the box drawn underneath').toEqual([top]);
    clickAt(el, x, y);
    await settle(fixture);
    expect(fixture.componentInstance.selection(), 'a click selected the box drawn underneath').toMatchObject({ id: top });
  });
});

describe('R3: boxes that move under a still pointer are picked again', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('the hovered box leaves the pointer with no camera move: it is no longer hovered, and whatever is hovered is under the pointer', async () => {
    fakeClock();
    const { fixture, el } = mountGl(true);
    await settle(fixture);
    let at: { box: SnapBox; x: number; y: number } | null = null;
    for (const b of snap(fixture)!.boxes.filter((x) => x.visible)) {
      const [x, y] = centre(b);
      pointerTo(el, x, y);
      await settle(fixture);
      if (snap(fixture)!.boxes.find((n) => n.hover)?.id === b.id) { at = { box: b, x, y }; break; }
    }
    expect(at, 'no box could be hovered at its centre').not.toBeNull();
    const inner = innerOf(fixture);
    inner.moved.set(new Map([...inner.home()].map(([id, p]) => [id, id === at!.box.id ? ([p[0] + FAR, p[1], p[2]] as Vec3) : p] as const)));
    await settle(fixture);
    const after = snap(fixture)!;
    expect(inside(after.boxes.find((b) => b.id === at!.box.id)!, at!.x, at!.y), 'the box did not leave the pointer').toBe(false);
    expect(after.boxes.find((b) => b.id === at!.box.id)!.hover, 'a box that left the pointer is still hovered').toBe(false);
    for (const b of after.boxes.filter((n) => n.hover)) expect(inside(b, at!.x, at!.y), `${b.id} is hovered with the pointer outside it`).toBe(true);
  });
});

const lastDraws = (gpu: { records: Map<HTMLCanvasElement, { draws: unknown[] }> }, el: HTMLElement): number => gpu.records.get(canvasOf(el)!)!.draws.length;
const nudged = (plane: RoutedPlane, d: number): RoutedPlane =>
  ({ ...plane, paths: new Map([...plane.paths].map(([k, pts]) => [k, pts.map((p) => ({ ...p, x: p.x + d, y: p.y + d }))] as const)) }) as RoutedPlane;

describe('R4: a held route under a hovered line asks for no frame', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('with the pointer still on a line and a refinement held, the canvas is drawn no more', async () => {
    fakeClock();
    const { fixture, el, held, gpu } = mountGl(false);
    pickType(fixture, PICK);
    await tick(fixture, LAND_MS);
    const call = lastCallOf(held);
    call.step(call.final(), true);
    await tick(fixture, IDLE_MS + CROSSFADE_MS + 400);
    // the first routed result is drawn and the pulse is over: what is left to ask for a frame is the held refinement
    const line = snap(fixture)!.lines.find((l) => l.at !== null && l.route);
    expect(line, 'no routed line with a point to hover').toBeDefined();
    pointerTo(el, line!.at![0], line!.at![1]);
    await tick(fixture, FRAME_MS * 4);
    call.step(nudged(call.final(), 20), true);
    await tick(fixture, FRAME_MS * 4);
    expect(snap(fixture)!.held, 'the refinement is not held under the hovered line').toBe(true);
    await tick(fixture, IDLE_MS);
    const before = lastDraws(gpu, el);
    await tick(fixture, IDLE_MS * 2);
    expect(lastDraws(gpu, el) - before, 'the canvas was drawn again and again while a held route waited under a hovered line').toBeLessThanOrEqual(2);
  });
});

describe('R5: a device pixel ratio that changes at one size', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => { endScene(); vi.unstubAllGlobals(); });

  it('resizes the canvas to the new ratio (capped at 2)', async () => {
    fakeClock();
    vi.stubGlobal('devicePixelRatio', 1);
    const { fixture, el } = mountGl(true);
    await tick(fixture, 50);
    expect(canvasOf(el)!.width, 'the canvas is not the scene\'s size at ratio 1').toBe(VIEW_W);
    vi.stubGlobal('devicePixelRatio', 2);
    wheel(el);
    await settle(fixture);
    expect(canvasOf(el)!.width, 'the canvas kept its backing store after the ratio changed').toBe(VIEW_W * 2);
    expect(canvasOf(el)!.height).toBe(VIEW_H * 2);
    vi.stubGlobal('devicePixelRatio', 3);
    wheel(el);
    await settle(fixture);
    expect(canvasOf(el)!.width, 'a ratio of 3 was not capped at 2').toBe(VIEW_W * 2);
  });
});

describe('R6: the count digits follow the fonts', () => {
  const fonts = new EventTarget();
  let monoFont = '';
  beforeEach(() => {
    TestBed.resetTestingModule();
    Object.defineProperty(document, 'fonts', { configurable: true, get: () => fonts });
    const real = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation(((el: Element, pseudo?: string | null) => {
      const style = real(el, pseudo);
      return new Proxy(style, {
        get(t, k) {
          if (k === 'getPropertyValue') return (name: string) => (name === '--font-mono' && monoFont ? monoFont : t.getPropertyValue(name));
          const v = Reflect.get(t, k) as unknown;
          return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
        },
      });
    }) as typeof window.getComputedStyle);
  });
  afterEach(() => { endScene(); vi.restoreAllMocks(); delete (document as unknown as Record<string, unknown>)['fonts']; monoFont = ''; });

  it('digits drawn before the mono font loaded are drawn again in it', async () => {
    fakeClock();
    const { fixture, gpu } = mountGl(true);
    await tick(fixture, 50);
    const digits = (font: string): number => gpu.ctx2d.named('fillText').filter((c) => /^\d$/.test(String(c.args[0])) && c.font.includes(font)).length;
    expect(digits('monospace'), 'the control: no count digits were drawn before the font loaded').toBeGreaterThan(0);
    monoFont = 'FiraTest';
    fonts.dispatchEvent(new Event('loadingdone'));
    await settle(fixture);
    expect(digits('FiraTest'), 'the count digits kept the fallback font after the fonts loaded').toBeGreaterThan(0);
  });
});

describe('W2: a press and a release on two boxes', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('select neither; a press and release on one box select it (the control)', async () => {
    fakeClock();
    const { fixture, el } = mountGl(true);
    await settle(fixture);
    const [A, B] = snap(fixture)!.boxes.map((b) => b.id);
    await place(fixture, [A!, [-300, 0, 0]], [B!, [300, 0, 0]]);
    const s = snap(fixture)!, rectA = s.boxes.find((b) => b.id === A)!, rectB = s.boxes.find((b) => b.id === B)!;
    const [ax, ay] = centre(rectA), [bx, by] = centre(rectB);
    const canvas = canvasOf(el)!;
    canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, clientX: ax, clientY: ay }));
    canvas.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, buttons: 0, clientX: bx, clientY: by }));
    await settle(fixture);
    expect(fixture.componentInstance.selection(), 'a press on one box and a release on another selected one of them').toBeNull();
    clickAt(el, ax, ay);
    await settle(fixture);
    expect(fixture.componentInstance.selection(), 'the control: a click on a box selected nothing').toMatchObject({ id: A });
  });
});
