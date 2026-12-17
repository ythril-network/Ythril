/**
 * The box faces' texture atlas of the Data model scene (Q-1118, D3 as amended by V3): each box's face (name, count, self-join mark, rows,
 * more, pencil) is drawn by a canvas 2D context into an atlas page, which the WebGL2 painter samples on the box's front plane.
 *
 * ## What it prevents
 *
 * Stale or blurred text on the boxes. A face is keyed by everything it shows and everything it is shown under: its content, the language,
 * the device pixel ratio, the raster step of the zoom, the font state, the theme epoch, forced colours, canEdit and declared. It is drawn
 * again when any of them changes, and only then. Two changes come with no call from the scene, so the atlas listens for them itself and asks
 * the scene for a frame (`onStale`): the fonts finishing loading (Inter loads with `font-display: swap`) and a device-pixel-ratio change
 * with no resize (a resolution media query). `dispose` removes both listeners.
 *
 * Colours are the theme's tokens, read as numbers (`readTokenColours`) once per theme epoch; under forced colours the system colours.
 * A browser that gives no 2D context raises `WebGl2UnavailableError`, so the scene shows its unavailable state, not blank boxes. Faces are
 * held in a `Map` by id, so a type named `__proto__` is a face like any other. Pages are at most `MAX_TEXTURE_SIZE` square, their total is
 * held to a byte budget, and the face used longest ago is evicted first, but never one asked for in the current frame (its cell would show
 * the next face's text on its box): when every cell is held by such a face, `face` answers null and the box is drawn with its plain fill.
 */
import { WebGl2UnavailableError } from '../../../../core/webgl2/gl-kit';
import { readFonts, readThemeColours, rgbaCss, systemColourOf, type Rgba } from '../../../../core/graph-cloud/kind-palette';
import { ICONS } from '../../../../shared/ph-icon.component';
import { BODY_PAD_TOP, BOX_W, HEAD_H, ROW_H, boxHeightOf } from '../look-defaults';
import { HALF } from '../vec3';
import { FACE_PAD_RIGHT, NAME_FONT_PX, PEN_RIGHT, PEN_SIZE, penRectOf, rowAtY } from './face-geometry';

/** One property row: its name, and the type, required mark and enum chip the template shows beside it. A bare string is a name alone. */
export type FaceRow = string | { readonly name: string; readonly type?: string | null; readonly required?: boolean; readonly enumMark?: string | null };

/** What a face shows; every word is already in the page's language (the scene takes them from transloco). */
export interface FaceContent {
  /** The box's id (a type name, an endpoint or a kind key): the face's slot is kept by it. */
  readonly id: string;
  readonly name: string;
  readonly count: string | number;
  /** The self-join count, drawn as a chip beside the count; false, null or 0 draws none. */
  readonly selfJoin: number | false | null;
  readonly rows: readonly FaceRow[];
  /** The "N more" line under the rows, or null. */
  readonly more: string | null;
  /** The box offers the schema pencil (a type box); drawn only while the environment's canEdit holds. */
  readonly pencil: boolean;
  /** A declared type shows the pencil; an undeclared one the plus. */
  readonly declared: boolean;
  /** The italic note when there are no rows (no properties, not in the schema, linked records); `warn` draws it in the warning colour. */
  readonly note?: { readonly text: string; readonly warn: boolean } | null;
  /** A kind box's colour: its name and head tint take it. */
  readonly kindColour?: Rgba | null;
  /** The face's size in CSS px; by default the card width and the given height of the scene model. */
  readonly width?: number;
  readonly height?: number;
}

/** What a face is shown under. */
export interface FaceEnv {
  readonly language: string;
  /** The device pixel ratio the scene draws at (already capped). */
  readonly ratio: number;
  /** The raster scale step for the zoom (1, 1.5, 2, 2.5 ...), so text stays sharp when the camera is close. */
  readonly rasterStep: number;
  /** `ThemeService.themeEpoch()`: colours are read again when it changes. */
  readonly themeEpoch: number;
  readonly forcedColours: boolean;
  readonly canEdit: boolean;
}

/** Where a face sits: its page, its pixel rectangle there, its texture coordinates, and the scale it was drawn at (device px per CSS px). */
export interface FaceSlot {
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  readonly scale: number;
}

