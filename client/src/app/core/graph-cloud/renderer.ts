/**
 * The cloud's WebGL2 renderer (Q-1074): draws every record of a parsed cloud as a dot and every edge as a line, with mockup C's shaders, colours
 * and sizes (F-48), on plain WebGL2 with no library. The Graph tab drives it: it hands over the canvas, the cloud and the layout's positions, then
 * calls `resize`, `setPositions` while a layout streams, `draw` with its camera when something changed, `pick` under the pointer and `destroy`
 * when it goes. The frame loop, the camera and the pointer stay the tab's; the renderer keeps no timer and listens to nothing.
 *
 * What it draws: a dot per record at its position, sized by its degree ({@link dotSize}: hubs read as bright stars) and coloured by its type
 * ({@link TYPE_PALETTE} by the type's index, {@link OTHER_TYPE_COLOUR} past its end), at {@link BASE_DOT_ALPHA}; a grey line per edge between its two
 * ends at the base alpha ({@link baseEdgeAlpha}: dimmer on a cloud with very many edges, so they read as haze and not as a wall).
 *
 * What it prevents:
 * - A blank canvas that says nothing. A canvas with no WebGL2 context, or shaders the GPU will not compile or link, throws
 *   {@link WebGl2UnavailableError} with its `reason`, so the tab shows its no-WebGL state; what was made before a failed compile is deleted first.
 * - GPU memory kept after the tab is gone: `destroy` deletes every buffer, program and vertex array the renderer made (the shaders go once their
 *   program is linked), and a draw after it does nothing.
 * - Positions read for the wrong cloud: positions whose length is not three per record throw instead of drawing a part of the cloud; so do
 *   alphas that are not one per record and one per edge (`setAlpha`, Q-1076: a pick fades the rest, and a faded dot is picked after an opaque one).
 * - A blank canvas after the browser takes the context away: the `webglcontextlost` event calls the `onContextLost` the tab gave, so it says so.
 */
import { DIM } from '../diagram-layout/placement-3d';
import type { GraphCloud } from './cloud';
import type { OrbitCamera } from './camera';
import { viewProjection } from './camera';
import { PROJECTED, pickDot, projectDots } from './pick';
import { KIND_HEX } from './kind-palette';
import {
  LINE_ATTRIBUTES, LINE_FRAGMENT_SHADER, LINE_VERTEX_SHADER, POINT_ATTRIBUTES, POINT_FRAGMENT_SHADER, POINT_VERTEX_SHADER, UNIFORMS,
} from './shaders';

/**
 * The type colours, by the type's index in the cloud: the Graph tab's palette. It repeats, because WebGL cannot read a CSS variable, the ten
 * `--graph-type-N` colours of `styles.scss`, so a type is one colour in every view of the app; `core/graph-cloud-palette.spec.ts` fails when
 * the two differ.
 */
export const TYPE_PALETTE: readonly string[] = Object.freeze(['#7c6af7', '#58a6ff', '#3fb950', '#00e5ff', '#f85149', '#e38625', '#9580ff', '#79c0ff', '#56d364', '#ff6eb4']);
/** The colour of every type past the palette's end. */
export const OTHER_TYPE_COLOUR = '#848c97';
/** The lines' grey, and the background the cloud is drawn on (mockup C's). */
const EDGE_GREY = Object.freeze([0.6, 0.64, 0.69]);
const BACKGROUND = Object.freeze([0.051, 0.067, 0.09]);
/** A dot's alpha before anything fades it. */
export const BASE_DOT_ALPHA = 0.9;
/** A line's alpha before anything lights or fades it; past {@link DENSE_EDGES} edges it is dimmed by {@link DENSE_EDGE_DIMMING}. */
export const BASE_EDGE_ALPHA = 0.11;
export const DENSE_EDGES = 10_000;
export const DENSE_EDGE_DIMMING = 0.3;
/** A line at or above this alpha is lit (inside a picked neighbourhood) and takes its start record's colour instead of the grey. */
export const HOT_EDGE_ALPHA = 0.3;
/** A dot's size: a base, and a step per square root of its degree up to a cap, so a hub is a star and a leaf a speck. */
export const DOT_BASE_SIZE = 6;
export const DOT_SIZE_PER_ROOT_DEGREE = 4.2;
export const DOT_DEGREE_CAP = 80;
/** Device pixels per CSS pixel are capped here: a 3x screen draws at 2x, which looks the same on a cloud of soft dots and costs less than half. */
export const MAX_PIXEL_RATIO = 2;

