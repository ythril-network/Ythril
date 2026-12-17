/**
 * The test hook gives each box's front-face rectangle and its name's height in px (Q-1118 D8, bench finding B3): the bench reads where the pencil
 * stands and how a kind's dashes run from the rectangle, and how readable a name is from its height.
 *
 * What it prevents: a bench that has nothing to read the pencil's place or a name's size from, so those rows are never measured.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BOX_W } from './look-defaults';
import { cards, mountScene, num, stubMotion, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';

/** The name's font size on a face, CSS px (face-texture.ts, FONT_NAME '600 13px'). */
const NAME_PX = 13;
const DIGITS = 2;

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
      expect(num(item, 'nameH'), `${id}: the name's height`).toBeCloseTo(NAME_PX * b.w / BOX_W, DIGITS);
    }
  });
});
