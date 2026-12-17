/**
 * The Data model bench's pixel truth and the rules of its canvas rows (Q-1118, C6, D8, V8, V10, V11).
 *
 * ## What it prevents
 *
 * The scene draws on one WebGL2 canvas, so the CSS 3D page's boxes (`.world .card`), lines (`.trace`) and `elementFromPoint` that the bench's
 * look and hit rows read are gone. The scene reports what it drew through its display:none hook, but a row that judges the pick with the
 * pick's own numbers proves nothing: mockup round 4 passed every point that way while the owner saw lines behind a box take the hover. So the
 * hit, drawn-box and line-end rows judge from what the GPU drew: `installGlRecorder` (an init script) records each frame's instanced draws,
 * and `__dmGl.capture()` replays them into an offscreen framebuffer from the page's own buffers and shaders with only the colour replaced by
 * the instance's id, every fragment depth tested, so the id at a pixel is the item drawn nearest the viewer there (a box down to the opacity
 * the scene draws it at; its state bands are not items). A shader the painter changes so that a patch anchor no longer matches stops the bench
 * (exit 2), never a guess.
 *
 * Every rule below is a pure function; testing/standalone/the-data-model-bench-rows-can-fail.test.js holds a trigger case for each.
 */
import { Unmeasured } from '../_shared/bench-browser.mjs';

/** A line end lies on its box's drawn front face within this many CSS px (check:249). */
export const LINE_END_PX = 2;
/** A hovered box's joined lines stand out from what lies beside them by at least this contrast (mockup round 5). */
export const LIT_CONTRAST = 3;
/** The page's script time in one frame's animation-frame callbacks, 95th percentile, ms: one frame at the orbit budget of 50 fps. */
export const CPU_FRAME_MS = 1000 / 50;

/** How many of the type boxes the hook lists (`ids`) the id pass drew at least one pixel of (`pixels`: id to pixel count). */
export function typeBoxesDrawn(ids, pixels) {
  return ids.filter((id) => (pixels.get(id) ?? 0) > 0).length;
}

/** How far point (x, y) lies from the outline of rectangle `r` ({ left, top, right, bottom }), CSS px: outside to the rectangle, inside to its nearest edge. */
export function offOutline(x, y, r) {
  const dx = Math.max(r.left - x, 0, x - r.right), dy = Math.max(r.top - y, 0, y - r.bottom), out = Math.hypot(dx, dy);
  return out > 0 ? out : Math.min(x - r.left, r.right - x, y - r.top, r.bottom - y);
}

/** The line-ends row holds when ends were measured and none lies more than LINE_END_PX off its box's drawn front face. */
export function lineEndsHold(offs) {
  return offs.length > 0 && Math.max(...offs) <= LINE_END_PX;
}

/**
 * One hover point judged against the pixel truth: `top` is the item the id pass drew nearest the viewer at the pointer's pixel (`n:<box>`,
 * `p:<line>`, or null for open space), `ties` the other lines drawn at the same depth there (one trunk), `hovered` what the scene's hook says
 * is hovered. A box on top must be the hovered box; a line on top must be hovered (or a line of its tie); open space may hover a line in
 * reach, never a box.
 */
export function hoverJudge({ top, ties = [], hovered }) {
  if (top?.startsWith('n:')) return { ok: hovered === top, why: `a box (${top}) is on top, ${hovered ?? 'nothing'} hovered` };
  if (top) return { ok: hovered === top || ties.includes(hovered), why: `a line (${top}) is on top, ${hovered ?? 'nothing'} hovered` };
  return { ok: !hovered?.startsWith('n:'), why: `open space hovers ${hovered}` };
}

/** A hit row holds when points were judged and none was wrong. */
export function hitsHold({ right, wrong }) {
  return right > 0 && wrong === 0;
}

