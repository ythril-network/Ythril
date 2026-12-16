/**
 * The shared screen pick (Q-1118, D4 as amended by V4 and mockup rounds 3-5; the green-lit mockup's pickAt): which one item the pointer is on,
 * read from what is drawn on the screen, not from a box's front-face rectangle.
 *
 * Each case is a rule of the design:
 * - the nearest drawn item at the pointer wins: a box face, side face or corner under the pointer beats a line behind it, and a line in front of
 *   a box beats the box;
 * - within 0.5 view px of depth the shorter cursor distance wins (a box under the pointer counts 0), then the lower id;
 * - a box is pickable down to opacity 0.005 and not below;
 * - only where nothing is drawn does a line within 10 CSS px win, and only a line that is itself on top at its own nearest point;
 * - the lines tied within the depth epsilon come back in a caller-supplied out-buffer, winner first, and a call allocates nothing;
 * - a selected line is drawn 1 CSS px wider than rest and is picked at that width (the rule lives in the pick, so no caller can drop it).
 *
 * Signatures (chosen here; the plan names screen-pick and its rules, not its shape):
 *   pickScreen(quads: PickQuads, segments: PickSegments, x: number, y: number, out: PickOut): PickOut
 *   createPickOut(maxTies: number): PickOut   -> { kind, id, ties: Int32Array, tieCount }
 *   PickQuads { count, owner: Int32Array, corners: Float32Array (x, y, depth per corner; corners (0,0) (1,0) (0,1) (1,1)), opacity: Float32Array }
 *   PickSegments { count, owner: Int32Array, ends: Float32Array (ax, ay, adepth, bx, by, bdepth), width: Float32Array (rest width, CSS px),
 *                  selected: Uint8Array }
 *   PICK_NONE, PICK_BOX, PICK_LINE. Depth is view depth: smaller is nearer the viewer.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type * as ScreenPick from './screen-pick';

type PickQuads = ScreenPick.PickQuads;
type PickSegments = ScreenPick.PickSegments;
let PICK_BOX: number, PICK_LINE: number, PICK_NONE: number;
let createPickOut: typeof ScreenPick.createPickOut, pickScreen: typeof ScreenPick.pickScreen;
// loaded through a computed name (vite resolves a literal one when it collects the file), so the file collects its cases while the module does
// not exist yet and each is counted red
beforeAll(async () => {
  const name = './screen-pick';
  ({ PICK_BOX, PICK_LINE, PICK_NONE, createPickOut, pickScreen } = (await import(/* @vite-ignore */ name)) as typeof ScreenPick);
});

type Quad = { owner: number; c: [number, number, number][]; opacity?: number };
type Seg = { owner: number; a: [number, number, number]; b: [number, number, number]; width?: number; selected?: boolean };

/** A screen rectangle at one depth, as a front face draws. */
const rect = (owner: number, x0: number, y0: number, x1: number, y1: number, depth: number, opacity = 1): Quad =>
  ({ owner, c: [[x0, y0, depth], [x1, y0, depth], [x0, y1, depth], [x1, y1, depth]], opacity });

function quads(list: Quad[]): PickQuads {
  const corners = new Float32Array(list.length * 12), owner = new Int32Array(list.length), opacity = new Float32Array(list.length);
  list.forEach((q, i) => { owner[i] = q.owner; opacity[i] = q.opacity ?? 1; q.c.forEach((p, k) => corners.set(p, i * 12 + k * 3)); });
  return { count: list.length, owner, corners, opacity };
}
function segments(list: Seg[]): PickSegments {
  const ends = new Float32Array(list.length * 6), owner = new Int32Array(list.length), width = new Float32Array(list.length), selected = new Uint8Array(list.length);
  list.forEach((s, i) => { owner[i] = s.owner; width[i] = s.width ?? 2; selected[i] = s.selected ? 1 : 0; ends.set([...s.a, ...s.b], i * 6); });
  return { count: list.length, owner, ends, width, selected };
}

