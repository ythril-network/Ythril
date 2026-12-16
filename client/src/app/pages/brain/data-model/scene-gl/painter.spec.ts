/**
 * The WebGL2 scene painter (Q-1118, D2 as amended by V1, V2 and mockup rounds 5-6, and the rule settled after them: the selected box's lines and
 * the selected line are drawn 1 CSS px wider than rest).
 *
 * Each case is a rule of the design:
 * - the scene is one canvas: no CSS 3D element is left in the template or its styles (no preserve-3d, no .world, no .card), and the canvas is
 *   hidden from assistive technology (the picture's name and the keyboard list speak for it, V2);
 * - while a box is selected, its joined lines are drawn 1 px wider than rest; while a line is selected, it is; every other line stays at rest;
 * - box hover (round 6): the hovered box gets a 2 px border, the boxes joined to it 1 px, every other box fades to 0.82 of its opacity; its
 *   joined lines are drawn in the hover colour at 1.25x rest width and at least 1.6 px, at opacity 0.9 or more; no other line takes the colour;
 * - dispose removes the context-lost listener before it calls WEBGL_lose_context, so leaving (the 600 px flip) never shows a false lost state.
 *
 * Signatures: `createScenePainter(canvas, onContextLost)` -> { draw(frame), resize(view, ratio), dispose() } (D2); the scene's `snapshot()` (V8,
 * shape in scene-gl.harness.fixture.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { GlRecord, fakeGl } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { SCENE_3D_STYLES } from '../scene-3d.styles';
import { PICK, REST_LINE_PX, endScene, fakeClock, mountGl, pickType, pointerTo, snap, tick, touches, type SceneSnapshot } from './scene-gl.harness.fixture';

/** The fade of the boxes a hovered box is not joined to (round 6). */
const HOVER_FADE = 0.82;
const HOVER_LINE_FACTOR = 1.25, HOVER_LINE_MIN_PX = 1.6, HOVER_LINE_MIN_OPACITY = 0.9;
const SELECTED_PAD_PX = 1;

describe('painter: one canvas, no CSS 3D left (D2, D5)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('the scene draws on one canvas; no .world, .card or line element, and no preserve-3d in its styles', () => {
    const { el } = mountGl(true);
    expect(el.querySelectorAll('canvas').length, 'the scene is not drawn on one canvas').toBe(1);
    expect(el.querySelector('.world'), 'a CSS 3D world is left in the scene').toBeNull();
    expect(el.querySelector('.card'), 'a CSS 3D box element is left in the scene').toBeNull();
    expect(el.querySelector('.trace'), 'a CSS 3D line element is left in the scene').toBeNull();
    expect(SCENE_3D_STYLES, 'the scene\'s styles still build a 3D context').not.toMatch(/preserve-3d/);
    expect(el.querySelector('canvas')!.getAttribute('aria-hidden'), 'the canvas is not hidden from assistive technology').toBe('true');
  });
});

describe('painter: the selection\'s lines 1 px wider (rule settled after the plan)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('a selected box\'s joined lines are drawn 1 px wider than rest; every other line at rest', async () => {
    fakeClock();
    const { fixture } = mountGl(true);
    pickType(fixture, PICK);
    await tick(fixture, 50);
    const s = snap(fixture);
    const joined = (s?.lines ?? []).filter((l) => touches(l.key, PICK)), others = (s?.lines ?? []).filter((l) => !touches(l.key, PICK));
    expect(joined.length, 'the scene reports no line joined to the selected box (snapshot, V8)').toBeGreaterThan(0);
    expect(others.length, 'the scene reports no line beside the selection').toBeGreaterThan(0);
    for (const l of joined) expect(l.width, `${l.key}: a line joined to the selected box is not 1 px wider than rest`).toBeCloseTo(REST_LINE_PX + SELECTED_PAD_PX, 3);
    for (const l of others) expect(l.width, `${l.key}: a line outside the selection is not at rest width`).toBeCloseTo(REST_LINE_PX, 3);
  });

  it('a selected line is drawn 1 px wider than rest; the lines beside it at rest', async () => {
    fakeClock();
    const { fixture } = mountGl(true);
    const first = snap(fixture)?.lines[0];
    expect(first, 'the scene reports no line (snapshot, V8)').toBeDefined();
    fixture.componentRef.setInput('selection', { kind: 'pair', key: first!.key, a: first!.a, b: first!.b });
    fixture.detectChanges();
    await tick(fixture, 50);
    const lines = snap(fixture)!.lines;
    expect(lines.find((l) => l.key === first!.key)?.width, 'the selected line is not 1 px wider than rest').toBeCloseTo(REST_LINE_PX + SELECTED_PAD_PX, 3);
    for (const l of lines.filter((x) => x.key !== first!.key)) expect(l.width, `${l.key}: a line beside the selected one is not at rest width`).toBeCloseTo(REST_LINE_PX, 3);
  });
});

