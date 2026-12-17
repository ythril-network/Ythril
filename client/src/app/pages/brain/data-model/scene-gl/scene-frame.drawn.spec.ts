/**
 * The frame the scene writes is picked as the painter draws it (Q-1118 review 2, F3 and U2): the pick reads the numbers the frame carries, so a
 * line the line shader discards is not in it, and a hovered or lit line is picked at the width it is drawn at.
 *
 * - F3: a segment whose drawn alpha (its opacity, as the look gives it, times min(drawn width, 1)) is under 0.003 is discarded by the shader: the
 *   crossfade's old path at its last frames, over a faint box, is not what the pointer is on;
 * - U2: a hovered line is drawn 1.4x wide and a selected line 1 px wider: the pick's band is the drawn one. A line joined to the hovered box is
 *   drawn 1.25x wide in a casing, but its look follows the hover and the hover follows the pick, so the pick reads it at rest.
 */
import { describe, expect, it } from 'vitest';
import { ScenePick } from './pick';
import { FACE_FRONT, LINE_HOVER, LINE_LIT, LINE_SEL, createSceneFrame, lineLook, type LineLook, type SceneFrame } from './scene-frame';

/** A box face from (100, 100) to (200, 160) at depth `depth`, opacity `opacity` with a fill of alpha `fillAlpha`; one line across it at y 130, depth 20. */
function frameOf(opts: { depth?: number; opacity?: number; fillAlpha?: number; state?: number; rest?: number; lineOpacity?: number; y?: number }): SceneFrame {
  const f = createSceneFrame(), d = opts.depth ?? 50;
  f.reset();
  const c = [100, 100, d, 200, 100, d, 100, 160, d, 200, 160, d];
  f.box('box', 0, 0, c, 0, 100, 60, 0);
  f.quad(FACE_FRONT, c, 0, 100, 60, 0, opts.opacity ?? 1, [1, 1, 1, opts.fillAlpha ?? 1], null);
  const l = f.line('line', opts.state ?? 0, 0);
  f.segment(l, 0, opts.y ?? 130, 20, 400, opts.y ?? 130, 20, opts.rest ?? 2, opts.lineOpacity ?? 1);
  return f;
}
const pickAt = (f: SceneFrame, x: number, y: number): string | null => {
  const t = new ScenePick().at(f, x, y, 1);
  return t === null ? null : t.kind === 'box' ? t.id : t.key;
};

describe('a line the shader discards is not picked (F3)', () => {
  it('the crossfade\'s old path at k = 0.995 over a faint box: the box', () => {
    // a line of opacity 0.5 at the end of its crossfade is written at 0.5 * (1 - 0.995) = 0.0025
    expect(pickAt(frameOf({ opacity: 0.3, fillAlpha: 0.5, lineOpacity: 0.5 * (1 - 0.995) }), 150, 130), 'a line nobody can see took the pick').toBe('box');
    expect(pickAt(frameOf({ opacity: 0.3, fillAlpha: 0.5, lineOpacity: 0.5 * (1 - 0.98) }), 150, 130), 'a line still drawn lost the pick').toBe('line');
  });

  it('a line under 1 px wide is drawn with the less coverage', () => {
    // the line's centre is on the pointer's pixel centre (130.5): a pixel half a px off a line is covered by half, and the shader discards it at this alpha
    expect(pickAt(frameOf({ opacity: 0.3, fillAlpha: 0.5, rest: 0.5, lineOpacity: 0.005, y: 130.5 }), 150, 130)).toBe('box');
    expect(pickAt(frameOf({ opacity: 0.3, fillAlpha: 0.5, rest: 1, lineOpacity: 0.005, y: 130.5 }), 150, 130)).toBe('line');
  });
});

describe('the pick reads the width a line is drawn at (U2)', () => {
  // a 4 px line at y 130 over a face behind it; the pointer (the centre of its pixel, 132.5) 2.5 px off its centre: past the rest band (2 + 0.5), inside the drawn one when it is wider
  it('a hovered line, drawn 1.4x wide', () => {
    expect(pickAt(frameOf({ depth: 80, rest: 4 }), 150, 132.9), 'at rest the pointer is on the face').toBe('box');
    expect(pickAt(frameOf({ depth: 80, rest: 4, state: LINE_HOVER }), 150, 132.9), 'the pointer is on the hovered line\'s drawn band').toBe('line');
  });

  it('a line joined to the hovered box is picked at its rest width: its widening and casing follow the hover, which follows the pick', () => {
    expect(pickAt(frameOf({ depth: 80, rest: 2, state: LINE_LIT }), 150, 133), 'the pointer on the lit casing would hover the line and unlight it').toBe('box');
    expect(pickAt(frameOf({ depth: 80, rest: 2, state: LINE_LIT }), 150, 130.9), 'a lit line is picked within its rest band').toBe('line');
    expect(pickAt(frameOf({ depth: 80, rest: 2, state: LINE_LIT, lineOpacity: 0.001 }), 150, 130), 'a lit line is as faint to the pick as at rest').toBe('box');
  });

  it('a selected line, 1 px wider (as before)', () => {
    expect(pickAt(frameOf({ depth: 80, rest: 4, state: LINE_SEL }), 150, 132.9)).toBe('line');
    expect(pickAt(frameOf({ depth: 80, rest: 4 }), 150, 132.9)).toBe('box');
  });
});

describe('a thin selected line is picked as wide as it is drawn (R4-F2)', () => {
  // a 1 px line at y 130.1, selected: drawn 2 px wide (rest plus the pad), so its band reaches 1 + 0.5 px of edge smoothing; the pointer's pixel centre (131.5) is 1.4 px off
  it('a selected line at rest width 1, hovered or not', () => {
    expect(pickAt(frameOf({ depth: 80, rest: 1, y: 130.1 }), 150, 131.9), 'premise: at rest the pointer is on the face').toBe('box');
    expect(pickAt(frameOf({ depth: 80, rest: 1, y: 130.1, state: LINE_SEL }), 150, 131.9), 'the pointer is on the selected line\'s drawn 2 px').toBe('line');
    expect(pickAt(frameOf({ depth: 80, rest: 1, y: 130.1, state: LINE_SEL | LINE_HOVER }), 150, 131.9), 'the pointer is on the hovered selected line\'s drawn band').toBe('line');
  });

  it('a hovered selected line is drawn at least as wide as the selected line not hovered, whatever its rest width', () => {
    const out: LineLook = { width: 0, opacity: 0, colour: 'rest' };
    for (const rest of [0.5, 1, 1.5, 2, 2.5, 3, 4]) {
      const unhovered = lineLook(LINE_SEL, rest, 1, 1, out).width;
      expect(lineLook(LINE_SEL | LINE_HOVER, rest, 1, 1, out).width, `at rest width ${rest} the hover draws the selected line narrower`).toBeGreaterThanOrEqual(unhovered);
    }
  });
});
