/**
 * A line joined to the hovered box stands out from what lies beside it by 3:1 (Q-1118 drive 4, D4-5; the mockup's round 5 rule, the bench's
 * LIT_CONTRAST in testing/standalone/_data-model-bench-pixels.mjs).
 *
 * What it prevents: a lit line lost against a grey face beside a hovered hub. On the 120-type model the face faded beside a hovered hub reads
 * (83, 89, 92) at the ring the bench holds the line against, and the line in #58a6ff (the hover token the Graph page and the phone view also read)
 * read 2.40:1 there; no casing or opacity reaches 3:1 with that blue, so the scene's lit line has a token of its own.
 *
 * The line is composited as the painter draws it: its colour at the lit opacity over its casing (the ground at the casing opacity over the face);
 * the ring is the face past the line's half width and its casing. Every number but the face is the scene's own look; the face is the pixel the
 * drive read, and the colours are the styles' tokens, read from styles.scss.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrast, over, type Rgb } from './contrast.fixture';
import { LINE_HOVER, LINE_LIT, LIT_CASE_OPACITY, LIT_MIN_OPACITY, LIT_LINE_TOKEN, lineLook, type LineLook } from './scene-looks';

/** The face beside a hovered hub on bench-dm-120 as the bench's ring read it (drive 4, Phase-9 hovered), and the contrast a lit line holds there. */
const RING_FACE: Rgb = [83, 89, 92];
const LIT_CONTRAST = 3;
/** A line drawn faint at rest (a far one), which the hover lights. */
const FAINT_REST_OPACITY = 0.3;
/** The hover token's value, which the Graph page and the phone view read too. */
const HOVER_BLUE: Rgb = [0x58, 0xa6, 0xff];
const HEX_PAIRS = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i, HEX_BASE = 16;

const css = readFileSync('src/styles.scss', 'utf8');
/** A `#rrggbb` token of styles.scss. */
function tokenColour(name: string): Rgb {
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\s*;`).exec(css), pairs = m ? HEX_PAIRS.exec(m[1]!) : null;
  if (!pairs) throw new Error(`${name} is not a #rrggbb colour in styles.scss`);
  const [, r, g, b] = pairs;
  return [parseInt(r!, HEX_BASE), parseInt(g!, HEX_BASE), parseInt(b!, HEX_BASE)];
}

describe('a lit line against the face beside a hovered hub (D4-5)', () => {
  it('stands out by 3:1 at the ring the bench reads, past the line and its casing', () => {
    const casing = over(tokenColour('--bg-primary'), LIT_CASE_OPACITY, RING_FACE);
    const line = over(tokenColour(LIT_LINE_TOKEN), LIT_MIN_OPACITY, casing);
    const ratio = contrast(line, RING_FACE);
    expect(ratio, `a lit line (${LIT_LINE_TOKEN}) reads ${ratio.toFixed(2)}:1 against the face ${RING_FACE.join(',')}: line ${line.map(Math.round).join(',')}`).toBeGreaterThanOrEqual(LIT_CONTRAST);
  });

  it('stands out by 3:1 against the bluish face beside a hovered hub, its core drawn at full strength whatever its rest opacity (owner, 2026-12-18)', () => {
    // drive 6 at 2374a24c1 (Phase-9 hovered, Phase-9|Question-2): the core as drawn read 111,175,232 against the face 67,93,106, 2.98:1; the owner
    // chose to draw the lit core at full strength over a lighter blue again (Q-1120)
    const face: Rgb = [67, 93, 106];
    const look = lineLook(LINE_LIT, 1, FAINT_REST_OPACITY, 1, { width: 0, opacity: 0, colour: 'rest' });
    const line = over(tokenColour(LIT_LINE_TOKEN), look.opacity, over(tokenColour('--bg-primary'), LIT_CASE_OPACITY, face));
    const ratio = contrast(line, face);
    expect(ratio, `a lit line from rest opacity ${FAINT_REST_OPACITY} reads ${ratio.toFixed(2)}:1 against the face ${face.join(',')}: line ${line.map(Math.round).join(',')}`).toBeGreaterThanOrEqual(LIT_CONTRAST);
  });

  it('is a colour of its own: the hover token, which the Graph page and the phone view read, keeps its value', () => {
    expect(LIT_LINE_TOKEN, 'the lit line reads the hover token').not.toBe('--graph-edge-hover');
    expect(tokenColour('--graph-edge-hover'), '--graph-edge-hover changed for the other pages').toEqual(HOVER_BLUE);
  });

  it('is the role a line joined to the hovered box is drawn in, and a hovered line is drawn in it too (the scene has no role of its own for the hover token)', () => {
    const out: LineLook = { width: 0, opacity: 0, colour: 'rest' };
    expect(lineLook(LINE_LIT, 1, 1, 1, out).colour, 'a lit line is not in the lit role').toBe('lit');
    expect(lineLook(LINE_HOVER, 1, 1, 1, out).colour, 'a hovered line is not in the lit role').toBe('lit');
  });
});
