/**
 * Selecting a type or a line brings its neighbourhood forward, as the green-lit mockup does (D-96, Q-1055, row C4): a click on a box or a line
 * selects it, its neighbours move onto the focus plane the layout engine computes and the lines among them are routed by the engine's router;
 * the selection sits at the scene's centre with every plane box inside the margin; Escape or a click on empty space clears it and the straight
 * lines come back; hovering a line outlines its two ends and changes nothing else.
 *
 * Reduced motion is asked for, so every move lands at once and is read straight after the click.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { DEFAULT_FOCUS_LOOK, focusPlane, routeFocusPlane, type FocusSelection } from '../../../core/diagram-layout';
import { BOX_W, LOOK } from './look-defaults';
import { towards } from './camera';
import { cloudOf } from './scene-geometry';
import { kindId, type SceneNode } from './er-scene-model';
import { longestPieceOf, selectionOfBox } from './selection';
import { frontRect } from './scene-gl/scene-looks';
import { VIEW, VIEW_H, VIEW_W, atOf, camOf, cardOf, cards, clickBox, clickLine, expectedScene, frameOf, hoverAt, mountScene, num, pointOf, stubMotion, stubSceneSize, traceOf, traces } from './scene-test-harness';
import type { ComponentFixture } from '@angular/core/testing';
import type { Scene3dComponent } from './scene-3d.component';

const undo: (() => void)[] = [];
/** A position as written (one digit) is within this of the plan's, px; the selection within this of the scene centre, px; an end within this of its box. */
const POS_SLACK = 0.11, CENTRE_SLACK = 2, END_SLACK = 2, AXIS_SLACK = 0.5;
const ANGLE_DIGITS = 2, ZOOM_DIGITS = 3;
const PERCENT = 100;
/** The type the specs select: it has neighbours on both sides in the y-flows model. */
const PICK = 'Phase';

function planOf(selection: FocusSelection) {
  const { scene, home } = expectedScene();
  const cloud = cloudOf(scene);
  const pairs = scene.pairs.filter((p) => !p.self).map((p) => [p.a, p.b] as const);
  const plan = focusPlane({
    homes: home, heights: new Map(cloud.map((n) => [n.id, n.height])), pairs, selection, view: VIEW, cardWidth: BOX_W,
    look: { depth: LOOK.depth, textFloor: LOOK.textFloor, perspective: LOOK.perspective },
  });
  return { plan, routed: routeFocusPlane(plan, pairs), home };
}

function expectAt(el: HTMLElement, positions: ReadonlyMap<string, readonly number[]>): void {
  for (const [id, p] of positions) {
    const card = cardOf(el, id);
    if (!card) continue;
    const at = pointOf(card);
    at.forEach((v, k) => expect(Math.abs(v - p[k]!), `${id} is not where the plan puts it`).toBeLessThan(POS_SLACK));
  }
}

/** Every routed line: right-angled on the screen, each end on the drawn box it belongs to. */
function expectRouted(fixture: ComponentFixture<Scene3dComponent>, el: HTMLElement, keys: readonly string[]): void {
  const f = frameOf(fixture);
  const routed = traces(el).filter((t) => t.dataset['route'] === '1').map((t) => t.dataset['pair']).sort();
  expect(routed, 'the lines on the plane are not the routed ones').toEqual([...keys].sort());
  for (const k of keys) {
    const t = traceOf(el, k), pts = JSON.parse(t.dataset['pts']!) as [number, number][];
    // every segment of the route is drawn as a piece of its own on the canvas, none flattened or merged away
    const li = f.lineKeys.indexOf(k);
    let pieces = 0;
    for (let s = 0; s < f.segments.count; s++) if (f.segments.owner[s] === li) pieces++;
    expect(pieces, `${k} draws a piece per segment`).toBe(pts.length - 1);
    expect(pts.length, `${k} is a straight line, not a route`).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1]!, [x1, y1] = pts[i]!;
      expect(Math.min(Math.abs(x1 - x0), Math.abs(y1 - y0)), `${k} has a slanted piece`).toBeLessThan(AXIS_SLACK);
    }
    for (const [p, id] of [[pts[0]!, t.dataset['a']!], [pts[pts.length - 1]!, t.dataset['b']!]] as const) {
      // the front face the painter draws, a half depth nearer than the box's middle plane (D3-5), not the middle plane's rectangle
      const r = frontRect(f, f.boxIds.indexOf(id)), dx = Math.abs(p[0] - (r.x + r.w / 2)) - r.w / 2, dy = Math.abs(p[1] - (r.y + r.h / 2)) - r.h / 2;
      expect(Math.abs(Math.max(dx, dy)), `${k} does not end on the drawn box ${id}`).toBeLessThan(END_SLACK);
    }
  }
}