describe('painter: box hover (round 6)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('the hovered box 2 px, its joined boxes 1 px, the rest faded to 0.82; its lines in the hover colour, 1.25x and at least 1.6 px, opacity 0.9 or more', async () => {
    fakeClock();
    const { fixture, el } = mountGl(true);
    await tick(fixture, 50);
    const before = snap(fixture);
    // the most opaque box with joins: the pointer goes to its front face's centre
    const target = [...(before?.boxes ?? [])].filter((b) => b.visible && (before?.lines ?? []).some((l) => touches(l.key, b.id))).sort((p, q) => q.opacity - p.opacity)[0];
    expect(target, 'the scene reports no visible box with a join (snapshot, V8)').toBeDefined();
    pointerTo(el, target!.x + target!.w / 2, target!.y + target!.h / 2);
    await tick(fixture, 50);
    const s = snap(fixture) as SceneSnapshot;
    const hovered = s.boxes.filter((b) => b.hover);
    expect(hovered.map((b) => b.id), 'not exactly one box is hovered under the pointer').toHaveLength(1);
    const h = hovered[0]!.id;
    const lines = s.lines.filter((l) => touches(l.key, h)), ends = new Set(lines.flatMap((l) => [l.a, l.b]).filter((id) => id !== h));
    expect(lines.length, 'the hovered box has no joined line in the report').toBeGreaterThan(0);
    expect(hovered[0]!.border, 'the hovered box has no 2 px border').toBe(2);
    for (const b of s.boxes.filter((x) => ends.has(x.id))) expect(b.border, `${b.id}: a box joined to the hovered one has no 1 px border`).toBe(1);
    const was = new Map(before!.boxes.map((b) => [b.id, b.opacity] as const));
    for (const b of s.boxes.filter((x) => x.id !== h && !ends.has(x.id))) {
      expect(b.border, `${b.id}: a box not joined to the hovered one has a border`).toBe(0);
      expect(b.opacity, `${b.id}: a box not joined to the hovered one is not faded to 0.82 of its opacity`).toBeCloseTo(was.get(b.id)! * HOVER_FADE, 4);
    }
    const want = Math.max(REST_LINE_PX * HOVER_LINE_FACTOR, HOVER_LINE_MIN_PX);
    for (const l of lines) {
      expect(l.colour, `${l.key}: a line joined to the hovered box is not in the hover colour`).toBe('hover');
      expect(l.width, `${l.key}: a line joined to the hovered box is not 1.25x rest width and at least 1.6 px`).toBeCloseTo(want, 3);
      expect(l.opacity, `${l.key}: a line joined to the hovered box is drawn under opacity 0.9`).toBeGreaterThanOrEqual(HOVER_LINE_MIN_OPACITY);
    }
    for (const l of s.lines.filter((x) => !touches(x.key, h))) expect(l.colour, `${l.key}: a line not joined to the hovered box took the hover colour`).not.toBe('hover');
  });
});

describe('painter: dispose (V1)', () => {
  it('dispose removes the context-lost listener before it calls WEBGL_lose_context, and a lost event after it tells no one', async () => {
    // imported here through a computed name (vite resolves a literal one when it collects the file), so the cases above run and fail for their
    // own rules while the painter module does not exist yet
    const name = './painter';
    const { createScenePainter } = (await import(/* @vite-ignore */ name)) as {
      createScenePainter: (canvas: HTMLCanvasElement, onContextLost: () => void) => { draw(frame: unknown): void; resize(view: { width: number; height: number }, ratio: number): void; dispose(): void };
    };
    const order: string[] = [];
    const rec = new GlRecord();
    rec.extensions.set('WEBGL_lose_context', { loseContext: () => order.push('loseContext') });
    const canvas = document.createElement('canvas');
    vi.spyOn(canvas, 'getContext').mockImplementation(((id: string) => (id === 'webgl2' ? fakeGl(rec) : null)) as never);
    const add = canvas.addEventListener.bind(canvas), remove = canvas.removeEventListener.bind(canvas);
    vi.spyOn(canvas, 'addEventListener').mockImplementation(((type: string, l: EventListener, o?: unknown) => { order.push(`add ${type}`); add(type, l, o as boolean); }) as never);
    vi.spyOn(canvas, 'removeEventListener').mockImplementation(((type: string, l: EventListener, o?: unknown) => { order.push(`remove ${type}`); remove(type, l, o as boolean); }) as never);
    const lost = vi.fn();
    const painter = createScenePainter(canvas, lost);
    painter.resize({ width: 640, height: 400 }, 1);
    painter.dispose();
    const removed = order.indexOf('remove webglcontextlost'), lose = order.indexOf('loseContext');
    expect(order, 'the painter never listened for a lost context').toContain('add webglcontextlost');
    expect(removed, 'dispose did not remove the context-lost listener').toBeGreaterThanOrEqual(0);
    expect(lose, 'dispose did not lose its context').toBeGreaterThanOrEqual(0);
    expect(removed, 'dispose lost the context before it removed the listener: a false lost state').toBeLessThan(lose);
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    expect(lost, 'a lost event after dispose was told').not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