const BOX = 11, LINE = 21, OTHER_LINE = 22;
/** A box face from (100, 100) to (200, 160) at depth 50, and a horizontal line through y 130 from x 0 to 400. */
const face = (depth = 50, opacity = 1): Quad => rect(BOX, 100, 100, 200, 160, depth, opacity);
const line = (depth: number, owner = LINE, y = 130, width = 2, selected = false): Seg => ({ owner, a: [0, y, depth], b: [400, y, depth], width, selected });

const pick = (q: Quad[], s: Seg[], x: number, y: number) => {
  const out = createPickOut(8);
  const r = pickScreen(quads(q), segments(s), x, y, out);
  return { kind: r.kind, id: r.id, ties: [...r.ties.subarray(0, r.tieCount)] };
};

describe('screen-pick: the nearest drawn item at the pointer wins (D4, rounds 3-5)', () => {
  it('a box face under the pointer beats a line behind it; a line in front of the box beats the box', () => {
    expect(pick([face(50)], [line(80)], 150, 130), 'a line behind a box face took the pick from the box').toMatchObject({ kind: PICK_BOX, id: BOX });
    expect(pick([face(50)], [line(20)], 150, 130), 'a line in front of a box face lost the pick to the box').toMatchObject({ kind: PICK_LINE, id: LINE });
  });

  it('a side face or corner of the box (another quad it owns) beats a line behind it', () => {
    // the right side face, seen at a slant: from the front face's right edge (depth 50) back to depth 90
    const side: Quad = { owner: BOX, c: [[200, 100, 50], [214, 96, 90], [200, 160, 50], [214, 156, 90]] };
    expect(pick([face(50), side], [line(120)], 207, 130), 'a line behind the box\'s side face took the pick').toMatchObject({ kind: PICK_BOX, id: BOX });
    // the corner at the top right, where the side face meets the top: a sliver of the side quad above the front face's top edge
    expect(pick([face(50), side], [line(120, LINE, 99)], 211, 99), 'a line behind the box\'s corner took the pick').toMatchObject({ kind: PICK_BOX, id: BOX });
  });

  it('within 0.5 view px of depth the shorter cursor distance wins, a box under the pointer counting 0; then the lower id', () => {
    // a line 0.3 px nearer than the face, 0.6 px off the pointer: inside the epsilon, the box (distance 0) wins
    expect(pick([face(50)], [line(49.7, LINE, 130.6)], 150, 130), 'a line within the depth epsilon beat a box under the pointer').toMatchObject({ kind: PICK_BOX, id: BOX });
    // the same line 0.6 px nearer: outside the epsilon, the nearer line wins
    expect(pick([face(50)], [line(49.4, LINE, 130.6)], 150, 130), 'a line nearer than the epsilon lost to the box behind it').toMatchObject({ kind: PICK_LINE, id: LINE });
    // two lines tied in depth: the one nearer the cursor
    expect(pick([], [line(40, OTHER_LINE, 130.9, 3), line(40.2, LINE, 130.2, 3)], 150, 130), 'within the epsilon the line farther from the cursor won').toMatchObject({ kind: PICK_LINE, id: LINE });
    // the same depth and the same distance: the lower id
    expect(pick([], [line(40, OTHER_LINE), line(40, LINE)], 150, 130), 'a tie in depth and distance did not go to the lower id').toMatchObject({ kind: PICK_LINE, id: LINE });
  });

  it('a box is pickable down to opacity 0.005 and not below', () => {
    expect(pick([face(50, 0.005)], [], 150, 120), 'a box at opacity 0.005 was not picked').toMatchObject({ kind: PICK_BOX, id: BOX });
    expect(pick([face(50, 0.0049)], [], 150, 120), 'a box below opacity 0.005 was picked').toMatchObject({ kind: PICK_NONE });
    expect(pick([face(50, 0.0049)], [line(80)], 150, 130), 'a box below 0.005 still hid the line behind it').toMatchObject({ kind: PICK_LINE, id: LINE });
  });

  it('only where nothing is drawn does a line within 10 CSS px win, and only if it is on top at its own nearest point', () => {
    // empty space, 6 px off the line: the line
    expect(pick([], [line(40)], 300, 136), 'a line 6 px off the pointer in empty space was not picked').toMatchObject({ kind: PICK_LINE, id: LINE });
    // 11 px off: nothing
    expect(pick([], [line(40)], 300, 141), 'a line 11 px off the pointer was picked').toMatchObject({ kind: PICK_NONE });
    // the pointer over a box, a line 6 px off it in front: the box is drawn at the pointer, so the box
    expect(pick([face(50)], [line(20, LINE, 136)], 150, 130), 'a line within reach beat the box drawn under the pointer').toMatchObject({ kind: PICK_BOX, id: BOX });
    // the pointer just below the box, the line's nearest point under the box and behind it: that line is not on top there
    expect(pick([face(50)], [line(80, LINE, 158)], 150, 165), 'a line hidden behind a box at its own nearest point was picked from outside the box').toMatchObject({ kind: PICK_NONE });
    // the same line in front of the box at its nearest point: it is on top there, so it is picked
    expect(pick([face(50)], [line(20, LINE, 158)], 150, 165), 'a line on top at its nearest point was not picked within reach').toMatchObject({ kind: PICK_LINE, id: LINE });
  });

  it('a selected line is drawn 1 CSS px wider and picked at that width', () => {
    // a 2 px line in front of a box, the pointer 1.8 px off its centre and over the box: its drawn band reaches half its width plus the half px of its edge's smoothing (1.5 at rest, 2 when 1 px wider), so it is drawn there only when selected
    expect(pick([face(50)], [line(20, LINE, 128.2, 2, true)], 150, 130), 'the selected line was not picked at its 1 px wider width').toMatchObject({ kind: PICK_LINE, id: LINE });
    expect(pick([face(50)], [line(20, LINE, 128.2, 2, false)], 150, 130), 'a line at rest width was picked beyond its drawn band').toMatchObject({ kind: PICK_BOX, id: BOX });
  });
});

