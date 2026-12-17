/**
 * What the reader sees and does in the first moments after a pick (Q-1118 drive 3, D3-3 and D3-7), on a 31-type space.
 *
 * - D3-3: the bench read 0 boxes moving 260 ms after a pick on y-flows, though boxes move for FOCUS_MS: the scene's counts are written by the
 *   frame loop, so they are as late as the frame is. At 260 ms of the move every box a pick sends elsewhere is counted moving.
 * - D3-7: the wheel did nothing after a pick on the drive's page. The wheel flies the camera forward; a wheel turn after a pick, while the boxes
 *   are still on their way and after they have landed, moves the camera and is the scene's own (the page does not scroll), and a flight survives
 *   the width change a details panel brings.
 *
 * What it prevents: a bench row, and a reader, that find the scene dead in the moment after a pick.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { manyTypes } from './er-model-many.fixture';
import { FOCUS_MS, OPEN_MS } from './look-defaults';
import { cards, clickBox, mountScene, stubMotion, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';
import type { Camera } from './scene-geometry';

const TYPES = 31;
const PICK = 'Type-0';
const undo: (() => void)[] = [];

/** The scene's camera as it stands now (not the hook's, which waits out a motion). */
const camOf = (f: { componentInstance: unknown }): Camera => (f.componentInstance as unknown as { cam(): Camera }).cam();

describe('the first moments after a pick on 31 types (D3-3, D3-7)', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(false));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); while (undo.length) undo.pop()!(); });

  const frames = async (fixture: { detectChanges(): void }, ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); fixture.detectChanges(); };
  const wheelOn = (el: HTMLElement): boolean => (el.querySelector('canvas') ?? el.querySelector('.scene')!).dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: VIEW_W / 2, clientY: VIEW_H / 2 }));

  it('260 ms into the move a pick sends the boxes on, the counts say boxes are moving', async () => {
    const { fixture, el } = mountScene(manyTypes(TYPES));
    await frames(fixture, OPEN_MS * 2);
    expect(cards(el).length, 'premise: the 31 types are drawn').toBe(TYPES);
    clickBox(el, PICK);
    await frames(fixture, 260);
    const d = el.querySelector<HTMLElement>('.scene-hook li[data-counts]')!.dataset;
    expect(Number(d['moving']), 'no box was counted as moving 260 ms into a pick').toBeGreaterThan(0);
    expect(260, 'premise: 260 ms is inside the move').toBeLessThan(FOCUS_MS);
  });

  it('a wheel turn right after a pick, and one after the boxes landed, each fly the camera and are not left to the page', async () => {
    const { fixture, el } = mountScene(manyTypes(TYPES));
    await frames(fixture, OPEN_MS * 2);
    clickBox(el, PICK);
    await frames(fixture, 100);
    const early = camOf(fixture);
    expect(wheelOn(el), 'the wheel was left to the page right after a pick').toBe(false);
    await frames(fixture, 50);
    expect(camOf(fixture).fly, 'the wheel did not fly the camera right after a pick').toBeGreaterThan(early.fly);
    await frames(fixture, FOCUS_MS * 2);
    const landed = camOf(fixture);
    expect(wheelOn(el), 'the wheel was left to the page once the boxes had landed').toBe(false);
    await frames(fixture, 50);
    expect(camOf(fixture).fly, 'the wheel did not fly the camera once the boxes had landed').toBeGreaterThan(landed.fly);
  });

  it('a flight made right after a pick is kept when the scene is made narrower by the details panel the pick opens', async () => {
    const { fixture, el } = mountScene(manyTypes(TYPES));
    await frames(fixture, OPEN_MS * 2);
    clickBox(el, PICK);
    await frames(fixture, 100);
    wheelOn(el);
    await frames(fixture, 50);
    const flown = camOf(fixture).fly;
    expect(flown, 'premise: the wheel flew the camera').toBeGreaterThan(0);
    while (undo.length) undo.pop()!();
    undo.push(stubSceneSize(VIEW_W - 320, VIEW_H), stubMotion(false));
    (fixture.componentInstance as unknown as { measure(): void }).measure();
    await frames(fixture, FOCUS_MS * 2);
    expect(camOf(fixture).fly, 'the panel opening took the reader\'s flight back to the plane').toBeCloseTo(flown, 3);
  });

  it('a flight made after the boxes landed (the camera now faces the plane) is kept when the scene is made narrower', async () => {
    const { fixture, el } = mountScene(manyTypes(TYPES));
    await frames(fixture, OPEN_MS * 2);
    clickBox(el, PICK);
    await frames(fixture, FOCUS_MS * 2);
    wheelOn(el);
    await frames(fixture, 100);
    const flown = camOf(fixture).fly;
    expect(flown, 'premise: the wheel flew the camera').toBeGreaterThan(0);
    while (undo.length) undo.pop()!();
    undo.push(stubSceneSize(VIEW_W - 320, VIEW_H), stubMotion(false));
    (fixture.componentInstance as unknown as { measure(): void }).measure();
    await frames(fixture, FOCUS_MS * 2);
    expect(camOf(fixture).fly, 'the panel opening took the reader\'s flight back to the plane').toBeCloseTo(flown, 3);
  });
});
