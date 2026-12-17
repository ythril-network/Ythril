/**
 * The line shaders say what the screen pick measures (Q-1118, review 5: R5-F3 and G-3). Both are SOURCE CHECKS: a unit test has no GPU, so each reads
 * the GLSL text the painter compiles and expects the rule in it; the browser drive is what shows the picture.
 *
 * - R5-F3: the band's side coordinate `vSide` is interpolated in screen space, as the pick measures the band. A varying is interpolated with
 *   perspective by default, and the two ends of a piece have different clip w (depth over the camera distance), so the band would drift from the
 *   pick on a piece whose ends differ in depth. WebGL2's GLSL ES 3.00 has no `noperspective`, so the vertex shader writes the side times the clip w
 *   and the fragment shader multiplies by `gl_FragCoord.w` (the screen-linear 1 / w), which cancels the perspective.
 * - G-3: the numbers the shader shares with the pick (the alpha floor under which a fragment is discarded, the edge smoothing, the length under which
 *   a piece has no direction, the cap past each end) are the pick's exported constants written into the source, each exactly.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE_ALPHA_FLOOR, LINE_CAP_PX, LINE_EDGE_PX, NO_LENGTH } from '../../../../core/webgl2/screen-pick';
import { LINE_FRAGMENT, LINE_VERTEX } from './painter-shaders';

describe('vSide is interpolated in screen space (R5-F3, a source check)', () => {
  it('the vertex shader writes the side times the clip w (the clip position it also draws at), and the fragment shader multiplies it by gl_FragCoord.w', () => {
    expect(LINE_VERTEX, 'vSide leaves the vertex shader as the perspective-correct varying it is by default').toMatch(/vSide\s*=\s*side\s*\*\s*hw\s*\*\s*clip\.w\s*;/);
    expect(LINE_FRAGMENT, 'vSide is read by the fragment shader without undoing the perspective').toMatch(/vSide\s*\*\s*gl_FragCoord\.w/);
  });

  it('neither stage uses noperspective, which GLSL ES 3.00 does not have (the program would not compile)', () => {
    expect(LINE_VERTEX).not.toContain('noperspective');
    expect(LINE_FRAGMENT).not.toContain('noperspective');
  });
});

describe('the line shaders write the pick\'s constants, exactly (G-3, a source check)', () => {
  /** The shader source of a number: its JavaScript text, which a float32 reads back to the same value. */
  const written = (n: number, before = ''): RegExp => new RegExp(`${before}(?<![\\w.])${String(n).replace(/\./g, '\\.')}(?![\\w.])`);

  it('the cap past each end is LINE_CAP_PX, whatever its decimals', () => {
    expect(LINE_VERTEX).toMatch(written(LINE_CAP_PX, '\\(t \\* 2\\.0 - 1\\.0\\) \\* '));
  });

  it('a piece with no direction is under NO_LENGTH', () => {
    expect(LINE_VERTEX).toMatch(written(NO_LENGTH, 'len > '));
  });

  it('a fragment is discarded under LINE_ALPHA_FLOOR and the coverage reaches LINE_EDGE_PX past the half width', () => {
    expect(LINE_FRAGMENT).toMatch(written(LINE_ALPHA_FLOOR, 'a < '));
    expect(LINE_FRAGMENT).toMatch(new RegExp(`vHalf \\+ ${LINE_EDGE_PX.toString().replace(/\./g, '\\.')} - abs`));
  });
});

describe('the shader holds no literal that stands for LINE_EDGE_PX (lens I-3, a source check)', () => {
  const PICK = '../../../../core/webgl2/screen-pick';
  afterEach(() => { vi.doUnmock(PICK); vi.resetModules(); });

  it('the quad is padded by two edge widths: with LINE_EDGE_PX changed, the pad in the source changes with it', async () => {
    vi.resetModules();
    vi.doMock(PICK, async () => ({ ...(await vi.importActual<object>(PICK)), LINE_EDGE_PX: 0.75 }));
    const { LINE_VERTEX: vertex } = await import('./painter-shaders');
    expect(vertex, 'the quad pad is a literal, not twice LINE_EDGE_PX').toMatch(/hw = drawn \* 0\.5 \+ 1\.5;/);
  });
});

describe('the shader holds no literal that stands for MIN_DRAWN_LINE_PX (lens H-4, a source check)', () => {
  const PICK = '../../../../core/webgl2/screen-pick';
  afterEach(() => { vi.doUnmock(PICK); vi.resetModules(); });

  it('the drawn width floor and the coverage cap follow the pick\'s constant: with it changed, both numbers in the source change', async () => {
    vi.resetModules();
    vi.doMock(PICK, async () => ({ ...(await vi.importActual<object>(PICK)), MIN_DRAWN_LINE_PX: 2.5 }));
    const { LINE_VERTEX: vertex } = await import('./painter-shaders');
    expect(vertex, 'the drawn width floor is a literal, not MIN_DRAWN_LINE_PX').toMatch(/drawn = max\(w, 2\.5\)/);
    expect(vertex, 'the coverage cap is a literal, not MIN_DRAWN_LINE_PX').toMatch(/vCov = min\(w, 2\.5\)/);
  });
});
