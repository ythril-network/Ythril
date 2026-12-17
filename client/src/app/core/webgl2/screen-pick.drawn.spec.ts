/**
 * The screen pick over a frame that carries its draw order (Q-1118 drive finding V2): where lines overlap, or a line lies over a box's faded face,
 * the item the pick answers is the one the painter draws last at that point, so the picture and the pick never disagree.
 *
 * A frame carries its draw order when its segments give each one a `layer` (0 a resting line, 1 the hovered line, 2 a line lit by a hovered box:
 * the painter draws the layers in that order and the segments of one layer in the frame's order) and, optionally, its quads a `solid` flag (a face
 * that writes depth: a line behind it is hidden; a line behind a face that is not solid is drawn over it). A frame without them is picked by
 * depth alone (screen-pick.spec.ts).
 *
 * - of overlapping lines the one drawn last wins, whatever its depth: a nearer line drawn first is under the farther one drawn after it;
 * - a hovered line (layer 1) is drawn over resting lines, a lit line (layer 2) over both;
 * - a line over a face that is not solid is the line, even where the face is nearer; behind a solid face it is the box; in front of one the line;
 * - the lines tied at the pointer come back drawn-last first.
 */
import { describe, expect, it } from 'vitest';
import { PICK_BOX, PICK_LINE, PICK_NONE, createPickOut, pickScreen, type PickQuads, type PickSegments } from './screen-pick';

interface Seg { owner: number; ends: [number, number, number, number, number, number]; width?: number; layer?: number }
interface Quad { owner: number; depth: number; opacity?: number; solid: boolean }

const lines = (list: Seg[]): PickSegments => {
  const ends = new Float32Array(list.length * 6), owner = new Int32Array(list.length), width = new Float32Array(list.length);
  const selected = new Uint8Array(list.length), layer = new Uint8Array(list.length);
  list.forEach((s, i) => { owner[i] = s.owner; ends.set(s.ends, i * 6); width[i] = s.width ?? 2; layer[i] = s.layer ?? 0; });
  return { count: list.length, owner, ends, width, selected, layer };
};
/** Every quad is the rectangle 100,100 to 200,160 at its depth. */
const faces = (list: Quad[]): PickQuads => {
  const corners = new Float32Array(list.length * 12), owner = new Int32Array(list.length), opacity = new Float32Array(list.length), solid = new Uint8Array(list.length);
  list.forEach((q, i) => {
    owner[i] = q.owner; opacity[i] = q.opacity ?? 1; solid[i] = q.solid ? 1 : 0;
    corners.set([100, 100, q.depth, 200, 100, q.depth, 100, 160, q.depth, 200, 160, q.depth], i * 12);
  });
  return { count: list.length, owner, corners, opacity, solid };
};
const NO_FACES = faces([]);
const NO_LINES = lines([]);
const pick = (q: PickQuads, s: PickSegments, x: number, y: number) => ({ ...pickScreen(q, s, x, y, createPickOut(8)) });

/** Two lines crossing at (50, 50): owner 0 along the first diagonal, owner 1 along the second. */
const across = (a: Partial<Seg>, b: Partial<Seg>): PickSegments =>
  lines([{ owner: 0, ends: [0, 0, 10, 100, 100, 10], ...a }, { owner: 1, ends: [0, 100, 90, 100, 0, 90], ...b }]);