describe('screen-pick: ties in the caller\'s buffer, no allocation (V4)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('the lines tied within the epsilon come back in the out-buffer, winner first; the out-buffer is the one returned', () => {
    const q = quads([]), s = segments([line(40, 9), line(40, 7), line(60, 5, 130)]);
    const out = createPickOut(4), ties = out.ties;
    const r = pickScreen(q, s, 150, 130, out);
    expect(r, 'the pick did not answer in the caller\'s out-buffer').toBe(out);
    expect(r.ties, 'the pick replaced the caller\'s tie buffer').toBe(ties);
    expect([r.kind, r.id], 'the shared trunk did not go to its lower id').toEqual([PICK_LINE, 7]);
    expect([...r.ties.subarray(0, r.tieCount)], 'the tied routes of the trunk are not in the out-buffer, winner first (the line behind is no tie)').toEqual([7, 9]);
  });

  it('a pick constructs no typed array, Map or Set', () => {
    const q = quads([face(50)]), s = segments([line(80), line(20, OTHER_LINE, 150)]), out = createPickOut(4);
    const made: string[] = [];
    for (const name of ['Float32Array', 'Float64Array', 'Int32Array', 'Uint8Array', 'Uint32Array', 'Map', 'Set']) {
      const real = (globalThis as Record<string, unknown>)[name] as new (...a: unknown[]) => unknown;
      vi.stubGlobal(name, new Proxy(real, { construct(t, args) { made.push(name); return Reflect.construct(t, args); } }));
    }
    for (const [x, y] of [[150, 130], [300, 136], [150, 150], [10, 10]]) pickScreen(q, s, x, y, out);
    vi.unstubAllGlobals();
    expect(out.kind, 'the last pick (empty space) did not clear the out-buffer').toBe(PICK_NONE);
    expect(made, 'a pick allocated').toEqual([]);
  });
});
