/**
 * The page's own first lines (Q-1115, "draw then refine"): `draftFocusPlane` gives every join the router will route a line at once, in a few ms,
 * so a pick draws lines the moment its boxes land and the router's first state glides them into place.
 *
 * What it prevents: a draft that holds other lines than the router (a line that appears or vanishes when the first state comes, not glides), a
 * line that starts or ends off its box, or a slanted line where the router draws only right angles.
 */
import { describe, expect, it } from 'vitest';
import * as engine from './index';
import { focusPlane, type FocusPlan, type FocusSelection } from './focus-plane';
import { placeTypes3d } from './placement-3d';
import { routeFocusPlane, type RoutedPlane } from './focus-plane-routes';
import type { RoutePoint } from './orthogonal-router';
import { YFLOWS_MODEL, type DiagramModelFixture } from './yflows-model.fixture';

type Pairs = DiagramModelFixture['pairs'];
type Draft = (plan: Pick<FocusPlan, 'plane'>, pairs: Pairs) => RoutedPlane;
const CARD = 208, VIEW = { width: 1280, height: 720 };
/** How far a line's end may stand from its box's face, px: the router's ends stand on it. */
const ON_FACE = 0.5;

const P = placeTypes3d(YFLOWS_MODEL, { cardWidth: CARD });
const homes = new Map(YFLOWS_MODEL.names.map((n, i) => [n, P[i]] as const)), heights = new Map(YFLOWS_MODEL.names.map((n, i) => [n, YFLOWS_MODEL.heights[i]] as const));
/** Every type's plane of the y-flows model: the busiest, the ones of one join, and a plane with lines within one column. */
const PLANES: FocusPlan[] = YFLOWS_MODEL.names.map((name) => focusPlane({ homes, heights, pairs: YFLOWS_MODEL.pairs, selection: { kind: 'type', name } as FocusSelection, view: VIEW, cardWidth: CARD }));

/** The module's draft, read off the engine's index: before Q-1115's speed round it does not exist. */
function draft(): Draft {
  const fn = (engine as unknown as { draftFocusPlane?: Draft }).draftFocusPlane;
  if (typeof fn !== 'function') throw new Error('draftFocusPlane is not exported from the diagram-layout index');
  return fn;
}

/** The plane's boxes as drawn, in the plane's coordinates: what a line's two ends stand on. */
function drawnBoxes(plan: FocusPlan): Map<string, { x: number; y: number; w: number; h: number }> {
  const all = [...(plan.plane.selected ? [plan.plane.selected] : []), ...plan.plane.boxes];
  return new Map(all.map((b) => [b.name, { x: b.x - b.w / 2, y: b.y - b.h / 2, w: b.w, h: b.h }] as const));
}
const onBox = (p: RoutePoint, b: { x: number; y: number; w: number; h: number }): boolean =>
  p.x >= b.x - ON_FACE && p.x <= b.x + b.w + ON_FACE && p.y >= b.y - ON_FACE && p.y <= b.y + b.h + ON_FACE
  && (Math.abs(p.x - b.x) <= ON_FACE || Math.abs(p.x - b.x - b.w) <= ON_FACE || Math.abs(p.y - b.y) <= ON_FACE || Math.abs(p.y - b.y - b.h) <= ON_FACE);

describe('the page draws its own first lines of a plane (Q-1115, draw then refine)', () => {
  it('the draft holds the router\'s lines, no more and no fewer, in its order, with the same joins past the cap', () => {
    const fn = draft();
    for (const plan of PLANES) {
      const routed = routeFocusPlane(plan, YFLOWS_MODEL.pairs), d = fn(plan, YFLOWS_MODEL.pairs), name = plan.plane.selected?.name;
      expect(d.edges, `${name}: the draft's lines are not the router's`).toEqual(routed.edges);
      expect(d.unrouted, `${name}: the draft's joins past the cap are not the router's`).toEqual(routed.unrouted);
      expect([...d.paths.keys()], `${name}: a line of the draft has no points`).toEqual(routed.edges.map((e) => e.key));
    }
  });

  it('each draft line runs at right angles from a face of its first box to a face of its second', () => {
    const fn = draft();
    let lines = 0;
    for (const plan of PLANES) {
      const d = fn(plan, YFLOWS_MODEL.pairs), boxes = drawnBoxes(plan);
      for (const e of d.edges) {
        const pts = d.paths.get(e.key)!;
        expect(pts.length, `${e.key}: a line of fewer than two points`).toBeGreaterThanOrEqual(2);
        pts.slice(1).forEach((q, i) => expect(q.x === pts[i]!.x || q.y === pts[i]!.y, `${e.key}: segment ${i} is slanted`).toBe(true));
        expect(onBox(pts[0]!, boxes.get(e.a)!), `${e.key}: the line does not start on a face of ${e.a}`).toBe(true);
        expect(onBox(pts[pts.length - 1]!, boxes.get(e.b)!), `${e.key}: the line does not end on a face of ${e.b}`).toBe(true);
        lines++;
      }
    }
    expect(lines, 'premise: the planes hold lines').toBeGreaterThan(0);
  });

  it('two lines leaving one face of a box leave it at different points', () => {
    const fn = draft();
    for (const plan of PLANES) {
      const d = fn(plan, YFLOWS_MODEL.pairs), ends = new Map<string, string>();
      for (const e of d.edges) {
        const pts = d.paths.get(e.key)!;
        for (const [box, p] of [[e.a, pts[0]!], [e.b, pts[pts.length - 1]!]] as const) {
          const at = `${box}@${p.x},${p.y}`;
          expect(ends.get(at), `${e.key} and ${ends.get(at)} meet ${box} at one point`).toBeUndefined();
          ends.set(at, e.key);
        }
      }
    }
  });

  it('a plane of no join drafts no line', () => {
    const fn = draft();
    const plan = PLANES.find((p) => p.plane.boxes.length > 0)!;
    const d = fn(plan, []);
    expect([d.edges, d.unrouted, [...d.paths]], 'a draft of no join drew a line').toEqual([[], [], []]);
  });
});