describe('the selection (C4)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('a click on a box selects it: its neighbours stand on the focus plane and the lines among them are routed', () => {
    const { fixture, el } = mountScene();
    clickBox(el, PICK);
    fixture.detectChanges();
    const { plan, routed } = planOf({ kind: 'type', name: PICK });
    expect(cardOf(el, PICK).dataset['sel'], 'the box is not marked selected').toBe('1');
    expectAt(el, plan.positions);
    const c = camOf(el);
    // the camera keeps unwrapped angles and a move reaches the plan's by the shorter way round (`towards`, camera.ts), so the turn is the plan's
    // up to whole turns: the equivalent of the plan's angles nearest the camera's own must be the camera's
    const target = towards(c, { ...c, turn: plan.camera.turn, tilt: plan.camera.tilt });
    expect(c.turn).toBeCloseTo(target.turn, ANGLE_DIGITS);
    expect(c.tilt).toBeCloseTo(target.tilt, ANGLE_DIGITS);
    expect(c.zoom).toBeCloseTo(plan.zoom, ZOOM_DIGITS);
    expectRouted(fixture, el, routed.edges.map((e) => e.key));
  });

  it('a click on a line selects it: its two boxes stand on the plane side by side with their neighbours, the lines routed', () => {
    const { fixture, el } = mountScene();
    const line = traces(el).find((t) => !t.dataset['link'] && t.dataset['hidden'] !== '1' && (t.dataset['a'] === PICK || t.dataset['b'] === PICK))!;
    clickLine(el, line.dataset['pair']!);
    fixture.detectChanges();
    const { plan, routed } = planOf({ kind: 'pair', a: line.dataset['a']!, b: line.dataset['b']! });
    expectAt(el, plan.positions);
    expectRouted(fixture, el, routed.edges.map((e) => e.key));
  });

  it('the selected box\'s lines and their counts are drawn in the accent colour, and no other line is', () => {
    const { fixture, el } = mountScene();
    clickBox(el, PICK);
    fixture.detectChanges();
    const mine = traces(el).filter((t) => t.dataset['a'] === PICK || t.dataset['b'] === PICK).map((t) => t.dataset['pair']).sort();
    expect(mine.length, 'the picked type has no lines').toBeGreaterThan(1);
    expect(traces(el).filter((t) => t.dataset['focused'] === '1').map((t) => t.dataset['pair']).sort(), 'the accented lines are not the selection\'s').toEqual(mine);
    // the painter draws a line and its count in the colour the line's look names; the accent wins over a kind link's own colour
    const looks = (fixture.componentInstance as unknown as { snapshot(): { lines: { key: string; colour: string }[] } }).snapshot().lines;
    const accented = looks.filter((l) => l.colour === 'accent').map((l) => l.key).sort();
    expect(accented, 'the accented lines and counts are not the selection\'s lines\'').toEqual(mine);
    const links = traces(el).filter((t) => t.dataset['link']);
    expect(links.length, 'the model has no kind link to check the accent against').toBeGreaterThan(0);
    for (const t of links) if (mine.includes(t.dataset['pair'])) expect(accented, `the kind link ${t.dataset['pair']}'s colour overrides the accent`).toContain(t.dataset['pair']);
  });

  it('the selection sits within 2 px of the scene centre, and every box on the plane inside the margin', () => {
    const { fixture, el } = mountScene();
    clickBox(el, PICK);
    fixture.detectChanges();
    const sel = cardOf(el, PICK);
    expect(Math.abs(num(sel, 'sx') - VIEW_W / 2), 'the selection is off centre sideways').toBeLessThanOrEqual(CENTRE_SLACK);
    expect(Math.abs(num(sel, 'sy') - VIEW_H / 2), 'the selection is off centre up or down').toBeLessThanOrEqual(CENTRE_SLACK);
    const { plan } = planOf({ kind: 'type', name: PICK });
    const mx = (DEFAULT_FOCUS_LOOK.focusMargin / PERCENT) * VIEW_W, my = (DEFAULT_FOCUS_LOOK.focusMargin / PERCENT) * VIEW_H;
    expect(plan.neighbours.length, 'the picked type has no neighbours to check').toBeGreaterThan(1);
    for (const id of [PICK, ...plan.neighbours]) {
      const b = cardOf(el, id);
      expect(num(b, 'sx') - num(b, 'w') / 2, `${id} crosses the left margin`).toBeGreaterThanOrEqual(mx - AXIS_SLACK);
      expect(num(b, 'sx') + num(b, 'w') / 2, `${id} crosses the right margin`).toBeLessThanOrEqual(VIEW_W - mx + AXIS_SLACK);
      expect(num(b, 'sy') - num(b, 'h') / 2, `${id} crosses the top margin`).toBeGreaterThanOrEqual(my - AXIS_SLACK);
      expect(num(b, 'sy') + num(b, 'h') / 2, `${id} crosses the bottom margin`).toBeLessThanOrEqual(VIEW_H - my + AXIS_SLACK);
    }
  });

  it('Escape clears the selection: every box goes home and the straight lines come back', () => {
    const { fixture, el } = mountScene();
    clickBox(el, PICK);
    fixture.detectChanges();
    expect(traces(el).some((t) => t.dataset['route'] === '1'), 'nothing was routed to clear').toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    const { home } = expectedScene();
    expectAt(el, home);
    expect(traces(el).filter((t) => t.dataset['route'] === '1').map((t) => t.dataset['pair']), 'a routed line stayed').toEqual([]);
    expect(cards(el).some((c) => c.dataset['sel'] === '1'), 'a box stayed selected').toBe(false);
  });

  it('a click on empty space clears the selection', () => {
    const { fixture, el } = mountScene();
    clickBox(el, PICK);
    fixture.detectChanges();
    expect(cardOf(el, PICK).dataset['sel'], 'nothing was selected to clear').toBe('1');
    const scene = el.querySelector<HTMLElement>('.scene')!;
    scene.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
    scene.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
    fixture.detectChanges();
    expectAt(el, expectedScene().home);
    expect(traces(el).filter((t) => t.dataset['route'] === '1').length, 'a routed line stayed').toBe(0);
  });

  it('hovering a line outlines its two end boxes and changes nothing else', () => {
    const { fixture, el } = mountScene();
    const snapshot = (): string => JSON.stringify([
      ...cards(el).map((c) => { const { end: _end, ...rest } = c.dataset; return rest; }),
      ...traces(el).map((t) => { const { hover: _hover, ...rest } = t.dataset; return rest; }),
      camOf(el),
    ]);
    const line = traces(el).find((t) => !t.dataset['link'] && t.dataset['hidden'] !== '1')!;
    const before = snapshot();
    const [hx, hy] = atOf(line, `line ${line.dataset['pair']}`);
    hoverAt(el, hx, hy);
    fixture.detectChanges();
    expect(traceOf(el, line.dataset['pair']!).dataset['hover'], 'the pointer does not hover the line').toBe('1');
    const ends = cards(el).filter((c) => c.dataset['end'] === '1').map((c) => c.dataset['node']).sort();
    expect(ends, 'the outlined boxes are not the line\'s two ends').toEqual([line.dataset['a'], line.dataset['b']].sort());
    expect(snapshot(), 'hovering changed more than the outline').toBe(before);
    el.querySelector('canvas')!.dispatchEvent(new MouseEvent('pointerleave'));
    fixture.detectChanges();
    expect(cards(el).filter((c) => c.dataset['end'] === '1').length, 'the outline stayed after the pointer left').toBe(0);
  });
});