/** One atlas page: its canvas and a version that grows with every face drawn on it, so the painter uploads a page only when it changed. */
export interface FacePage {
  readonly canvas: HTMLCanvasElement;
  readonly side: number;
  readonly version: number;
}

export interface FaceAtlas {
  /**
   * The slot holding this face as it shows under `env`, drawn now when the atlas has no current drawing of it; null when every cell is held by a
   * face asked for in this frame (the box is drawn with its plain fill). A face asked for in a frame keeps its slot to the frame's end.
   */
  face(content: FaceContent, env: FaceEnv): FaceSlot | null;
  /** The pages, by the index a slot names. */
  pages(): readonly FacePage[];
  /** Start a new frame: the redraw budget (`maxRedrawsPerFrame`) is counted per frame. */
  frame(): void;
  /** Remove the listeners and drop every page. */
  dispose(): void;
}

export interface FaceAtlasOptions {
  /** The GL context's MAX_TEXTURE_SIZE: no page is larger. WebGL2 guarantees 2048. */
  readonly maxTextureSize?: number;
  /** The bytes all pages may take together (4 bytes a pixel). */
  readonly budgetBytes?: number;
  /** Faces that already have a drawing are drawn again at most this many times a frame; the old drawing is used until then. */
  readonly maxRedrawsPerFrame?: number;
}

/** WebGL2's guaranteed smallest MAX_TEXTURE_SIZE. */
const GL2_MIN_TEXTURE = 2048;
/** No page is larger than this, whatever the GPU allows: a larger one costs more to re-upload than two pages. */
const PAGE_MAX = 2048;
const MEGABYTE = 1024 * 1024;
const DEFAULT_BUDGET_BYTES = 64 * MEGABYTE;
const BYTES_PER_PIXEL = 4;
const DEFAULT_REDRAWS_PER_FRAME = 24;
/** The largest device px per CSS px a face is drawn at (ratio times raster step): a capped ratio of 2 at zoom 2. */
const RASTER_CAP = 4;
/** Device px of clear space around each slot, so linear filtering never samples a neighbour. */
const SLOT_PAD = 2;
/** A shelf takes a face whose height is at least this share of its own, so one short face does not spend a tall shelf. */
const SHELF_FILL = 0.7;

/** The card's measures (the mockup's head, rows, row, pen and self-join chip), CSS px. */
const PAD_LEFT = 14, PAD_RIGHT = FACE_PAD_RIGHT, GAP = 6, ROW_GAP = 4, RADIUS = 8;
// the pencil's measures and the row at a y are shared with the scene's pointer (face-geometry.ts); re-exported so the atlas's callers keep one place
export { PEN_RIGHT, PEN_SIZE, penRectOf, rowAtY };
const PEN_ICON = 12, PEN_RADIUS = 4, CHIP_RADIUS = 3, CHIP_PAD = 4, CHIP_H = 15, ENUM_H = 13;
const ROW_TEXT_Y = 11, TYPE_SHARE = 0.4;
const ICON_VIEWBOX = 256;
const FONT_NAME = `600 ${NAME_FONT_PX}px`, FONT_COUNT = '12px', FONT_ROW = '11.5px', FONT_NOTE = 'italic 11.5px';
const SHADOW_BLUR = 2, SHADOW_Y = 1;
/** A one px stroke is drawn this far in from the rectangle's edge, on a pixel's middle, so it is sharp; a middle-baseline text sits this far low to look centred. */
const HAIRLINE_INSET = 0.5, BASELINE_NUDGE = 0.5;
/** An enum chip's top, below the row's top (CSS px). */
const ENUM_CHIP_TOP = 1.5;

/** The colours a face takes that no theme token names (the mockup's): named here, the only copy. */
const HEAD_TINT: Rgba = { r: 1, g: 1, b: 1, a: 0.06 };
const TEXT_SHADOW: Rgba = { r: 0, g: 0, b: 0, a: 0.55 };
const ENUM_FILL: Rgba = { r: 33 / 255, g: 38 / 255, b: 45 / 255, a: 0.7 };
const KIND_HEAD_SHARE = 0.18;