const RGB = 3, RGBA = 4, ENDS = 2;
const HALF = 0.5;
const HEX_RADIX = 16, BYTE = 255, RED_SHIFT = 16, GREEN_SHIFT = 8;

/** A dot's size for a record of `degree`. */
export const dotSize = (degree: number): number => DOT_BASE_SIZE + DOT_SIZE_PER_ROOT_DEGREE * Math.sqrt(Math.min(Math.max(degree, 0), DOT_DEGREE_CAP));
/** A line's alpha on a cloud of `edges` edges. */
export const baseEdgeAlpha = (edges: number): number => BASE_EDGE_ALPHA * (edges > DENSE_EDGES ? DENSE_EDGE_DIMMING : 1);

/** `#rrggbb` as three channels in [0, 1]. */
function rgbOf(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), HEX_RADIX);
  return [((n >> RED_SHIFT) & BYTE) / BYTE, ((n >> GREEN_SHIFT) & BYTE) / BYTE, (n & BYTE) / BYTE];
}
/** The accent the picked and the hovered dot are drawn in (mockup C), their size factors, and the least alpha a hovered dot is lifted to. */
export const ACCENT_COLOUR = '#ceff80';
export const PICKED_SIZE_FACTOR = 1.5;
export const HOVER_SIZE_FACTOR = 1.6;
export const HOVER_MIN_ALPHA = 0.95;
const PALETTE_RGB = TYPE_PALETTE.map(rgbOf);
/** By kind index; undefined for an entity, which takes its type's colour. */
const KIND_RGB: readonly ([number, number, number] | undefined)[] = KIND_HEX.map((hex) => (hex === null ? undefined : rgbOf(hex)));
const ACCENT_RGB = rgbOf(ACCENT_COLOUR);
const OTHER_RGB = rgbOf(OTHER_TYPE_COLOUR);

/** The canvas has no WebGL2 context (`no-context`), or the GPU would not compile or link the cloud's shaders (`shader`). */
export class WebGl2UnavailableError extends Error {
  constructor(readonly reason: 'no-context' | 'shader', detail: string) {
    super(`graph cloud: no WebGL2 to draw with (${reason}): ${detail}`);
    this.name = 'WebGl2UnavailableError';
  }
}

/** What the renderer needs of a canvas: its pixel size and a WebGL2 context. An `HTMLCanvasElement` is one. */
export interface CloudCanvas {
  width: number;
  height: number;
  getContext(id: 'webgl2', options?: WebGLContextAttributes): WebGL2RenderingContext | null;
  /** An `HTMLCanvasElement` has them: the renderer tells its tab when the browser takes the context away. */
  addEventListener?(type: 'webglcontextlost', listener: (event: Event) => void): void;
  removeEventListener?(type: 'webglcontextlost', listener: (event: Event) => void): void;
}

export interface CloudRenderer {
  /** The view is `cssWidth` by `cssHeight` CSS pixels at `pixelRatio` device pixels each: sizes the canvas and the viewport. */
  resize(cssWidth: number, cssHeight: number, pixelRatio: number): void;
  /** New positions for the same records, three per record (a streaming layout's latest). */
  setPositions(positions: Float32Array): void;
  /** Draw the cloud seen by `camera`. */
  draw(camera: OrbitCamera): void;
  /** The record whose dot is under `x`, `y` (CSS pixels from the view's top left) seen by `camera`, or -1. */
  pick(camera: OrbitCamera, x: number, y: number): number;
  /**
   * Draw each dot at `dots[i]` and each line at `edges[e]` (a pick fading the rest); a faded dot is picked after an opaque one (`pickDot`).
   * With `directed` (`directedEdgeAlphas` of `edges`), each line is drawn from `from[e]` at its start to `to[e]` at its end.
   */
  setAlpha(dots: Float32Array, edges: Float32Array, directed?: { from: Float32Array; to: Float32Array }): void;
  /** The picked record and the hovered one (-1 for none) are drawn in the accent colour and larger (mockup C); the hovered one is lifted out of a fade. */
  setEmphasis(picked: number, hovered: number): void;
  /** Every dot as it is drawn seen by `camera`: `PROJECTED` numbers per record (`projectDots`, into `out` when it fits), for the labels and the picks. */
  project(camera: OrbitCamera, out?: Float32Array): Float32Array;
  /** Delete everything the renderer made on the GPU; it draws nothing after. */
  destroy(): void;
}

/** The numbers a kept projection is stamped with: the camera's seven (target, distance, turn, angle, field of view) and the renderer's count of what moved. */
const KEPT_STAMP = 8;