describe('where a line\'s count stands (longestPieceOf, shared by the 3D scene and the phone view)', () => {
  it('names the longest piece of a polyline, the first of equals', () => {
    expect(longestPieceOf([[0, 0], [10, 0], [10, 40], [20, 40]])).toBe(1);
    expect(longestPieceOf([[0, 0], [5, 0], [10, 0]])).toBe(0);
  });

  it('a polyline of one piece has it as its longest', () => {
    expect(longestPieceOf([[3, 4], [9, 12]])).toBe(0);
  });
});

describe('a box as a selection (selectionOfBox, shared by the 3D scene and the phone view)', () => {
  const box = (over: Partial<SceneNode>): SceneNode => ({ id: 'Phase', kind: 'type', count: 3, declared: true, props: [], more: 0, height: 44, ...over });

  it('a type box selects its type, by id', () => {
    expect(selectionOfBox(box({}))).toEqual({ kind: 'type', id: 'Phase' });
  });

  it('a kind box selects its kind, by key, never as a type', () => {
    expect(selectionOfBox(box({ id: kindId('files'), kind: 'kind', kindKey: 'files' }))).toEqual({ kind: 'record-kind', key: 'files' });
  });

  it('an endpoint box selects as a type, by id', () => {
    expect(selectionOfBox(box({ id: 'Elsewhere', kind: 'endpoint' }))).toEqual({ kind: 'type', id: 'Elsewhere' });
  });
});
