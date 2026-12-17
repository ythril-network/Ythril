/**
 * The 3D scene draws the types as the green-lit mockup draws them before any selection or camera move (D-96, Q-1053, row C2): glass boxes that
 * face the camera, farther ones smaller and dimmer, one straight line per pair with its count at its middle and its ends on the drawn boxes, the
 * kind boxes dashed in their colours, and the empty kinds on the shelf.
 *
 * The scene draws on one WebGL2 canvas (Q-1118), so its geometry is read from what it reports: the test hook's items (a box's screen centre,
 * drawn size, depth, scale and opacity, a line's two ends and its count's place) and the numeric frame it hands the painter (each box's quads with
 * their corners, each line's pieces and counts with their depths).
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { LONELY_TYPE } from './er-model.fixture';
import { kindId } from './er-scene-model';
import { YFLOWS_MODEL } from '../../../core/diagram-layout/yflows-model.fixture';
import { BOX_KIND, FACE_FRONT, FACE_PLANE, FACE_SIDE, type SceneFrame } from './scene-gl/painter';
import { VIEW_H, VIEW_W, camOf, cardOf, cards, frameOf, mountScene, num, stubMotion, stubSceneSize, traces } from './scene-test-harness';

const undo: (() => void)[] = [];

/** The frame's index of box `id`; -1 when it is not drawn. */
const boxAt = (f: SceneFrame, id: string): number => f.boxIds.indexOf(id);
/** The front face's four corners of frame box `b`: screen x, y and depth each, in corner order (0,0), (1,0), (0,1), (1,1). */
const frontOf = (f: SceneFrame, b: number): number[][] => [0, 1, 2, 3].map((k) => [0, 1, 2].map((j) => f.boxes.front[b * 12 + k * 3 + j]!));
/** The kind code the frame gives a kind box (painter.ts FrameBoxes: 1 facts, 2 chrono, 3 files). */
const KIND_CODE: Record<string, number> = { facts: 1, chrono: 2, files: 3 };

