/**
 * A focused box the camera fades out of sight keeps the keyboard reader in the scene (D-96, Q-1054 review of the first fix round): a box faded below
 * the visible opacity is hidden outright, a browser drops focus from a hidden element to the page's body, and the reader lost their place. Focus that
 * was on the hidden box goes to the scene.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { VIEW_H, VIEW_W, cards, mountScene, stubMotion, stubSceneSize } from './scene-test-harness';

const undo: (() => void)[] = [];
/** A box this faint is hidden outright. */
const HIDDEN_BELOW = 0.005;

describe('a focused box that fades out of sight (Q-1054)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('hands its focus to the scene', () => {
    const { fixture, el } = mountScene();
    const faint = cards(el).find((c) => Number(c.dataset['op']) < HIDDEN_BELOW);
    expect(faint, 'no box is faded out at the opening view, so the spec proves nothing').toBeDefined();
    faint!.focus();
    expect(document.activeElement, 'the box did not take focus').toBe(faint);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(faint!.style.visibility, 'the box is still drawn after the turn, so the spec proves nothing').toBe('hidden');
    expect(document.activeElement, 'focus fell to the page').toBe(el.querySelector('.scene'));
  });

  it('keeps the focus of a box that is still seen', () => {
    const { fixture, el } = mountScene();
    const seen = cards(el).find((c) => Number(c.dataset['op']) >= HIDDEN_BELOW)!;
    seen.focus();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
    fixture.detectChanges();
    expect(seen.style.visibility, 'the box is hidden after the turn, so the spec proves nothing').not.toBe('hidden');
    expect(document.activeElement, 'a box in sight lost its focus').toBe(seen);
  });
});