/** WCAG contrast of two sRGB colours ([r, g, b], 0-255). */
export function contrastRatio(a, b) {
  const lum = ([r, g, bl]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(bl); };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** The colour row holds when lit lines were read and the lowest contrast is at least LIT_CONTRAST. */
export function litContrastHolds(ratios) {
  return ratios.length > 0 && Math.min(...ratios) >= LIT_CONTRAST;
}

/** The CPU row: the 95th percentile and median of per-frame script ms; holds when frames were timed and the p95 is at most CPU_FRAME_MS. */
export function cpuFrameRow(ms) {
  if (!ms.length) return { p95: Infinity, median: Infinity, holds: false };
  const s = [...ms].sort((a, b) => a - b), p95 = s[Math.ceil(0.95 * s.length) - 1], median = s[Math.floor(s.length / 2)];
  return { p95, median, holds: p95 <= CPU_FRAME_MS };
}

/**
 * The help fold row (V11): the canvas follows the scene's height (CSS px within 1), its drawing buffer follows the canvas at the page's ratio,
 * boxes were read, and none of them is left outside the scene.
 */
export function foldRefitHolds({ sceneH, canvasCssH, canvasPxH, ratio, boxes, outside }) {
  return boxes > 0 && outside === 0 && Math.abs(canvasCssH - sceneH) <= 1 && Math.abs(canvasPxH - Math.round(canvasCssH * ratio)) <= 1;
}

/** The scene row: one canvas, and no CSS 3D world or card left. */
export function oneCanvasHolds({ canvases, world, cards }) {
  return canvases === 1 && world === 0 && cards === 0;
}

/**
 * Names the id pass's box groups. The frame writes the boxes far to near (scene-gl/frame-writer.ts), so the groups, each read from its front
 * quad as drawn (`fronts`: centre and size), follow the hook's boxes in rising view depth (a larger depth is nearer the viewer). Each group
 * takes the nearest unused hook box among the next NAME_WINDOW in that order whose centre lies within half the group's diagonal (boxes of one
 * depth may come in either order). A hook box the GPU did not draw is passed over; a group no unused hook box stands for is a measurement not
 * taken, so one hook box never names two drawn boxes.
 */
export function nameBoxGroups(hook, fronts) {
  const NAME_WINDOW = 8, order = [...hook].sort((a, b) => a.depth - b.depth), used = new Set(), names = [];
  for (const f of fronts) {
    const reach = Math.hypot(f.w, f.h) / 2;
    let best = -1, bestD = Infinity;
    for (let k = 0, seen = 0; k < order.length && seen < NAME_WINDOW; k++) {
      if (used.has(k)) continue;
      seen++;
      const d = Math.hypot(order[k].sx - f.cx, order[k].sy - f.cy);
      if (d <= reach && d < bestD) { best = k; bestD = d; }
    }
    // the window starts at the first unused box: a far box the GPU did not draw is passed over once a nearer one is named
    if (best < 0) {
      for (let k = 0; k < order.length; k++) if (!used.has(k) && Math.hypot(order[k].sx - f.cx, order[k].sy - f.cy) <= reach) { best = k; break; }
    }
    if (best < 0) throw new Unmeasured(`a box drawn at ${f.cx.toFixed(0)},${f.cy.toFixed(0)} lines up with no unused box of the scene's hook (${names.length} of ${fronts.length} named)`);
    used.add(best);
    names.push(order[best].id);
  }
  return names;
}

/** How far point p lies from polyline `pts` ([[x, y], ...]), px. */
export function offPolyline([x, y], pts) {
  let best = Infinity;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[i + 1], dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
    const t = len > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return pts.length === 1 ? Math.hypot(x - pts[0][0], y - pts[0][1]) : best;
}

/**
 * Names the id pass's line pieces: consecutive pieces that join end to start are one run, and a run is the hook line it spans: the run's first
 * start and last end lie within 1.5 px of the line's two ends (either way round) and every end of the run lies within 1.5 px of its screen
 * polyline (the nearest such). A run no hook line spans stays unnamed (null), and is not judged.
 *
 * What it prevents (Q-1118 drive 2, D2-3): a short line lying on the path of a longer one has its ends on that path too, so a run held within
 * 1.5 px of the polyline alone was named the longer line when the longer line came later in the hook: one line then owned the pieces of two, and
 * its last piece, another line's, ended 168 px from its box. Two runs that both span one line (a line drawn once, and two lines that meet end to
 * end on its path) are not told apart by any geometry, so neither is named: a line never takes two runs.
 */
export function nameLineRuns(segments, hookLines) {
  const names = new Array(segments.length).fill(null), JOIN = 0.75, HOLD = 1.5, runs = [];
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= HOLD;
  for (let s = 0; s < segments.length;) {
    let e = s + 1;
    while (e < segments.length && segments[e].draw === segments[s].draw && Math.hypot(segments[e].ax - segments[e - 1].bx, segments[e].ay - segments[e - 1].by) < JOIN) e++;
    const ends = segments.slice(s, e).flatMap((g) => [[g.ax, g.ay], [g.bx, g.by]]), first = ends[0], last = ends[ends.length - 1];
    let best = null, bestOff = HOLD;
    for (const l of hookLines) {
      const from = l.pts[0], to = l.pts[l.pts.length - 1];
      if (!((near(first, from) && near(last, to)) || (near(first, to) && near(last, from)))) continue;
      const off = Math.max(...ends.map((p) => offPolyline(p, l.pts)));
      if (off <= bestOff) { best = l.key; bestOff = off; }
    }
    runs.push({ s, e, line: best });
    s = e;
  }
  const claims = new Map();
  for (const r of runs) if (r.line !== null) claims.set(r.line, (claims.get(r.line) ?? 0) + 1);
  for (const r of runs) if (r.line !== null && claims.get(r.line) === 1) for (let i = r.s; i < r.e; i++) names[i] = r.line;
  return names;
}

/**
 * The pixel of a line the line fully covers, from the pixels the id pass drew the line on (`covered`: [r, g, b] each): the one that stands out most
 * from the ground round it (`ring`), as WCAG contrast. A line 1.6 px wide has fringe pixels that blend with its ground, and one of those read as the
 * line gave 1.31:1 on lines whose colour against that ground is 7.49:1 (Q-1118 drive 2, D2-2). Null where no pixel or no ground was read.
 */
export function fullCoverPixel(covered, ring) {
  if (!ring || !covered.length) return null;
  let best = covered[0], bestRatio = -1;
  for (const p of covered) { const r = contrastRatio(p, ring); if (r > bestRatio) { best = p; bestRatio = r; } }
  return best;
}

/**
 * The counts the scene's hook carries while the scene moves (`li[data-counts]`, written each frame at a cost of counting, never a pick): boxes
 * moving between where they were and where they go, boxes not drawn (behind the camera or at nothing), boxes drawn. `d` is the item's dataset, or
 * null; null again where an attribute is missing, so a hook without them is a count not read, never zeros that read as measured.
 */
export function motionCountsOf(d) {
  if (!d) return null;
  const moving = Number(d.moving ?? NaN), undrawn = Number(d.undrawn ?? NaN), shown = Number(d.shown ?? NaN);
  return [moving, undrawn, shown].every(Number.isFinite) ? { moving, undrawn, shown } : null;
}

/** "A pick is animated" and "Escape is animated": boxes were moving at the moment read. */
export function boxesMovingHold(counts) {
  return counts !== null && counts.moving > 0;
}

/** "Flying forward": some boxes were not drawn (behind the camera) while others still were. */
export function flyingThroughHold(counts) {
  return counts !== null && counts.undrawn > 0 && counts.shown > 0;
}

/**
 * The page side (run as a Playwright init script, before the app loads): records the shader sources, each program's shaders and each frame's
 * instanced draws (the draws since the frame's clear, with a colour mask on), times every animation-frame callback while `__dmCpuOn` is set
 * (summed per frame), keeps the drawing buffer when sessionStorage `dmBenchPreserve` is '1' (the colour row reads the drawn frame), and exposes
 * `window.__dmGl` with `capture()`, `sample(seed)`, `at(x, y)`, `pixels()` and `rgbRing(x, y, radius)`. Self-contained: Playwright serialises it.
 */
export function installGlRecorder() {
  if (window.__dmGl) return;
  const P = WebGL2RenderingContext.prototype, O = {};
  const src = new WeakMap(), shadersOf = new WeakMap();
  let gl = null, prog = null, vao = null, mask = true, frame = [];
  const getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (kind, opts) {
    if (kind === 'webgl2' && sessionStorage.getItem('dmBenchPreserve') === '1') opts = { ...(opts || {}), preserveDrawingBuffer: true };
    return getContext.call(this, kind, opts);
  };
  const wrap = (name, after) => { const f = O[name] = P[name]; P[name] = function (...a) { const r = f.apply(this, a); after.call(this, a); return r; }; };
  wrap('shaderSource', ([s, t]) => src.set(s, t));
  wrap('attachShader', ([p, s]) => { const l = shadersOf.get(p) ?? []; l.push(s); shadersOf.set(p, l); });
  wrap('useProgram', ([p]) => { prog = p; });
  wrap('bindVertexArray', ([v]) => { vao = v; });
  wrap('colorMask', ([r]) => { mask = !!r; });
  wrap('clear', function () { if (this.getParameter(this.FRAMEBUFFER_BINDING) === null) { gl = this; frame = []; } });
  wrap('drawArraysInstanced', function ([mode, first, count, n]) { if (mask && this === gl) frame.push({ prog, vao, mode, first, count, n }); });

  // the page's script time per frame: every animation-frame callback timed, summed by the frame's timestamp
  const raf = window.requestAnimationFrame.bind(window);
  window.__dmCpu = new Map();
  window.requestAnimationFrame = (cb) => raf((t) => {
    const t0 = performance.now();
    try { cb(t); } finally { if (window.__dmCpuOn) window.__dmCpu.set(t, (window.__dmCpu.get(t) ?? 0) + performance.now() - t0); }
  });

  const ID_OUT = 'int id = (uDraw << 20) | (vId + 1); o = vec4(float(id & 255), float((id >> 8) & 255), float((id >> 16) & 255), 255.0) / 255.0;';
  const swap = (s, from, to, what) => { const r = s.replace(from, to); if (r === s) throw new Error(`the painter's ${what} no longer has the anchor the id pass patches`); return r; };
  const variants = new Map();
  const variantOf = (p) => {
    if (variants.has(p)) return variants.get(p);
    const [vsSrc, fsSrc] = (shadersOf.get(p) ?? []).map((s) => src.get(s) ?? '').sort((a, b) => Number(b.includes('gl_Position')) - Number(a.includes('gl_Position')));
    const kind = vsSrc?.includes('iC0') ? 'quad' : vsSrc?.includes('iWidth') ? 'line' : null;
    let v = null;
    if (kind) {
      const vs = swap(vsSrc, 'void main() {', 'flat out int vId;\nvoid main() {\n  vId = gl_InstanceID;', 'vertex shader');
      let fs = swap(fsSrc, 'out vec4 o;', 'flat in int vId; uniform int uDraw;\nout vec4 o;', 'fragment shader');
      if (kind === 'quad') {
        fs = swap(fs, /if \(uDepthPass > 0\.5\) \{ if \(c\.a < 0\.5\) discard; o = vec4\(0\.0\); return; \}\s*if \(c\.a < 0\.002\) discard;\s*o = c;/, `if (c.a < 0.002) discard; ${ID_OUT}`, 'quad output');
        // a state band (QUAD_RING) is drawn round a box, not part of it: never an item
        fs = swap(fs, /void main\(\) \{\n/, 'void main() {\n  if (vLook.w > 2.5) discard;\n', 'quad main');
      } else fs = swap(fs, 'o = vec4(vCol.rgb, a);', ID_OUT, 'line output');
      const sh = (t, s) => { const x = gl.createShader(t); O.shaderSource.call(gl, x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x)); return x; };
      const q = gl.createProgram();
      gl.attachShader(q, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(q, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(q);
      if (!gl.getProgramParameter(q, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(q));
      v = { kind, prog: q };
    }
    variants.set(p, v);
    return v;
  };
  const copyUniforms = (from, to) => {
    const n = gl.getProgramParameter(from, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const u = gl.getActiveUniform(from, i), name = u.name.replace(/\[0\]$/, ''), at = gl.getUniformLocation(to, name);
      if (!at) continue;
      const val = gl.getUniform(from, gl.getUniformLocation(from, name));
      if (name === 'uDepthPass') { gl.uniform1f(at, 0); continue; }
      switch (u.type) {
        case gl.FLOAT: gl.uniform1f(at, val); break;
        case gl.FLOAT_VEC2: gl.uniform2fv(at, val); break;
        case gl.FLOAT_VEC3: gl.uniform3fv(at, val); break;
        case gl.FLOAT_VEC4: gl.uniform4fv(at, val); break;
        default: gl.uniform1i(at, typeof val === 'boolean' ? Number(val) : val);
      }
    }
  };
  /** The instances of a draw as the GPU holds them: attribute `locs` read from the buffer bound to the first. */
  const instances = (d, locs) => {
    O.bindVertexArray.call(gl, d.vao);
    const buf = gl.getVertexAttrib(locs[0], gl.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING), stride = gl.getVertexAttrib(locs[0], gl.VERTEX_ATTRIB_ARRAY_STRIDE) / 4;
    const offs = locs.map((l) => gl.getVertexAttribOffset(l, gl.VERTEX_ATTRIB_ARRAY_POINTER) / 4);
    const data = new Float32Array(stride * d.n);
    gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.getBufferSubData(gl.ARRAY_BUFFER, 0, data);
    return { data, stride, offs };
  };
  let fbo = null, fw = 0, fh = 0;
  const target = (W, H) => {
    if (fbo && fw === W && fh === H) return;
    fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    const c = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, c); gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, W, H); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, c);
    const z = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, z); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, W, H); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, z);
    fw = W; fh = H;
  };
  /** One id pass over `draws` (each with its index `k`): the top item's key `k:instance` at each pixel, rows top to bottom. */
  const idPass = (draws, lineFunc) => {
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    target(W, H); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND); O.colorMask.call(gl, true, true, true, true); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
    O.clear.call(gl, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const d of draws) {
      O.useProgram.call(gl, d.v.prog); copyUniforms(d.prog, d.v.prog); gl.uniform1i(gl.getUniformLocation(d.v.prog, 'uDraw'), d.k);
      gl.depthFunc(d.v.kind === 'line' ? gl[lineFunc] : gl.LESS);
      O.bindVertexArray.call(gl, d.vao); O.drawArraysInstanced.call(gl, d.mode, d.first, d.count, d.n);
    }
    const buf = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); O.bindVertexArray.call(gl, null); O.useProgram.call(gl, prog);
    const ids = new Int32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = ((H - 1 - y) * W + x) * 4; ids[y * W + x] = buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16); }
    return ids;
  };
  const key = (id) => (id ? `${id >> 20}:${(id & 0xfffff) - 1}` : null);
  let T = null;
  const canvas = () => gl.canvas;
  window.__dmGl = {
    /** The last frame's id passes (all, lines tied, lines alone) and its instances as drawn: quads with mode, size, opacity and corners; line pieces with their ends. */
    capture() {
      if (!gl || !frame.length) throw new Error('no frame of the scene was recorded');
      const draws = frame.map((d, i) => ({ ...d, k: i + 1, v: variantOf(d.prog) })).filter((d) => d.v);
      const A = idPass(draws, 'LESS'), B = idPass(draws, 'LEQUAL'), Lo = idPass(draws.filter((d) => d.v.kind === 'line'), 'LESS');
      const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, ratio = W / canvas().clientWidth;
      const quads = [], segments = [];
      for (const d of draws) {
        if (d.v.kind === 'quad') {
          const { data, stride, offs } = instances(d, [1, 2, 3, 4, 7, 8]);
          for (let i = 0; i < d.n; i++) {
            const o = i * stride, c = [0, 1, 2, 3].flatMap((k) => [data[o + offs[k]], data[o + offs[k] + 1]]);
            quads.push({ draw: d.k, i, mode: data[o + offs[4] + 3], w: data[o + offs[5]], h: data[o + offs[5] + 1], op: data[o + offs[5] + 2], c });
          }
        } else {
          const { data, stride, offs } = instances(d, [1, 2]);
          for (let i = 0; i < d.n; i++) { const o = i * stride; segments.push({ draw: d.k, i, ax: data[o + offs[0]], ay: data[o + offs[0] + 1], bx: data[o + offs[1]], by: data[o + offs[1] + 1] }); }
        }
      }
      O.bindVertexArray.call(gl, null);
      T = { A, B, Lo, W, H, ratio };
      return { W, H, ratio, quads, segments };
    },
    /** Pixels of each item on top in the last capture: key to count. */
    pixels() { const n = {}; for (const id of T.A) { const k = key(id); if (k) n[k] = (n[k] ?? 0) + 1; } return n; },
    /** The top item at CSS point (x, y), and the line drawn at the same depth there (LEQUAL pass), if another. */
    at(x, y) {
      const i = Math.min(T.H - 1, Math.floor(y * T.ratio)) * T.W + Math.min(T.W - 1, Math.floor(x * T.ratio));
      const top = key(T.A[i]), tie = key(T.B[i]);
      return { top, tie: tie !== top ? tie : null };
    },
    /**
     * Points to judge, at device pixel centres in CSS px, drawn from the last capture with a seeded choice: box pixels a line passes behind
     * (`boxOverLine`), box edges, line pixels on top (`line`, `lineOverBox` where a box lies under), open space beside a line.
     */
    sample(seed, per = 12) {
      const { A, Lo, W, H, ratio } = T, M = 3;
      let s = 0; for (const ch of seed) s = (Math.imul(s, 31) + ch.charCodeAt(0)) >>> 0;
      const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
      const lists = { boxOverLine: [], boxEdge: [], line: [], lineOverBox: [], open: [] };
      const lineIds = new Set(); for (const id of Lo) if (id) lineIds.add(id);
      for (let y = M; y < H - M; y++) for (let x = M; x < W - M; x++) {
        const i = y * W + x, a = A[i];
        if (a && !lineIds.has(a)) {
          if (Lo[i]) lists.boxOverLine.push(i);
          if (A[i - 2] !== a || A[i + 2] !== a || A[i - 2 * W] !== a || A[i + 2 * W] !== a) lists.boxEdge.push(i);
        } else if (a) {
          lists.line.push(i);
        } else if (x % 2 === 0 && y % 2 === 0) {
          let near = false;
          for (let k = -4; k <= 4 && !near; k += 2) for (let l = -4; l <= 4; l += 2) { const q = A[i + k * W + l]; if (q && lineIds.has(q)) { near = true; break; } }
          if (near) lists.open.push(i);
        }
      }
      // a line on top over a box: a line pixel where the pass without lines would show a box is not read here; a line pixel whose neighbours
      // on both sides are one box stands for it
      lists.lineOverBox = lists.line.filter((i) => { const l = A[i - 3], r = A[i + 3], u = A[i - 3 * W], d = A[i + 3 * W]; return (l && l === r && !lineIds.has(l)) || (u && u === d && !lineIds.has(u)); });
      const out = [];
      for (const [kind, list] of Object.entries(lists)) {
        const a = list.slice();
        for (let n = 0; n < per && a.length; n++) { const i = a.splice(Math.floor(rnd() * a.length), 1)[0]; out.push({ kind, x: ((i % W) + 0.5) / ratio, y: (Math.floor(i / W) + 0.5) / ratio }); }
      }
      return out;
    },
    /** Up to `max` CSS points, spread over the pixels where one of `keys` is on top in the last capture. */
    pointsOf(keys, max = 8) {
      const want = new Set(keys), hits = [], { A, W, ratio } = T;
      for (let i = 0; i < A.length; i++) if (A[i] && want.has(key(A[i]))) hits.push(i);
      const step = Math.max(1, Math.floor(hits.length / max));
      return hits.filter((_, j) => j % step === 0).slice(0, max).map((i) => ({ x: ((i % W) + 0.5) / ratio, y: (Math.floor(i / W) + 0.5) / ratio }));
    },
    /**
     * The colours at CSS point (x, y) of the pixels within 2 device px that the id pass drew the same item on (`covered`: the line's own pixels,
     * its anti-aliased fringe among them; the caller picks the one the line fully covers, `fullCoverPixel`), and the median colour of the ring
     * `radius` device px round it, from the canvas (drawing buffer kept).
     */
    rgbRing(x, y, radius) {
      const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, px = Math.floor(x * T.ratio), py = Math.floor(y * T.ratio), r = Math.ceil(radius), n = 2 * r + 1;
      const buf = new Uint8Array(n * n * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(px - r, H - 1 - (py + r), n, n, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      const at = (dx, dy) => { const o = ((r - dy) * n + (dx + r)) * 4; return [buf[o], buf[o + 1], buf[o + 2]]; };
      const ring = [], covered = [], own = T.A[py * W + px];
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const d = Math.hypot(dx, dy), i = (py + dy) * W + (px + dx);
        if (Math.abs(d - radius) <= 0.5 && !(T.Lo[i] && T.A[i] === T.Lo[i])) ring.push(at(dx, dy));
        if (own && Math.abs(dx) <= 2 && Math.abs(dy) <= 2 && T.A[i] === own) covered.push(at(dx, dy));
      }
      const med = (k) => { const v = ring.map((c) => c[k]).sort((p, q) => p - q); return v[Math.floor(v.length / 2)] ?? 0; };
      return { covered, ring: ring.length ? [med(0), med(1), med(2)] : null };
    },
  };
}
