/**
 * The bench's selected view of the 120-type space as the scene writes it (Q-1118), for the specs that read the screen pick against the drawing:
 * the most joined box selected, the routes the real router gives it, its lines drawn as the selection's and every other routed line at rest.
 *
 * What it prevents: two specs of the same view writing it two ways, so one passes where the other fails on the same code.
 */
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import { stepsOf } from './route-steps-harness';
import { drawScene, placeScene, type Camera, type DrawnBox } from './scene-geometry';
import { FrameWriter } from './scene-gl/frame-writer';
import { LINE_HOVER, LINE_SEL, createSceneFrame, type SceneFrame } from './scene-gl/painter';
import { drawRoute, focusOf, linePairs, routesOfPlane, selectionOfBox } from './selection';

/** A line's rest width as the scene draws it. */
export const REST_PX = 0.9;
/** The canvas size of the specs that read this view. */
export const SELECTED_VIEW = { width: 958, height: 441 };

/** A frame builder that writes the selected view with one line hovered, or none, and the id of the selected box. */
export function selectedView(view: { width: number; height: number } = SELECTED_VIEW): { build: (hover: string | null) => SceneFrame; selected: string } {
  const scene = sceneModelOf(manyTypes()), home = placeScene(scene), pairs = linePairs(scene);
  const joins = new Map<string, number>();
  for (const [a, b] of pairs) { joins.set(a, (joins.get(a) ?? 0) + 1); joins.set(b, (joins.get(b) ?? 0) + 1); }
  const selected = [...joins].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1))[0]![0];
  const focus = focusOf(scene, home, selectionOfBox(scene.nodes.find((n) => n.id === selected)!), view);
  const planes = stepsOf(focus.plan, pairs), routes = routesOfPlane(scene, focus.plan, planes[planes.length - 1]!);
  const cam: Camera = focus.camera, { boxes } = drawScene(scene, focus.plan.positions, cam, view), byId = new Map<string, DrawnBox>(boxes.map((b) => [b.node.id, b]));
  const build = (hover: string | null): SceneFrame => {
    const f = createSceneFrame(), w = new FrameWriter();
    w.begin(f, cam, view);
    for (const b of [...boxes].sort((p, q) => p.z - q.z)) w.box(f, b, b.node.id, 0, 0, b.op, null);
    for (const [key, route] of routes) {
      const A = byId.get(route.a), B = byId.get(route.b), drawn = A && B ? drawRoute(route, A, B, cam, view) : null;
      if (!drawn) continue;
      const state = (route.a === selected || route.b === selected ? LINE_SEL : 0) | (key === hover ? LINE_HOVER : 0);
      const line = f.line(key, state, 0);
      for (let j = 0; j + 1 < drawn.pts.length; j++) w.segment(f, line, drawn.pts[j]!, drawn.pts[j + 1]!, REST_PX, 1);
    }
    w.end(f);
    return f;
  };
  return { build, selected };
}