describe('the item drawn last wins (V2)', () => {
  it('of two crossing lines the one drawn later is picked, though the one drawn first is nearer the viewer', () => {
    // owner 0 is at depth 10 and drawn first; owner 1 is at depth 90 and drawn after it, so it is the one on top in the picture
    expect(pick(NO_FACES, across({}, {}), 50, 50), 'the line drawn under the other was picked').toMatchObject({ kind: PICK_LINE, id: 1 });
  });

  it('and the other way round: the later of two lines is picked at any depth', () => {
    expect(pick(NO_FACES, across({ ends: [0, 0, 90, 100, 100, 90] }, { ends: [0, 100, 10, 100, 0, 10] }), 50, 50)).toMatchObject({ kind: PICK_LINE, id: 1 });
    expect(pick(NO_FACES, across({ owner: 1 }, { owner: 0 }), 50, 50), 'the owner number decides, not the draw order').toMatchObject({ kind: PICK_LINE, id: 0 });
  });

  it('the hovered line (layer 1) is drawn over the resting ones, a lit line (layer 2) over both, wherever they stand in the frame', () => {
    expect(pick(NO_FACES, across({ layer: 1 }, {}), 50, 50)).toMatchObject({ kind: PICK_LINE, id: 0 });
    expect(pick(NO_FACES, across({ layer: 2 }, { layer: 1 }), 50, 50)).toMatchObject({ kind: PICK_LINE, id: 0 });
    expect(pick(NO_FACES, across({ layer: 1 }, { layer: 2 }), 50, 50)).toMatchObject({ kind: PICK_LINE, id: 1 });
  });

  it('the lines under the pointer come back drawn-last first', () => {
    const out = createPickOut(8);
    pickScreen(NO_FACES, across({}, {}), 50, 50, out);
    expect([...out.ties.subarray(0, out.tieCount)]).toEqual([1, 0]);
  });

  it('away from the crossing each line is picked where it is drawn', () => {
    const s = across({}, {});
    expect(pick(NO_FACES, s, 20, 20)).toMatchObject({ kind: PICK_LINE, id: 0 });
    expect(pick(NO_FACES, s, 20, 80)).toMatchObject({ kind: PICK_LINE, id: 1 });
    expect(pick(NO_FACES, s, 95, 50)).toMatchObject({ kind: PICK_NONE });
  });
});

describe('a line over a face that is not solid (V2)', () => {
  /** A line across the face at depth `line`, the face at depth `face`. */
  const over = (face: Quad, line: number) => pick(faces([face]), lines([{ owner: 3, ends: [100, 130, line, 200, 130, line] }]), 150, 130);

  it('is the line even where the face is nearer the viewer: the painter draws the line over a face that writes no depth', () => {
    expect(over({ owner: 7, depth: 20, opacity: 0.3, solid: false }, 60), 'the faded face was picked under a line drawn over it').toMatchObject({ kind: PICK_LINE, id: 3 });
  });

  it('is the box where the face is solid and nearer: the face hides the line', () => {
    expect(over({ owner: 7, depth: 20, solid: true }, 60)).toMatchObject({ kind: PICK_BOX, id: 7 });
  });

  it('is the line where it is nearer than a solid face, and where no face is solid, wherever the faces are', () => {
    expect(over({ owner: 7, depth: 60, solid: true }, 20)).toMatchObject({ kind: PICK_LINE, id: 3 });
    expect(over({ owner: 7, depth: 60, opacity: 0.3, solid: false }, 20)).toMatchObject({ kind: PICK_LINE, id: 3 });
  });

  it('a solid face farther than a faded one still hides a line behind it', () => {
    const q = faces([{ owner: 7, depth: 30, opacity: 0.3, solid: false }, { owner: 8, depth: 50, solid: true }]);
    const behind = lines([{ owner: 3, ends: [100, 130, 70, 200, 130, 70] }]), between = lines([{ owner: 3, ends: [100, 130, 40, 200, 130, 40] }]);
    expect(pick(q, behind, 150, 130), 'a line behind a solid face was picked').toMatchObject({ kind: PICK_BOX });
    expect(pick(q, between, 150, 130), 'a line in front of the solid face and behind the faded one is drawn over both').toMatchObject({ kind: PICK_LINE, id: 3 });
  });

  it('a box with no line at the pointer is picked as before, the nearest of its faces', () => {
    // (the frame lists the boxes far to near, as the painter draws them, so the nearer face is drawn last, and the pick answers the quad drawn last: F2)
    expect(pick(faces([{ owner: 8, depth: 50, solid: true }, { owner: 7, depth: 20, opacity: 0.3, solid: false }]), NO_LINES, 150, 130)).toMatchObject({ kind: PICK_BOX, id: 7 });
  });
});

describe('the reach (V2)', () => {
  it('a line within 10 px of the pointer is picked where nothing is drawn, unless a solid face hides it at its nearest point', () => {
    const s = lines([{ owner: 3, ends: [0, 40, 50, 100, 40, 50] }]);
    expect(pick(NO_FACES, s, 50, 48)).toMatchObject({ kind: PICK_LINE, id: 3 });
    expect(pick(faces([{ owner: 7, depth: 20, solid: true }]), lines([{ owner: 3, ends: [100, 105, 50, 200, 105, 50] }]), 150, 98), 'a line hidden at its nearest point was reached').toMatchObject({ kind: PICK_NONE });
  });
});
