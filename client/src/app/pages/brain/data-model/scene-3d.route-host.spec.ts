/**
 * The scene lets the routing host go as it closes (F-RE1, the pre-ship sweep): `endSpareRouteWorker` had no caller, so the warm spare worker of the
 * last scene that closed stayed a thread of the page for its 60 s idle limit. In a file of its own so no stub of a longer spec reaches it.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { Scene3dComponent } from './scene-3d.component';
import { yflowsErModel } from './er-model.fixture';
import { IdleWorker, heldRouteSteps, leaveSpareWorker, routeStepsProvider } from './route-steps-harness';
import { preloadRouteSteps } from './route-steps-token';
import { VIEW_H, VIEW_W, stubMotion, stubSceneSize } from './scene-test-harness';

const undo: (() => void)[] = [];

describe('closing the scene ends the idle spare worker (F-RE1)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); undo.push(stubSceneSize(VIEW_W, VIEW_H), stubMotion(true)); });
  afterEach(() => { while (undo.length) undo.pop()!(); vi.unstubAllGlobals(); });

  it('the spare worker is ended when the last view is destroyed', async () => {
    vi.stubGlobal('Worker', IdleWorker);
    TestBed.configureTestingModule({ imports: [Scene3dComponent, getTranslocoModule({ translation: { en: {} } })], providers: [routeStepsProvider(heldRouteSteps().host)] });
    const fixture = TestBed.createComponent(Scene3dComponent);
    fixture.componentRef.setInput('model', yflowsErModel());
    fixture.detectChanges();
    await preloadRouteSteps();
    const spare = await leaveSpareWorker();
    expect(spare.terminated, 'premise: a spare waits while the scene is open').toBe(false);
    fixture.destroy();
    expect(spare.terminated, 'the spare worker stayed after the scene closed').toBe(true);
  });
});
