/**
 * A line the pointer hovers is still on top under the pointer once it is drawn hovered (Q-1118, drive 5, D5-4): on the bench's 120-type space with
 * a box selected the id pass put another line on top than the one the scene hovered at three points (369.5,371.5, 368.5,371.5 and 294.5,126.5),
 * while the unselected view read 0 of 60.
 *
 * The cause (scene-gl/scene-frame.ts `segment`, scene-gl/scene-looks.ts `lineLook`): a line of the selection is drawn 1 px wider than at rest (0.9 to
 * 1.9 px) and a hovered line 1.4 times its rest width (1.26 px), so hovering a selected line draws it 0.64 px narrower. The pick measured the line at
 * the look it had when picked, so a pointer on the outer 0.3 px of its band picked it, the hover drew it narrower and left the pointer off it, and
 * the hover stayed on a line the picture no longer showed there (the pick is not asked again until the camera or the lines move).
 *
 * - the frame is the bench's selected view as the scene writes it, routed by the real router: the most joined box selected, its lines drawn as the
 *   selection's, every other routed line at rest;
 * - a point on the centre line of each piece is picked; if a line is picked there, the frame is written again with that line hovered and picked at
 *   the same point: it must be the same line.
 */
import { describe, expect, it } from 'vitest';
import { manyTypes } from './er-model-many.fixture';
import { sceneModelOf } from './er-scene-model';
import { stepsOf } from './route-steps-harness';
import { drawScene, placeScene, type Camera, type DrawnBox } from './scene-geometry';
import { FrameWriter } from './scene-gl/frame-writer';
import { LINE_HOVER, LINE_SEL, SELECTED_PAD_PX, createSceneFrame, type SceneFrame } from './scene-gl/painter';
import { ScenePick } from './scene-gl/pick';
import { drawRoute, focusOf, linePairs, routesOfPlane, selectionOfBox } from './selection';

const VIEW = { width: 958, height: 441 };
/** A line's rest width as the scene draws it, and the share of a piece's length each probe stands at. */
const REST_PX = 0.9, PROBES = [0.25, 0.5, 0.75];
/** The centre of the device pixel holding a coordinate (a ratio of 1). */
const centre = (v: number): number => Math.floor(v) + 0.5;

/** The bench's selected view of the 120-type space: a frame builder that writes it with one line hovered, or none. */
function selectedView(): { build: (hover: string | null) => SceneFrame; selected: string } {
  const scene = sceneModelOf(manyTypes()), home = placeScene(scene), pairs = linePairs(scene);
  const joins = new Map<string, number>();
  for (const [a, b] of pairs) { joins.set(a, (joins.get(a) ?? 0) + 1); joins.set(b, (joins.get(b) ?? 0) + 1); }
  const selected = [...joins].sort((p, q) => q[1] - p[1] || (p[0] < q[0] ? -1 : 1))[0]![0];
  const focus = focusOf(scene, home, selectionOfBox(scene.nodes.find((n) => n.id === selected)!), VIEW);
  const planes = stepsOf(focus.plan, pairs), routes = routesOfPlane(scene, focus.plan, planes[planes.length - 1]!);
  const cam: Camera = focus.camera, { boxes } = drawScene(scene, focus.plan.positions, cam, VIEW), byId = new Map<string, DrawnBox>(boxes.map((b) => [b.node.id, b]));
  const build = (hover: string | null): SceneFrame => {
    const f = createSceneFrame(), w = new FrameWriter();
    w.begin(f, cam, VIEW);
    for (const b of [...boxes].sort((p, q) => p.z - q.z)) w.box(f, b, b.node.id, 0, 0, b.op, null);
    for (const [key, route] of routes) {
      const A = byId.get(route.a), B = byId.get(route.b), drawn = A && B ? drawRoute(route, A, B, cam, VIEW) : null;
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

describe('a hovered line stays under the pointer that picked it (D5-4)', () => {
  it('on 120 types with the most joined box selected, no line picked on a piece\'s centre line is lost to another once it is drawn hovered', () => {
    const { build, selected } = selectedView(), rest = build(null), pick = new ScenePick(), hovered = new Map<string, SceneFrame>();
    const lost: string[] = [];
    let probes = 0, onLine = 0;
    for (let j = 0; j < rest.segments.count; j++) {
      const e = rest.segments.ends, o = j * 6;
      for (const t of PROBES) {
        const x = centre(e[o]! + (e[o + 3]! - e[o]!) * t), y = centre(e[o + 1]! + (e[o + 4]! - e[o + 1]!) * t);
        probes++;
        const hit = pick.at(rest, x, y, 1);
        if (hit?.kind !== 'line') continue;
        onLine++;
        const frame = hovered.get(hit.key) ?? build(hit.key);
        hovered.set(hit.key, frame);
        const again = pick.at(frame, x, y, 1);
        if (!(again?.kind === 'line' && again.key === hit.key)) lost.push(`${x},${y}: ${hit.key} hovered, then ${again ? (again.kind === 'line' ? again.key : `box ${again.id}`) : 'nothing'}`);
      }
    }
    expect(onLine, `premise: lines were picked in the view of ${selected} (${probes} probes)`).toBeGreaterThan(probes / 2);
    expect(lost.length, `${lost.length} of ${onLine} picked lines were lost once hovered: ${lost.slice(0, 4).join(' | ')}`).toBe(0);
  }, 120_000);

  it('measures a line of the selection at the width it is drawn, which hovering never narrows, so the hover never leaves the pointer (R4-F2)', () => {
    const f = createSceneFrame(), rest = f.line('a', LINE_SEL, 0), hover = f.line('b', LINE_SEL | LINE_HOVER, 0), plain = f.line('c', 0, 0);
    for (const line of [rest, hover, plain]) f.segment(line, 0, 0, 1, 10, 0, 1, REST_PX, 1);
    const band = f.segments.band;
    // the selected look is rest plus the pad (1.9 px) and the hovered look is never under it (1.4 times rest is 1.26 px): a selected line is picked at 1.9 px, hovered or not
    expect(band[0], 'a selected line at rest').toBeCloseTo(REST_PX + SELECTED_PAD_PX, 5);
    expect(band[1], 'a selected line hovered').toBeCloseTo(REST_PX + SELECTED_PAD_PX, 5);
    expect(band[2], 'a line at rest').toBeCloseTo(REST_PX, 5);
  });
});
