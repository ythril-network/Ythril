/**
 * The screen pick names the line the painter draws on top (Q-1118, drive 6, D6-1), at every pixel the painter draws a line on, in the bench's
 * selected view of the 120-type space.
 *
 * The painter draws a piece as a ribbon (scene-gl/painter-shaders.ts LINE_VERTEX, LINE_FRAGMENT): a rectangle from half a px before its first end
 * to half a px past its second, its coverage falling to 0 at half the drawn width plus 0.5 px from its centre line, a fragment under an alpha of
 * 0.003 discarded; the pieces of the layers in order, the pieces of a layer in the frame's order, so the one drawn last at a pixel covers the
 * others there. The pick measured a round end (the distance to the nearest point of the piece) and the whole band to its zero-coverage edge, so a
 * pixel a little past the end of one piece, or in the sliver of its edge the shader discards, was named that piece's line, drawn last or not, where
 * the picture shows the line below it (two lines running close to one box: the hover named one, the id pass the other).
 *
 * - the first case rasterises that rule on the CPU (no faces: depth plays no part) over the selected view and asks the pick for each pixel centre
 *   a piece is drawn on;
 * - the others are the two ways in on their own: past an end, and in the discarded edge.
 */
import { describe, expect, it } from 'vitest';
import { PICK_LINE, createPickOut, pickScreen } from '../../../core/webgl2/screen-pick';
import { createSceneFrame, type FrameSegments } from './scene-gl/painter';
import { REST_PX, selectedView } from './selected-view.fixture';

/** The shader's alpha floor, as float32. */
const ALPHA_FLOOR = Math.fround(0.003);
/** The ribbon's reach past an end along its line, CSS px (LINE_VERTEX). */
const CAP_PX = 0.5;
/** Pixels past a piece's own box that are read for it. */
const MARGIN = 3;

/** Segment `i` of `s` as the line shader draws it at the centre of pixel (x, y): its alpha there, 0 where the ribbon does not reach. */
function drawnAlpha(s: FrameSegments, i: number, x: number, y: number): number {
  const e = s.ends, o = i * 6, ax = e[o]!, ay = e[o + 1]!, dx = e[o + 3]! - ax, dy = e[o + 4]! - ay, len = Math.hypot(dx, dy);
  const ux = len > 1e-4 ? dx / len : 1, uy = len > 1e-4 ? dy / len : 0;
  const along = (x - ax) * ux + (y - ay) * uy, across = Math.abs(-(x - ax) * uy + (y - ay) * ux);
  const width = s.band[i]!, drawn = Math.max(width, 1), half = drawn * 0.5;
  if (along < -CAP_PX || along > len + CAP_PX || across > half + 1) return 0;
  const coverage = Math.min(1, Math.max(0, half + 0.5 - across)), alpha = coverage * s.alpha[i]!;
  return alpha >= ALPHA_FLOOR ? alpha : 0;
}

/** The segment the painter draws last at the centre of pixel (x, y): the latest layer, then the latest piece; -1 where none is drawn. */
function drawnLast(s: FrameSegments, x: number, y: number): number {
  let last = -1;
  for (let i = 0; i < s.count; i++) {
    if (drawnAlpha(s, i, x, y) === 0) continue;
    if (last < 0 || s.layer[i]! >= s.layer[last]!) last = i;
  }
  return last;
}

/** What the pick answers at (x, y) in a frame with no faces: the line's key, or what else it said. */
function lineAt(f: ReturnType<typeof createSceneFrame>, x: number, y: number): string {
  const out = createPickOut(16);
  pickScreen({ ...f.quads, count: 0 }, f.segments, x, y, out);
  return out.kind === PICK_LINE ? f.lineKeys[out.id]! : `kind ${out.kind}`;
}

