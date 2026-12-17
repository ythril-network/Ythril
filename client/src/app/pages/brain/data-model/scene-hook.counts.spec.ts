/**
 * The hook carries counts that are current while the scene moves (Q-1118 drive 2, D2-5). Its boxes and lines are written only while the scene
 * stands still (D8, scene-hook.still.spec.ts), so the bench's two rows that read a motion in progress ("a pick is animated": boxes still moving at
 * 260 ms; "flying forward": boxes behind the camera) read the settled hook, saw nothing moving and nothing hidden, and failed. The counts item
 * (`li[data-counts]`: `moving`, `undrawn`, `shown`) is written every frame, from the frame the painter was handed, with no pick and no point
 * lookup: counting 120 boxes costs nothing a frame.
 *
 * What it prevents: a bench row that measures a motion by a value the scene does not write while it moves, and a count that costs what the
 * hook it stands in for did.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FOCUS_MS, OPEN_MS } from './look-defaults';
import { cards, clickBox, mountScene, stubMotion, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';

interface Counts { moving: number; undrawn: number; shown: number }

/** The counts item as the hook writes it, or null where the hook has none (or one of its attributes is missing). */
function countsOf(el: HTMLElement): Counts | null {
  const d = el.querySelector<HTMLElement>('.scene-hook li[data-counts]')?.dataset;
  const n = [d?.['moving'], d?.['undrawn'], d?.['shown']].map((v) => (v === undefined ? Number.NaN : Number(v)));
  return n.every(Number.isFinite) ? { moving: n[0]!, undrawn: n[1]!, shown: n[2]! } : null;
}

describe('the hook\'s counts are written while the scene moves (D2-5)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => {
    TestBed.resetTestingModule();
    undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(false));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); while (undo.length) undo.pop()!(); });

  const frames = async (fixture: { detectChanges(): void }, ms: number): Promise<void> => { await vi.advanceTimersByTimeAsync(ms); fixture.detectChanges(); };

  it('a pick moves the boxes: while they move the count says how many, and it is 0 once they have landed; the hook\'s boxes are not written meanwhile', async () => {
    const { fixture, el } = mountScene();
    await frames(fixture, OPEN_MS * 2);
    const total = cards(el).length;
    expect(countsOf(el), 'the hook has no counts item').not.toBeNull();
    expect(countsOf(el)!.moving, 'boxes move before any pick').toBe(0);
    expect(countsOf(el)!.shown + countsOf(el)!.undrawn, 'the counts do not add up to the boxes').toBe(total);
    clickBox(el, 'Phase');
    const writes = new MutationObserver(() => undefined);
    writes.observe(el.querySelector('.scene-hook')!, { attributes: true, childList: true, subtree: true });
    writes.takeRecords();
    await frames(fixture, FOCUS_MS / 3);
    const mid = countsOf(el)!;
    expect(mid.moving, 'no box counted as moving a third of the way into a pick').toBeGreaterThan(0);
    const other = writes.takeRecords().filter((r) => !(r.target as Element).matches('li[data-counts]'));
    expect(other.length, 'the hook\'s boxes or lines were written while the boxes moved').toBe(0);
    await frames(fixture, FOCUS_MS * 2);
    expect(countsOf(el)!.moving, 'boxes still counted as moving after they landed').toBe(0);
    writes.disconnect();
  });

  it('flying the camera forward through the cloud: the count of boxes not drawn rises from 0 while the others are still drawn, with the hook\'s boxes not rewritten', async () => {
    const { fixture, el } = mountScene();
    await frames(fixture, OPEN_MS * 2);
    expect(countsOf(el)!.undrawn, 'boxes were not drawn in the opening view').toBe(0);
    const scene = el.querySelector<HTMLElement>('.scene')!;
    for (let i = 0; i < 60; i++) {
      scene.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -100, clientX: VIEW_W / 2, clientY: VIEW_H / 2 }));
      await frames(fixture, 30);
    }
    const flown = countsOf(el)!;
    expect(flown.undrawn, 'no box counted as not drawn deep inside the cloud').toBeGreaterThan(0);
    expect(flown.shown, 'every box counted as not drawn').toBeGreaterThan(0);
    expect(flown.shown + flown.undrawn, 'the counts do not add up to the boxes').toBe(cards(el).length);
  });
});
