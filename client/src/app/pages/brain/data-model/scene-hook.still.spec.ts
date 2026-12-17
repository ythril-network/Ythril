/**
 * The test hook is written only while the scene is still (Q-1118 D8, bench finding B2): a camera move, a box move or a route playing writes no
 * DOM and asks the pick nothing, and the hook is written once the motion has ended. The bench's hook was recomputed every frame, with a pick
 * lookup per box and per line, which took seconds a frame at 120 types.
 *
 * What it prevents: a hook that costs more than the scene it reports on, and one that is stale when the scene stands still.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPEN_MS } from './look-defaults';
import { ScenePick } from './scene-gl/pick';
import { camOf, expectedScene, mountScene, stubMotion, stubSceneSize, VIEW_H, VIEW_W } from './scene-test-harness';

describe('the hook is written only while the scene is still (D8, B2)', () => {
  const undo: (() => void)[] = [];
  beforeEach(() => {
    TestBed.resetTestingModule();
    undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(false));
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); while (undo.length) undo.pop()!(); });

  it('the opening move writes nothing to the hook and asks the pick nothing; when it has ended the hook shows the opening view', async () => {
    const asked = vi.spyOn(ScenePick.prototype, 'at');
    const { fixture, el } = mountScene();
    const hook = el.querySelector('.scene-hook')!;
    const writes = new MutationObserver(() => undefined);
    writes.observe(hook, { attributes: true, childList: true, subtree: true });
    writes.takeRecords();
    const before = asked.mock.calls.length;
    for (let step = 0; step < 4; step++) {
      await vi.advanceTimersByTimeAsync(OPEN_MS / 8);
      fixture.detectChanges();
    }
    expect(writes.takeRecords().length, 'the hook was written while the camera moved').toBe(0);
    expect(asked.mock.calls.length - before, 'the pick was asked for the hook while the camera moved').toBe(0);
    await vi.advanceTimersByTimeAsync(OPEN_MS * 2);
    fixture.detectChanges();
    const open = expectedScene().open, cam = camOf(el);
    expect([cam.turn, cam.tilt], 'the hook did not show the view the move ended in').toEqual([open.turn, open.tilt]);
    writes.disconnect();
  });

  it('a key that turns the camera, with no move running, is written at once', async () => {
    const { fixture, el } = mountScene();
    await vi.advanceTimersByTimeAsync(OPEN_MS * 2);
    fixture.detectChanges();
    const turned = camOf(el).turn;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true }));
    await vi.advanceTimersByTimeAsync(50);
    fixture.detectChanges();
    expect(camOf(el).turn, 'a still scene\'s hook did not follow the camera').not.toBe(turned);
  });
});