/** The tokens a face reads, by role. */
const TOKENS = {
  primary: '--text-primary', secondary: '--text-secondary', muted: '--text-muted', accent: '--accent', warning: '--warning',
  border: '--border', overlay: '--bg-overlay',
} as const;
type Role = keyof typeof TOKENS;
type Palette = Record<Role, string> & { headTint: string; enumFill: string; shadow: string | null };

/** Forced colours: the system colours of the tokens (kind-palette.ts `systemColourOf`), as the CSS `forced-colors: active` mapping does. */
const FORCED: Palette = {
  primary: systemColourOf(TOKENS.primary), secondary: systemColourOf(TOKENS.secondary), muted: systemColourOf(TOKENS.muted), accent: systemColourOf(TOKENS.accent),
  warning: systemColourOf(TOKENS.warning), border: systemColourOf(TOKENS.border), overlay: systemColourOf(TOKENS.overlay),
  headTint: 'Canvas', enumFill: 'Canvas', shadow: null,
};

/** A token the page does not resolve draws in the text colour of the system, never in a guessed hex. */
const UNRESOLVED = 'CanvasText';

const pencilPath = (name: string): readonly string[] => [...(ICONS[name] ?? '').matchAll(/\sd="([^"]+)"/g)].map((m) => m[1] ?? '');

interface Shelf { readonly y: number; readonly h: number; readonly cellW: number; readonly free: number[]; next: number }
interface Page { readonly canvas: HTMLCanvasElement; readonly ctx: CanvasRenderingContext2D; readonly side: number; version: number; shelves: Shelf[]; nextY: number; used: number }
interface Cell { readonly page: number; readonly shelf: Shelf; readonly index: number }
/** `frame` is the atlas frame the face was last asked for in: a face asked for in the current frame is never evicted. */
interface Entry { key: string; slot: FaceSlot; cell: Cell; frame: number }

function newPage(side: number): Page {
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new WebGl2UnavailableError('no-2d', 'the browser gave no 2D context to draw the box faces with');
  return { canvas, ctx, side, version: 0, shelves: [], nextY: 0, used: 0 };
}

/** A cell of at least w by h device px on `page`, or null. */
function allocOn(page: Page, pageIndex: number, w: number, h: number): Cell | null {
  const cw = w + 2 * SLOT_PAD, ch = h + 2 * SLOT_PAD;
  for (const shelf of page.shelves) {
    if (shelf.cellW < cw || shelf.h < ch || ch < shelf.h * SHELF_FILL || cw < shelf.cellW * SHELF_FILL) continue;
    let index = shelf.free.pop();
    if (index === undefined && (shelf.next + 1) * shelf.cellW <= page.side) index = shelf.next++;
    if (index !== undefined) {
      page.used++;
      return { page: pageIndex, shelf, index };
    }
  }
  if (page.nextY + ch > page.side || cw > page.side) return null;
  const shelf: Shelf = { y: page.nextY, h: ch, cellW: cw, free: [], next: 1 };
  page.nextY += ch;
  page.shelves.push(shelf);
  page.used++;
  return { page: pageIndex, shelf, index: 0 };
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/** `text` cut to fit `width` with an ellipsis (V3: names are fitted by truncation). */
function fitText(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + '…').width <= width) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + '…';
}

const mix = (c: Rgba, share: number): Rgba => ({ r: c.r, g: c.g, b: c.b, a: c.a * share });

function heightOf(content: FaceContent): number {
  return content.height ?? boxHeightOf(content.rows.length + (content.more ? 1 : 0));
}

/**
 * The face's drawing, at `k` device px per CSS px, into the rectangle at (x, y) of `ctx`'s canvas (scene-3d.component.ts's face template and
 * the card's measures: head with name, self-join chip, count and pen; then the rows, or the note; then the more line).
 */
