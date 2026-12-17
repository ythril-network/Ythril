/**
 * Every hover mark of the scene is drawn in the colour of the lit lines (Q-1118, drive 5, D5-6, fix round 14): the hovered box's 2 px border and the
 * 1 px borders of the boxes joined to it were `--graph-edge-hover` (#58a6ff), and so were the hovered line, the band round a box at a hovered line's
 * end and that box's own border, where the green-lit mockup draws every one of them in one hue, #79c0ff (`--graph-edge-lit`, the owner's choice for
 * the hover highlight, D4-5). `--graph-edge-hover` keeps its value for the Graph page and the phone view.
 *
 * The painter is run on a fake context with the two tokens given different values on the page, and the colour each instance carries is read from
 * the buffer it uploaded.
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlRecord, fakeGl } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { rgbOfHex } from './contrast.fixture';
import { BOX_BANDS, BOX_END, BOX_HOVER, BOX_JOINED, FACE_FRONT, LINE_HOVER, LIT_LINE_TOKEN, createSceneFrame, createScenePainter } from './painter';
import { LINE_LAYOUT, LI_COLOUR, QUAD_LAYOUT, QI_BORDER, QI_BORDER_PX, QI_MODE } from './instance-layout';
import { LINE_ATTR, QUAD_ATTR, QUAD_FRONT, QUAD_RING } from './painter-shaders';

/** The two tokens' values on the page, and the same colours as the painter reads them (0 to 1). */
const HOVER = '#58a6ff', LIT = '#79c0ff';
const BYTE = 255, DIGITS = 4;
const channels = (hex: string): number[] => rgbOfHex(hex).map((v) => v / BYTE);
const FLOATS = QUAD_LAYOUT.reduce((sum, [, n]) => sum + n, 0), LINE_FLOATS = LINE_LAYOUT.reduce((sum, [, n]) => sum + n, 0);
const FRONT = [0, 0, 10, 100, 0, 10, 0, 40, 10, 100, 40, 10];

/** A box instance the painter uploaded: its mode (a front face or a band), its border's width and the colour it carries. */
interface Mark { mode: number; px: number; rgb: number[] }

/** The painter run on a fake context over the frame `fill` writes: the recording, for a spec to read what was uploaded, and the painter's disposal. */
function drawn(fill: (f: ReturnType<typeof createSceneFrame>) => void): { rec: GlRecord; end: () => void } {
  const rec = new GlRecord(), canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getContext').mockImplementation(((id: string) => (id === 'webgl2' ? fakeGl(rec) : null)) as never);
  const painter = createScenePainter(canvas, () => undefined);
  painter.resize({ width: 400, height: 300 }, 1);
  const f = createSceneFrame();
  f.reset();
  fill(f);
  painter.draw(f);
  return { rec, end: () => painter.dispose() };
}

/** Every box instance the painter uploaded for boxes in the given states, one front face each. */
function marksDrawn(states: readonly number[]): Mark[] {
  const { rec, end } = drawn((f) => {
    states.forEach((state, i) => {
      f.box(`box${i}`, state, 0, FRONT, 0, 100, 40, 6);
      f.quad(FACE_FRONT, FRONT, 0, 100, 40, 6, 1, [0, 0, 0, 0], null);
    });
  });
  const draw = rec.draws.find((d) => d.instances > 0)!, data = rec.contents.get(rec.attributes.get(draw.vao)!.get(QUAD_ATTR.c0)!)!;
  const out: Mark[] = [];
  for (let i = 0; i < draw.instances; i++) {
    const o = i * FLOATS;
    out.push({ mode: data[o + QI_MODE]!, px: data[o + QI_BORDER_PX]!, rgb: [data[o + QI_BORDER]!, data[o + QI_BORDER + 1]!, data[o + QI_BORDER + 2]!] });
  }
  end();
  return out;
}
/** Every band the painter uploaded for a frame of a hovered box, a box joined to it and a box at rest. */
const bandsDrawn = (): Mark[] => marksDrawn([BOX_HOVER, BOX_JOINED, 0]).filter((m) => m.mode === QUAD_RING);

/** The colour of every line instance the painter uploaded for one hovered line. */
function hoveredLineColours(): number[][] {
  const { rec, end } = drawn((f) => {
    const l = f.line('hovered', LINE_HOVER, 0);
    f.segment(l, 0, 0, 0.5, 100, 40, 0.5, 2, 1);
  });
  const lineProgram = rec.made.get('Program')![1];
  const out: number[][] = [];
  for (const d of rec.draws) {
    if (d.program !== lineProgram || d.instances === 0) continue;
    const data = rec.contents.get(rec.attributes.get(d.vao)!.get(LINE_ATTR.a)!)!;
    for (let i = 0; i < d.instances; i++) out.push([0, 1, 2].map((k) => data[i * LINE_FLOATS + LI_COLOUR + k]!));
  }
  end();
  return out;
}
const sameColour = (got: number[], want: number[]): boolean => got.every((v, k) => Math.abs(v - want[k]!) < Math.pow(10, -DIGITS));
const show = (rgb: number[]): string => rgb.map((c) => Math.round(c * BYTE)).join(',');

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

  it('the hovered line is drawn in --graph-edge-lit', () => {
    const lines = hoveredLineColours(), want = channels(LIT);
    expect(lines.length, 'no hovered line instance was uploaded').toBeGreaterThan(0);
    for (const rgb of lines) expect(sameColour(rgb, want), `a hovered line instance is not --graph-edge-lit's (${LIT}): ${show(rgb)}`).toBe(true);
  });

  it('the band round a box at a hovered line\'s end is drawn in --graph-edge-lit', () => {
    const band = marksDrawn([BOX_END]).find((m) => m.mode === QUAD_RING && m.px === BOX_BANDS.end.width), want = channels(LIT);
    expect(band, 'no end band was uploaded').toBeDefined();
    expect(sameColour(band!.rgb, want), `the end band is not --graph-edge-lit's (${LIT}): ${show(band!.rgb)}`).toBe(true);
  });

  it('the border of a box at a hovered line\'s end is drawn in --graph-edge-lit', () => {
    const face = marksDrawn([BOX_END]).find((m) => m.mode === QUAD_FRONT), want = channels(LIT);
    expect(face, 'no front face was uploaded').toBeDefined();
    expect(sameColour(face!.rgb, want), `the line-end box's border is not --graph-edge-lit's (${LIT}): ${show(face!.rgb)}`).toBe(true);
  });

  it('--graph-edge-hover keeps #58a6ff in the styles, for the Graph page and the phone view', () => {
    const css = readFileSync('src/styles.scss', 'utf8');
    expect(css, '--graph-edge-hover changed').toMatch(/--graph-edge-hover:\s*#58a6ff\s*;/);
  });
});
