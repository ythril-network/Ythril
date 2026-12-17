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

  it('brings a focused box that is faded out of sight into view, marked as focused', () => {
    const { fixture, el } = mountScene();
    const faint = cards(el).find((c) => Number(c.dataset['op']) < HIDDEN_BELOW);
    expect(faint, 'no box is faded out at the opening view, so the spec proves nothing').toBeDefined();
    const id = faint!.dataset['node']!, before = camOf(el);
    fixture.componentRef.setInput('focused', id);
    fixture.detectChanges();
    fixture.detectChanges();
    const now = cardOf(el, id);
    expect(now.dataset['focused'], 'the scene does not mark the box whose item holds focus').toBe('1');
    expect(camOf(el), 'the camera stayed while the focused box is out of sight').not.toEqual(before);
    const sx = Number(now.dataset['sx']), sy = Number(now.dataset['sy']);
    expect(sx >= 0 && sx <= VIEW_W && sy >= 0 && sy <= VIEW_H, `the focused box stands off the scene at ${sx},${sy}`).toBe(true);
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
