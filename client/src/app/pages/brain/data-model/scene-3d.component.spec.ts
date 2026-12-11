/**
 * The 3D scene draws the types as the green-lit mockup draws them before any selection or camera move (D-96, Q-1053, row C2): glass boxes that
 * face the camera, farther ones smaller and dimmer, one straight line per pair with its count at its middle and its ends on the drawn boxes, the
 * kind boxes dashed in their colours, and the empty kinds on the shelf.
 *
 * jsdom draws nothing, so the scene's geometry is read from what it writes on each element: a box's screen centre, drawn size, depth, scale and
 * opacity, a line's two ends, and the transforms of the world and of each box.
 */
import { TestBed, ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel, LONELY_TYPE } from './er-model.fixture';
import { kindId } from './er-scene-model';
import { YFLOWS_MODEL } from '../../../core/diagram-layout/yflows-model.fixture';
import { rotateToView } from '../../../core/diagram-layout';

const VIEW_W = 1280, VIEW_H = 760;
let restore: (() => void) | null = null;

/** The scene element measures VIEW_W x VIEW_H (jsdom lays nothing out). */
function stubSize(w: number, h: number): void {
  // jsdom defines both on Element.prototype; the stubs shadow them on HTMLElement.prototype and are deleted again after each test.
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  Object.defineProperty(proto, 'clientWidth', { configurable: true, get() { return (this as HTMLElement).classList?.contains('scene') ? w : 0; } });
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get() { return (this as HTMLElement).classList?.contains('scene') ? h : 0; } });
  restore = () => { delete proto['clientWidth']; delete proto['clientHeight']; };
}

function mount(): { fixture: ComponentFixture<Scene3dComponent>; el: HTMLElement } {
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', yflowsErModel());
  fixture.detectChanges();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

const num = (e: Element, k: string): number => Number((e as HTMLElement).dataset[k]);
const cards = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('.world .card')];
const cardOf = (el: HTMLElement, id: string): HTMLElement => cards(el).find((c) => c.dataset['node'] === id)!;

type M3 = number[][];
const mul = (a: M3, b: M3): M3 => a.map((r) => b[0]!.map((_, j) => r.reduce((s, v, k) => s + v * b[k]![j]!, 0)));
const RAD = Math.PI / 180;
const rotX = (d: number): M3 => { const c = Math.cos(d * RAD), s = Math.sin(d * RAD); return [[1, 0, 0], [0, c, -s], [0, s, c]]; };
const rotY = (d: number): M3 => { const c = Math.cos(d * RAD), s = Math.sin(d * RAD); return [[c, 0, s], [0, 1, 0], [-s, 0, c]]; };
/** The rotation a CSS transform string applies, from its rotateX/rotateY functions in order (translations and uniform scales do not turn anything). */
function rotationOf(transform: string): M3 {
  let m: M3 = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (const [, axis, deg] of transform.matchAll(/rotate([XY])\((-?[\d.]+)deg\)/g)) m = mul(m, axis === 'X' ? rotX(Number(deg)) : rotY(Number(deg)));
  return m;
}

