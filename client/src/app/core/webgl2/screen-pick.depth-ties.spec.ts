/**
 * The screen pick at equal depth (Q-1118 review 1, R2): of boxes at one depth, the pick answers the one drawn last, which is the one the reader
 * sees on top (the painter draws boxes in frame order without a depth test, so a later box covers an earlier one).
 *
 * Each case is a rule:
 * - two overlapping boxes at one depth: the higher index (drawn later) is picked, whatever order their quads are listed in;
 * - two boxes within the depth tolerance but not equal: the nearer one is picked, drawn later or earlier;
 * - the winner's own deeper quad (its side face) never takes the pick from a box that is nearer.
 */
import { describe, expect, it } from 'vitest';
import { PICK_BOX, createPickOut, pickScreen, type PickQuads, type PickSegments } from './screen-pick';

type Quad = { owner: number; depth: number; x0: number; y0: number; x1: number; y1: number };
const NO_LINES: PickSegments = { count: 0, owner: new Int32Array(0), ends: new Float32Array(0), width: new Float32Array(0), selected: new Uint8Array(0) };

function quads(list: Quad[]): PickQuads {
  const corners = new Float32Array(list.length * 12), owner = new Int32Array(list.length), opacity = new Float32Array(list.length).fill(1);
  list.forEach((q, i) => {
    owner[i] = q.owner;
    corners.set([q.x0, q.y0, q.depth, q.x1, q.y0, q.depth, q.x0, q.y1, q.depth, q.x1, q.y1, q.depth], i * 12);
  });
  return { count: list.length, owner, corners, opacity };
}
const pick = (list: Quad[], x: number, y: number): number => {
  const r = pickScreen(quads(list), NO_LINES, x, y, createPickOut(4));
  return r.kind === PICK_BOX ? r.id : -1;
};
const box = (owner: number, depth: number, x0: number): Quad => ({ owner, depth, x0, y0: 0, x1: x0 + 100, y1: 60 });

describe('screen-pick: boxes at one depth (R2)', () => {
  it('the box drawn later is picked where two at one depth overlap, in whatever order the quads are listed', () => {
    expect(pick([box(0, 50, 0), box(1, 50, 60)], 80, 30), 'the box drawn underneath was picked').toBe(1);
    expect(pick([box(1, 50, 60), box(0, 50, 0)], 80, 30), 'the pick follows the order the quads are listed in, not the order the boxes are drawn in').toBe(1);
    expect(pick([box(0, 50, 0), box(5, 50, 30), box(3, 50, 60)], 80, 30), 'of three boxes at one depth the last drawn was not picked').toBe(5);
  });

  it('within the depth tolerance the nearer box is picked', () => {
    expect(pick([box(0, 50, 0), box(1, 50.3, 60)], 80, 30), 'a box 0.3 px farther took the pick from the nearer one').toBe(0);
    expect(pick([box(0, 50.3, 0), box(1, 50, 60)], 80, 30), 'a box 0.3 px nearer lost the pick').toBe(1);
  });

  it('a box\'s own deeper quad does not take the pick from a nearer box drawn after it', () => {
    const own: Quad[] = [{ owner: 0, depth: 50, x0: 0, y0: 0, x1: 100, y1: 60 }, { owner: 0, depth: 50.2, x0: 0, y0: 0, x1: 100, y1: 60 }];
    expect(pick([...own, box(1, 50, 60)], 80, 30), 'the later box at the same depth lost to the earlier box\'s deeper quad').toBe(1);
  });
});
