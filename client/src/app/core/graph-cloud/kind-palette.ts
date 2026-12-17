/**
 * The colour of each kind of record, as `#rrggbb`, for surfaces that cannot read a CSS variable (the Graph tab's WebGL cloud).
 *
 * ## What it prevents
 *
 * A kind drawn in one colour in the cloud and another in the Data model scene: these repeat the `--kind-facts`, `--kind-chrono` and
 * `--kind-files` tokens of styles.scss, and kind-palette.spec.ts reads the stylesheet and fails when the two differ. A surface that can read
 * CSS uses the token itself (`KIND_TOKEN`).
 */
import { RECORD_KINDS } from './record-kinds';

/** By the kind's index in `RECORD_KINDS`; null for an entity, which is coloured by its type. */
export const KIND_HEX: readonly (string | null)[] = [null, '#3fb950', '#22b8cf', '#f778ba'];

/** The CSS custom property of each kind by its index in `RECORD_KINDS`; null for an entity. The one list every kind token below derives from. */
export const KIND_TOKEN_NAME: readonly (string | null)[] = [null, '--kind-facts', '--kind-chrono', '--kind-files'];

/** The CSS token of each kind by its index in `RECORD_KINDS`; null for an entity. */
export const KIND_TOKEN: readonly (string | null)[] = KIND_TOKEN_NAME.map((name) => (name === null ? null : `var(${name})`));

if (KIND_HEX.length !== RECORD_KINDS.length || KIND_TOKEN_NAME.length !== RECORD_KINDS.length) {
  throw new Error('kind-palette: one colour per record kind is due');
}

/**
 * The index in `RECORD_KINDS` of the kind a scene node's `kindKey` ('facts', 'chrono', 'files') names; 0 (an entity, no kind colour) for anything
 * else. The key is the token's own name without `--kind-`, so no second list of keys can drift from the tokens.
 */
export function kindIndexOfKey(key: string | null | undefined): number {
  const at = key ? KIND_TOKEN_NAME.indexOf(`--kind-${key}`) : 0;
  return at > 0 ? at : 0;
}

/** A colour as four numbers in 0..1, straight alpha: the form a WebGL uniform or vertex attribute takes. */
export interface Rgba { readonly r: number; readonly g: number; readonly b: number; readonly a: number }

/** A colour as the four numbers red, green, blue and alpha, each 0 to 1: the painter's colours and a box face's colour. */
export type Colour4 = readonly [number, number, number, number];

/**
 * The system colour each theme token takes under forced colours (the CSS `forced-colors: active` mapping), and where the page does not resolve
 * it. One table for the scene's painter and its face atlas.
 */
const SYSTEM_COLOUR_OF: Readonly<Record<string, string>> = {
  '--accent': 'Highlight', '--graph-edge-hover': 'Highlight', '--graph-edge-lit': 'Highlight', '--warning': 'Highlight', '--text-primary': 'CanvasText', '--text-secondary': 'CanvasText',
  '--text-muted': 'GrayText', '--bg-primary': 'Canvas', '--bg-overlay': 'Canvas', '--border': 'CanvasText',
  ...Object.fromEntries(KIND_TOKEN_NAME.filter((n): n is string => n !== null).map((n) => [n, 'CanvasText'])),
};

/** The system colour keyword of `token` under forced colours; CanvasText for a token the table does not name. */
export const systemColourOf = (token: string): string => SYSTEM_COLOUR_OF[token] ?? 'CanvasText';

const BYTE = 255;
const PERCENT = 100;
const CHANNELS = 3, CHANNELS_ALPHA = 4;
const HEX_LONG = 6, HEX_LONG_ALPHA = 8;
const HEX_BASE = 16;
/** The place of the red, green and blue digit pairs in a `#rrggbb[aa]` colour (this folder imports nothing of the app, so these are its own). */
const RED_PAIR = 0, GREEN_PAIR = 1, BLUE_PAIR = 2;
/** The group of the `rgb()`, `rgba()` and `color()` pattern that holds what is in the brackets. */
const FN_BODY_GROUP = 2;

const unitOf = (part: string, scale: number): number => {
  const p = part.trim();
  const n = p.endsWith('%') ? Number(p.slice(0, -1)) / PERCENT : Number(p) / scale;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : NaN;
};

/**
 * A computed CSS colour as numbers: `#rgb[a]`, `#rrggbb[aa]`, `rgb()` and `rgba()` (comma or space syntax) and `color(srgb r g b / a)` (what
 * a browser computes `color-mix` to). Null for anything else (a keyword, an unresolved `var()`, an empty string), so the caller picks its
 * fallback and never draws a colour it did not read.
 */
