/**
 * The Data model scene painter (Q-1118, D2 as amended by V1 and V2, the mockup rounds 5-7 and the green-light): draws one numeric frame on one
 * WebGL2 canvas. The scene (scene-3d.component.ts) writes the frame with {@link createSceneFrame}'s methods, hands the same frame to its pick
 * (scene-gl/pick.ts reads `quads`, `segments`, `boxIds` and `lineKeys`), and calls `draw(frame)` at the end of its own frame.
 *
 * Passes, in order: box faces instanced back to front in the frame's box order (each box's quads, then its state bands), a depth pass where a
 * face is at least half opaque, line ribbons instanced and depth tested, their counts from a digit atlas, the lines lit by a hovered box over a
 * dark casing with their counts, then the electrons, then the focused box's casing and ring over all of it.
 *
 * ## What it prevents (the forgettable parts live here, not in the scene)
 *
 * - A state mark lost under another: each box state is a band at its own offset outside the front face ({@link BOX_BANDS}): box hover and line
 *   end, search hit, and the keyboard list's focus ring outermost, so the focus ring is drawn whatever else the box shows (V2).
 * - The focus ring painted over: a band writes no depth, so the lines, counts and electrons drawn after the box batch covered the ring of a focused box
 *   on every side a line crossed (drive 9: the accent along 0 to 14 of 24 pixels). The focus casing and ring are their own batch, drawn last (D9-1).
 * - A selection or hover look the pick does not measure: a segment's `selected` (the 1 px wider draw the screen pick widens by) is written by
 *   the frame from its line's state, and every drawn width, opacity and colour role comes from {@link lineLook} and {@link boxLook}, which the
 *   scene's snapshot calls too.
 * - The hover fade read by the pick: the frame's `opacity` stays the rest opacity the pick reads; the 0.82 fade is applied only to what is drawn.
 * - Per-frame garbage: the frame's arrays and the painter's instance arrays grow by doubling and are reused; no string is built per frame.
 * - A false lost state when the canvas leaves: `dispose` removes the context-lost listener before it calls WEBGL_lose_context (V1); it also
 *   releases its GL objects.
 * - Blurred or oversized drawing buffers: the device pixel ratio is capped at {@link MAX_PIXEL_RATIO}.
 * - Hex copies of the theme: colours are the theme's tokens, read again when the frame's theme epoch or forced colours change; under forced
 *   colours the system colours.
 * - A second reader of the reader's settings: reduced motion and forced colours come in the frame (scene-media.ts is their one reader), the
 *   painter asks the browser for neither.
 */
import { clampedPixelRatio, createGlKit, loseContext, watchContextLost, WebGl2UnavailableError } from '../../../../core/webgl2/gl-kit';
import { ALPHA, BLUE, DEPTH_AT, GREEN, QUAD_CORNERS, QUAD_FLOATS, RED, RGBA_FLOATS, RGB_FLOATS, SEGMENT_FLOATS, SHAPE_FLOATS, SHAPE_HEIGHT, SHAPE_RADIUS, SHAPE_WIDTH, UV_FLOATS, XYZ_FLOATS } from '../../../../core/webgl2/frame-sizes';
import { BOX_PICK_OPACITY } from '../../../../core/webgl2/screen-pick';
import { RECORD_KINDS } from '../../../../core/graph-cloud/record-kinds';
import { KIND_TOKEN_NAME, readFonts, readThemeColours, readTokenColours, systemColourOf, type Colour4 } from '../../../../core/graph-cloud/kind-palette';
import { HALF } from '../vec3';
import type { FacePage } from './face-texture';
import {
  CI_AT, CI_COLOUR, CI_DIGITS, CI_OPACITY, CI_SCALE, CI_VALUE, CORNER_FLOATS, COUNT_LAYOUT, DI_AT, DI_OPACITY, DI_RADIUS, DOT_LAYOUT, LI_ALPHA, LI_COLOUR, LI_ENDS, LI_PAD, LI_WIDTH,
  LINE_LAYOUT, QI_BORDER, QI_BORDER_ALPHA, QI_BORDER_PX, QI_CORNERS, QI_DASHED, QI_FILL, QI_HEIGHT, QI_MODE, QI_OPACITY, QI_PAGE, QI_RADIUS, QI_RING, QI_SHEEN, QI_SOLID, QI_UV,
  QI_WIDTH, QUAD_LAYOUT, type InstanceLayout,
} from './instance-layout';
import {
  BOX_BANDS, BOX_END, BOX_FOCUSED, BOX_HIT, BOX_HIT_CURRENT, BOX_HOVER, BOX_JOINED, BOX_KIND, BOX_SEL, BOX_UNDECLARED, FACE_FRONT, FACE_PLANE, FACE_SELF,
  LAYER_LIT, LINE_HOVER, LINE_LIT, LIT_CASE_OPACITY, LIT_CASE_PX, LIT_LINE_TOKEN, START, boxLook, growF32, hoverFadeShare, lineLayer, lineLook, pulseActive, pulseShare,
  type BoxLook, type LineLook, type SceneFrame,
} from './scene-frame';
import {
  COUNT_FRAGMENT, COUNT_VERTEX, DOT_FRAGMENT, DOT_VERTEX, LINE_FRAGMENT, LINE_VERTEX, MAX_FACE_PAGES,
  QUAD_ATTR, QUAD_FLAT, QUAD_FRAGMENT, QUAD_FRONT, QUAD_PLANE, QUAD_RING, QUAD_VERTEX,
} from './painter-shaders';

