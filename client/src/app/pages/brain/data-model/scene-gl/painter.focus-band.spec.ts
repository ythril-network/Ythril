/**
 * The canvas focus band reads against whatever lies beyond it (Q-1118, drive 5, D5-5): the ring round a box whose list item has focus (the keyboard
 * reader's cue, WCAG 1.4.11, 3:1) read 1.56:1 on three of four sides of the focused box on the bench's 120-type space, where the box stands in a
 * thicket of grey lines and the accent (#ceff80, a light colour) meets a light ground. The bench keeps the band's best pixel against the ground 12
 * to 15 px out (`focusBand`, testing/data-model-3d-bench.mjs).
 *
 * The ring is the accent over a casing in the background colour, as a line lit by a hovered box is its colour over one: on a light ground the casing
 * reads, on a dark ground the accent does, so no ground leaves both under 3:1.
 *
 * The painter is run on a fake context with the page's tokens given, the ring instances it uploaded for a focused box are read from the buffer, and
 * each pixel the bench probes (5.5 to 8.5 px outside the front face) is composited from them over grounds from black to white.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GlRecord, fakeGl } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { contrast, over, rgbOfHex, type Rgb } from './contrast.fixture';
import { QI_BORDER, QI_BORDER_ALPHA, QI_BORDER_PX, QI_MODE, QI_RING, QUAD_LAYOUT } from './instance-layout';
import { BOX_BANDS, BOX_FOCUSED, FACE_FRONT, createSceneFrame, createScenePainter } from './painter';
import { QUAD_ATTR, QUAD_RING } from './painter-shaders';

const ACCENT = '#ceff80', BG = '#0d1117';
const BYTE = 255;
/** The bench's probes: the pixels of the band (CSS px outside the front face) the ring is read at, and the contrast the row holds. */
const BAND_PROBES = [5.5, 6.5, 7.5, 8.5], RING_CONTRAST = 3, HALF = 0.5;
/** The grounds tried: greys from black to white, every this many levels. */
const GREY_STEP = 17;
const FLOATS = QUAD_LAYOUT.reduce((sum, [, n]) => sum + n, 0);
const FRONT = [100, 100, 10, 200, 100, 10, 100, 140, 10, 200, 140, 10];

interface Ring { offset: number; width: number; rgb: Rgb; alpha: number }

/** The ring instances the painter uploaded for a frame of one focused box, in the order it draws them. */
function ringsDrawn(): Ring[] {
  const rec = new GlRecord(), canvas = document.createElement('canvas');
  vi.spyOn(canvas, 'getContext').mockImplementation(((id: string) => (id === 'webgl2' ? fakeGl(rec) : null)) as never);
  const painter = createScenePainter(canvas, () => undefined);
  painter.resize({ width: 400, height: 300 }, 1);
  const f = createSceneFrame();
  f.reset();
  f.box('focused', BOX_FOCUSED, 0, FRONT, 0, 100, 40, 6);
  f.quad(FACE_FRONT, FRONT, 0, 100, 40, 6, 1, [0, 0, 0, 0], null);
  painter.draw(f);
  // the focus casing and ring are a batch of their own, drawn after the box batch (D9-1): the rings of every quad-program batch, each read once (the depth pass draws the box batch again)
  const quadProgram = rec.made.get('Program')![0], seen = new Set<object>(), out: Ring[] = [];
  for (const draw of rec.draws) {
    if (draw.program !== quadProgram || draw.instances === 0 || seen.has(draw.vao as object)) continue;
    seen.add(draw.vao as object);
    const data = rec.contents.get(rec.attributes.get(draw.vao)!.get(QUAD_ATTR.c0)!)!;
    for (let i = 0; i < draw.instances; i++) {
      const o = i * FLOATS;
      if (data[o + QI_MODE] !== QUAD_RING) continue;
      out.push({ offset: data[o + QI_RING]!, width: data[o + QI_BORDER_PX]!, rgb: [data[o + QI_BORDER]! * BYTE, data[o + QI_BORDER + 1]! * BYTE, data[o + QI_BORDER + 2]! * BYTE], alpha: data[o + QI_BORDER_ALPHA]! });
    }
  }
  painter.dispose();
  return out;
}

/** The pixel at `at` CSS px outside the face, over `ground`: each ring that holds the whole pixel drawn over it in order (a pixel the ring half covers is no probe's read). */
function pixelAt(rings: readonly Ring[], at: number, ground: Rgb): Rgb {
  let c = ground;
  for (const r of rings) if (at - HALF >= r.offset && at + HALF <= r.offset + r.width) c = over(r.rgb, r.alpha, c);
  return c;
}

/** What the bench holds the row to: the pixel of the band that stands out most from the ground beyond it. */
const bestContrast = (rings: readonly Ring[], ground: Rgb): number => Math.max(...BAND_PROBES.map((p) => contrast(pixelAt(rings, p, ground), ground)));

describe('the focus band stands out from any ground by 3:1 (D5-5)', () => {
  beforeEach(() => {
    document.documentElement.style.setProperty('--accent', ACCENT);
    document.documentElement.style.setProperty('--bg-primary', BG);
  });
  afterEach(() => {
    document.documentElement.style.removeProperty('--accent');
    document.documentElement.style.removeProperty('--bg-primary');
    vi.restoreAllMocks();
  });

  it('is the accent at its band, the outermost of the box\'s bands', () => {
    const accent = ringsDrawn().filter((r) => r.offset === BOX_BANDS.focus.offset && r.width === BOX_BANDS.focus.width);
    expect(accent.length, 'no ring at the focus band\'s place and width was drawn').toBe(1);
    expect(accent[0]!.rgb.map(Math.round), 'the focus band is not in the accent').toEqual([...rgbOfHex(ACCENT)]);
  });

  it(`reads at least ${RING_CONTRAST}:1 against every grey from black to white, as the bench reads it`, () => {
    const rings = ringsDrawn(), low: string[] = [];
    for (let g = 0; g <= BYTE; g += GREY_STEP) {
      const ratio = bestContrast(rings, [g, g, g]);
      if (ratio < RING_CONTRAST) low.push(`grey ${g}: ${ratio.toFixed(2)}:1`);
    }
    expect(low, `the focus band reads under ${RING_CONTRAST}:1 on these grounds (the drive read 1.56:1 beside the focused box on bench-dm-120)`).toEqual([]);
  });
});
