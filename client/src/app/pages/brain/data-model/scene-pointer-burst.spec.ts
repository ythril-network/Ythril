/**
 * The pointer moves faster than the browser draws, and the scene answers a burst of moves once per frame (Q-1118 pre-ship lens, L-P2). Every move
 * used to rebuild the whole numeric frame to ask the pick what is under the pointer, so thirty moves between two frames built thirty frames, each
 * of every box and line of the model, and only the last answer was ever drawn. The pick now reads the frame it last built for as long as nothing
 * the frame is built from has changed, so a burst builds it once for the box it moved onto and once for the hover that move set.
 *
 * - a burst of thirty moves over one box builds at most a few frames in all (the frame's own, the pick's, the hook's), not one a move;
 * - the box under the pointer where the burst ended is the one hovered once the frame has run.
 *
 * What it prevents: a hover that costs a frame build per mouse event on a large model, the longest frame of every pointer pass.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { heldRouteSteps, routeStepsProvider } from './route-steps-harness';
import { FrameWriter } from './scene-gl/frame-writer';
import { VIEW_H, VIEW_W, atOf, cardOf, hoverAt, installSceneGl, stubFrames, stubMotion, stubSceneSize } from './scene-test-harness';

const MOVES = 30;
/** What a burst may build: the frame's own paint, the pick's frame, and the hook's rows once the hover changed what they read. */
const BUILDS_A_BURST = 5;
const undo: (() => void)[] = [];

describe('a burst of pointer moves is answered once per frame (L-P2)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H)); });
  afterEach(() => { vi.restoreAllMocks(); while (undo.length) undo.pop()!(); });

  function mount() {
    installSceneGl();
    undo.push(stubMotion(true));
    const frames = stubFrames();
    undo.push(frames.undo);
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()], providers: [routeStepsProvider(heldRouteSteps().host)] });
    const fixture = TestBed.createComponent(Scene3dComponent);
    fixture.componentRef.setInput('model', yflowsErModel());
    fixture.detectChanges();
    fixture.detectChanges();
    frames.flush();
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement, frames };
  }

  it('thirty moves over a box build a few frames, not thirty, and the box is hovered once the frame ran', () => {
    const { fixture, el, frames } = mount();
    const [x, y] = atOf(cardOf(el, 'Phase'), 'Phase');
    const built = vi.spyOn(FrameWriter.prototype, 'begin');
    for (let i = 0; i < MOVES; i++) hoverAt(el, x + (i % 3) * 0.1, y);
    frames.flush();
    fixture.detectChanges();
    expect(built.mock.calls.length, `${MOVES} pointer moves built ${built.mock.calls.length} frames`).toBeLessThanOrEqual(BUILDS_A_BURST);
    expect(cardOf(el, 'Phase').dataset['hover'], 'the box under the pointer was not hovered after the frame ran').toBe('1');
  });

  it('a move that leaves every box clears the hover at the next frame', () => {
    const { fixture, el, frames } = mount();
    const [x, y] = atOf(cardOf(el, 'Phase'), 'Phase');
    hoverAt(el, x, y);
    frames.flush();
    fixture.detectChanges();
    expect(cardOf(el, 'Phase').dataset['hover'], 'premise: the box is hovered').toBe('1');
    hoverAt(el, 1, 1);
    frames.flush();
    fixture.detectChanges();
    expect(cardOf(el, 'Phase').dataset['hover'] ?? null, 'the hover stayed after the pointer left the box').toBeNull();
  });
});
