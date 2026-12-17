/**
 * The hover's box marks are drawn in the colour of the lit lines (Q-1118, drive 5, D5-6): the hovered box's 2 px border and the 1 px borders of
 * the boxes joined to it were `--graph-edge-hover` (#58a6ff), where the green-lit mockup draws them and the lines they join in one hue, #79c0ff
 * (`--graph-edge-lit`, the owner's choice for the hover highlight, D4-5). `--graph-edge-hover` keeps its value for the Graph page, the phone view and
 * the marks of a hovered line.
 *
 * The painter is run on a fake context with the two tokens given different values on the page, and the border each band instance carries is read
 * from the buffer it uploaded.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlRecord, fakeGl } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { BOX_BANDS, BOX_HOVER, BOX_JOINED, FACE_FRONT, LIT_LINE_TOKEN, createSceneFrame, createScenePainter } from './painter';
import { QUAD_LAYOUT, QI_BORDER, QI_BORDER_PX, QI_MODE } from './instance-layout';
import { QUAD_ATTR, QUAD_RING } from './painter-shaders';

/** The two tokens' values on the page, and the same colours as the painter reads them (0 to 1). */
const HOVER = '#58a6ff', LIT = '#79c0ff';
const BYTE = 255, HEX_BASE = 16, DIGITS = 4;
const channels = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), HEX_BASE) / BYTE);
const FLOATS = QUAD_LAYOUT.reduce((sum, [, n]) => sum + n, 0);
const FRONT = [0, 0, 10, 100, 0, 10, 0, 40, 10, 100, 40, 10];

/** Every band the painter uploaded for a frame of a hovered box, a box joined to it and a box at rest: its width and the colour it carries. */
function bandsDrawn(): { px: number; rgb: number[] }[] {
  const rec = new GlRecord(), canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getContext').mockImplementation(((id: string) => (id === 'webgl2' ? fakeGl(rec) : null)) as never);
  const painter = createScenePainter(canvas, () => undefined);
  painter.resize({ width: 400, height: 300 }, 1);
  const f = createSceneFrame();
  f.reset();
  for (const [id, state] of [['hovered', BOX_HOVER], ['joined', BOX_JOINED], ['rest', 0]] as const) {
    f.box(id, state, 0, FRONT, 0, 100, 40, 6);
    f.quad(FACE_FRONT, FRONT, 0, 100, 40, 6, 1, [0, 0, 0, 0], null);
  }
  painter.draw(f);
  const draw = rec.draws.find((d) => d.instances > 0)!, data = rec.contents.get(rec.attributes.get(draw.vao)!.get(QUAD_ATTR.c0)!)!;
  const out: { px: number; rgb: number[] }[] = [];
  for (let i = 0; i < draw.instances; i++) {
    const o = i * FLOATS;
    if (data[o + QI_MODE] === QUAD_RING) out.push({ px: data[o + QI_BORDER_PX]!, rgb: [data[o + QI_BORDER]!, data[o + QI_BORDER + 1]!, data[o + QI_BORDER + 2]!] });
  }
  painter.dispose();
  return out;
}

describe('the hover\'s box marks take the lit colour (D5-6)', () => {
  beforeEach(() => {
    document.documentElement.style.setProperty('--graph-edge-hover', HOVER);
    document.documentElement.style.setProperty(LIT_LINE_TOKEN, LIT);
  });
  afterEach(() => {
    document.documentElement.style.removeProperty('--graph-edge-hover');
    document.documentElement.style.removeProperty(LIT_LINE_TOKEN);
    vi.restoreAllMocks();
  });

  it('the hovered box\'s border and the borders of the boxes joined to it are drawn in --graph-edge-lit', () => {
    const bands = bandsDrawn(), want = channels(LIT);
    const hovered = bands.find((b) => b.px === BOX_BANDS.hover.width), joined = bands.find((b) => b.px === BOX_BANDS.joined.width);
    expect(hovered, 'no hover band was uploaded').toBeDefined();
    expect(joined, 'no joined band was uploaded').toBeDefined();
    for (const [name, band] of [['hovered', hovered], ['joined', joined]] as const) {
      band!.rgb.forEach((v, k) => expect(v, `the ${name} border's colour channel ${k} is not --graph-edge-lit's (${LIT}): ${band!.rgb.map((c) => Math.round(c * BYTE)).join(',')}`).toBeCloseTo(want[k]!, DIGITS));
    }
  });

  it('--graph-edge-hover keeps #58a6ff in the styles, for the Graph page and the phone view', () => {
    const css = readFileSync('src/styles.scss', 'utf8');
    expect(css, '--graph-edge-hover changed').toMatch(/--graph-edge-hover:\s*#58a6ff\s*;/);
  });
});
