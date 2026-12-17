/**
 * The focused box's casing and ring are the last thing drawn in a frame (Q-1118, drive 9, D9-1): drive 9 drew a frame with the lines left out and the
 * ring read 10 to 16:1 round bench-dm-120's Assignment; with them, the accent showed along 0 to 14 of 24 pixels on three sides, because the lines, the
 * counts and the electrons were drawn after the box batch, which held the ring, and a band writes no depth. A keyboard reader's focus cue (WCAG 1.4.11)
 * was lost on a side a line crossed.
 *
 * What it prevents: the focus bands put back into the box batch, or drawn before the lines, counts or electrons; and a frame with no focused box
 * drawing a draw more than it did.
 *
 * The painter is run on a fake context (with a recording 2D context for the count digits); each draw is told by its program, and the instances of the
 * quad draws are read from the buffer they were uploaded to.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GlRecord, fakeGl } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { install2d } from '../../../../core/graph-cloud/fake-2d.fixture';
import { QI_MODE, QI_RING, QUAD_LAYOUT } from './instance-layout';
import { BOX_BANDS, BOX_FOCUSED, BOX_HOVER, FACE_FRONT, createSceneFrame, createScenePainter } from './painter';
import { QUAD_ATTR, QUAD_RING } from './painter-shaders';

const FLOATS = QUAD_LAYOUT.reduce((sum, [, n]) => sum + n, 0);
const FRONT = [100, 100, 10, 200, 100, 10, 100, 140, 10, 200, 140, 10];
/** The programs, in the order the painter builds them. */
const PROGRAMS = ['quad', 'line', 'count', 'dot'] as const;
const FOCUS_OFFSETS: readonly number[] = [BOX_BANDS.focusCase.offset, BOX_BANDS.focus.offset];

/** One draw of a frame: the program's name, its instances, and how many of them are focus bands (a band at the casing's or the ring's offset). */
interface Drawn { program: string; instances: number; focusBands: number }

function frameOf(states: readonly number[]): Drawn[] {
  const rec = new GlRecord(), canvas = document.createElement('canvas'), { undo } = install2d((c) => (c === canvas ? fakeGl(rec) : null));
  try {
    const painter = createScenePainter(canvas, () => undefined);
    painter.resize({ width: 400, height: 300 }, 1);
    const f = createSceneFrame();
    f.reset();
    states.forEach((state, i) => {
      f.box(`box${i}`, state, 0, FRONT, 0, 100, 40, 6);
      f.quad(FACE_FRONT, FRONT, 0, 100, 40, 6, 1, [0, 0, 0, 0], null);
    });
    const l = f.line('line', 0, 0);
    f.segment(l, 0, 0, 0.5, 300, 200, 0.5, 2, 1);
    f.count(l, 150, 100, 0.5, 7, 1, 1);
    f.electron(150, 100, 0.5, 3);
    painter.draw(f);
    const programs = rec.made.get('Program')!;
    const out = rec.draws.map((d): Drawn => {
      const program = PROGRAMS[programs.indexOf(d.program as object)] ?? 'unknown';
      let focusBands = 0;
      if (program === 'quad') {
        const data = rec.contents.get(rec.attributes.get(d.vao)!.get(QUAD_ATTR.c0)!)!;
        for (let i = 0; i < d.instances; i++) if (data[i * FLOATS + QI_MODE] === QUAD_RING && FOCUS_OFFSETS.includes(data[i * FLOATS + QI_RING]!)) focusBands++;
      }
      return { program, instances: d.instances, focusBands };
    });
    painter.dispose();
    return out;
  } finally { undo(); }
}
const told = (draws: readonly Drawn[]): string => draws.map((d) => d.program).join(', ');

describe('the focus casing and ring are drawn last (D9-1)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('draws the focused box\'s casing and ring after the lines, the counts and the electrons, in a draw of their own', () => {
    const draws = frameOf([BOX_FOCUSED]);
    for (const p of ['line', 'count', 'dot']) expect(draws.some((d) => d.program === p), `the control: the frame drew no ${p} (${told(draws)})`).toBe(true);
    const lastScene = Math.max(...['line', 'count', 'dot'].map((p) => draws.map((d) => d.program).lastIndexOf(p)));
    const at = draws.findIndex((d) => d.focusBands > 0);
    expect(at, `no draw held the focus casing and ring (draws in order: ${told(draws)})`).toBeGreaterThanOrEqual(0);
    expect(at, `the focus bands are drawn before a line, count or electron (draws in order: ${told(draws)})`).toBeGreaterThan(lastScene);
    expect(draws.length - 1, `something is drawn after the focus bands (draws in order: ${told(draws)})`).toBe(at);
    expect(draws[at]!.focusBands, 'the casing and the ring are not both in that draw').toBe(FOCUS_OFFSETS.length);
  });

  it('keeps no focus band in the box batch drawn first', () => {
    const draws = frameOf([BOX_FOCUSED]), first = draws.find((d) => d.program === 'quad')!;
    expect(first.focusBands, 'the box batch still holds the focus bands, under the lines').toBe(0);
  });

  it('draws nothing more for a frame with no focused box', () => {
    const draws = frameOf([BOX_HOVER]);
    expect(draws.filter((d) => d.focusBands > 0), `a draw held focus bands though no box is focused (${told(draws)})`).toEqual([]);
    expect(draws.map((d) => d.program), 'the frame\'s draws are not the faces, their depth, the lines, the counts and the electrons').toEqual(['quad', 'quad', 'line', 'count', 'dot']);
  });
});