export * from './scene-frame';

/** The selected box's front border, and a line end's front border, CSS px (the look the mockup rounds settled). */
const SEL_BORDER_PX = 1.5, END_BORDER_PX = 1, DASHED_BORDER_PX = 1, SELF_RING_PX = 1;
/** The undeclared and endpoint boxes' dashed border is the warning colour at this opacity (the mockup's). */
const DASHED_AMBER_OPACITY = 0.6;
/** A count's plate is the background at this opacity (the mockup's). */
const COUNT_PLATE_OPACITY = 0.8;

// ---- colours

interface Colours { accent: Colour4; lit: Colour4; warning: Colour4; text: Colour4; muted: Colour4; bg: Colour4; kinds: Colour4[] }

/** The kinds that have a token, by their index in `RECORD_KINDS` (the box's and the line's `kind`; the entity has none). */
const FACT_KIND = RECORD_KINDS.indexOf('fact'), CHRONO_KIND = RECORD_KINDS.indexOf('chrono'), FILE_KIND = RECORD_KINDS.indexOf('file');
/**
 * The theme tokens by role; the system colour each takes under forced colours or when the page does not resolve it is kind-palette.ts's `systemColourOf`.
 * Every hover mark (a hovered box, a joined box, a hovered line, a line's end box) is the `lit` role: the scene has no colour of its own for `--graph-edge-hover`,
 * which the Graph page and the phone view read.
 */
const ROLES: readonly (readonly [role: string, token: string])[] = [
  ['accent', '--accent'], ['lit', LIT_LINE_TOKEN], ['warning', '--warning'], ['text', '--text-secondary'], ['muted', '--text-muted'],
  ['bg', '--bg-primary'], ['facts', KIND_TOKEN_NAME[FACT_KIND]!], ['chrono', KIND_TOKEN_NAME[CHRONO_KIND]!], ['files', KIND_TOKEN_NAME[FILE_KIND]!],
];
/** What a colour is when neither the token nor the system colour resolves (a page with no styles): light text on a dark ground. */
const UNRESOLVED_TEXT: Colour4 = [0.6, 0.6, 0.6, 1], UNRESOLVED_GROUND: Colour4 = [0, 0, 0, 1];
/** The focus ring's casing colour: the background's red, green and blue at the lit lines' casing opacity, written per focused box (D5-5). */
const focusCase: [number, number, number, number] = [0, 0, 0, LIT_CASE_OPACITY];
/** A custom property no page defines: `var(<it>, Highlight)` resolves to the system colour through readTokenColours's own probe. */
const SYSTEM_VIA = '--ythril-scene-system-colour';
const systemVia = (token: string): string => `${SYSTEM_VIA}, ${systemColourOf(token)}`;

function readColours(forced: boolean): Colours {
  const tokens = readThemeColours(ROLES.map((r) => r[1]), forced);
  const system = readTokenColours([...new Set(ROLES.map((r) => systemVia(r[1])))]);
  const of = (role: readonly [string, string]): Colour4 => {
    const c = tokens.get(role[1]) ?? system.get(systemVia(role[1])) ?? null;
    if (c) return [c.r, c.g, c.b, c.a];
    return role[0] === 'bg' ? UNRESOLVED_GROUND : UNRESOLVED_TEXT;
  };
  const [accent, lit, warning, text, muted, bg, facts, chrono, files] = ROLES.map(of) as Colour4[];
  return { accent: accent!, lit: lit!, warning: warning!, text: text!, muted: muted!, bg: bg!, kinds: [text!, facts!, chrono!, files!] };
}

