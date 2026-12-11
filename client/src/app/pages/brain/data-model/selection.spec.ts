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
import { cloudOf } from './scene-geometry';
import { kindId, type SceneNode } from './er-scene-model';
import { longestPieceOf, selectionOfBox } from './selection';
import { SCENE_3D_STYLES } from './scene-3d.styles';
import { VIEW, VIEW_H, VIEW_W, camOf, cardOf, cards, expectedScene, mountScene, num, pointOf, stubMotion, stubSceneSize, traceOf, traces } from './scene-test-harness';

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
function expectRouted(el: HTMLElement, keys: readonly string[]): void {
  const routed = traces(el).filter((t) => t.dataset['route'] === '1').map((t) => t.dataset['pair']).sort();
  expect(routed, 'the lines on the plane are not the routed ones').toEqual([...keys].sort());
  for (const k of keys) {
    const t = traceOf(el, k), pts = JSON.parse(t.dataset['pts']!) as [number, number][];
    // an opacity on the route's holder makes the browser flatten its pieces into the holder's plane (seen in Edge: the route drawn as slanted dashes)
    expect(t.style.opacity, `${k}'s holder carries an opacity, which flattens its pieces`).toBe('');
    expect(t.querySelectorAll('.seg').length, `${k} draws a piece per segment`).toBe(pts.length - 1);
    expect(pts.length, `${k} is a straight line, not a route`).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < pts.length; i++) {
      const [x0, y0] = pts[i - 1]!, [x1, y1] = pts[i]!;
      expect(Math.min(Math.abs(x1 - x0), Math.abs(y1 - y0)), `${k} has a slanted piece`).toBeLessThan(AXIS_SLACK);
    }
    for (const [p, id] of [[pts[0]!, t.dataset['a']!], [pts[pts.length - 1]!, t.dataset['b']!]] as const) {
      const box = cardOf(el, id), dx = Math.abs(p[0] - num(box, 'sx')) - num(box, 'w') / 2, dy = Math.abs(p[1] - num(box, 'sy')) - num(box, 'h') / 2;
      expect(Math.abs(Math.max(dx, dy)), `${k} does not end on the drawn box ${id}`).toBeLessThan(END_SLACK);
    }
  }
}

describe('the selection (C4)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('a click on a box selects it: its neighbours stand on the focus plane and the lines among them are routed', () => {
    const { fixture, el } = mountScene();
    cardOf(el, PICK).click();
    fixture.detectChanges();
    const { plan, routed } = planOf({ kind: 'type', name: PICK });
    expect(cardOf(el, PICK).classList.contains('sel'), 'the box is not marked selected').toBe(true);
    expectAt(el, plan.positions);
    const c = camOf(el);
    expect(c.turn).toBeCloseTo(plan.camera.turn, ANGLE_DIGITS);
    expect(c.tilt).toBeCloseTo(plan.camera.tilt, ANGLE_DIGITS);
    expect(c.zoom).toBeCloseTo(plan.zoom, ZOOM_DIGITS);
    expectRouted(el, routed.edges.map((e) => e.key));
  });

  it('a click on a line selects it: its two boxes stand on the plane side by side with their neighbours, the lines routed', () => {
    const { fixture, el } = mountScene();
    const line = traces(el).find((t) => !t.dataset['link'] && t.dataset['hidden'] !== '1' && (t.dataset['a'] === PICK || t.dataset['b'] === PICK))!;
    line.click();
    fixture.detectChanges();
    const { plan, routed } = planOf({ kind: 'pair', a: line.dataset['a']!, b: line.dataset['b']! });
    expectAt(el, plan.positions);
    expectRouted(el, routed.edges.map((e) => e.key));
  });

  it('the selected box\'s lines and their counts are drawn in the accent colour, and no other line is', () => {
    const { fixture, el } = mountScene();
    cardOf(el, PICK).click();
    fixture.detectChanges();
    const mine = traces(el).filter((t) => t.dataset['a'] === PICK || t.dataset['b'] === PICK).map((t) => t.dataset['pair']).sort();
    expect(mine.length, 'the picked type has no lines').toBeGreaterThan(1);
    expect(traces(el).filter((t) => t.classList.contains('focused')).map((t) => t.dataset['pair']).sort(), 'the accented lines are not the selection\'s').toEqual(mine);
    const labels = [...el.querySelectorAll<HTMLElement>('.lbl.focused')].map((l) => l.dataset['pair']).sort();
    expect(labels, 'the accented counts are not the selection\'s lines\'').toEqual(mine);
    // the accent wins over a kind link's own colour: its rule comes after the link colours in the scene's styles
    const css = SCENE_3D_STYLES.replace(/\s+/g, ' ');
    const accent = css.indexOf('.trace.focused { --lc: var(--accent); }'), link = css.lastIndexOf('.trace[data-link=');
    expect(accent, 'no rule draws a selected line in the accent colour').toBeGreaterThan(-1);
    expect(accent, 'a kind link\'s colour overrides the accent').toBeGreaterThan(link);
  });

  it('the selection sits within 2 px of the scene centre, and every box on the plane inside the margin', () => {
    const { fixture, el } = mountScene();
    cardOf(el, PICK).click();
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
    cardOf(el, PICK).click();
    fixture.detectChanges();
    expect(traces(el).some((t) => t.dataset['route'] === '1'), 'nothing was routed to clear').toBe(true);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    fixture.detectChanges();
    const { home } = expectedScene();
    expectAt(el, home);
    expect(traces(el).filter((t) => t.dataset['route'] === '1').map((t) => t.dataset['pair']), 'a routed line stayed').toEqual([]);
    expect(cards(el).some((c) => c.classList.contains('sel')), 'a box stayed selected').toBe(false);
  });

  it('a click on empty space clears the selection', () => {
    const { fixture, el } = mountScene();
    cardOf(el, PICK).click();
    fixture.detectChanges();
    expect(cardOf(el, PICK).classList.contains('sel'), 'nothing was selected to clear').toBe(true);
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
      ...cards(el).map((c) => [{ ...c.dataset }, c.getAttribute('style'), c.className.replace(/\bend\b/, '').trim()]),
      ...traces(el).map((t) => [{ ...t.dataset }, t.getAttribute('style')]),
      camOf(el),
    ]);
    const line = traces(el).find((t) => !t.dataset['link'] && t.dataset['hidden'] !== '1')!;
    const before = snapshot();
    line.dispatchEvent(new MouseEvent('pointerenter'));
    fixture.detectChanges();
    const ends = cards(el).filter((c) => c.classList.contains('end')).map((c) => c.dataset['node']).sort();
    expect(ends, 'the outlined boxes are not the line\'s two ends').toEqual([line.dataset['a'], line.dataset['b']].sort());
    expect(snapshot(), 'hovering changed more than the outline').toBe(before);
    line.dispatchEvent(new MouseEvent('pointerleave'));
    fixture.detectChanges();
    expect(cards(el).filter((c) => c.classList.contains('end')).length, 'the outline stayed after the pointer left').toBe(0);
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
