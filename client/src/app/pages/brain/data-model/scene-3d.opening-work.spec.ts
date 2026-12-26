/**
 * What a large space's scene works out as it opens (Q-1121): its picture once, at the size it has, from lines that all have the same fields.
 *
 * What it prevents: a page that stands still after the wait for the places is over. The scene worked out every box and line for a size nobody had
 * measured yet, and at once again for the real one; and each of its thousands of lines was put together from copies of smaller objects, because a
 * line of a kind box had a field the others lacked, which took longer than everything else about it.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { yflowsErModel } from './er-model.fixture';
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import type { PlacedScene } from './placement-request';
import { routeStepsProvider, syncRouteSteps } from './route-steps-harness';
import { Scene3dComponent } from './scene-3d.component';
import { drawScene, openingView, placeScene, type Viewport } from './scene-geometry';
import { setSceneHook } from './scene-hook';
import { VIEW, VIEW_H, VIEW_W, installSceneGl, stubFrames, stubMotion, stubSceneSize } from './scene-test-harness';
import { heldTurns } from './turn-row.fixture';

const undo: (() => void)[] = [];
beforeEach(() => { installSceneGl(); });
afterEach(() => { TestBed.resetTestingModule(); while (undo.length) undo.pop()!(); });

describe('the opening of a scene whose places are there', () => {
  it.each([['nothing', null], ['an item of the keyboard list', 'Type-3']])('works its picture out once, for the size it was given, while %s holds the focus', (_, focused) => {
    // without the test hook, as on a reader's page: the hook's list asks for the picture in the template, before anything is measured
    const frames = stubFrames(), turns = heldTurns(), hook = setSceneHook(false);
    undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true), frames.undo, () => setSceneHook(hook));
    const model = manyTypes(12), scene = sceneModelOf(model), points = placeScene(scene);
    const placed: PlacedScene = { scene, points, open: openingView(scene, points, VIEW) };
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule()], providers: [routeStepsProvider(syncRouteSteps), turns.provider] });
    const fixture = TestBed.createComponent(Scene3dComponent);
    // the picture is worked out from where the boxes stand: each time it asks for that, with the size it is worked out for
    const worked: Viewport[] = [], c = fixture.componentInstance as unknown as { positions: () => unknown; size: () => Viewport }, positions = c.positions;
    c.positions = () => { worked.push(c.size()); return positions(); };
    fixture.componentRef.setInput('model', model);
    fixture.componentRef.setInput('placed', placed);
    fixture.componentRef.setInput('focused', focused);
    fixture.detectChanges();
    while (turns.run() || frames.flush()) fixture.detectChanges();
    expect(worked, 'the picture was worked out more than once, or for a size the scene does not have').toEqual([VIEW]);
  });

  it('every line has the same fields, whether it joins two types or a kind of record to a type', () => {
    const scene = sceneModelOf(yflowsErModel()), points = placeScene(scene);
    const { lines } = drawScene(scene, points, openingView(scene, points, VIEW), VIEW);
    expect([lines.some((l) => l.link), lines.some((l) => !l.link)], 'premise: the model draws lines of both sorts').toEqual([true, true]);
    expect([...new Set(lines.map((l) => Object.keys(l).join(' ')))], 'lines of two sorts').toHaveLength(1);
    expect([...new Set(scene.pairs.map((p) => Object.keys(p).join(' ')))], 'pairs of two sorts').toHaveLength(1);
  });
});
