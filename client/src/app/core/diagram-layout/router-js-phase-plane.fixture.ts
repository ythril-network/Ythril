/**
 * The routes the green-lit mockup's router (router.js, layout B's join router) draws on the y-flows Phase focus plane, captured once from it
 * (E:/TMP/Ythril/scratch/d96/make-router-fixture.mts) so the typed router can be held to them point for point without shipping router.js.
 * Boxes and points are in the plane's coordinates, relative to the selection's centre, as routeFocusPlane returns them. The data is in
 * `router-js-phase-plane.fixture.json`, so the source holds no number that is not named.
 */
import data from './router-js-phase-plane.fixture.json';

export const ROUTER_JS_PHASE_PLANE: {
  readonly boxes: Readonly<Record<string, { readonly x: number; readonly y: number; readonly w: number; readonly h: number }>>;
  readonly routes: Readonly<Record<string, readonly (readonly [number, number])[]>>;
} = data as unknown as {
  readonly boxes: Readonly<Record<string, { readonly x: number; readonly y: number; readonly w: number; readonly h: number }>>;
  readonly routes: Readonly<Record<string, readonly (readonly [number, number])[]>>;
};
