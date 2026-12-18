/**
 * The screen pick names the line the painter draws at a pixel next to the canvas's edge (Q-1120, bench drive 4: "a line is on top, nothing hovered").
 *
 * The unstack moved the boxes, so more lines of the bench's selected view run along or across the canvas's edges. A pointer within a few px of an
 * edge on a line that no face covers must hover that line, as it does in the middle of the canvas: the pick has no margin at the canvas's edge
 * and skips no segment the canvas clips.
 *
 * It pins behaviour the pick already had: no pick code changed in Q-1120, and the spec was green on its first run (the bench point behind drive 4's
 * miss lay under an HTML control, which `pointReachesScene` now leaves out). It fails only if a later change gives the pick an edge defect.
 *
 * The case is the selected view of 120 types (`selected-view.fixture.ts`) at the bench's canvas size, and a canvas half that high, where the
 * edges are close to every line. It reads every pixel centre within `EDGE_PX` of an edge that a line piece is drawn on and no face covers, and
 * asks the pick for it.
 */
import { describe, expect, it } from 'vitest';
import { PICK_LINE, PICK_NONE, createPickOut, pickScreen } from '../../../core/webgl2/screen-pick';
import type { SceneFrame } from './scene-gl/painter';
import { SELECTED_VIEW, drawnLast, selectedView } from './selected-view.fixture';

/** How far from a canvas edge a pixel centre is read, CSS px. */
const EDGE_PX = 6;
/** Pixels past a piece's own box that are read for it, as the ribbon spec reads them. */
const MARGIN = 3;
/** Fewest pixels a view must judge for the case to hold something. */
const MIN_JUDGED = 50;

/** The pick's answer at (x, y) over the whole frame: a line's key, or what else it said. */
function answerAt(f: SceneFrame, x: number, y: number): string {
  const out = createPickOut(16);
  pickScreen(f.quads, f.segments, x, y, out);
  return out.kind === PICK_LINE ? f.lineKeys[out.id]! : `kind ${out.kind}`;
}

/** Whether a face quad covers (x, y): the pick over the quads alone names a box. */
function faceAt(f: SceneFrame, x: number, y: number): boolean {
  const out = createPickOut(1);
  pickScreen(f.quads, { ...f.segments, count: 0 }, x, y, out);
  return out.kind !== PICK_NONE;
}

describe('the pick names the line drawn next to the canvas edge', () => {
  for (const view of [SELECTED_VIEW, { width: SELECTED_VIEW.width, height: Math.round(SELECTED_VIEW.height / 2) }]) {
    it(`at ${view.width}x${view.height}, every pixel centre within ${EDGE_PX} px of an edge that a line is drawn on, and no face covers, is that line`, () => {
      const f = selectedView(view).build(null), s = f.segments, seen = new Set<number>(), wrong: string[] = [];
      let judged = 0;
      for (let j = 0; j < s.count; j++) {
        const e = s.ends, o = j * 6;
        const x0 = Math.max(0, Math.floor(Math.min(e[o]!, e[o + 3]!)) - MARGIN), x1 = Math.min(view.width - 1, Math.ceil(Math.max(e[o]!, e[o + 3]!)) + MARGIN);
        const y0 = Math.max(0, Math.floor(Math.min(e[o + 1]!, e[o + 4]!)) - MARGIN), y1 = Math.min(view.height - 1, Math.ceil(Math.max(e[o + 1]!, e[o + 4]!)) + MARGIN);
        for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
          const x = px + 0.5, y = py + 0.5, key = py * view.width + px;
          if (seen.has(key) || Math.min(x, y, view.width - x, view.height - y) > EDGE_PX) continue;
          seen.add(key);
          const last = drawnLast(s, x, y);
          if (last < 0 || faceAt(f, x, y)) continue;
          judged++;
          const want = f.lineKeys[s.owner[last]!]!, got = answerAt(f, x, y);
          if (got !== want) wrong.push(`${x},${y}: ${want} drawn last, pick ${got}`);
        }
      }
      expect(judged, 'premise: no line pixel next to an edge was judged').toBeGreaterThanOrEqual(MIN_JUDGED);
      expect(wrong.length, `${wrong.length} of ${judged} pixels next to an edge name another item than the line drawn on top: ${wrong.slice(0, 6).join(' | ')}`).toBe(0);
    }, 120_000);
  }
});