// ---- the painter

export interface ScenePainter {
  /**
   * Hand one page of faces to the GPU that it does not have as it is now; false when it has them all. `draw` hands over every such page at once, which
   * takes longer than a frame may for the full pages of a large space (Q-1121).
   */
  handOver(pages: readonly FacePage[]): boolean;
  /** Draw `frame`; true while the painter needs another frame (the pulse or the hover fade still moving). */
  draw(frame: SceneFrame): boolean;
  /** The scene's size in CSS px and the device pixel ratio (capped by `clampedPixelRatio`). */
  resize(view: { width: number; height: number }, ratio: number): void;
  /** Stop listening, release every GPU object and give the context back. */
  dispose(): void;
}

const CONTEXT_OPTIONS: WebGLContextAttributes = Object.freeze({ antialias: true, premultipliedAlpha: false, alpha: false, powerPreference: 'high-performance' });
const UNIT_CORNERS = new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]);
const RIBBON_CORNERS = new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]);
/** The digit strip: the count font (11 px mono), the cell height, the scale it is drawn at, the most digits drawn, and the digits 0-9 it holds with the gap kept either side of each. */
const COUNT_FONT_PX = 11, COUNT_CELL_H = 15, DIGIT_SCALE = 3, MAX_DIGITS = 9, DIGIT_CELLS = 10, DIGIT_GAP_PX = 2;
const DIGITS_UNIT = MAX_FACE_PAGES;
/** A float's bytes, for the strides and offsets of the instance attributes. */
const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;
/**
 * The line passes of a frame, in drawing order: the resting lines (pass 0, the layer of the same number), the hovered line (pass 1, its layer), the
 * casing of every lit line, then the lit lines; the casing and the lit lines are both the lit layer.
 */
const PASS_REST = 0, PASS_CASE = 2, PASS_LIT = 3, LINE_PASSES = 4;
/** The casing of a lit line reaches this far beyond it on both sides, so its pad is twice {@link LIT_CASE_PX}. */
const CASE_SIDES = 2;
/** The floor of the distance and the far depth the shaders divide by, so a degenerate frame draws nothing rather than a division by zero. */
const DEGENERATE_SPAN = 1e-3;

interface Batch { readonly vao: WebGLVertexArrayObject; readonly buffer: WebGLBuffer; readonly floats: number; data: Float32Array; count: number; bytes: number }

