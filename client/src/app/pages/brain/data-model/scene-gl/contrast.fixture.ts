/**
 * WCAG 2.x contrast of colours as the Data model's specs state it (Q-1118): relative luminance, the contrast of two colours, and a colour drawn at an
 * opacity over another, each colour `[red, green, blue]` of 0 to 255.
 *
 * What it prevents: two specs of one scene each carrying their own copy of the luminance formula, one of them off by a constant the other was
 * fixed for. Both the lit line's rule (lit-line-contrast.spec.ts) and the focus band's (painter.focus-band.spec.ts) read it from here.
 */
export type Rgb = readonly [number, number, number];

/** The sRGB threshold, the two powers, the flare WCAG adds to a luminance, and a channel's top value. */
const SRGB_KNEE = 0.03928, SRGB_LOW_DIVISOR = 12.92, SRGB_OFFSET = 0.055, SRGB_OFFSET_DIVISOR = 1.055, SRGB_GAMMA = 2.4, FLARE = 0.05, BYTE = 255, HEX_BASE = 16;
/** The weights of red, green and blue in a luminance. */
const LUMA = [0.2126, 0.7152, 0.0722] as const;

export function luminance(c: Rgb): number {
  const lin = (v: number): number => { const s = v / BYTE; return s <= SRGB_KNEE ? s / SRGB_LOW_DIVISOR : ((s + SRGB_OFFSET) / SRGB_OFFSET_DIVISOR) ** SRGB_GAMMA; };
  return c.reduce((sum, v, k) => sum + LUMA[k]! * lin(v), 0);
}

export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (hi! + FLARE) / (lo! + FLARE);
}

/** A `#rrggbb` colour as its red, green and blue of 0 to 255. */
export function rgbOfHex(hex: string): Rgb {
  const pairs = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!pairs) throw new Error(`not a #rrggbb colour: ${hex}`);
  const [, red, green, blue] = pairs;
  return [parseInt(red!, HEX_BASE), parseInt(green!, HEX_BASE), parseInt(blue!, HEX_BASE)];
}

/** `fg` drawn at `alpha` over `bg`. */
export const over = (fg: Rgb, alpha: number, bg: Rgb): Rgb => [fg[0] * alpha + bg[0] * (1 - alpha), fg[1] * alpha + bg[1] * (1 - alpha), fg[2] * alpha + bg[2] * (1 - alpha)];
