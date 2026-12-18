/**
 * The test hook gives each box's front-face rectangle and its name's height in px (Q-1118 D8, bench finding B3): the bench reads where the pencil
 * stands and how a kind's dashes run from the rectangle, and how readable a name is from its height.
 *
 * What it prevents: a bench that has nothing to read the pencil's place or a name's size from, so those rows are never measured.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { QUAD_FLOATS } from '../../../core/webgl2/frame-sizes';
import { FACE_PLANE, type SceneFrame } from './scene-gl/scene-frame';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BOX_W } from './look-defaults';
import { cards, mountScene, num, stubMotion, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';

/** The name's font size on a face, CSS px (face-texture.ts, FONT_NAME '600 13px'). */
const NAME_PX = 13;
const DIGITS = 2;

/** The width, CSS px, of the plane box `id`'s face is painted on (the frame's FACE_PLANE quad: its corners' spread across), read from the frame the painter was handed. */
function planeWidthOf(fixture: ComponentFixture<unknown>, id: string): number {
  const f = (fixture.componentInstance as unknown as { painting: { frame: SceneFrame } }).painting.frame, b = f.boxIds.indexOf(id);
  const q = [...Array(f.boxes.end[b]! - f.boxes.first[b]!).keys()].map((k) => f.boxes.first[b]! + k).find((i) => f.quads.part[i] === FACE_PLANE);
  expect(q, `${id}: the frame holds no plane quad`).not.toBeUndefined();
  const xs = [0, 3, 6, 9].map((o) => f.quads.corners[q! * QUAD_FLOATS + o]!);
  return Math.max(...xs) - Math.min(...xs);
}

describe('the hook gives each box its front face and its name height (D8, B3)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('each drawn box lists its face rectangle as the scene\'s snapshot reports it, and a name height that follows the face\'s scale', () => {
    const { fixture, el } = mountScene();
    const snap = (fixture.componentInstance as unknown as { snapshot(): { boxes: { id: string; x: number; y: number; w: number; h: number }[] } }).snapshot();
    const items = cards(el).filter((c) => c.dataset['visible'] === '1');
    expect(items.length, 'no drawn box in the hook').toBeGreaterThan(0);
    for (const item of items) {
      const id = item.dataset['node']!, b = snap.boxes.find((x) => x.id === id)!;
      const got = [num(item, 'faceX'), num(item, 'faceY'), num(item, 'faceW'), num(item, 'faceH')];
      expect(got, `${id}: the face rectangle in the hook`).toEqual([b.x, b.y, b.w, b.h].map((v) => expect.closeTo(v, DIGITS)));
      expect(num(item, 'nameH'), `${id}: the name's height`).toBeCloseTo(NAME_PX * planeWidthOf(fixture, id) / BOX_W, DIGITS);
    }
  });

  it('the name height is read from the plane the name is painted on, one plane behind the front glass (Q-1120 finding 1)', () => {
    const { fixture, el } = mountScene();
    const items = cards(el).filter((c) => c.dataset['visible'] === '1');
    expect(items.length, 'no drawn box in the hook').toBeGreaterThan(0);
    for (const item of items) {
      const id = item.dataset['node']!, plane = planeWidthOf(fixture, id), glass = num(item, 'faceW');
      expect(plane, `${id}: the plane the name is painted on is behind the front glass, so it is drawn narrower`).toBeLessThan(glass);
      expect(num(item, 'nameH'), `${id}: the name's height is under the front glass's reading`).toBeLessThan(NAME_PX * glass / BOX_W);
    }
  });
});