/** The painter of the scene's canvas. Throws {@link WebGl2UnavailableError} when the canvas gives no WebGL2 or the GPU will not build its shaders. */
export function createScenePainter(canvas: HTMLCanvasElement, onContextLost: () => void): ScenePainter {
  const gl = canvas.getContext('webgl2', CONTEXT_OPTIONS) as WebGL2RenderingContext | null;
  if (!gl) throw new WebGl2UnavailableError('no-context', 'the canvas gave no webgl2 context');
  const kit = createGlKit(gl);

  const batch = (layout: InstanceLayout, corners: Float32Array): Batch => {
    const floats = layout.reduce((s, [, n]) => s + n, 0);
    const vao = kit.vertexArray();
    kit.buffer(QUAD_ATTR.corner, corners, CORNER_FLOATS);
    const data = new Float32Array(START * floats);
    const first = layout[0]!;
    const buffer = kit.buffer(first[0], data, first[1], 1);
    let off = 0;
    for (const [loc, n] of layout) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, n, gl.FLOAT, false, floats * FLOAT_BYTES, off * FLOAT_BYTES);
      gl.vertexAttribDivisor(loc, 1);
      off += n;
    }
    gl.bindVertexArray(null);
    return { vao, buffer, floats, data, count: 0, bytes: data.byteLength };
  };
  const build = () => {
    const quadProgram = kit.program(QUAD_VERTEX, QUAD_FRAGMENT), lineProgram = kit.program(LINE_VERTEX, LINE_FRAGMENT);
    const countProgram = kit.program(COUNT_VERTEX, COUNT_FRAGMENT), dotProgram = kit.program(DOT_VERTEX, DOT_FRAGMENT);
    return {
      quadProgram, lineProgram, countProgram, dotProgram,
      quads: batch(QUAD_LAYOUT, UNIT_CORNERS), focus: batch(QUAD_LAYOUT, UNIT_CORNERS), rest: batch(LINE_LAYOUT, RIBBON_CORNERS), lit: batch(LINE_LAYOUT, RIBBON_CORNERS),
      restCounts: batch(COUNT_LAYOUT, UNIT_CORNERS), litCounts: batch(COUNT_LAYOUT, UNIT_CORNERS), dots: batch(DOT_LAYOUT, UNIT_CORNERS),
    };
  };
  let built: ReturnType<typeof build>;
  try { built = build(); } catch (e) { kit.release(); throw e; }
  const { quadProgram, lineProgram, countProgram, dotProgram, quads: Q, focus: F, rest: L, lit: L2, restCounts: C, litCounts: C2, dots: D } = built;
  const uniform = (p: WebGLProgram, name: string): WebGLUniformLocation | null => gl.getUniformLocation(p, name);
  const U = {
    quad: { view: uniform(quadProgram, 'uView'), dist: uniform(quadProgram, 'uDist'), depth: uniform(quadProgram, 'uDepthScale'), depthPass: uniform(quadProgram, 'uDepthPass'), pages: Array.from({ length: MAX_FACE_PAGES }, (_, p) => uniform(quadProgram, `uPage${p}`)) },
    line: { view: uniform(lineProgram, 'uView'), dist: uniform(lineProgram, 'uDist'), depth: uniform(lineProgram, 'uDepthScale') },
    count: { view: uniform(countProgram, 'uView'), dist: uniform(countProgram, 'uDist'), depth: uniform(countProgram, 'uDepthScale'), cell: uniform(countProgram, 'uCell'), digits: uniform(countProgram, 'uDigits'), digU: uniform(countProgram, 'uDigU'), plate: uniform(countProgram, 'uPlate') },
    dot: { view: uniform(dotProgram, 'uView'), dist: uniform(dotProgram, 'uDist'), depth: uniform(dotProgram, 'uDepthScale'), accent: uniform(dotProgram, 'uAccent') },
  };

  let destroyed = false, lost = false;
  let cssW = Math.max(1, canvas.width), cssH = Math.max(1, canvas.height);
  // the browser took the context away: nothing more is drawn, and the scene is told (it shows the lost state)
  const unwatchLost = watchContextLost(canvas, () => { lost = true; onContextLost(); });
  // the colours are read again when the frame's theme epoch or its forced colours differ from the ones they were read for
  let coloursFor = Number.NaN, coloursForced = false, colours: Colours | null = null;

  // the atlas pages as uploaded: texture and version, by page index
  const pageTextures: (WebGLTexture | null)[] = new Array<WebGLTexture | null>(MAX_FACE_PAGES).fill(null);
  const pageVersions = new Float64Array(MAX_FACE_PAGES).fill(-1);
  const pageCanvases: (HTMLCanvasElement | null)[] = new Array<HTMLCanvasElement | null>(MAX_FACE_PAGES).fill(null);
  let digits: { texture: WebGLTexture; cellW: number; width: number } | null = null;
  // the digit strip is drawn in the mono font as it is when the first count is drawn: the fonts finishing loading make it stale (drawn again, on the same texture)
  let digitsStale = false;
  const onFonts = (): void => { digitsStale = true; };
  const fontSet = (document as Document & { fonts?: EventTarget }).fonts;
  fontSet?.addEventListener('loadingdone', onFonts);
  // the share of the hover fade run in the frame being drawn
  let fade = 0;
  const look: LineLook = { width: 0, opacity: 0, colour: 'rest' };
  const boxL: BoxLook = { opacity: 0, border: 0 };

  const upload = (b: Batch): void => {
    gl.bindBuffer(gl.ARRAY_BUFFER, b.buffer);
    if (b.data.byteLength > b.bytes) { b.bytes = b.data.byteLength; gl.bufferData(gl.ARRAY_BUFFER, b.bytes, gl.DYNAMIC_DRAW); }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, b.data, 0, b.count * b.floats);
  };
  /** The offset of a new instance in `b.data`, grown as needed; read `b.data` after this call. */
  const slot = (b: Batch): number => { const o = b.count * b.floats; b.data = growF32(b.data, o + b.floats); b.count++; return o; };
  const texParams = (): void => {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  const uploadImage = (source: HTMLCanvasElement): void => {
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    texParams();
  };
  /** Upload the first page that changed since its last upload; false when none did. */
  const uploadPage = (pages: readonly FacePage[]): boolean => {
    const n = Math.min(pages.length, MAX_FACE_PAGES);
    for (let p = 0; p < n; p++) {
      const page = pages[p]!;
      if (pageVersions[p] === page.version && pageCanvases[p] === page.canvas) continue;
      gl.activeTexture(gl.TEXTURE0 + p);
      const t = pageTextures[p] ?? kit.texture();
      pageTextures[p] = t;
      gl.bindTexture(gl.TEXTURE_2D, t);
      uploadImage(page.canvas);
      pageVersions[p] = page.version; pageCanvases[p] = page.canvas;
      return true;
    }
    return false;
  };
  /** The digits 0-9 in one strip, drawn once by a 2D context when the first count is drawn. */
  const digitStrip = (): { texture: WebGLTexture; cellW: number; width: number } => {
    if (digits && !digitsStale) return digits;
    digitsStale = false;
    const strip = document.createElement('canvas'), ctx = strip.getContext('2d');
    if (!ctx) throw new WebGl2UnavailableError('no-2d', 'the browser gave no 2D context to draw the line counts with');
    const mono = readFonts().mono;
    ctx.font = `${COUNT_FONT_PX}px ${mono}`;
    const cellW = Math.ceil((ctx.measureText('0').width || COUNT_FONT_PX * 0.6) * 100) / 100;
    strip.width = Math.ceil((cellW + DIGIT_GAP_PX) * DIGIT_SCALE * DIGIT_CELLS); strip.height = Math.ceil(COUNT_CELL_H * DIGIT_SCALE);
    const cellPx = strip.width / DIGIT_CELLS;
    ctx.font = `${COUNT_FONT_PX * DIGIT_SCALE}px ${mono}`; ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle';
    for (let d = 0; d < DIGIT_CELLS; d++) ctx.fillText(String(d), d * cellPx + DIGIT_SCALE, strip.height * HALF + HALF * DIGIT_SCALE);
    gl.activeTexture(gl.TEXTURE0 + DIGITS_UNIT);
    let texture = digits?.texture;
    if (texture) gl.bindTexture(gl.TEXTURE_2D, texture); else texture = kit.texture();
    uploadImage(strip);
    digits = { texture, cellW, width: strip.width };
    return digits;
  };

  const colourOf = (role: LineLook['colour'], kind: number, c: Colours): Colour4 => (role === 'lit' ? c.lit : role === 'accent' ? c.accent : c.kinds[kind] ?? c.text);
  const digitCount = (v: number): number => { let n = 1, p = 10; while (n < MAX_DIGITS && v >= p) { n++; p *= 10; } return n; };

  /** Point `i` of `from` (x, y, depth) written to `d` at `o`. */
  const putPoint = (d: Float32Array, o: number, from: Float32Array, i: number): void => {
    const k = i * XYZ_FLOATS;
    d[o] = from[k]!; d[o + 1] = from[k + 1]!; d[o + DEPTH_AT] = from[k + DEPTH_AT]!;
  };
  /** The colour's red, green and blue written to `d` at `o`. */
  const putRgb = (d: Float32Array, o: number, c: Colour4): void => { d[o + RED] = c[RED]; d[o + GREEN] = c[GREEN]; d[o + BLUE] = c[BLUE]; };

  /** A quad instance of the box batch. */
  const putQuad = (corners: Float32Array, at: number, fill: Colour4 | null, fillAt: Float32Array | null, fillI: number, border: Colour4 | null, borderAlpha: number,
    radius: number, borderPx: number, sheen: number, mode: number, w: number, h: number, opacity: number, dashed: boolean, uv: Float32Array | null, uvI: number, ring: number, page: number, solid: number, into: Batch = Q): void => {
    const o = slot(into), d = into.data;
    for (let k = 0; k < QUAD_FLOATS; k++) d[o + QI_CORNERS + k] = corners[at + k]!;
    for (let k = 0; k < RGBA_FLOATS; k++) d[o + QI_FILL + k] = fillAt ? fillAt[fillI + k]! : fill ? fill[k]! : 0;
    for (let k = 0; k < RGB_FLOATS; k++) d[o + QI_BORDER + k] = border ? border[k]! : 0;
    d[o + QI_BORDER_ALPHA] = border ? borderAlpha : 0;
    d[o + QI_RADIUS] = radius; d[o + QI_BORDER_PX] = borderPx; d[o + QI_SHEEN] = sheen; d[o + QI_MODE] = mode;
    d[o + QI_WIDTH] = w; d[o + QI_HEIGHT] = h; d[o + QI_OPACITY] = opacity; d[o + QI_DASHED] = dashed ? 1 : 0;
    for (let k = 0; k < UV_FLOATS; k++) d[o + QI_UV + k] = uv ? uv[uvI + k]! : 0;
    d[o + QI_RING] = ring; d[o + QI_PAGE] = page; d[o + QI_SOLID] = solid;
  };
  const band = (f: SceneFrame, b: number, colour: Colour4, offset: number, width: number, dashed: boolean, into: Batch = Q): void => {
    const s = f.boxes.size, at = b * SHAPE_FLOATS;
    putQuad(f.boxes.front, b * QUAD_FLOATS, null, null, 0, colour, colour[ALPHA], s[at + SHAPE_RADIUS]!, width, 0, QUAD_RING, s[at + SHAPE_WIDTH]!, s[at + SHAPE_HEIGHT]!, 1, dashed, null, 0, offset, 0, 0, into);
  };

  const fillBoxes = (f: SceneFrame, c: Colours): void => {
    const q = f.quads, bx = f.boxes;
    Q.count = 0; F.count = 0;
    for (let b = 0; b < bx.count; b++) {
      const state = bx.state[b]!, kindColour = c.kinds[bx.kind[b]!] ?? c.muted;
      for (let i = bx.first[b]!; i < bx.end[b]!; i++) {
        const shown = boxLook(state, q.opacity[i]!, fade, boxL).opacity;
        if (shown < BOX_PICK_OPACITY) continue;
        const part = q.part[i]!, shapeAt = i * SHAPE_FLOATS, w = q.shape[shapeAt + SHAPE_WIDTH]!, h = q.shape[shapeAt + SHAPE_HEIGHT]!, r = q.shape[shapeAt + SHAPE_RADIUS]!;
        const cornersAt = i * QUAD_FLOATS, fillAt = i * RGBA_FLOATS, uvAt = i * UV_FLOATS;
        if (part === FACE_PLANE) {
          putQuad(q.corners, cornersAt, null, q.fill, fillAt, null, 0, r, 0, 0, QUAD_PLANE, w, h, shown, false, q.uv, uvAt, 0, q.page[i]!, q.solid[i]!);
        } else if (part === FACE_FRONT) {
          const sel = (state & BOX_SEL) !== 0, end = (state & BOX_END) !== 0, kind = (state & BOX_KIND) !== 0, amber = (state & BOX_UNDECLARED) !== 0;
          const border = sel ? c.accent : end ? c.lit : amber ? c.warning : kind ? kindColour : null;
          const alpha = sel || end || kind ? 1 : DASHED_AMBER_OPACITY;
          const px = sel ? SEL_BORDER_PX : end ? END_BORDER_PX : border ? DASHED_BORDER_PX : 0;
          putQuad(q.corners, cornersAt, null, q.fill, fillAt, border, alpha, r, px, kind ? 0 : f.sheen, QUAD_FRONT, w, h, shown, !sel && !end && border !== null, null, 0, 0, 0, q.solid[i]!);
        } else if (part === FACE_SELF) {
          putQuad(q.corners, cornersAt, null, null, 0, state & BOX_SEL ? c.accent : c.text, 1, r, SELF_RING_PX, 0, QUAD_FRONT, w, h, shown, false, null, 0, 0, 0, q.solid[i]!);
        } else {
          putQuad(q.corners, cornersAt, null, q.fill, fillAt, null, 0, r, 0, 0, QUAD_FLAT, w, h, shown, false, null, 0, 0, 0, q.solid[i]!);
        }
      }
      // the state bands, each at its own offset; drawn even round a box faded out, so every marked box shows where it is
      // every hover mark (the box's, the joined boxes', a line end's) is drawn in the lit token, as the mockup draws borders and lines in one hue (D5-6)
      if (state & BOX_HOVER) band(f, b, c.lit, BOX_BANDS.hover.offset, BOX_BANDS.hover.width, false);
      else if (state & BOX_JOINED) band(f, b, c.lit, BOX_BANDS.joined.offset, BOX_BANDS.joined.width, false);
      if (state & BOX_END) band(f, b, c.lit, BOX_BANDS.end.offset, BOX_BANDS.end.width, false);
      if (state & BOX_HIT_CURRENT) band(f, b, c.warning, BOX_BANDS.hitCurrent.offset, BOX_BANDS.hitCurrent.width, false);
      else if (state & BOX_HIT) band(f, b, c.warning, BOX_BANDS.hit.offset, BOX_BANDS.hit.width, true);
      if (state & BOX_FOCUSED) {
        // the ring is the accent over a casing in the background colour: a light accent alone met a light ground at 1.56:1 (D5-5)
        focusCase[RED] = c.bg[RED]; focusCase[GREEN] = c.bg[GREEN]; focusCase[BLUE] = c.bg[BLUE];
        // in a batch of their own, drawn after everything else: the scene's lines, counts and electrons would paint over them (D9-1)
        band(f, b, focusCase, BOX_BANDS.focusCase.offset, BOX_BANDS.focusCase.width, false, F);
        band(f, b, c.accent, BOX_BANDS.focus.offset, BOX_BANDS.focus.width, false, F);
      }
    }
  };

  const putLine = (b: Batch, e: Float32Array, i: number, col: Colour4, alpha: number, width: number, pad: number): void => {
    const o = slot(b), d = b.data;
    for (let k = 0; k < SEGMENT_FLOATS; k++) d[o + LI_ENDS + k] = e[i * SEGMENT_FLOATS + k]!;
    putRgb(d, o + LI_COLOUR, col);
    d[o + LI_ALPHA] = alpha; d[o + LI_WIDTH] = width; d[o + LI_PAD] = pad;
  };
  const fillLines = (f: SceneFrame, c: Colours, pulse: number): void => {
    const s = f.segments, lines = f.lines;
    L.count = 0; L2.count = 0;
    // resting lines, then the hovered line over them; the casing of every lit line, then the lit lines, in their own later batch (the layers
    // of lineLayer, which the screen pick reads to answer the line drawn last)
    for (let pass = PASS_REST; pass < LINE_PASSES; pass++) {
      for (let i = 0; i < s.count; i++) {
        const l = s.owner[i]!, state = lines.state[l]!;
        if (lineLayer(state) !== (pass < PASS_CASE ? pass : LAYER_LIT)) continue;
        lineLook(state, s.width[i]!, s.opacity[i]!, pulse, look);
        if (pass === PASS_CASE) putLine(L2, s.ends, i, c.bg, LIT_CASE_OPACITY * look.opacity, look.width, CASE_SIDES * LIT_CASE_PX);
        else putLine(pass === PASS_LIT ? L2 : L, s.ends, i, colourOf(look.colour, lines.kind[l]!, c), look.opacity, look.width, 0);
      }
    }
  };
  const fillCounts = (f: SceneFrame, c: Colours): void => {
    const n = f.counts;
    C.count = 0; C2.count = 0;
    for (let i = 0; i < n.count; i++) {
      const l = n.line[i]!, state = f.lines.state[l] ?? 0, lit = (state & (LINE_LIT | LINE_HOVER)) === LINE_LIT;
      lineLook(state, 1, n.opacity[i]!, 1, look);
      const col = colourOf(look.colour, f.lines.kind[l] ?? 0, c), b = lit ? C2 : C;
      const o = slot(b), d = b.data, v = Math.max(0, Math.round(n.value[i]!));
      putPoint(d, o + CI_AT, n.at, i);
      d[o + CI_VALUE] = v; d[o + CI_DIGITS] = digitCount(v); d[o + CI_SCALE] = n.scale[i]!; d[o + CI_OPACITY] = look.opacity;
      putRgb(d, o + CI_COLOUR, col);
    }
  };
  const fillDots = (f: SceneFrame): void => {
    const e = f.electrons;
    D.count = 0;
    for (let i = 0; i < e.count; i++) {
      const o = slot(D), d = D.data;
      putPoint(d, o + DI_AT, e.at, i);
      d[o + DI_RADIUS] = e.radius[i]!; d[o + DI_OPACITY] = 1;
    }
  };

  /** Whether a box of the frame is hovered: the others' fade runs while one is. */
  const hoverIn = (f: SceneFrame): boolean => {
    for (let b = 0; b < f.boxes.count; b++) if (f.boxes.state[b]! & BOX_HOVER) return true;
    return false;
  };

  const common = (u: { view: WebGLUniformLocation | null; dist: WebGLUniformLocation | null; depth: WebGLUniformLocation | null }, f: SceneFrame): void => {
    gl.uniform2f(u.view, cssW, cssH); gl.uniform1f(u.dist, Math.max(f.dist, DEGENERATE_SPAN)); gl.uniform1f(u.depth, 1 / Math.max(f.depthFar, DEGENERATE_SPAN));
  };
  const drawBatch = (b: Batch): void => { upload(b); gl.bindVertexArray(b.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, QUAD_CORNERS, b.count); };
  const drawCounts = (b: Batch, f: SceneFrame, c: Colours): void => {
    if (!b.count) return;
    const strip = digitStrip();
    gl.useProgram(countProgram); common(U.count, f);
    gl.activeTexture(gl.TEXTURE0 + DIGITS_UNIT); gl.bindTexture(gl.TEXTURE_2D, strip.texture);
    gl.uniform1i(U.count.digits, DIGITS_UNIT);
    gl.uniform2f(U.count.cell, strip.cellW, COUNT_CELL_H);
    const cellPx = strip.width / DIGIT_CELLS;
    gl.uniform3f(U.count.digU, cellPx / strip.width, DIGIT_SCALE / strip.width, (strip.cellW * DIGIT_SCALE) / strip.width);
    gl.uniform4f(U.count.plate, c.bg[RED], c.bg[GREEN], c.bg[BLUE], COUNT_PLATE_OPACITY);
    drawBatch(b);
  };

  return {
    handOver: (pages) => !destroyed && !lost && uploadPage(pages),
    draw(f: SceneFrame): boolean {
      if (destroyed || lost) return false;
      if (!colours || coloursFor !== f.themeEpoch || coloursForced !== f.forcedColours) { colours = readColours(f.forcedColours); coloursFor = f.themeEpoch; coloursForced = f.forcedColours; }
      const c = colours;
      while (uploadPage(f.pages)) { /* every page that changed */ }
      const pulse = pulseShare(f.now, f.pulseSince, f.pulseStoppedAt, f.reduced);
      const hovered = hoverIn(f);
      fade = hovered ? hoverFadeShare(f.now, f.hoverSince, f.reduced) : 0;
      fillBoxes(f, c); fillLines(f, c, pulse); fillCounts(f, c); fillDots(f);

      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(c.bg[RED], c.bg[GREEN], c.bg[BLUE], 1); gl.clearDepth(1); gl.depthMask(true);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (Q.count) {
        // 1. the box faces far to near, 2. their depth where a face is at least half opaque
        gl.useProgram(quadProgram); common(U.quad, f);
        for (let p = 0; p < MAX_FACE_PAGES; p++) {
          gl.activeTexture(gl.TEXTURE0 + p); gl.bindTexture(gl.TEXTURE_2D, pageTextures[p] ?? null); gl.uniform1i(U.quad.pages[p] ?? null, p);
        }
        gl.uniform1f(U.quad.depthPass, 0);
        gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
        drawBatch(Q);
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); gl.colorMask(false, false, false, false);
        gl.uniform1f(U.quad.depthPass, 1);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, QUAD_CORNERS, Q.count);
        gl.colorMask(true, true, true, true);
      }
      // 3. lines, 4. their counts, 5. the hovered box's lines and counts over every resting count, 6. electrons: depth tested against the boxes
      gl.enable(gl.DEPTH_TEST); gl.depthMask(false); gl.depthFunc(gl.LEQUAL);
      if (L.count) { gl.useProgram(lineProgram); common(U.line, f); drawBatch(L); }
      drawCounts(C, f, c);
      if (L2.count) { gl.useProgram(lineProgram); common(U.line, f); drawBatch(L2); }
      drawCounts(C2, f, c);
      if (D.count) { gl.useProgram(dotProgram); common(U.dot, f); gl.uniform3f(U.dot.accent, c.accent[RED], c.accent[GREEN], c.accent[BLUE]); drawBatch(D); }
      // 7. the focused box's casing and ring, last: depth tested like the rest (a nearer solid face still hides them), nothing of the scene over them
      if (F.count) { gl.useProgram(quadProgram); common(U.quad, f); gl.uniform1f(U.quad.depthPass, 0); drawBatch(F); }
      gl.bindVertexArray(null);

      return pulseActive(f.now, f.pulseSince, f.pulseStoppedAt, f.reduced) || (hovered && fade < 1);
    },
    resize(view: { width: number; height: number }, ratio: number): void {
      if (destroyed) return;
      const r = clampedPixelRatio(ratio);
      cssW = Math.max(1, view.width); cssH = Math.max(1, view.height);
      canvas.width = Math.round(cssW * r); canvas.height = Math.round(cssH * r);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    dispose(): void {
      if (destroyed) return;
      destroyed = true;
      // the listener goes first: losing the context ourselves must not read as the browser taking it (V1)
      unwatchLost();
      fontSet?.removeEventListener('loadingdone', onFonts);
      kit.release();
      loseContext(gl);
    },
  };
}
