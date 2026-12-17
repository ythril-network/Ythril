/**
 * A routed line ends on the front face its box is drawn with (Q-1118 drive 3, D3-5): with box Gate selected on the bench's 120-type space the
 * routed lines' ends lay up to 4.34 px off the drawn face, 248 of them over the bench's 2 px (straight lines, cut at the drawn face since drive 2,
 * 0.00 px).
 *
 * The cause: `drawRoute` cut each routed line where it left the box's middle plane (`leaves` read `sx`, `w`, `h`), but the painter draws the front
 * glass a half depth nearer the viewer, larger and shifted outward from the screen's centre (`FrameWriter.box`, `DrawnBox.face`); `drawScene` cut
 * the straight lines at that face and the routes were left at the old edge, inside the drawn face by a few pixels.
 *
 * What it prevents: a routed line that visibly stops short of its box, by more than the bench allows, in the view a pick brings forward.
 */
import { describe, expect, it } from 'vitest';
import { manyTypes, offOutline } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import { stepsOf } from './route-steps-harness';
import { drawScene, placeScene, type Camera, type DrawnBox } from './scene-geometry';
import { FrameWriter, frontRect } from './scene-gl/frame-writer';
import { createSceneFrame } from './scene-gl/painter';
import { drawRoute, focusOf, linePairs, routesOfPlane, selectionOfBox } from './selection';

/** The bench's rule (testing/standalone/_data-model-bench-pixels.mjs, LINE_END_PX): an end lies within this many CSS px of its box's front face. */
const LINE_END_PX = 2;
const VIEW = { width: 958, height: 441 };

/** Each routed line's two ends against the front face of the box at each end, as the painter is handed them: the worse of the two, per line. */
function routedEndOffsets(): { offs: number[]; selected: string } {
  const scene = sceneModelOf(manyTypes()), home = placeScene(scene), pairs = linePairs(scene);
  // the most joined type, as the bench picks Gate on its space: the view with the most routed lines
  const joins = new Map<string, number>();
  for (const [a, b] of pairs) { joins.set(a, (joins.get(a) ?? 0) + 1); joins.set(b, (joins.get(b) ?? 0) + 1); }
  const selected = [...joins].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1))[0]![0];
  const focus = focusOf(scene, home, selectionOfBox(scene.nodes.find((n) => n.id === selected)!), VIEW);
  const planes = stepsOf(focus.plan, pairs), routes = routesOfPlane(scene, focus.plan, planes[planes.length - 1]!);
  const cam: Camera = focus.camera, { boxes } = drawScene(scene, focus.plan.positions, cam, VIEW), byId = new Map<string, DrawnBox>(boxes.map((b) => [b.node.id, b]));
  const f = createSceneFrame(), w = new FrameWriter(), index = new Map<string, number>();
  w.begin(f, cam, VIEW);
  for (const b of [...boxes].sort((p, q) => p.z - q.z)) index.set(b.node.id, w.box(f, b, b.node.id, 0, 0, b.op, null));
  const offs: number[] = [];
  for (const [key, route] of routes) {
    const A = byId.get(route.a), B = byId.get(route.b), drawn = A && B ? drawRoute(route, A, B, cam, VIEW) : null;
    if (!drawn) continue;
    const at = f.segments.count, line = f.line(key, 0, 0);
    let ok = true;
    for (let j = 0; j + 1 < drawn.pts.length; j++) ok = w.segment(f, line, drawn.pts[j]!, drawn.pts[j + 1]!, 1, 1) && ok;
    const a = index.get(route.a)!, b = index.get(route.b)!;
    if (!ok || a < 0 || b < 0) continue;
    const e = f.segments.ends, first = at * 6, last = (f.segments.count - 1) * 6;
    offs.push(Math.max(offOutline(e[first]!, e[first + 1]!, frontRect(f, a)), offOutline(e[last + 3]!, e[last + 4]!, frontRect(f, b))));
  }
  return { offs, selected };
}

describe('D3-5: a routed line ends on the front face its box is drawn with', () => {
  it(`on 120 types with the most joined box selected every routed line end is within ${LINE_END_PX} px of its box's front face`, () => {
    const { offs, selected } = routedEndOffsets();
    expect(offs.length, `premise: routed lines were measured for ${selected}`).toBeGreaterThan(50);
    const over = offs.filter((o) => o > LINE_END_PX).length;
    expect(over, `${over} of ${offs.length} routed lines end more than ${LINE_END_PX} px off the drawn front face, at worst ${Math.max(...offs).toFixed(2)} px`).toBe(0);
  }, 60_000);
});
