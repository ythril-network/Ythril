/**
 * A pick's routes come from the router's steps (Q-1115): `focusOf` no longer routes the plane on the page's thread, and `routesOfPlane` turns any
 * step into the scene's routes. On the router's last step it gives the routes `focusOf` drew at once before the change, point for point, on the
 * y-flows planes of a type pick and a line pick (`selection-routes.fixture.json`, written from `focusOf` before the change).
 *
 * The fixture keeps, beside each pick's routes, the plane the routes were drawn on (its camera, origin, depth and boxes, as `focusOf` gave them
 * before Q-1120 moved the Data model's boxes). The equivalence is fed that stored plane, not the live layout's, so it holds the router and
 * `routesOfPlane` to what `focusOf` drew whatever the layout places; a layout change moves no expected point.
 *
 * ## What it prevents
 *
 * Routes from a step that differ from today's finished picture: a line whose end runs on to the wrong box, or a pair drawn the wrong way round.
 */
import { describe, expect, it, vi } from 'vitest';
import * as selection from './selection';
import { linePairs, type Route, type Selection } from './selection';
import type { FocusPlan } from '../../../core/diagram-layout';
import { stepsOf } from './route-steps-harness';
import { VIEW, expectedScene } from './scene-test-harness';
import fixture from './selection-routes.fixture.json';

/** A pick as `focusOf` drew it before Q-1120: the plane it routed (all `routesOfPlane` and the router read of a plan) and the routes it gave. */
const BEFORE = fixture as unknown as readonly { readonly selection: Selection; readonly camera: FocusPlan['camera']; readonly plane: FocusPlan['plane']; readonly routes: Record<string, Route> }[];

describe('a step as the scene\'s routes (Q-1115)', () => {
  for (const before of BEFORE) {
    it(`on the last step, routesOfPlane gives the routes focusOf gave before, for a ${before.selection.kind} pick`, () => {
      const routesOfPlane = (selection as Record<string, unknown>)['routesOfPlane'] as typeof selection.routesOfPlane | undefined;
      expect(routesOfPlane, 'selection.ts exports no routesOfPlane').toBeTypeOf('function');
      const { scene } = expectedScene();
      // the stored plane, not the live layout's: only camera and plane are read of a plan
      const plan = { camera: before.camera, plane: before.plane } as unknown as FocusPlan, steps = stepsOf(plan, linePairs(scene));
      expect(steps.length, 'premise: the router handed over no step').toBeGreaterThan(0);
      const routes = Object.fromEntries(routesOfPlane!(scene, plan, steps[steps.length - 1]!));
      expect(Object.keys(routes).length, 'premise: the fixture holds no route').toBeGreaterThan(0);
      expect(routes, 'the routes of the last step are not the routes focusOf drew').toEqual(before.routes);
    });
  }

  it('P2: each join\'s pair is found through a map, not scene.pairs.find once per join', () => {
    const { scene, home } = expectedScene();
    const plan = selection.focusOf(scene, home, BEFORE[0]!.selection, VIEW).plan, steps = stepsOf(plan, linePairs(scene));
    const find = vi.spyOn(scene.pairs as unknown as { find(): unknown }, 'find');
    for (const step of steps.slice(0, 3)) selection.routesOfPlane(scene, plan, step);
    expect(find, 'routesOfPlane searched scene.pairs for a join\'s pair').not.toHaveBeenCalled();
  });

  it('an earlier step gives a route for every line it routed, each from a to b', () => {
    const { scene, home } = expectedScene();
    const sel = BEFORE[0]!.selection, plan = selection.focusOf(scene, home, sel, VIEW).plan, first = stepsOf(plan, linePairs(scene))[0]!;
    const routes = selection.routesOfPlane(scene, plan, first);
    expect([...routes.keys()].sort(), 'a routed line of the step has no route').toEqual(first.edges.filter((e) => (first.paths.get(e.key)?.length ?? 0) >= 2).map((e) => e.key).sort());
    for (const [key, r] of routes) {
      const pair = scene.pairs.find((p) => p.key === key)!;
      expect([r.a, r.b], `${key} does not run from its pair's a to its b`).toEqual([pair.a, pair.b]);
    }
  });
});