describe('the 3D scene (C2)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); stubSize(VIEW_W, VIEW_H); });
  afterEach(() => { restore?.(); restore = null; });

  it('draws every type in the cloud as a box, and every box faces the camera: the box turns back exactly what the camera turned', () => {
    const { el } = mount();
    const world = el.querySelector<HTMLElement>('.world')!;
    expect(Math.abs(Number(world.dataset['turn'])), 'the opening view is not turned').toBeGreaterThanOrEqual(10);
    const drawn = cards(el).filter((c) => c.dataset['type']).map((c) => c.dataset['type']);
    expect(new Set(drawn)).toEqual(new Set(YFLOWS_MODEL.names));
    const camera = rotationOf(world.style.transform);
    for (const c of cards(el)) {
      const seen = mul(camera, rotationOf(c.style.transform));
      seen.forEach((row, i) => row.forEach((v, j) => expect(v, `${c.dataset['node']} is turned away from the camera`).toBeCloseTo(i === j ? 1 : 0, 6)));
      expect(c.querySelectorAll('.fc[data-face]').length, `${c.dataset['node']} is not a glass slab`).toBe(7);
    }
  });

  it('draws a farther box smaller and dimmer', () => {
    const { el } = mount();
    const boxes = cards(el).filter((c) => c.dataset['type']).sort((a, b) => num(a, 'depth') - num(b, 'depth'));
    expect(num(boxes[0]!, 'op'), 'the farthest box is not the dimmest').toBeLessThan(num(boxes[boxes.length - 1]!, 'op'));
    for (let i = 1; i < boxes.length; i++) {
      const far = boxes[i - 1]!, near = boxes[i]!;
      if (num(near, 'depth') === num(far, 'depth')) continue;
      expect(num(far, 's'), `${far.dataset['node']} is farther than ${near.dataset['node']} and not smaller`).toBeLessThan(num(near, 's'));
      expect(num(far, 'op'), `${far.dataset['node']} is farther than ${near.dataset['node']} and not dimmer`).toBeLessThanOrEqual(num(near, 'op'));
    }
  });

  it('draws one straight line per pair, its count at its middle, each end on the drawn box', () => {
    const { el } = mount();
    const traces = [...el.querySelectorAll<HTMLElement>('.trace:not(.self)')];
    const key = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const typePairs = new Set(YFLOWS_MODEL.pairs.filter(([a, b]) => a !== b).map(([a, b]) => key(a, b)));
    const drawnTypePairs = traces.filter((t) => !t.dataset['link']).map((t) => key(t.dataset['a']!, t.dataset['b']!));
    expect(drawnTypePairs.length, 'a pair has more than one line, or none').toBe(typePairs.size);
    expect(new Set(drawnTypePairs)).toEqual(typePairs);
    expect(traces.filter((t) => t.dataset['link']).length, 'a kind link has no line').toBe(3);
    const selfJoined = YFLOWS_MODEL.pairs.filter(([a, b]) => a === b).map(([a]) => a);
    for (const name of selfJoined) expect(cardOf(el, name).querySelector('.trace.self'), `${name} has no ring for its self-join`).not.toBeNull();
    const EPS = 0.6;
    for (const t of traces) {
      // by dataset, not a selector: a kind box's id holds a NUL, which a CSS attribute selector turns into another character
      const label = [...el.querySelectorAll<HTMLElement>('.lbl')].find((l) => l.dataset['pair'] === t.dataset['pair'])!;
      expect(label.textContent?.trim()).toBe(t.dataset['count']);
      expect(num(label, 'mx')).toBeCloseTo((num(t, 'x1') + num(t, 'x2')) / 2, 1);
      expect(num(label, 'my')).toBeCloseTo((num(t, 'y1') + num(t, 'y2')) / 2, 1);
      for (const [end, id] of [['1', t.dataset['a']!], ['2', t.dataset['b']!]] as const) {
        const box = cardOf(el, id), x = num(t, 'x' + end), y = num(t, 'y' + end);
        const dx = Math.abs(x - num(box, 'sx')) - num(box, 'w') / 2, dy = Math.abs(y - num(box, 'sy')) - num(box, 'h') / 2;
        expect(Math.max(dx, dy), `the line ${t.dataset['pair']} does not end on the drawn box ${id}`).toBeLessThan(EPS);
        expect(Math.max(dx, dy), `the line ${t.dataset['pair']} ends inside the drawn box ${id}`).toBeGreaterThan(-EPS);
      }
    }
  });

  it('draws the Memories and Files boxes dashed in their colours, and puts the empty kind and the empty type with no join on the shelf', () => {
    const { fixture, el } = mount();
    const facts = el.querySelector<HTMLElement>('.card.kindbox[data-kind="facts"]'), files = el.querySelector<HTMLElement>('.card.kindbox[data-kind="files"]');
    expect(facts?.style.getPropertyValue('--kc')).toBe('var(--kind-facts)');
    expect(files?.style.getPropertyValue('--kc')).toBe('var(--kind-files)');
    for (const box of [facts!, files!]) expect(getComputedStyle(box.querySelector('.fc[data-face="front"]')!).borderTopStyle).toBe('dashed');
    expect(el.querySelector('.card[data-kind="chrono"]'), 'the empty kind is drawn in the cloud').toBeNull();
    expect(cardOf(el, LONELY_TYPE), 'the empty type is drawn in the cloud').toBeUndefined();
    const toggle = el.querySelector<HTMLButtonElement>('.shelf .shelf-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const chips = [...el.querySelectorAll<HTMLElement>('.shelf .shelf-chip')].map((c) => c.dataset['node']);
    expect(chips.sort()).toEqual([kindId('chrono'), LONELY_TYPE].sort());
  });

  it('draws the lines in depth order with the boxes: a line whose ends are both farther than a box is drawn below that box', () => {
    const { el } = mount();
    const world = el.querySelector<HTMLElement>('.world')!;
    const cam = { turn: Number(world.dataset['turn']), tilt: Number(world.dataset['tilt']) };
    /** The view depth of a line's middle as its transform places it in the world (the translation of its matrix3d). */
    const depthOf = (t: HTMLElement): number => {
      const m = /matrix3d\(([^)]*)\)/.exec(t.style.transform);
      if (!m) return NaN;
      const v = m[1]!.split(',').map(Number), TX = 12, TY = 13, TZ = 14;
      return rotateToView([v[TX]!, v[TY]!, v[TZ]!], cam.turn, cam.tilt)[2];
    };
    const boxes = cards(el).filter((c) => c.dataset['type']);
    let checked = 0;
    for (const t of [...el.querySelectorAll<HTMLElement>('.trace:not(.self)')].filter((x) => x.dataset['hidden'] !== '1')) {
      // a line runs on the segment between its two boxes' centres, so it lies wholly between their depths
      const far = Math.max(num(cardOf(el, t.dataset['a']!), 'depth'), num(cardOf(el, t.dataset['b']!), 'depth'));
      for (const b of boxes) {
        if (b.dataset['node'] === t.dataset['a'] || b.dataset['node'] === t.dataset['b'] || !(far < num(b, 'depth'))) continue;
        checked++;
        // one 3D space draws the nearer element on top: the line must stand in the world with the boxes, at its own depth
        expect(world.contains(t), `the line ${t.dataset['pair']} is drawn over the scene, not in its depth`).toBe(true);
        expect(depthOf(t), `the line ${t.dataset['pair']} stands nearer than ${b.dataset['node']}, though both its ends are farther`).toBeLessThan(num(b, 'depth'));
      }
    }
    expect(checked, 'no line lies wholly behind a box in the opening view').toBeGreaterThan(0);
  });
});