export function parseCssColour(text: string): Rgba | null {
  const s = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,8})$/.exec(s);
  if (hex) {
    const h = hex[1];
    const long = h.length === CHANNELS || h.length === CHANNELS_ALPHA ? [...h].map((c) => c + c).join('') : h;
    if (long.length !== HEX_LONG && long.length !== HEX_LONG_ALPHA) return null;
    const byte = (i: number): number => parseInt(long.slice(i * 2, i * 2 + 2), HEX_BASE) / BYTE;
    return { r: byte(RED_PAIR), g: byte(GREEN_PAIR), b: byte(BLUE_PAIR), a: long.length === HEX_LONG_ALPHA ? byte(CHANNELS) : 1 };
  }
  const fn = /^(rgba?|color)\(([^()]*)\)$/.exec(s);
  if (!fn) return null;
  let body = fn[FN_BODY_GROUP].trim();
  let scale = BYTE;
  if (fn[1] === 'color') {
    if (!body.startsWith('srgb ')) return null;
    body = body.slice('srgb '.length);
    scale = 1;
  }
  const slash = body.indexOf('/');
  const chan = slash < 0 ? body : body.slice(0, slash);
  const parts = chan.split(/[\s,]+/).filter(Boolean);
  if (parts.length !== CHANNELS && parts.length !== CHANNELS_ALPHA) return null;
  const a = slash >= 0 ? unitOf(body.slice(slash + 1), 1) : parts.length === CHANNELS_ALPHA ? unitOf(parts[CHANNELS], 1) : 1;
  const [r, g, b] = parts.slice(0, CHANNELS).map((p) => unitOf(p, scale));
  return [r, g, b, a].every((n) => Number.isFinite(n)) ? { r, g, b, a } : null;
}

/** A colour as CSS, for a 2D canvas's fill and stroke styles. */
export const rgbaCss = (c: Rgba): string =>
  `rgba(${Math.round(c.r * BYTE)}, ${Math.round(c.g * BYTE)}, ${Math.round(c.b * BYTE)}, ${Number(c.a.toFixed(CHANNELS))})`;

/**
 * The theme's colour tokens (`--text-primary`, `--accent`, ...) as numbers, read the way the browser resolves them: a hidden probe element
 * takes `color: var(<token>)` and its computed colour is parsed, so a token defined through another token or through `color-mix` reads as the
 * colour it draws; the token's own text on `root` is the second try. A token that resolves to nothing parseable is null, never a hex guess.
 *
 * ## What it prevents
 *
 * Canvas and WebGL surfaces carrying hex copies of the theme: a host page's `ythril:theme` tokens or an override stylesheet would restyle the
 * page and leave the canvas in the old colours. Read again whenever `ThemeService.themeEpoch` changes.
 */
export function readTokenColours(tokens: readonly string[], root: HTMLElement = document.documentElement): Map<string, Rgba | null> {
  const out = new Map<string, Rgba | null>();
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view) {
    for (const t of tokens) out.set(t, null);
    return out;
  }
  const probe = doc.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.display = 'none';
  (doc.body ?? root).appendChild(probe);
  try {
    for (const t of tokens) {
      probe.style.color = '';
      probe.style.color = `var(${t})`;
      out.set(t, parseCssColour(view.getComputedStyle(probe).color) ?? parseCssColour(view.getComputedStyle(root).getPropertyValue(t)));
    }
  } finally {
    probe.remove();
  }
  return out;
}

/**
 * `tokens` as the theme gives them, for a surface that follows the theme and forced colours: read as numbers ({@link readTokenColours}), or under
 * forced colours (`forced`) none of them (null), so the caller takes the token's {@link systemColourOf} instead.
 */
export function readThemeColours(tokens: readonly string[], forced: boolean, root: HTMLElement = document.documentElement): Map<string, Rgba | null> {
  return forced ? new Map(tokens.map((t) => [t, null] as const)) : readTokenColours(tokens, root);
}

/** The page's sans and mono font stacks (`--font`, `--font-mono`), each with the generic family a page that defines none falls back to. */
export function readFonts(root: HTMLElement = document.documentElement): { sans: string; mono: string } {
  const style = getComputedStyle(root);
  return { sans: style.getPropertyValue('--font').trim() || 'sans-serif', mono: style.getPropertyValue('--font-mono').trim() || 'monospace' };
}
