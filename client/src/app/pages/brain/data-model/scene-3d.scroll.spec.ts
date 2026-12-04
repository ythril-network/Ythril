/**
 * The Data model scene never scrolls (D-96, Q-1054 review of the first fix round): its element hides its overflow, and tabbing onto a box outside its
 * box may still scroll it, shifting the world with no scrollbar to bring it back. A scroll of the scene is put back at once.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { VIEW_H, VIEW_W, mountScene, stubMotion, stubSceneSize } from './scene-test-harness';

const undo: (() => void)[] = [];
/** How far the scene is scrolled by a focus move, px. */
const SCROLLED_Y = 40, SCROLLED_X = 25;

describe('the scene stays where it is (Q-1054)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); });

  it('a scroll of the scene is put back at once, in both directions', () => {
    const { el } = mountScene();
    const scene = el.querySelector<HTMLElement>('.scene')!;
    scene.scrollTop = SCROLLED_Y;
    scene.scrollLeft = SCROLLED_X;
    scene.dispatchEvent(new Event('scroll'));
    expect([scene.scrollTop, scene.scrollLeft], 'the scene stayed scrolled, and its world with it').toEqual([0, 0]);
  });
});
