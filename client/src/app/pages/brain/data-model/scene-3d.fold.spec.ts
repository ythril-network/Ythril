/**
 * The boxes refit when the scene's size pushes them out of view (Q-1118 V11, bench finding B6): with the help open the scene folds to 240 px high,
 * and a camera the reader had moved kept the unfolded size's framing, so 4 of 31 boxes stood outside the canvas. A resize that moves a box out of
 * the view the reader had gives the opening view back, framed for the new size; one that moves none leaves the reader's camera as it is.
 *
 * What it prevents: boxes off the canvas the moment the help opens, with no way to see them but Reset view.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SCENE_MIN_HEIGHT } from './scene-3d.styles';
import { camOf, cards, mountScene, num, stubMotion, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';

const press = (key: string): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); };
const measure = (fixture: { componentInstance: unknown; detectChanges(): void }): void => {
  (fixture.componentInstance as { measure(): void }).measure();
  fixture.detectChanges();
  fixture.detectChanges();
};

describe('the boxes refit when the size pushes them out of view (V11, B6)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('the help\'s fold of the scene leaves every drawn box inside the view, though the reader had turned the camera', () => {
    undo.push(stubSceneSize(VIEW_W, VIEW_H));
    const { fixture, el } = mountScene();
    press(']');
    fixture.detectChanges();
    undo.pop()!();
    undo.push(stubSceneSize(VIEW_W, SCENE_MIN_HEIGHT));
    measure(fixture);
    const drawn = cards(el).filter((c) => c.dataset['visible'] === '1');
    expect(drawn.length).toBeGreaterThan(1);
    const outside = drawn.filter((c) => num(c, 'sx') < 0 || num(c, 'sy') < 0 || num(c, 'sx') > VIEW_W || num(c, 'sy') > SCENE_MIN_HEIGHT).map((c) => c.dataset['node']);
    expect(outside, 'boxes outside the folded scene').toEqual([]);
  });

  it('a size that pushes no box out leaves the reader\'s camera as it was', () => {
    undo.push(stubSceneSize(VIEW_W, VIEW_H));
    const { fixture, el } = mountScene();
    press(']');
    press('=');
    fixture.detectChanges();
    const before = camOf(el);
    undo.pop()!();
    undo.push(stubSceneSize(VIEW_W, VIEW_H + 120));
    measure(fixture);
    expect(camOf(el), 'a bigger scene took the reader\'s camera').toEqual(before);
  });
});
