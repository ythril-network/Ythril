/**
 * Which size change gives the reader's camera back (Q-1118 review 2, F1). The help's fold of the scene (the page's own content grew above the
 * scene: the window is the same, the scene is shorter) refits the boxes the fold pushed out of view; a window resize, or a change of the scene's
 * width (a page scrollbar, a panel), keeps the zoom, orbit and pan the reader chose, though a box centre leaves the view.
 *
 * What it prevents: a window dragged a few px narrower throwing away the reader's camera, because `measure()` took every size change that
 * pushed a box out for the help's fold.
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
/** The window is w x h as the page reads it; returns the undo. */
function stubWindow(w: number, h: number): () => void {
  const before = { w: window.innerWidth, h: window.innerHeight };
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: h });
  return () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: before.w });
    Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: before.h });
  };
}
const outsideOf = (el: HTMLElement, w: number, h: number): string[] =>
  cards(el).filter((c) => c.dataset['visible'] === '1' && (num(c, 'sx') < 0 || num(c, 'sy') < 0 || num(c, 'sx') > w || num(c, 'sy') > h)).map((c) => c.dataset['node']!);

describe('a size change refits only the help\'s fold (F1)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubMotion(true), stubWindow(1400, 900)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  /** The scene at its opening size, the camera the reader turned and zoomed. */
  function readerCamera(): { fixture: Parameters<typeof measure>[0]; el: HTMLElement } {
    undo.push(stubSceneSize(VIEW_W, VIEW_H));
    const { fixture, el } = mountScene();
    press(']');
    press('=');
    fixture.detectChanges();
    return { fixture, el };
  }

  it('the window resized: a box centre leaves the view and the reader\'s camera stays', () => {
    const { fixture, el } = readerCamera();
    const before = camOf(el);
    expect(outsideOf(el, VIEW_W, SCENE_MIN_HEIGHT).length, 'no box would leave the view, so the spec proves nothing').toBeGreaterThan(0);
    undo.pop()!();
    undo.push(stubSceneSize(VIEW_W, SCENE_MIN_HEIGHT), stubWindow(1400, 500));
    measure(fixture);
    expect(camOf(el), 'a window resize gave the opening view back').toEqual(before);
  });

  it('the scene grew narrower by a scrollbar or a panel (the window the same): the reader\'s camera stays', () => {
    const { fixture, el } = readerCamera();
    const before = camOf(el);
    expect(outsideOf(el, VIEW_W - 500, VIEW_H).length, 'no box would leave the view, so the spec proves nothing').toBeGreaterThan(0);
    undo.pop()!();
    undo.push(stubSceneSize(VIEW_W - 500, VIEW_H));
    measure(fixture);
    expect(camOf(el), 'a narrower scene gave the opening view back').toEqual(before);
  });

  it('the help\'s fold (the window the same, the scene shorter): the boxes are refitted into the view', () => {
    const { fixture, el } = readerCamera();
    const before = camOf(el);
    undo.pop()!();
    undo.push(stubSceneSize(VIEW_W, SCENE_MIN_HEIGHT));
    measure(fixture);
    expect(camOf(el), 'the fold left the reader\'s camera where boxes are out of the view').not.toEqual(before);
    expect(outsideOf(el, VIEW_W, SCENE_MIN_HEIGHT), 'boxes outside the folded scene').toEqual([]);
  });
});
