/**
 * The screen pick over a frame drawn as it is listed, read against review 2 of Q-1118 (F2, F3, F4, U1): where the picture and the pick named
 * different items.
 *
 * - F2: where two boxes' quads overlap, the pick answers the owner of the quad the painter draws last at the pixel (the box colour is drawn with
 *   the depth test off, in frame order), not the owner of the nearest quad;
 * - F3: a segment the line shader discards (its drawn alpha, opacity times min(width, 1), is under 0.003) is not there to be picked;
 * - F4: a line behind a solid face is hidden where the GPU's LEQUAL test hides it: by any depth behind the face, not by 0.5 view px of it;
 * - U1: of lines reached from empty space the nearer to the pointer wins, and where two reach the same point the one drawn last, not the
 *   nearer to the viewer.
 */
import { describe, expect, it } from 'vitest';
import { PICK_BOX, PICK_LINE, PICK_NONE, createPickOut, pickScreen, type PickQuads, type PickSegments } from './screen-pick';

interface Quad { owner: number; depth: number; x0?: number; y0?: number; x1?: number; y1?: number; opacity?: number; solid?: boolean }
interface Seg { owner: number; ends: [number, number, number, number, number, number]; width?: number; layer?: number; alpha?: number }

const faces = (list: Quad[]): PickQuads => {
  const corners = new Float32Array(list.length * 12), owner = new Int32Array(list.length), opacity = new Float32Array(list.length), solid = new Uint8Array(list.length);
  list.forEach((q, i) => {
    const { x0 = 100, y0 = 100, x1 = 200, y1 = 160, depth: d } = q;
    owner[i] = q.owner; opacity[i] = q.opacity ?? 1; solid[i] = q.solid === false ? 0 : 1;
    corners.set([x0, y0, d, x1, y0, d, x0, y1, d, x1, y1, d], i * 12);
  });
  return { count: list.length, owner, corners, opacity, solid };
};
const lines = (list: Seg[]): PickSegments => {
  const ends = new Float32Array(list.length * 6), owner = new Int32Array(list.length), width = new Float32Array(list.length);
  const selected = new Uint8Array(list.length), layer = new Uint8Array(list.length), alpha = new Float32Array(list.length);
  list.forEach((s, i) => { owner[i] = s.owner; ends.set(s.ends, i * 6); width[i] = s.width ?? 2; layer[i] = s.layer ?? 0; alpha[i] = s.alpha ?? 1; });
  return { count: list.length, owner, ends, width, selected, layer, alpha };
};
const pick = (q: PickQuads, s: PickSegments, x: number, y: number) => ({ ...pickScreen(q, s, x, y, createPickOut(8)) });
const NONE = lines([]);

describe('boxes drawn over one another (F2)', () => {
  it('the owner of the quad drawn last at the pixel is picked, though a quad drawn earlier is nearer the viewer there', () => {
    // box 0 is drawn first: its front face at depth 100 covers x 0..150. box 1 is drawn after it: its side face, deeper at the pixel (104), covers x 100..250
    const q = faces([{ owner: 0, depth: 100, x0: 0, x1: 150 }, { owner: 1, depth: 104, x0: 100, x1: 250 }]);
    expect(pick(q, NONE, 125, 130), 'the box drawn under the other was picked').toMatchObject({ kind: PICK_BOX, id: 1 });
    expect(pick(q, NONE, 50, 130), 'away from the overlap the box drawn first is the one drawn').toMatchObject({ kind: PICK_BOX, id: 0 });
    expect(pick(q, NONE, 220, 130)).toMatchObject({ kind: PICK_BOX, id: 1 });
  });

  it('a quad that is drawn at nothing (under the opacity floor) is not on top', () => {
    const q = faces([{ owner: 0, depth: 100, x0: 0, x1: 150 }, { owner: 1, depth: 104, x0: 100, x1: 250, opacity: 0.001 }]);
    expect(pick(q, NONE, 125, 130)).toMatchObject({ kind: PICK_BOX, id: 0 });
  });
});

describe('a segment the line shader discards is not picked (F3)', () => {
  const faint = faces([{ owner: 7, depth: 50, opacity: 0.3, solid: false }]);
  const across = (alpha: number, width = 2) => lines([{ owner: 3, ends: [100, 130, 20, 200, 130, 20], alpha, width }]);

  it('its drawn alpha under 0.003: the box under it is picked', () => {
    expect(pick(faint, across(0.0025), 150, 130), 'a line nobody can see took the pick from the box').toMatchObject({ kind: PICK_BOX, id: 7 });
    expect(pick(faint, across(0.01), 150, 130)).toMatchObject({ kind: PICK_LINE, id: 3 });
  });

  it('and nothing in empty space within its reach', () => {
    expect(pick(faces([]), across(0.0025), 150, 136)).toMatchObject({ kind: PICK_NONE });
    expect(pick(faces([]), across(0.01), 150, 136)).toMatchObject({ kind: PICK_LINE, id: 3 });
  });
});

describe('a line over a solid face is hidden where the depth test hides it (F4)', () => {
  const solid = faces([{ owner: 7, depth: 100 }]);
  const at = (depth: number) => lines([{ owner: 3, ends: [100, 130, depth, 200, 130, depth] }]);

  it('0.3 px behind the face is the face; at its depth and in front of it is the line', () => {
    expect(pick(solid, at(100.3), 150, 130), 'a line the GPU hides behind the face was picked').toMatchObject({ kind: PICK_BOX, id: 7 });
    expect(pick(solid, at(100), 150, 130), 'a line at the face\'s own depth is drawn (LEQUAL)').toMatchObject({ kind: PICK_LINE, id: 3 });
    expect(pick(solid, at(99.7), 150, 130)).toMatchObject({ kind: PICK_LINE, id: 3 });
  });

  it('and out of the face, within reach, a line behind its edge is not reached through it', () => {
    expect(pick(faces([{ owner: 7, depth: 100, x0: 100, x1: 200, y0: 100, y1: 160 }]), lines([{ owner: 3, ends: [100, 158, 100.3, 200, 158, 100.3] }]), 150, 165)).toMatchObject({ kind: PICK_NONE });
  });
});

describe('the reach ranks by the pointer, then by the draw (U1)', () => {
  /** Two lines end at (100, 100): owner 0 along y, depth 10, drawn first; owner 1 along x, depth 90, drawn after it. The pointer is 8 px beyond the end. */
  const meeting = (): PickSegments => lines([{ owner: 0, ends: [0, 100, 10, 100, 100, 10] }, { owner: 1, ends: [100, 0, 90, 100, 100, 90] }]);

  it('where two lines reach the same point the one drawn last is picked, whatever its depth', () => {
    expect(pick(faces([]), meeting(), 108, 100), 'the line drawn under the other was reached').toMatchObject({ kind: PICK_LINE, id: 1 });
  });

  it('a line nearer the pointer is reached before a line nearer the viewer', () => {
    const s = lines([{ owner: 0, ends: [0, 100, 10, 100, 100, 10] }, { owner: 1, ends: [0, 106, 90, 100, 106, 90] }]);
    expect(pick(faces([]), s, 50, 108), 'a line 8 px away won over a line 2 px away').toMatchObject({ kind: PICK_LINE, id: 1 });
  });
});