const CONTEXT_OPTIONS: WebGLContextAttributes = Object.freeze({ antialias: true, premultipliedAlpha: false, powerPreference: 'high-performance' });

/** Draw `cloud` on `canvas` at `positions` (three per record). Throws {@link WebGl2UnavailableError} when it cannot draw at all. */
export function createCloudRenderer(canvas: CloudCanvas, cloud: GraphCloud, positions: Float32Array, onContextLost?: () => void): CloudRenderer {
  const n = cloud.ids.length, m = cloud.src.length;
  checkPositions(positions, n);
  const gl = canvas.getContext('webgl2', CONTEXT_OPTIONS);
  if (!gl) throw new WebGl2UnavailableError('no-context', 'the canvas gave no webgl2 context');

  const buffers: WebGLBuffer[] = [], programs: WebGLProgram[] = [], arrays: WebGLVertexArrayObject[] = [];
  const release = (): void => {
    for (const b of buffers) gl.deleteBuffer(b);
    for (const p of programs) gl.deleteProgram(p);
    for (const a of arrays) gl.deleteVertexArray(a);
    buffers.length = 0; programs.length = 0; arrays.length = 0;
  };

  const shader = (type: GLenum, source: string): WebGLShader => {
    const s = gl.createShader(type);
    if (!s) throw new WebGl2UnavailableError('shader', 'no shader could be made');
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s) ?? '';
      gl.deleteShader(s);
      throw new WebGl2UnavailableError('shader', log);
    }
    return s;
  };
  const program = (vertex: string, fragment: string): WebGLProgram => {
    const p = gl.createProgram();
    if (!p) throw new WebGl2UnavailableError('shader', 'no program could be made');
    programs.push(p);
    const vs = shader(gl.VERTEX_SHADER, vertex);
    let fs: WebGLShader;
    try { fs = shader(gl.FRAGMENT_SHADER, fragment); } catch (e) { gl.deleteShader(vs); throw e; }
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.detachShader(p, vs); gl.detachShader(p, fs);
    gl.deleteShader(vs); gl.deleteShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new WebGl2UnavailableError('shader', gl.getProgramInfoLog(p) ?? '');
    return p;
  };
  const buffer = (location: number, data: Float32Array, components: number): WebGLBuffer => {
    const b = gl.createBuffer();
    if (!b) throw new WebGl2UnavailableError('no-context', 'no buffer could be made');
    buffers.push(b);
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, components, gl.FLOAT, false, 0, 0);
    return b;
  };
  const vertexArray = (): WebGLVertexArrayObject => {
    const a = gl.createVertexArray();
    if (!a) throw new WebGl2UnavailableError('no-context', 'no vertex array could be made');
    arrays.push(a);
    gl.bindVertexArray(a);
    return a;
  };

  const dots = Float32Array.from(positions);
  // `alpha` and `size` are what a dot is drawn at; `baseAlpha` is what a pick set (what the pick rule reads), `baseSize` its size by degree
  const colour = new Float32Array(n * RGB), alpha = new Float32Array(n).fill(BASE_DOT_ALPHA), size = new Float32Array(n);
  const baseAlpha = new Float32Array(n).fill(BASE_DOT_ALPHA), baseSize = new Float32Array(n);
  // a dot's shape is its record's kind (0 entity, 1 fact, 2 chrono, 3 file), as the dot shader draws it; it never changes
  const shape = Float32Array.from(cloud.kind);
  // a fact, a chrono entry or a file in its kind's colour (kind-palette.ts), an entity in its type's
  const typeColour = (i: number): readonly number[] => KIND_RGB[cloud.kind[i]] ?? PALETTE_RGB[cloud.type[i]] ?? OTHER_RGB;
  for (let i = 0; i < n; i++) {
    colour.set(typeColour(i), i * RGB);
    baseSize[i] = dotSize(cloud.degree[i]);
    size[i] = baseSize[i];
  }
  let picked = -1, hovered = -1;
  /** Dot `i` as it is drawn now: the picked or hovered one in the accent, larger; a hovered faded one lifted so it reads as the one a click would take, a hidden one (alpha 0) never. */
  const paint = (i: number): void => {
    if (i < 0 || i >= n) return;
    const emphasised = i === picked || i === hovered;
    colour.set(emphasised ? ACCENT_RGB : typeColour(i), i * RGB);
    size[i] = baseSize[i] * (i === hovered ? HOVER_SIZE_FACTOR : i === picked ? PICKED_SIZE_FACTOR : 1);
    // a dot at no alpha is hidden by a filter: hovering where it stands must not lift it into view (G3)
    alpha[i] = i === hovered && baseAlpha[i] > 0 ? Math.max(HOVER_MIN_ALPHA, baseAlpha[i]) : baseAlpha[i];
  };
  const ends = new Float32Array(m * ENDS * DIM), lineColour = new Float32Array(m * ENDS * RGBA);
  const lineAlpha = baseEdgeAlpha(m);
  for (let v = 0; v < m * ENDS; v++) { lineColour.set(EDGE_GREY, v * RGBA); lineColour[v * RGBA + RGB] = lineAlpha; }
  const placeEnds = (): void => {
    for (let e = 0; e < m; e++) {
      ends.set(dots.subarray(cloud.src[e] * DIM, cloud.src[e] * DIM + DIM), e * ENDS * DIM);
      ends.set(dots.subarray(cloud.dst[e] * DIM, cloud.dst[e] * DIM + DIM), e * ENDS * DIM + DIM);
    }
  };
  placeEnds();

  const build = () => {
    const pointProgram = program(POINT_VERTEX_SHADER, POINT_FRAGMENT_SHADER);
    const lineProgram = program(LINE_VERTEX_SHADER, LINE_FRAGMENT_SHADER);
    const pointArray = vertexArray();
    const dotBuffer = buffer(POINT_ATTRIBUTES.position, dots, DIM);
    const colourBuffer = buffer(POINT_ATTRIBUTES.colour, colour, RGB);
    const alphaBuffer = buffer(POINT_ATTRIBUTES.alpha, alpha, 1);
    const sizeBuffer = buffer(POINT_ATTRIBUTES.size, size, 1);
    buffer(POINT_ATTRIBUTES.shape, shape, 1);
    const lineArray = vertexArray();
    const endBuffer = buffer(LINE_ATTRIBUTES.position, ends, DIM);
    const lineColourBuffer = buffer(LINE_ATTRIBUTES.colour, lineColour, RGBA);
    gl.bindVertexArray(null);
    return { pointProgram, lineProgram, pointArray, lineArray, dotBuffer, endBuffer, alphaBuffer, lineColourBuffer, colourBuffer, sizeBuffer };
  };
  const builtOrReleased = (): ReturnType<typeof build> => {
    try {
      return build();
    } catch (e) {
      release();
      throw e;
    }
  };
  const { pointProgram, lineProgram, pointArray, lineArray, dotBuffer, endBuffer, alphaBuffer, lineColourBuffer, colourBuffer, sizeBuffer } = builtOrReleased();
  const pointMatrix = gl.getUniformLocation(pointProgram, UNIFORMS.viewProjection);
  const pointScale = gl.getUniformLocation(pointProgram, UNIFORMS.pointScale);
  const lineMatrix = gl.getUniformLocation(lineProgram, UNIFORMS.viewProjection);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  const [red, green, blue] = BACKGROUND;
  gl.clearColor(red, green, blue, 1);

  let cssWidth = Math.max(1, canvas.width), cssHeight = Math.max(1, canvas.height), ratio = 1;
  let destroyed = false;
  /*
   * The projection the dot pick reads (design B-F1): the last one `project` made for the frame, or the one `pick` made for itself, and the
   * numbers it is a projection of (the camera, and `moved`, which counts what else it reads: positions, dot sizes and the view's size). A pick
   * at the same camera and the same state projects nothing, so a run of pointer moves costs one projection and a click after a frame none.
   */
  let kept: Float32Array = new Float32Array(0);
  const keptOf = new Float64Array(KEPT_STAMP);
  let hasKept = false, moved = 0;
  const isKept = (c: OrbitCamera): boolean => hasKept && keptOf[0] === c.target[0] && keptOf[1] === c.target[1] && keptOf[2] === c.target[2]
    && keptOf[3] === c.distance && keptOf[4] === c.theta && keptOf[5] === c.phi && keptOf[6] === c.fov && keptOf[7] === moved;
  const keep = (projected: Float32Array, c: OrbitCamera): Float32Array => {
    kept = projected.length === n * PROJECTED ? projected : projected.subarray(0, n * PROJECTED);
    keptOf.set([c.target[0], c.target[1], c.target[2], c.distance, c.theta, c.phi, c.fov, moved]);
    hasKept = true;
    return projected;
  };
  const upload = (b: WebGLBuffer, data: Float32Array): void => { gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferSubData(gl.ARRAY_BUFFER, 0, data); };
  // a context the browser took away (a GPU reset, too many contexts) draws nothing from here on: the tab is told, and says so
  const contextLost = (e: Event): void => { e.preventDefault(); onContextLost?.(); };
  canvas.addEventListener?.('webglcontextlost', contextLost);

  return {
    resize(width: number, height: number, pixelRatio: number): void {
      if (destroyed) return;
      cssWidth = Math.max(1, width); cssHeight = Math.max(1, height);
      moved++;
      ratio = pixelRatio > 0 ? Math.min(pixelRatio, MAX_PIXEL_RATIO) : 1;
      canvas.width = Math.round(cssWidth * ratio);
      canvas.height = Math.round(cssHeight * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    setPositions(next: Float32Array): void {
      if (destroyed) return;
      checkPositions(next, n);
      dots.set(next);
      moved++;
      placeEnds();
      upload(dotBuffer, dots);
      upload(endBuffer, ends);
    },
    draw(camera: OrbitCamera): void {
      if (destroyed) return;
      const matrix = viewProjection(camera, cssWidth, cssHeight);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(lineProgram);
      gl.uniformMatrix4fv(lineMatrix, false, matrix);
      gl.bindVertexArray(lineArray);
      gl.drawArrays(gl.LINES, 0, m * ENDS);
      gl.useProgram(pointProgram);
      gl.uniformMatrix4fv(pointMatrix, false, matrix);
      gl.uniform1f(pointScale, (cssHeight * ratio * HALF) / Math.tan(camera.fov * HALF));
      gl.bindVertexArray(pointArray);
      gl.drawArrays(gl.POINTS, 0, n);
      gl.bindVertexArray(null);
    },
    pick(camera: OrbitCamera, x: number, y: number): number {
      if (!isKept(camera)) keep(projectDots(dots, size, camera, cssWidth, cssHeight, kept), camera);
      return pickDot(kept, baseAlpha, x, y);
    },
    setEmphasis(nextPicked: number, nextHovered: number): void {
      if (destroyed) return;
      moved++;
      const touched = [picked, hovered, nextPicked, nextHovered];
      picked = nextPicked; hovered = nextHovered;
      for (const i of touched) paint(i);
      upload(colourBuffer, colour);
      upload(sizeBuffer, size);
      upload(alphaBuffer, alpha);
    },
    setAlpha(dotAlpha: Float32Array, edgeAlpha: Float32Array, directed?: { from: Float32Array; to: Float32Array }): void {
      if (destroyed) return;
      if (dotAlpha.length !== n || edgeAlpha.length !== m) {
        throw new RangeError(`graph cloud: ${dotAlpha.length} dot and ${edgeAlpha.length} edge alphas for ${n} records and ${m} edges`);
      }
      if (directed && (directed.from.length !== m || directed.to.length !== m)) {
        throw new RangeError(`graph cloud: ${directed.from.length} and ${directed.to.length} directed edge alphas for ${m} edges`);
      }
      baseAlpha.set(dotAlpha);
      alpha.set(baseAlpha);
      moved++;
      paint(picked); paint(hovered);
      // each number written in place: two `set` calls of three per edge cost 38 ms of a 100k click (bundle-442 bench)
      const lc = lineColour, src = cloud.src, hot = HOT_EDGE_ALPHA, grey = EDGE_GREY, end1 = RGBA;
      for (let e = 0; e < m; e++) {
        const a = edgeAlpha[e];
        // a lit line takes the colour of the record it starts at, as mockup C draws a picked neighbourhood
        const rgb = a >= hot ? typeColour(src[e]) : grey;
        const r = rgb[0], g = rgb[1], b = rgb[2];
        const v = e * ENDS * RGBA;
        lc[v] = r; lc[v + 1] = g; lc[v + 2] = b;
        lc[v + end1] = r; lc[v + end1 + 1] = g; lc[v + end1 + 2] = b;
        // with the direction shown (r2), the line fades in from its start and is brightest at its end
        lc[v + RGB] = directed ? directed.from[e] : a;
        lc[v + end1 + RGB] = directed ? directed.to[e] : a;
      }
      upload(alphaBuffer, alpha);
      upload(lineColourBuffer, lineColour);
    },
    project(camera: OrbitCamera, out?: Float32Array): Float32Array {
      return keep(projectDots(dots, size, camera, cssWidth, cssHeight, out), camera);
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      canvas.removeEventListener?.('webglcontextlost', contextLost);
      release();
    },
  };
}

function checkPositions(positions: Float32Array, records: number): void {
  if (positions.length !== records * DIM) {
    throw new RangeError(`graph cloud: ${positions.length} position numbers for ${records} records, where ${records * DIM} are due`);
  }
}