function drawFace(ctx: CanvasRenderingContext2D, c: FaceContent, env: FaceEnv, pal: Palette, fonts: { sans: string; mono: string }, k: number): void {
  const w = c.width ?? BOX_W, h = heightOf(c);
  ctx.save();
  ctx.scale(k, k);
  roundRect(ctx, 0, 0, w, h, RADIUS);
  ctx.clip();
  ctx.fillStyle = c.kindColour && !env.forcedColours ? rgbaCss(mix(c.kindColour, KIND_HEAD_SHARE)) : pal.headTint;
  ctx.fillRect(0, 0, w, HEAD_H);
  if (pal.shadow) {
    ctx.shadowColor = pal.shadow;
    ctx.shadowOffsetY = SHADOW_Y * k;
    ctx.shadowBlur = SHADOW_BLUR * k;
  }
  let right = w - PAD_RIGHT;
  const mid = HEAD_H * HALF;
  if (c.pencil && env.canEdit) {
    ctx.save();
    ctx.shadowColor = 'transparent';
    const pen = penRectOf(w);
    roundRect(ctx, pen.x + HAIRLINE_INSET, pen.y + HAIRLINE_INSET, pen.w - 1, pen.h - 1, PEN_RADIUS);
    ctx.fillStyle = pal.overlay;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    // drawn now from the icon's own path (V3: no wait for an icon to load)
    if (typeof Path2D === 'function') {
      ctx.translate(pen.x + pen.w * HALF - PEN_ICON * HALF, mid - PEN_ICON * HALF);
      ctx.scale(PEN_ICON / ICON_VIEWBOX, PEN_ICON / ICON_VIEWBOX);
      ctx.fillStyle = pal.secondary;
      for (const d of pencilPath(c.declared ? 'pencil-simple' : 'plus')) ctx.fill(new Path2D(d));
    }
    ctx.restore();
    right -= PEN_SIZE + GAP;
  }
  ctx.textBaseline = 'middle';
  ctx.font = `${FONT_COUNT} ${fonts.mono}`;
  ctx.fillStyle = pal.secondary;
  const count = String(c.count);
  const cw = ctx.measureText(count).width;
  ctx.fillText(count, right - cw, mid + BASELINE_NUDGE);
  right -= cw + GAP;
  if (c.selfJoin) {
    ctx.font = `${FONT_ROW} ${fonts.mono}`;
    const s = `↻${c.selfJoin}`;
    const sw = ctx.measureText(s).width + 2 * CHIP_PAD;
    ctx.save();
    ctx.shadowColor = 'transparent';
    roundRect(ctx, right - sw + HAIRLINE_INSET, (HEAD_H - CHIP_H) * HALF + HAIRLINE_INSET, sw - 1, CHIP_H, CHIP_RADIUS);
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.restore();
    ctx.fillText(s, right - sw + CHIP_PAD, mid + BASELINE_NUDGE);
    right -= sw + GAP;
  }
  ctx.font = `${FONT_NAME} ${fonts.sans}`;
  ctx.fillStyle = c.kindColour && !env.forcedColours ? rgbaCss(c.kindColour) : pal.primary;
  ctx.fillText(fitText(ctx, c.name, right - PAD_LEFT), PAD_LEFT, mid + BASELINE_NUDGE);

  const x0 = PAD_LEFT, x1 = w - PAD_RIGHT;
  let y = HEAD_H + BODY_PAD_TOP;
  ctx.textBaseline = 'alphabetic';
  if (!c.rows.length && c.note) {
    ctx.font = `${FONT_NOTE} ${fonts.mono}`;
    ctx.fillStyle = c.note.warn ? pal.warning : pal.muted;
    ctx.fillText(fitText(ctx, c.note.text, x1 - x0), x0, y + ROW_TEXT_Y);
  }
  for (const row of c.rows) {
    const r = typeof row === 'string' ? { name: row } : row;
    ctx.font = `${FONT_ROW} ${fonts.mono}`;
    let rx = x1;
    if (r.type) {
      ctx.fillStyle = pal.muted;
      const s = fitText(ctx, r.type, (x1 - x0) * TYPE_SHARE);
      const sw = ctx.measureText(s).width;
      ctx.fillText(s, rx - sw, y + ROW_TEXT_Y);
      rx -= sw + ROW_GAP;
    }
    if (r.enumMark) {
      const sw = ctx.measureText(r.enumMark).width + 2 * CHIP_PAD + 2;
      ctx.save();
      ctx.shadowColor = 'transparent';
      roundRect(ctx, rx - sw + HAIRLINE_INSET, y + ENUM_CHIP_TOP, sw - 1, ENUM_H, CHIP_RADIUS);
      ctx.fillStyle = pal.enumFill;
      ctx.fill();
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
      ctx.fillStyle = pal.secondary;
      ctx.fillText(r.enumMark, rx - sw + CHIP_PAD + 1, y + ROW_TEXT_Y);
      rx -= sw + ROW_GAP;
    }
    if (r.required) {
      ctx.fillStyle = pal.accent;
      const sw = ctx.measureText('*').width;
      ctx.fillText('*', rx - sw, y + ROW_TEXT_Y);
      rx -= sw + ROW_GAP;
    }
    ctx.fillStyle = pal.secondary;
    ctx.fillText(fitText(ctx, r.name, rx - x0), x0, y + ROW_TEXT_Y);
    y += ROW_H;
  }
  if (c.more) {
    ctx.font = `${FONT_NOTE} ${fonts.mono}`;
    ctx.fillStyle = pal.muted;
    ctx.fillText(fitText(ctx, c.more, x1 - x0), x0, y + ROW_TEXT_Y);
  }
  ctx.restore();
}