describe('the 3D scene (C2)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('draws every type in the cloud as a box, and every box faces the camera: its front is a screen rectangle at one depth', () => {
    const { fixture, el } = mountScene();
    expect(Math.abs(camOf(el).turn), 'the opening view is not turned').toBeGreaterThanOrEqual(10);
    const drawn = cards(el).filter((c) => c.dataset['type']).map((c) => c.dataset['type']);
    expect(new Set(drawn)).toEqual(new Set(YFLOWS_MODEL.names));
    const f = frameOf(fixture);
    let checked = 0, sided = 0;
    for (const c of cards(el)) {
      const id = c.dataset['node']!, b = boxAt(f, id);
      expect(b, `${id} is not in the drawn frame`).toBeGreaterThanOrEqual(0);
      const [p00, p10, p01, p11] = frontOf(f, b);
      // turned back exactly what the camera turned: the front's edges run along the screen's axes and the whole face stands at one depth
      expect(p10![1], `${id} is turned away from the camera`).toBeCloseTo(p00![1]!, 3);
      expect(p11![1], `${id} is turned away from the camera`).toBeCloseTo(p01![1]!, 3);
      expect(p01![0], `${id} is turned away from the camera`).toBeCloseTo(p00![0]!, 3);
      expect(p11![0], `${id} is turned away from the camera`).toBeCloseTo(p10![0]!, 3);
      for (const p of [p10!, p01!, p11!]) expect(p[2], `${id} is turned away from the camera`).toBeCloseTo(p00![2]!, 3);
      // a glass slab: a front glass and the body plane behind it, and the sides the view sees (a box seen straight on shows none)
      const parts: number[] = [];
      for (let i = f.boxes.first[b]!; i < f.boxes.end[b]!; i++) parts.push(f.quads.part[i]!);
      expect(parts.filter((p) => p === FACE_FRONT).length, `${id} is not a glass slab: no front glass`).toBe(1);
      expect(parts.filter((p) => p === FACE_PLANE).length, `${id} is not a glass slab: no body`).toBe(1);
      if (parts.some((p) => p === FACE_SIDE)) sided++;
      checked++;
    }
    expect(checked, 'no box was checked').toBeGreaterThan(YFLOWS_MODEL.names.length - 1);
    expect(sided, 'no box shows a side: the boxes are drawn flat, not as slabs').toBeGreaterThan(checked / 2);
  });

  it('draws a farther box smaller and dimmer', () => {
    const { el } = mountScene();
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
    const { fixture, el } = mountScene();
    const lines = traces(el);
    const key = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const typePairs = new Set(YFLOWS_MODEL.pairs.filter(([a, b]) => a !== b).map(([a, b]) => key(a, b)));
    const drawnTypePairs = lines.filter((t) => !t.dataset['link']).map((t) => key(t.dataset['a']!, t.dataset['b']!));
    expect(drawnTypePairs.length, 'a pair has more than one line, or none').toBe(typePairs.size);
    expect(new Set(drawnTypePairs)).toEqual(typePairs);
    expect(lines.filter((t) => t.dataset['link']).length, 'a kind link has no line').toBe(3);
    const f = frameOf(fixture);
    const selfJoined = YFLOWS_MODEL.pairs.filter(([a, b]) => a === b).map(([a]) => a);
    expect(selfJoined.length, 'the model has no self-join to check').toBeGreaterThan(0);
    for (const name of selfJoined) {
      expect(num(cardOf(el, name), 'self'), `${name} has no ring for its self-join`).toBeGreaterThan(0);
      const b = boxAt(f, name), parts: number[] = [];
      for (let i = f.boxes.first[b]!; i < f.boxes.end[b]!; i++) parts.push(f.quads.part[i]!);
      expect(parts.some((p) => p !== FACE_FRONT && p !== FACE_PLANE && p !== FACE_SIDE), `${name} has no ring for its self-join in the drawn frame`).toBe(true);
    }
    const EPS = 0.6;
    // a pair whose two boxes touch has no room for a line: the hook lists it as hidden, and the frame holds nothing of it
    const hidden = lines.filter((t) => t.dataset['hidden'] === '1');
    for (const t of hidden) expect(f.lineKeys.indexOf(t.dataset['pair']!), `the hidden line ${t.dataset['pair']} is in the drawn frame`).toBe(-1);
    expect(hidden.length, 'premise: every line is hidden, so none was checked').toBeLessThan(lines.length);
    for (const t of lines.filter((x) => x.dataset['hidden'] !== '1')) {
      // by dataset, not a selector: a kind box's id holds a NUL, which a CSS attribute selector turns into another character
      const li = f.lineKeys.indexOf(t.dataset['pair']!);
      expect(li, `the line ${t.dataset['pair']} is not in the drawn frame`).toBeGreaterThanOrEqual(0);
      let at = -1;
      for (let k = 0; k < f.counts.count; k++) if (f.counts.line[k] === li) at = k;
      expect(at, `the line ${t.dataset['pair']} has no count`).toBeGreaterThanOrEqual(0);
      expect(String(f.counts.value[at])).toBe(t.dataset['count']);
      // at the line's middle in the volume, projected: within a pixel of the middle of its drawn ends (perspective moves it by less)
      expect(Math.abs(f.counts.at[at * 3]! - (num(t, 'x1') + num(t, 'x2')) / 2), `the count of ${t.dataset['pair']} is off its middle`).toBeLessThan(1);
      expect(Math.abs(f.counts.at[at * 3 + 1]! - (num(t, 'y1') + num(t, 'y2')) / 2), `the count of ${t.dataset['pair']} is off its middle`).toBeLessThan(1);
      for (const [end, id] of [['1', t.dataset['a']!], ['2', t.dataset['b']!]] as const) {
        const box = cardOf(el, id), x = num(t, 'x' + end), y = num(t, 'y' + end);
        // against the front face as it is drawn (a half depth nearer than the middle plane, so larger and shifted outward from the centre: D2-4), not the middle plane's rectangle
        const fw = num(box, 'faceW'), fh = num(box, 'faceH');
        const dx = Math.abs(x - (num(box, 'faceX') + fw / 2)) - fw / 2, dy = Math.abs(y - (num(box, 'faceY') + fh / 2)) - fh / 2;
        expect(Math.max(dx, dy), `the line ${t.dataset['pair']} does not end on the drawn box ${id}`).toBeLessThan(EPS);
        expect(Math.max(dx, dy), `the line ${t.dataset['pair']} ends inside the drawn box ${id}`).toBeGreaterThan(-EPS);
      }
    }
  });

  it('draws the Memories and Files boxes dashed in their colours, and puts the empty kind and the empty type with no join on the shelf', () => {
    const { fixture, el } = mountScene();
    const f = frameOf(fixture);
    for (const kind of ['facts', 'files']) {
      const b = boxAt(f, kindId(kind as 'facts' | 'files'));
      expect(b, `the ${kind} box is not drawn`).toBeGreaterThanOrEqual(0);
      // the painter draws a kind box's front dashed, in the kind's colour token (--kind-facts, --kind-files), from these two numbers
      expect(f.boxes.state[b]! & BOX_KIND, `the ${kind} box is not drawn as a dashed kind box`).toBe(BOX_KIND);
      expect(f.boxes.kind[b], `the ${kind} box is not drawn in its colour`).toBe(KIND_CODE[kind]);
    }
    expect(cards(el).find((c) => c.dataset['kind'] === 'chrono'), 'the empty kind is drawn in the cloud').toBeUndefined();
    expect(boxAt(f, kindId('chrono')), 'the empty kind is drawn in the cloud').toBe(-1);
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
    const { fixture, el } = mountScene();
    const f = frameOf(fixture);
    const boxes = cards(el).filter((c) => c.dataset['type']);
    let checked = 0;
    for (const t of traces(el).filter((x) => x.dataset['hidden'] !== '1')) {
      // a line runs on the segment between its two boxes' centres, so it lies wholly between their depths
      // (the hook's depth is the view depth, larger nearer)
      const far = Math.max(num(cardOf(el, t.dataset['a']!), 'depth'), num(cardOf(el, t.dataset['b']!), 'depth'));
      const li = f.lineKeys.indexOf(t.dataset['pair']!);
      for (const b of boxes) {
        if (b.dataset['node'] === t.dataset['a'] || b.dataset['node'] === t.dataset['b'] || !(far < num(b, 'depth'))) continue;
        const front = frontOf(f, boxAt(f, b.dataset['node']!))[0]![2]!;
        // one depth buffer draws the nearer piece on top: every piece of the line stands farther from the viewer than the box's front
        let pieces = 0;
        for (let s = 0; s < f.segments.count; s++) {
          if (f.segments.owner[s] !== li) continue;
          pieces++;
          const ad = f.segments.ends[s * 6 + 2]!, bd = f.segments.ends[s * 6 + 5]!;
          expect(Math.min(ad, bd), `the line ${t.dataset['pair']} stands nearer than ${b.dataset['node']}, though both its ends are farther`).toBeGreaterThan(front);
        }
        expect(pieces, `the line ${t.dataset['pair']} is not drawn in the scene's depth`).toBeGreaterThan(0);
        checked++;
      }
    }
    expect(checked, 'no line lies wholly behind a box in the opening view').toBeGreaterThan(0);
  });
});
