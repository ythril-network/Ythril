/**
 * The painter's instance layouts and the offsets its writer uses (Q-1118, the gate of named values): each offset lies where its attribute starts
 * in the layout, and each layout's floats are the instance's whole length.
 *
 * What it prevents: a field added to an attribute (a wider `iLook`) with the offsets after it left where they were, so the writer puts a number in
 * the next field and the picture is wrong in a way no numeric spec of the frame sees.
 */
import { describe, expect, it } from 'vitest';
import {
  CI_AT, CI_COLOUR, CI_VALUE, COUNT_LAYOUT, DI_AT, DI_RADIUS, DOT_LAYOUT, LI_COLOUR, LI_ENDS, LI_WIDTH, LINE_LAYOUT, QI_BORDER, QI_CORNERS, QI_FILL, QI_RADIUS, QI_RING,
  QI_SOLID, QI_UV, QI_WIDTH, QUAD_LAYOUT, type InstanceLayout,
} from './instance-layout';

/** The float each attribute of `layout` starts at, by its place in the list, and the instance's length. */
const startsOf = (layout: InstanceLayout): { starts: number[]; floats: number } => {
  const starts: number[] = [];
  let floats = 0;
  for (const [, n] of layout) { starts.push(floats); floats += n; }
  return { starts, floats };
};

describe('the painter instance layouts', () => {
  it('puts each quad field where its attribute starts, and the last field is the last float', () => {
    const { starts, floats } = startsOf(QUAD_LAYOUT);
    // attributes: c0 c1 c2 c3 fill border look shape uv ring solid
    expect([QI_CORNERS, QI_FILL, QI_BORDER, QI_RADIUS, QI_WIDTH, QI_UV, QI_RING, QI_SOLID]).toEqual([starts[0], starts[4], starts[5], starts[6], starts[7], starts[8], starts[9], starts[10]]);
    expect(QI_SOLID).toBe(floats - 1);
  });

  it('puts each line, count and dot field where its attribute starts', () => {
    const line = startsOf(LINE_LAYOUT), count = startsOf(COUNT_LAYOUT), dot = startsOf(DOT_LAYOUT);
    expect([LI_ENDS, LI_COLOUR, LI_WIDTH]).toEqual([line.starts[0], line.starts[2], line.starts[3]]);
    expect([CI_AT, CI_VALUE, CI_COLOUR]).toEqual(count.starts);
    expect([DI_AT, DI_RADIUS]).toEqual(dot.starts);
  });
});
