/**
 * A scene mounted once its places are there takes up what the reader did meanwhile (Q-1121): a type picked while the types were placed, and the size
 * the scene has by then.
 *
 * What it prevents: a picture that comes after a long wait and moves away at once, because the opening turn or the flight to the picked type plays on
 * top of it; a pick brought forward for a size that was never the scene's, so that leaving it ends at that size's zoom, with boxes out of the view;
 * and an opening view framed for the size the types were placed for, in a window that has another one by now.
 *
 * The reader has motion on, since every rule here is that nothing moves although it could.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import type { PlacedScene } from './placement-request';
import { routeStepsProvider, syncRouteSteps } from './route-steps-harness';
import { Scene3dComponent } from './scene-3d.component';
import { openingView, openingViewAt, placeScene, type Viewport } from './scene-geometry';
import { installSceneGl, stubFrames, stubMotion, stubSceneSize } from './scene-test-harness';
import { UNMEASURED } from './scene-types';
import type { Selection } from './selection';

/** What the types were placed for, and a narrower window. */
const PLACED_FOR: Viewport = { width: 1280, height: 760 }, NARROW: Viewport = { width: 460, height: 700 };
/** The third is the one a pick is brought forward at first: there the first measure changes nothing, and nothing else would end a flight. */
const SIZES = [['the size it was placed for', PLACED_FOR], ['a window that is narrower by now', NARROW], ['the size assumed before the measure', UNMEASURED]] as const;
const PICK: Selection = { kind: 'type', id: 'Type-3' };
const MODEL = manyTypes(40), SCENE = sceneModelOf(MODEL), POINTS = placeScene(SCENE);
const PLACED: PlacedScene = { scene: SCENE, points: POINTS, open: openingView(SCENE, POINTS, PLACED_FOR) };
const openAt = (view: Viewport) => openingViewAt(SCENE, POINTS, PLACED.open, view);

const undo: (() => void)[] = [];
beforeEach(() => { installSceneGl(); });
afterEach(() => { TestBed.resetTestingModule(); while (undo.length) undo.pop()!(); });

/** The scene as it stands in the turn it is mounted in, before any frame. */
function mounted(view: Viewport, selection: Selection | null, reduced = false): Scene3dComponent {
  const frames = stubFrames();
  undo.push(stubSceneSize(view.width, view.height), stubMotion(reduced), frames.undo);
  TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()], providers: [routeStepsProvider(syncRouteSteps)] });
  const fixture = TestBed.createComponent(Scene3dComponent);
  fixture.componentRef.setInput('model', MODEL);
  fixture.componentRef.setInput('placed', PLACED);
  fixture.componentRef.setInput('selection', selection);
  fixture.detectChanges();
  return fixture.componentInstance;
}

describe('a scene mounted with its places takes up what the reader did meanwhile', () => {
  for (const [how, view] of SIZES) {
    it(`${how}: it opens standing, in the opening view of the size it has`, () => {
      expect(openAt(NARROW), 'premise: the two sizes have views of their own').not.toEqual(openAt(PLACED_FOR));
      const c = mounted(view, null);
      expect(c.open()).toEqual(openAt(view));
      expect(c.cam(), 'the camera is on its way to the opening view').toEqual(openAt(view));
    });

    it(`${how}: a picked type stands brought forward, and nothing travels to it`, () => {
      const c = mounted(view, PICK), plan = c.focus()?.plan.positions, facing = c.focus()?.camera;
      expect(plan, 'premise: the pick is taken up').toBeDefined();
      expect(c.positions(), 'the boxes are still on their way, or stand where another size put them').toBe(plan);
      expect([c.cam().turn, c.cam().tilt], 'the camera does not face the pick yet').toEqual([facing!.turn, facing!.tilt]);
    });
  }

  it('Escape after a pick made meanwhile goes back to the zoom of the opening view the scene has', () => {
    expect(openAt(UNMEASURED).zoom, 'premise: a scene of the size assumed before the measure opens nearer').toBeGreaterThan(openAt(NARROW).zoom * 1.1);
    const c = mounted(NARROW, PICK, true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(c.selection(), 'premise: Escape left the pick').toBeNull();
    expect(c.cam().zoom).toBeCloseTo(openAt(NARROW).zoom, 6);
  });
});