describe('the pick names the line the painter draws on top (D6-1)', () => {
  it('in the selected view of 120 types, at every pixel centre a line piece is drawn on, the pick is the line drawn last there', () => {
    const { build } = selectedView(), f = build(null), s = f.segments;
    const seen = new Set<number>(), wrong: string[] = [];
    let judged = 0;
    for (let j = 0; j < s.count; j++) {
      const e = s.ends, o = j * 6;
      const x0 = Math.floor(Math.min(e[o]!, e[o + 3]!)) - MARGIN, x1 = Math.ceil(Math.max(e[o]!, e[o + 3]!)) + MARGIN;
      const y0 = Math.floor(Math.min(e[o + 1]!, e[o + 4]!)) - MARGIN, y1 = Math.ceil(Math.max(e[o + 1]!, e[o + 4]!)) + MARGIN;
      for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
        const key = py * 4096 + px;
        if (seen.has(key)) continue;
        seen.add(key);
        const x = px + 0.5, y = py + 0.5, last = drawnLast(s, x, y);
        if (last < 0) continue;
        judged++;
        const want = f.lineKeys[s.owner[last]!]!, got = lineAt(f, x, y);
        if (got !== want) wrong.push(`${x},${y}: ${want} drawn last, pick ${got}`);
      }
    }
    expect(judged, 'premise: line pixels were judged').toBeGreaterThan(1000);
    expect(wrong.length, `${wrong.length} of ${judged} pixels name another line than the one drawn on top: ${wrong.slice(0, 6).join(' | ')}`).toBe(0);
  }, 120_000);

  it('a pixel past the end of a later piece, which the ribbon does not reach, is the earlier line that runs through it', () => {
    const f = createSceneFrame(), through = f.line('through', 0, 0), ends = f.line('ends', 0, 0);
    f.segment(through, 0, 9.5, 1, 30, 9.5, 1, REST_PX, 1);
    // runs down x = 10.5 and stops 0.9 px short of the pixel (10.5, 9.5): inside a round end of the piece, past the 0.5 px the ribbon reaches
    f.segment(ends, 10.5, 0, 1, 10.5, 8.6, 1, REST_PX, 1);
    expect(lineAt(f, 10.5, 9.5)).toBe('through');
    // 0.4 px short, the ribbon does reach it, and the piece drawn later covers the earlier one there
    const near = createSceneFrame(), a = near.line('through', 0, 0), b = near.line('ends', 0, 0);
    near.segment(a, 0, 9.5, 1, 30, 9.5, 1, REST_PX, 1);
    near.segment(b, 10.5, 0, 1, 10.5, 9.1, 1, REST_PX, 1);
    expect(lineAt(near, 10.5, 9.5)).toBe('ends');
  });

  it('a pixel in the square corner a thin piece draws past its end, outside the box padded by half the band alone, is that piece drawn over the line that runs through it (R5-F1, trigger A)', () => {
    const f = createSceneFrame(), through = f.line('through', 0, 0), diagonal = f.line('diagonal', 0, 0);
    f.segment(through, 0, 9.67, 1, 30, 9.67, 1, REST_PX, 1);
    // a 45 degree piece one px wide (half band 0.997): the point is 0.495 px past its end along it and 0.962 across, in the ribbon, past the box's x of 10 + 0.997
    f.segment(diagonal, 0, 0, 1, 10, 10, 1, 1, 1);
    expect(lineAt(f, 11.03, 9.67)).toBe('diagonal');
  });

  it('a pixel past the end of a faint piece, inside the cap, is that piece drawn over the line that runs through it (R5-F1, trigger B)', () => {
    const f = createSceneFrame(), through = f.line('through', 0, 0), faint = f.line('faint', 0, 0);
    f.segment(through, -5, 0, 1, 30, 0, 1, REST_PX, 1);
    // alpha 0.00375: the half band is 0.5 + 0.5 - 0.003 / 0.00375 = 0.2, and the point is 0.4 past the end, inside the 0.5 px cap, where the shader draws it
    f.segment(faint, 0, 0, 1, 10, 0, 1, 1, 0.00375);
    expect(lineAt(f, 10.4, 0)).toBe('faint');
  });

  it('a pixel in the outer edge of a later line, where its coverage is under what the shader discards, is the earlier line that runs through it', () => {
    const f = createSceneFrame(), through = f.line('through', 0, 0), edge = f.line('edge', 0, 0);
    f.segment(through, 0, 9.5, 1, 30, 9.5, 1, REST_PX, 1);
    // its centre line is 0.9985 px from the pixel's centre: inside its band of 1 px (0.9 px drawn at least 1 px wide, plus 0.5), at a coverage of 0.0015 and an alpha of 0.0014
    f.segment(edge, 0, 10.4985, 1, 30, 10.4985, 1, REST_PX, 1);
    expect(lineAt(f, 10.5, 9.5)).toBe('through');
  });
});
