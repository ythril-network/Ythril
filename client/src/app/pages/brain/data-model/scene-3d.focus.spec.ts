/**
 * A focused box the camera fades out of sight keeps the keyboard reader in the scene (D-96, Q-1054 review of the first fix round): a box faded below
 * the visible opacity is hidden outright, and the reader lost their place.
 *
 * The scene is one picture (Q-1118, V5): the keyboard reaches its boxes through the list after it, which tells the scene which box's item holds focus
 * (the `focused` input). A focused box outside the view, faded out of sight, is brought into view, so the reader sees where they are; one still seen
 * leaves the camera where it is.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { VIEW_H, VIEW_W, camOf, cardOf, cards, mountScene, stubMotion, stubSceneSize } from './scene-test-harness';

const undo: (() => void)[] = [];
/** A box this faint is hidden outright. */
const HIDDEN_BELOW = 0.005;

describe('a focused box that fades out of sight (Q-1054)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('brings a focused box that stands off the scene into view, marked as focused', () => {
    const { fixture, el } = mountScene();
    const press = (key: string): void => { document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })); };
    const off = (): HTMLElement | undefined => cards(el).find((c) => Number(c.dataset['sx']) < 0 || Number(c.dataset['sx']) > VIEW_W || Number(c.dataset['sy']) < 0 || Number(c.dataset['sy']) > VIEW_H);
    for (let i = 0; i < 12 && !off(); i++) { press('='); fixture.detectChanges(); }
    const away = off();
    expect(away, 'zooming in left every box on the scene, so the spec proves nothing').toBeDefined();
    const id = away!.dataset['node']!, before = camOf(el);
    fixture.componentRef.setInput('focused', id);
    fixture.detectChanges();
    fixture.detectChanges();
    const now = cardOf(el, id);
    expect(now.dataset['focused'], 'the scene does not mark the box whose item holds focus').toBe('1');
    expect(camOf(el), 'the camera stayed while the focused box is off the scene').not.toEqual(before);
    const sx = Number(now.dataset['sx']), sy = Number(now.dataset['sy']);
    expect(sx >= 0 && sx <= VIEW_W && sy >= 0 && sy <= VIEW_H, `the focused box stands off the scene at ${sx},${sy}`).toBe(true);
  });

  it('leaves the camera where it is for the farthest type: its depth fade is under 0.005 but the box is drawn at least dimly (F5)', () => {
    const { fixture, el } = mountScene();
    const onScene = (c: HTMLElement): boolean => Number(c.dataset['sx']) >= 0 && Number(c.dataset['sx']) <= VIEW_W && Number(c.dataset['sy']) >= 0 && Number(c.dataset['sy']) <= VIEW_H;
    const faint = cards(el).find((c) => Number(c.dataset['op']) < HIDDEN_BELOW && c.dataset['type'] !== undefined && c.dataset['visible'] === '1' && onScene(c));
    expect(faint, 'no type box is drawn on the scene with a depth fade under 0.005 at the opening view, so the spec proves nothing').toBeDefined();
    const before = camOf(el);
    fixture.componentRef.setInput('focused', faint!.dataset['node']!);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(cardOf(el, faint!.dataset['node']!).dataset['focused'], 'the scene does not mark the box whose item holds focus').toBe('1');
    expect(camOf(el), 'the camera moved for a box that is on the scene and drawn').toEqual(before);
  });

  it('leaves the camera where it is for a focused box that is still seen', () => {
    const { fixture, el } = mountScene();
    const seen = cards(el).find((c) => Number(c.dataset['op']) >= HIDDEN_BELOW && c.dataset['visible'] === '1');
    expect(seen, 'no box is seen at the opening view').toBeDefined();
    const before = camOf(el);
    fixture.componentRef.setInput('focused', seen!.dataset['node']!);
    fixture.detectChanges();
    fixture.detectChanges();
    expect(cardOf(el, seen!.dataset['node']!).dataset['focused'], 'the scene does not mark the box whose item holds focus').toBe('1');
    expect(camOf(el), 'a box in sight moved the camera').toEqual(before);
  });
});
