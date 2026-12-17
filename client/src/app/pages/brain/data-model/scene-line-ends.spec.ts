/**
 * A line ends on its box's drawn front face (Q-1118 drive 2, D2-4): the bench's line-end row holds every end to within 2 CSS px of the outline of
 * the front face the GPU drew, and on a 120-type space 47 of 2,856 lines were over it, at most 2.26 px.
 *
 * The cause: `drawScene` cut each line at the edge of the box's middle plane (its width at the depth of the box's centre), while the painter draws
 * the front glass a half depth nearer the viewer (`FrameWriter.box`). Nearer is larger and, away from the screen's centre, shifted outward, so the
 * cut edge lies inside the drawn face by up to a couple of pixels. The cut is now taken against the front face as it is drawn.
 *
 * What it prevents: a line that visibly stops short of its box, or reaches into it, by more than the bench allows.
 */
import { describe, expect, it } from 'vitest';
import type { ErModel, ErProperty } from '../../../core/er-model.types';
import { sceneModelOf } from './er-scene-model';
import { drawScene, openingView, placeScene, type Camera } from './scene-geometry';
import { FrameWriter, frontRect } from './scene-gl/frame-writer';
import { createSceneFrame } from './scene-gl/painter';

/** The bench's rule (testing/standalone/_data-model-bench-pixels.mjs, LINE_END_PX): an end lies within this many CSS px of its box's front face. */
const LINE_END_PX = 2;
/** The bench's 120-type space: this many types, each joined to about two fifths of the others (2,856 lines drawn on the bench). */
const TYPES = 120;
const VIEW = { width: 958, height: 441 };

const props = (n: number): ErProperty[] => Array.from({ length: n }, (_, i) => ({ name: `field${i}`, type: 'string', required: i === 0 }));

/** 120 types of varying height and a join between most pairs, by a fixed rule so the model is the same on every run. */
function manyTypes(): ErModel {
  const names = Array.from({ length: TYPES }, (_, i) => `Type-${i}`);
  const relationships = [];
  for (let a = 0; a < TYPES; a++) for (let b = a + 1; b < TYPES; b++) if ((a * 31 + b * 17) % 5 < 2) relationships.push({ from: names[a]!, to: names[b]!, label: 'joins', count: 1 });
  return {
    spaceId: 'many', entityTypes: names.map((type, i) => ({ type, count: i + 1, declared: true, properties: props(1 + (i % 6)), linkedFrom: { facts: 0, chrono: 0, files: 0 } })),
    relationships, danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 },
  };
}

/** How far point (x, y) lies from the outline of the rectangle: outside to the rectangle, inside to its nearest edge (the bench's `offOutline`). */
function offOutline(x: number, y: number, r: { x: number; y: number; w: number; h: number }): number {
  const dx = Math.max(r.x - x, 0, x - (r.x + r.w)), dy = Math.max(r.y - y, 0, y - (r.y + r.h)), out = Math.hypot(dx, dy);
  return out > 0 ? out : Math.min(x - r.x, r.x + r.w - x, y - r.y, r.y + r.h - y);
}

/** Each drawn straight line's two ends, as the painter is handed them, against the front face of the box at each end: the worse of the two, per line. */
function endOffsets(cam: Camera): number[] {
  const scene = sceneModelOf(manyTypes()), home = placeScene(scene), { boxes, lines } = drawScene(scene, home, cam, VIEW);
  const f = createSceneFrame(), w = new FrameWriter(), index = new Map<string, number>();
  w.begin(f, cam, VIEW);
  for (const b of [...boxes].sort((p, q) => p.z - q.z)) index.set(b.node.id, w.box(f, b, b.node.id, 0, 0, b.op, null));
  const offs: number[] = [];
  for (const l of lines) {
    if (l.hidden) continue;
    const a = index.get(l.a)!, b = index.get(l.b)!, at = f.segments.count;
    if (a < 0 || b < 0 || !w.segment(f, f.line(l.key, 0, 0), l.e1, l.e2, 1, 1)) continue;
    const e = f.segments.ends, o = at * 6, ra = frontRect(f, a), rb = frontRect(f, b);
    offs.push(Math.max(offOutline(e[o]!, e[o + 1]!, ra), offOutline(e[o + 3]!, e[o + 4]!, rb)));
  }
  return offs;
}

describe('D2-4: a line ends on the front face its box is drawn with', () => {
  const scene = sceneModelOf(manyTypes()), open = openingView(scene, placeScene(scene), VIEW);
  const views: [string, Camera][] = [
    ['the opening view', open],
    ['a turned view', { ...open, turn: open.turn + 35, tilt: open.tilt - 12 }],
    ['a panned and zoomed view', { ...open, px: open.px + 140, py: open.py - 60, zoom: open.zoom * 1.6 }],
  ];

  for (const [name, cam] of views) {
    it(`${name}: on 120 types every line end is within ${LINE_END_PX} px of its box's front face`, () => {
      const offs = endOffsets(cam);
      expect(offs.length, 'premise: lines were measured').toBeGreaterThan(1000);
      const over = offs.filter((o) => o > LINE_END_PX).length;
      expect(over, `${over} of ${offs.length} lines end more than ${LINE_END_PX} px off the drawn front face, at worst ${Math.max(...offs).toFixed(2)} px`).toBe(0);
    });
  }
});