/** The theme's palette and fonts, read now from the page's tokens. */
function readTheme(forced: boolean): { pal: Palette; fonts: { sans: string; mono: string } } {
  const fonts = readFonts();
  if (forced) return { pal: FORCED, fonts };
  const read = readThemeColours(Object.values(TOKENS), forced);
  const css = (role: Role): string => {
    const c = read.get(TOKENS[role]);
    return c ? rgbaCss(c) : UNRESOLVED;
  };
  const pal: Palette = {
    primary: css('primary'), secondary: css('secondary'), muted: css('muted'), accent: css('accent'), warning: css('warning'),
    border: css('border'), overlay: css('overlay'), headTint: rgbaCss(HEAD_TINT), enumFill: rgbaCss(ENUM_FILL), shadow: rgbaCss(TEXT_SHADOW),
  };
  return { pal, fonts };
}

/**
 * The face atlas. `onStale` is called when a listener has made the drawn faces stale (fonts loaded, device pixel ratio changed) or a redraw
 * was put off by the frame budget: the scene asks for a frame and calls `face` again.
 */
export function createFaceAtlas(onStale: () => void, options: FaceAtlasOptions = {}): FaceAtlas {
  const side = Math.min(PAGE_MAX, Math.max(1, Math.floor(options.maxTextureSize ?? GL2_MIN_TEXTURE)));
  const maxPages = Math.max(1, Math.floor((options.budgetBytes ?? DEFAULT_BUDGET_BYTES) / (side * side * BYTES_PER_PIXEL)));
  const redrawBudget = options.maxRedrawsPerFrame ?? DEFAULT_REDRAWS_PER_FRAME;
  /** By box id; the Map's order is the use order, least recent first. */
  const entries = new Map<string, Entry>();
  const pages: Page[] = [];
  let fontEpoch = 0, ratioEpoch = 0, redraws = 0, frameNo = 0, disposed = false;
  let theme: { epoch: number; forced: boolean; pal: Palette; fonts: { sans: string; mono: string } } | null = null;

  const stale = (bump: () => void) => () => {
    if (disposed) return;
    bump();
    onStale();
  };
  const onFonts = stale(() => fontEpoch++);
  const fontSet = (document as Document & { fonts?: EventTarget }).fonts;
  fontSet?.addEventListener('loadingdone', onFonts);

  // a resolution query matches one ratio: when it stops matching, listen again at the new one
  let media: MediaQueryList | null = null;
  const onRatio = (): void => {
    if (disposed) return;
    ratioEpoch++;
    watchRatio();
    onStale();
  };
  function watchRatio(): void {
    media?.removeEventListener('change', onRatio);
    media = typeof matchMedia === 'function' ? matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`) : null;
    media?.addEventListener('change', onRatio);
  }
  watchRatio();

  function release(cell: Cell): void {
    const page = pages[cell.page];
    if (!page) return;
    cell.shelf.free.push(cell.index);
    page.used--;
    if (page.used === 0) {
      page.shelves = [];
      page.nextY = 0;
    }
  }

  /** The least recently used face that was not asked for in this frame (the Map's order is the use order): its cell goes. False when none is. */
  function evictOldest(except: string): boolean {
    for (const [id, e] of entries) {
      if (e.frame === frameNo) return false;
      if (id === except) continue;
      entries.delete(id);
      release(e.cell);
      return true;
    }
    return false;
  }

  /** A cell for a `w` by `h` face, or null when every cell is held by a face of this frame: a cell given away would show the wrong face. */
  function alloc(w: number, h: number, id: string): Cell | null {
    for (;;) {
      for (let i = 0; i < pages.length; i++) {
        const cell = allocOn(pages[i]!, i, w, h);
        if (cell) return cell;
      }
      if (pages.length < maxPages) {
        pages.push(newPage(side));
        continue;
      }
      const own = entries.get(id);
      if (own) {
        entries.delete(id);
        release(own.cell);
        continue;
      }
      if (!evictOldest(id)) return null;
    }
  }

  /** What the content says, as text: made once per content object (the scene hands the same object until the words change), not per box per frame. */
  const contentKeys = new WeakMap<FaceContent, string>();
  function contentKey(c: FaceContent): string {
    let k = contentKeys.get(c);
    if (k === undefined) {
      k = JSON.stringify([c.name, String(c.count), c.selfJoin || 0, c.rows, c.more, c.pencil, c.declared, c.note ?? null, c.kindColour ?? null, c.width ?? null, heightOf(c)]);
      contentKeys.set(c, k);
    }
    return k;
  }
  function keyOf(c: FaceContent, env: FaceEnv, scale: number): string {
    return `${contentKey(c)}|${env.language}|${scale}|${env.themeEpoch}|${env.forcedColours ? 1 : 0}|${env.canEdit ? 1 : 0}|${fontEpoch}|${ratioEpoch}`;
  }

  return {
    face(content, env) {
      if (disposed) throw new Error('face atlas: used after dispose');
      const w = content.width ?? BOX_W, h = heightOf(content);
      // device px per CSS px: the ratio times the zoom's raster step, capped, and small enough that the face fits a page
      const scale = Math.min(Math.max(0.5, env.ratio * env.rasterStep), RASTER_CAP, (side - 2 * SLOT_PAD) / w, (side - 2 * SLOT_PAD) / h);
      const key = keyOf(content, env, scale);
      const had = entries.get(content.id);
      if (had) {
        entries.delete(content.id);
        entries.set(content.id, had);
        had.frame = frameNo;
        if (had.key === key) return had.slot;
        if (redraws >= redrawBudget) {
          onStale();
          return had.slot;
        }
      }
      if (!theme || theme.epoch !== env.themeEpoch || theme.forced !== env.forcedColours) {
        theme = { epoch: env.themeEpoch, forced: env.forcedColours, ...readTheme(env.forcedColours) };
      }
      const pw = Math.ceil(w * scale), ph = Math.ceil(h * scale);
      const cell = alloc(pw, ph, content.id);
      // every cell is held by a face of this frame: the face this one replaces keeps its old drawing (null once its cell was given up)
      if (!cell) return entries.get(content.id)?.slot ?? null;
      const page = pages[cell.page]!;
      const x = cell.index * cell.shelf.cellW + SLOT_PAD, y = cell.shelf.y + SLOT_PAD;
      const ctx = page.ctx;
      ctx.save();
      ctx.clearRect(x - SLOT_PAD, y - SLOT_PAD, cell.shelf.cellW, cell.shelf.h);
      ctx.translate(x, y);
      drawFace(ctx, content, env, theme.pal, theme.fonts, scale);
      ctx.restore();
      page.version++;
      if (had) redraws++;
      const old = entries.get(content.id);
      if (old) release(old.cell);
      const slot: FaceSlot = { page: cell.page, x, y, w: pw, h: ph, u0: x / side, v0: y / side, u1: (x + pw) / side, v1: (y + ph) / side, scale };
      entries.delete(content.id);
      entries.set(content.id, { key, slot, cell, frame: frameNo });
      return slot;
    },
    pages: () => pages.map((p) => ({ canvas: p.canvas, side: p.side, version: p.version })),
    frame() {
      redraws = 0;
      frameNo++;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      fontSet?.removeEventListener('loadingdone', onFonts);
      media?.removeEventListener('change', onRatio);
      media = null;
      entries.clear();
      pages.length = 0;
    },
  };
}
