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
 * the instance's id, in the painter's draw order and with its own depth pass replayed (painter.ts draw), so the id at a pixel is the item the
 * picture shows on top there: a face covers an earlier face, a line is hidden only behind a face that writes depth (a box down to the opacity
 * the scene draws it at; its state bands are not items). Only the colour output is patched, so what the painter's depth pass reads is not the
 * bench's concern; a shader the painter changes so that the patch anchor no longer matches stops the bench (exit 2), never a guess.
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
/** A drawn front face is the hook's face of a box when its centre lies within this many CSS px of it, and each side within FACE_SIZE_PX (float32 corners, rounded text). */
export const FACE_CENTRE_PX = 3, FACE_SIZE_PX = 6;
/** The mid-motion rows (a pick, Escape) read the scene's counts this many ms after the press, and a read up to MID_MOTION_LATE_MS later still counts. */
export const MID_MOTION_MS = 260, MID_MOTION_LATE_MS = 100;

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

/** A hover row judges at least this share of the points it sampled; the rest lay under a page control (`pointReachesScene`) or drew an item the id pass could not name. */
export const HOVER_JUDGED_MIN = 0.5;

/**
 * A hit row holds when none of the points judged was wrong and at least `HOVER_JUDGED_MIN` of the `points` sampled were judged (`right` and `wrong` together),
 * so a row whose points were nearly all left out cannot pass on the one that was left in (Q-1120 adversarial round: 1 point of 12 judged passed).
 */
export function hitsHold({ right, wrong, points }) {
  return right > 0 && wrong === 0 && right + wrong >= HOVER_JUDGED_MIN * points;
}

/**
 * What a hover row prints for its tally: the points right and wrong of those sampled, the points of this row's own left out under a page control (`underControl`,
 * counted in the tally by the hover loop, never shared with the other row), and the first reasons.
 */
export function hoverRowText({ right, wrong, points, underControl, why }) {
  return `${right} right, ${wrong} wrong of ${points} sampled${underControl ? ` (${underControl} under a page control left out)` : ''}${why.length ? `: ${why.join(' | ')}` : ''}`;
}

/**
 * Whether a pointer at a hover point reaches the scene: only when the topmost element there (`document.elementFromPoint`'s tag) is the canvas.
 * A page control drawn over the canvas (the unjoined-kinds shelf, a toolbar button) takes the pointer, so no hover reaches the scene there and a
 * hover row would judge the control, not the pick (Q-1120 drive 4: a line under the shelf button counted as a wrong hover).
 */
export function pointReachesScene(tagAtPoint) {
  return tagAtPoint === 'CANVAS';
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

/** The lit line a colour row reads lowest, of `entries` ({ line, full, ring }: the colour taken for the line and the ring it was held against), with its ratio; null where none was read. */
export function worstLit(entries) {
  let worst = null;
  for (const e of entries) { const ratio = contrastRatio(e.full, e.ring); if (!worst || ratio < worst.ratio) worst = { line: e.line, ratio, full: e.full, ring: e.ring }; }
  return worst;
}

/** What a failing colour row says of its worst line, so the next drive reads which two colours were compared. */
export function worstLitText(w) {
  return `worst ${w.line} ${w.ratio.toFixed(2)}:1, line ${w.full.join(',')} against ring ${w.ring.join(',')}`;
}

/** A state band on the canvas stands out from what lies beyond it by at least this contrast (WCAG 1.4.11, a user interface component). */
export const FOCUS_BAND_CONTRAST = 3;
/** Text on a face is read at least this contrast against the face (WCAG 1.4.3, normal-size text). */
export const TEXT_CONTRAST = 4.5;

/** The focus band row holds when a side of the box was read and every side read stands out by FOCUS_BAND_CONTRAST. */
export function bandHolds(ratios) {
  return ratios.length > 0 && Math.min(...ratios) >= FOCUS_BAND_CONTRAST;
}

/** Technique C40 (WCAG 1.4.11, a two-colour focus indicator): the two colours differ by at least this contrast. */
export const FOCUS_CASING_CONTRAST = 9;
/**
 * Where the focus ring lies outside the front face and how far its casing reaches past it on each side (CSS px), as scene-frame.ts BOX_BANDS.focus
 * (FOCUS_BAND_AT, HEAVY_BAND_PX) and focusCase (FOCUS_CASE_PX) draw them; a test reads those constants from the source and holds these to them.
 * The ring covers [AT, AT + PX] and the casing, drawn first, [AT - CASE, AT + PX + CASE].
 */
export const FOCUS_RING_AT = 6, FOCUS_RING_PX = 2, FOCUS_CASE_PX = 1;
/** The ground is read this far beyond the casing's outer edge, over four one-pixel steps (CSS px). */
const FOCUS_GROUND_GAP_PX = 3, FOCUS_GROUND_STEPS = 4;

/**
 * The offsets (CSS px outside the front face) the focus ring is read at, a device pixel apart at devicePixelRatio 1: `ring` the strips the ring covers
 * (over the casing), `ground` the colour beyond the casing, and `caseIn` and `caseOut` the pixels read for the casing's strip inside and outside the ring:
 * the three pixels the strip lies across, and beside them the pure pixel the strip's colour is solved against (the ground before the inner strip, the
 * ground after the outer one). The strip is one device px wide, so no pixel lies wholly in it unless the pixel grid falls on it (R5-F2):
 * {@link casingColours} reads both strips' colours from them with one phase.
 */
export function focusProbes() {
  const ringEnd = FOCUS_RING_AT + FOCUS_RING_PX, ring = [];
  for (let at = FOCUS_RING_AT + 0.5; at < ringEnd; at++) ring.push(at);
  const groundAt = ringEnd + FOCUS_CASE_PX + FOCUS_GROUND_GAP_PX;
  const across = (start, beside) => Array.from({ length: CASING_READ_PX }, (_, k) => start + beside + k);
  return { caseIn: across(FOCUS_RING_AT - FOCUS_CASE_PX, -1.5), ring, caseOut: across(ringEnd, -0.5), ground: Array.from({ length: FOCUS_GROUND_STEPS }, (_, k) => groundAt + k) };
}

/** The pixels read for one casing strip (see focusProbes), and the steps the strip's share of a pixel is searched in (a hundredth of a pixel). */
const CASING_READ_PX = 4, CASING_PHASE_STEPS = 100;
/** Fits within this squared 8-bit error of the best fit are the same fit: the pixels are rounded, so a casing equal to the ground fits as well as the ring blend (D9-2). */
const CASING_FIT_SLACK = 16;

/**
 * The colour of a casing strip one device px wide, from the pixels across it (R5-F2). The pixel grid falls anywhere on the strip, so two adjacent pixels
 * hold it between them: the first is (1 - f) of `before` and f of the casing, the second (1 - f) of the casing and f of `after`, f the grid's phase;
 * where the grid falls on the strip's far side the pair is the second and the third. `across` is the three pixels read across the strip, `before` and
 * `after` the pure colours each side of it. The phase and the casing's colour are solved from the pair that fits best, the pixel left over counted as
 * the pure colour it must then be. A casing not drawn reads as the colour it lies on, so the ring against it fails, never as a casing. Null where a
 * pixel was not read.
 * `ground` is the pure pixel of `before` and `after` that lies beyond the casing. A casing equal to the ground leaves the pixel before it pure, so "the casing
 * is the ground and the strip's share is f" and "the casing is the next pixel and f is 0" fit alike (D9-2: yflows' right side, where the ring blend beside the
 * casing was read as the casing, 1.12:1). Of the fits as good as the best, the one nearest the ground is the casing: a casing that differs from the ground
 * has no fit as good as that, and one not drawn reads as the ground.
 */
export function casingColour(before, across, after, ground) {
  const fits = casingFits(before, across, after, ground);
  return fits && nearestOf(fits, fits.map((fit) => fit.error));
}

/**
 * Both casing strips of a side solved with one phase (Q-1120 drive 6): the strips lie a whole number of px apart (focusProbes), so the pixel grid
 * falls on both alike, and a fit one strip allows but the other's pixels refuse (the inner strip's pixel beyond it taken as the casing, the ring
 * pixel beside it then pure) is no fit. Each strip's colour is the one nearest its own ground among the joint fits as good as the best. `inner` and
 * `outer` are casingColour's arguments for each strip. Null where a pixel of either was not read.
 */
export function casingColours(inner, outer) {
  const a = casingFits(...inner), b = casingFits(...outer);
  if (!a || !b) return null;
  const errors = a.map((fit, i) => fit.error + b[i].error);
  return [nearestOf(a, errors), nearestOf(b, errors)];
}

/** Of `fits`, the colour nearest its ground among those whose error (`errors`, by index) is within CASING_FIT_SLACK of the least (D9-2). */
function nearestOf(fits, errors) {
  const least = Math.min(...errors);
  let nearest = null;
  fits.forEach((fit, i) => { if (errors[i] <= least + CASING_FIT_SLACK && (nearest === null || fit.away < nearest.away)) nearest = fit; });
  return nearest.colour;
}

/**
 * Every fit of one casing strip (casingColour), in one order for every strip: the pair of pixels the strip lies across, then the phase. The pixel left
 * over lies wholly on one side of the strip. On the ring's side it must be the ring (`before` or `after` as given); on the side beyond the casing (the
 * one `ground` names) it is that side's pure colour itself: a face with text there changes colour from pixel to pixel, and the strip solved against
 * the pixel read one further out came out light (Q-1120 drive 6: 7.45:1 where the casing the pixels show is 12:1). Null where a pixel was not read.
 */
function casingFits(before, across, after, ground) {
  if (!before || !after || across.length !== 3 || !across.every(Boolean)) return null;
  const [a, b, c] = across;
  const diff = (x, y) => x.map((v, k) => v - y[k]), norm = (v) => v.reduce((s, x) => s + x * x, 0);
  const same = (x, y) => x.every((v, k) => v === y[k]), beyondAfter = same(after, ground) && !same(before, ground);
  const fits = [];
  for (const { p, q, spare, side } of [{ p: a, q: b, spare: c, side: 'after' }, { p: b, q: c, spare: a, side: 'before' }]) {
    const beyond = side === 'after' ? beyondAfter : !beyondAfter;
    const from = side === 'before' && beyond ? spare : before, to = side === 'after' && beyond ? spare : after;
    const x = diff(p, from), y = diff(q, to), span = diff(to, from), check = beyond ? 0 : norm(diff(spare, side === 'after' ? after : before));
    for (let step = 0; step <= CASING_PHASE_STEPS; step++) {
      const f = step / CASING_PHASE_STEPS;
      const error = norm(x.map((v, k) => v * (1 - f) - y[k] * f - span[k] * f * (1 - f))) + check;
      const colour = (f >= 0.5 ? p.map((v, k) => from[k] + (v - from[k]) / f) : q.map((v, k) => to[k] + (v - to[k]) / (1 - f))).map((v) => Math.min(255, Math.max(0, v)));
      fits.push({ error, colour, away: norm(diff(colour, ground)) });
    }
  }
  return fits;
}

/**
 * One side of the focus ring read two ways (D6-2). `ring` the ring's pixels (the ones it fully covers), `ground` the colour beyond the casing (null where
 * it was not read: another box or a line lies there), `caseIn` and `caseOut` the pixels read for the casing inside and outside the ring (focusProbes; null where not
 * read): the casing's colour is solved from them by {@link casingColours} (both strips with one phase), whatever the pixel grid's phase.
 * The ring held against the ground by FOCUS_BAND_CONTRAST, or by technique C40: ring against casing at FOCUS_CASING_CONTRAST with the casing read on
 * both sides of the ring; the lower of its two pixels counts. A casing not read on a side is no reading of it, never a pass. Null where no ring pixel was read.
 * `by` is 'ground', 'casing' or null.
 */
export function focusSideRead({ ring, ground, caseIn, caseOut }) {
  if (!ring.length) return null;
  const against = (to) => contrastRatio(fullCoverPixel(ring, to), to);
  const groundRatio = ground ? against(ground) : null;
  // the ring's pure pixel is the one that stands furthest from a pixel of the casing (the other may be the ring mixed with the casing)
  const pureRing = (read) => ring.reduce((best, p) => (Math.max(...read.map((r) => contrastRatio(p, r))) > Math.max(...read.map((r) => contrastRatio(best, r))) ? p : best));
  const readable = (read) => Array.isArray(read) && read.length === CASING_READ_PX && read.every(Boolean);
  // the two strips solved with one phase (casingColours)
  const [caseInColour, caseOutColour] = (readable(caseIn) && readable(caseOut)
    ? casingColours([caseIn[0], caseIn.slice(1), pureRing(caseIn), caseIn[0]], [pureRing(caseOut), caseOut.slice(0, 3), caseOut[3], caseOut[3]]) : null) ?? [null, null];
  const casingRatio = caseInColour && caseOutColour ? Math.min(against(caseInColour), against(caseOutColour)) : null;
  const by = groundRatio !== null && bandHolds([groundRatio]) ? 'ground' : casingRatio !== null && casingRatio >= FOCUS_CASING_CONTRAST ? 'casing' : null;
  return { ground: groundRatio, casing: casingRatio, by };
}

/** The focus band row holds when a side was read and every side read held by one of the two readings. */
export function focusBandHolds(sides) {
  return sides.length > 0 && sides.every((s) => s.by !== null);
}

/** The focus band row's value: how many sides held by each reading and the lowest ratio of each over the sides read. */
export function focusBandText(sides) {
  if (!sides.length) return 'no side read';
  const lowest = (key) => { const v = sides.map((s) => s[key]).filter((r) => r !== null); return v.length ? `${Math.min(...v).toFixed(2)}:1` : 'not read'; };
  const held = (by) => sides.filter((s) => s.by === by).length;
  return `${held('ground')} by ring against ground, ${held('casing')} by ring against casing, ${sides.filter((s) => s.by === null).length} by neither; lowest ring against ground ${lowest('ground')}, lowest ring against casing ${lowest('casing')}`;
}

/**
 * Points outward from the middle of each edge of a drawn quad (`c`: its four corners as the painter draws them, x y for top left, top right,
 * bottom left, bottom right), at each offset in CSS px along the edge's normal: where a band outside the face lies, whatever the view's tilt.
 */
export function outwardProbes(c, offsets) {
  const [x0, y0, x1, y1, x2, y2, x3, y3] = c, gx = (x0 + x1 + x2 + x3) / 4, gy = (y0 + y1 + y2 + y3) / 4;
  const side = (ax, ay, bx, by) => {
    const mx = (ax + bx) / 2, my = (ay + by) / 2, dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    let nx = -dy / len, ny = dx / len;
    if ((mx - gx) * nx + (my - gy) * ny < 0) { nx = -nx; ny = -ny; }
    return offsets.map((o) => ({ x: mx + nx * o, y: my + ny * o }));
  };
  return { top: side(x0, y0, x1, y1), bottom: side(x2, y2, x3, y3), left: side(x0, y0, x2, y2), right: side(x1, y1, x3, y3) };
}

/** A colour `fg` drawn at `alpha` over `bg`, each [r, g, b] 0-255. */
export function compositeOver(fg, alpha, bg) {
  return fg.map((v, k) => v * alpha + bg[k] * (1 - alpha));
}

/**
 * The contrast of the face's text tokens against the face, as the painter draws them: a face is its fill (`fill`: r, g, b, alpha) at the box's
 * `opacity` over the `ground`, or the pixel read there (`face`); a glyph is its token at the same opacity over the ground. `name` is the primary
 * token, `row` the secondary, `muted` the muted one.
 */
export function faceTextRatios({ ground, opacity, tokens, fill, face }) {
  const under = face ?? compositeOver(fill.slice(0, 3), fill[3] * opacity, ground), on = (t) => contrastRatio(compositeOver(t, opacity, ground), under);
  return { name: on(tokens.primary), row: on(tokens.secondary), muted: on(tokens.muted) };
}

/** The face text row holds when a face was read and its name, row and muted text each stand out by TEXT_CONTRAST. */
export function faceTextHolds(r) {
  return r !== null && r !== undefined && Math.min(r.name, r.row, r.muted) >= TEXT_CONTRAST;
}

/** A CSS colour as [r, g, b]: `#rgb`, `#rrggbb` or `rgb(r, g, b)`; null for anything else. */
export function parseCssColour(s) {
  const t = String(s ?? '').trim(), hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(t);
  if (hex) {
    const h = hex[1].length === 3 ? [...hex[1]].map((d) => d + d).join('') : hex[1];
    return [0, 2, 4].map((k) => parseInt(h.slice(k, k + 2), 16));
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*[\d.]+\s*)?\)$/i.exec(t);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
}

/** The CPU row: the 95th percentile and median of per-frame script ms; holds when frames were timed and the p95 is at most CPU_FRAME_MS. */
export function cpuFrameRow(ms) {
  if (!ms.length) return { p95: Infinity, median: Infinity, holds: false };
  const s = [...ms].sort((a, b) => a - b), p95 = s[Math.ceil(0.95 * s.length) - 1], median = s[Math.floor(s.length / 2)];
  return { p95, median, holds: p95 <= CPU_FRAME_MS };
}

/**
 * Q-1120's two bars where a reader zooms to: of the boxes on screen no two overlap past this share of the smaller one, and the smallest drawn
 * name is at least this many CSS px high. They are the bench's own bars, and the same two numbers as scene-geometry.reading-view.spec.ts's COVER_MAX and
 * NAME_PX (the bench-rows test pins both against that spec). Never lowered to make a walk pass.
 */
export const OPEN_COVER_MAX = 0.25, NAME_MIN_PX = 7;

/** The scene's zoom bound (look-defaults.ts ZOOM_MAX), repeated because the bench is plain JavaScript; the trigger test holds it to the scene's. */
export const ZOOM_MAX = 2.5;
/** A zoom within this of ZOOM_MAX is at the bound: a + that left it there changed nothing because nothing was left to change. */
export const ZOOM_BOUND_EPS = 1e-3;

/**
 * Whether a box is on screen: its front face (centre x, y and half sizes hw, hh, CSS px) reaches strictly into the scene; one whose edge only
 * touches the scene's edge is not. This is a stricter rule than the scene's own test for asking the face atlas for a face (scene-frame-assembly.ts
 * `FrameAssembler.inView`, which keeps a face a margin beyond the edge, FACE_VIEW_MARGIN, because the front stands nearer the viewer than the box's
 * middle): a face is on screen for the bench when some of it is on the pixels, and `openingRowsOf` takes what lies on them.
 */
export function onScreen(face, view) {
  return face.x + face.hw > 0 && face.x - face.hw < view.width && face.y + face.hh > 0 && face.y - face.hh < view.height;
}

/**
 * Q-1120's rows over hook boxes (`face` as the hook writes it: left, top, width, height; `nameH`, the drawn name's height, the hook's data-name-h;
 * `visible`, whether the box is drawn, the hook's data-visible: a box that is not drawn has no face on the pixels) in a scene of `view`: of the drawn
 * boxes on screen, the worst overlap of two front faces over the smaller one's area, each face cut to the view first so the overlap and the area are
 * what the pixels show (0 with fewer than two), and the smallest name (NaN with no box, so a row on nothing read fails).
 */
export function openingRowsOf(boxes, view) {
  const shown = boxes.filter((b) => b.visible === true)
    .map((b) => ({ ...b, f: { x: b.face.x + b.face.w / 2, y: b.face.y + b.face.h / 2, hw: b.face.w / 2, hh: b.face.h / 2 } })).filter((b) => onScreen(b.f, view))
    .map((b) => ({ ...b, c: { l: Math.max(0, b.face.x), t: Math.max(0, b.face.y), r: Math.min(view.width, b.face.x + b.face.w), b: Math.min(view.height, b.face.y + b.face.h) } }));
  let worst = 0;
  for (let i = 0; i < shown.length; i++) for (let k = i + 1; k < shown.length; k++) {
    const a = shown[i].c, c = shown[k].c;
    const ox = Math.min(a.r, c.r) - Math.max(a.l, c.l), oy = Math.min(a.b, c.b) - Math.max(a.t, c.t);
    if (ox > 0 && oy > 0) worst = Math.max(worst, (ox * oy) / Math.min((a.r - a.l) * (a.b - a.t), (c.r - c.l) * (c.b - c.t)));
  }
  return { worst, minName: shown.length ? Math.min(...shown.map((b) => b.nameH)) : Number.NaN, onScreen: shown.length };
}

/**
 * What the zoom walk does after a read: press `+` again ('go on'), stop because the smallest name is drawn NAME_MIN_PX high ('done'), or stop
 * because the last step left the camera's zoom at the scene's bound ('bound reached': `zoom`, the hook's data-zoom, within ZOOM_BOUND_EPS of
 * ZOOM_MAX), or stop because it left the zoom as it was short of that bound ('unmeasured': the + never reached the scene, as when focus is in a
 * field or the side panel, so nothing says what a zoomed view looks like). `zoomChanged` is whether the last `+` changed the hook's data-zoom (true
 * at the first read, before any step). A name that is big enough wins over an unchanged zoom, and a name not measured (NaN) is never big enough.
 * The walk has no step count of its own: the bound is the only end it can reach without a 7 px name.
 */
export function zoomStepDecision(minName, zoomChanged, zoom) {
  if (minName >= NAME_MIN_PX) return 'done';
  if (zoomChanged) return 'go on';
  return Math.abs(zoom - ZOOM_MAX) <= ZOOM_BOUND_EPS ? 'bound reached' : 'unmeasured';
}

/**
 * The overlap row at the zoomed view: boxes were on screen and the worst overlap of two of them is at most OPEN_COVER_MAX (NaN fails). A walk that
 * ended `unmeasured` never reached a zoomed view, so the overlap read at the opening zoom is not this row's and it fails.
 */
export const zoomOverlapHolds = ({ outcome, worst, onScreen: shown }) => outcome !== 'unmeasured' && shown > 0 && worst <= OPEN_COVER_MAX;

/**
 * The name row at the zoomed view: the walk ended `done` (a step decision of its own, never a walk that ran out at the bound or never moved) and
 * the smallest name on screen is at least NAME_MIN_PX. A walk that reached the bound, or was unmeasured, fails it whatever the name read.
 */
export const zoomNameHolds = ({ outcome, minName }) => outcome === 'done' && minName >= NAME_MIN_PX;

/** The reported row's value: how the walk ended, in how many `+` steps, at which zoom, and the smallest name there. */
export const zoomWalkNote = ({ outcome, steps, zoom, minName }) =>
  `${outcome} after ${steps} step${steps === 1 ? '' : 's'} at zoom ${zoom}, smallest name ${Number.isFinite(minName) ? `${minName.toFixed(2)} px` : 'not measured'}${outcome === 'done' ? '' : `, no ${NAME_MIN_PX} px name reached`}${outcome === 'unmeasured' ? `: the zoom stopped under the bound ${ZOOM_MAX}, the + did not reach the scene` : ''}`;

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
 * takes the unused hook box whose front face (`face`: the rectangle the scene's frame holds for the box, top left and size) is the one drawn: its
 * centre within FACE_CENTRE_PX and each side within FACE_SIZE_PX, the nearest centre first. The middle of a box (`sx`, `sy`) is not where its
 * front is drawn: the front stands nearer the eye, so on a box close to it and off the view's axis the two lie further apart than the box is
 * wide, and in a selected view (the plane brings the neighbourhood forward) they did: 17 of 120 boxes lined up with no hook box. A hook box
 * the hook gives no face (not in the frame) is named as before: the nearest unused one among the next NAME_WINDOW in depth order whose middle
 * lies within half the group's diagonal. A hook box the GPU did not draw is passed over; a group no unused hook box stands for is a measurement
 * not taken, so one hook box never names two drawn boxes.
 */
export function nameBoxGroups(hook, fronts) {
  const NAME_WINDOW = 8, order = [...hook].sort((a, b) => a.depth - b.depth), used = new Set(), names = [];
  const hasFace = (b) => b.face !== undefined && b.face !== null && Number.isFinite(b.face.x) && Number.isFinite(b.face.y) && b.face.w > 0 && b.face.h > 0;
  for (const f of fronts) {
    let best = -1, bestD = Infinity;
    for (let k = 0; k < order.length; k++) {
      const face = order[k].face;
      if (used.has(k) || !hasFace(order[k])) continue;
      const d = Math.hypot(face.x + face.w / 2 - f.cx, face.y + face.h / 2 - f.cy);
      if (d <= FACE_CENTRE_PX && Math.abs(face.w - f.w) <= FACE_SIZE_PX && Math.abs(face.h - f.h) <= FACE_SIZE_PX && d < bestD) { best = k; bestD = d; }
    }
    if (best >= 0) { used.add(best); names.push(order[best].id); continue; }
    const reach = Math.hypot(f.w, f.h) / 2;
    // a box with a face is named by its face alone: a front its face does not stand for is not named by the box's middle
    const taken = (k) => used.has(k) || hasFace(order[k]);
    for (let k = 0, seen = 0; k < order.length && seen < NAME_WINDOW; k++) {
      if (taken(k)) continue;
      seen++;
      const d = Math.hypot(order[k].sx - f.cx, order[k].sy - f.cy);
      if (d <= reach && d < bestD) { best = k; bestD = d; }
    }
    // the window starts at the first unused box: a far box the GPU did not draw is passed over once a nearer one is named
    if (best < 0) {
      for (let k = 0; k < order.length; k++) if (!taken(k) && Math.hypot(order[k].sx - f.cx, order[k].sy - f.cy) <= reach) { best = k; break; }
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
 *
 * What it also prevents (Q-1118 review 7, R7-1): the hover frame draws each line joined to the hovered box twice in one draw, its casing and then
 * the lit line, with the same ends. Both runs spanned one line, so neither was named, and the hover crossing row skipped every point where such a
 * line lay on top: a box wrongly hovered there was never counted. Runs of one line with identical pieces, in one draw, are one claim: the last.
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
  // a lit line is drawn twice in one draw, its casing and then itself, from the same ends (painter.ts fillLines): the later run of such a pair is
  // the one drawn on top, the lit line, and it alone is that line's claim (the casing run stays unnamed, as a run no line spans)
  const sameEnds = (a, b) => a.e - a.s === b.e - b.s && segments.slice(a.s, a.e).every((g, k) => {
    const h = segments[b.s + k];
    return g.draw === h.draw && g.ax === h.ax && g.ay === h.ay && g.bx === h.bx && g.by === h.by;
  });
  const byLine = new Map();
  for (const r of runs) if (r.line !== null) (byLine.get(r.line) ?? byLine.set(r.line, []).get(r.line)).push(r);
  for (const claimants of byLine.values()) {
    const top = claimants[claimants.length - 1];
    if (claimants.length === 1 || claimants.every((r) => sameEnds(r, top))) for (let i = top.s; i < top.e; i++) names[i] = top.line;
  }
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

/**
 * The counts of a mid-motion row, read `sinceMs` after the press that began a move of `motionMs`: the counts themselves, null when they were not
 * read. A read outside the window [MID_MOTION_MS, MID_MOTION_MS + MID_MOTION_LATE_MS] after the press, or at or after the move's end, is a
 * measurement not taken, never a count judged.
 *
 * What it prevents: the pick row clicked through a wait for the hook to list the selection, which the scene writes once its boxes have landed
 * (the hook waits for stillness), then waited 260 ms: the read came 260 ms after the move ended and the row read 0 boxes moving on y-flows.
 */
export function midMotionCounts(counts, sinceMs, motionMs) {
  if (sinceMs < MID_MOTION_MS || sinceMs > MID_MOTION_MS + MID_MOTION_LATE_MS || sinceMs >= motionMs) {
    throw new Unmeasured(`the counts were read ${Math.round(sinceMs)} ms after the press, not within ${MID_MOTION_LATE_MS} ms of ${MID_MOTION_MS} ms and before the move's end at ${motionMs} ms: that read is no mid-motion sample`);
  }
  return counts;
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
 * `window.__dmGl` with `capture()`, `sample(seed)` (`sampleOf` on any capture), `at(x, y)`, `pixels()`, `rgbRing(x, y, radius)` (`colourRing` on any
 * capture) and `rgbAt(points)`. Self-contained: Playwright serialises it.
 */
export function installGlRecorder() {
  if (window.__dmGl) return;
  // an id is the draw's number over this many low bits of the item's number plus one (a const inside: Playwright serialises this function alone)
  const ID_SHIFT = 20, ID_MASK = (1 << ID_SHIFT) - 1;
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
  // a draw with the colour mask off is the painter's depth pass over its faces: kept, so the id pass replays it with the painter's own program
  wrap('drawArraysInstanced', function ([mode, first, count, n]) { if (this === gl) frame.push({ prog, vao, mode, first, count, n, depthOnly: !mask }); });

  // the page's script time per frame: every animation-frame callback timed, summed by the frame's timestamp
  const raf = window.requestAnimationFrame.bind(window);
  window.__dmCpu = new Map();
  window.requestAnimationFrame = (cb) => raf((t) => {
    const t0 = performance.now();
    try { cb(t); } finally { if (window.__dmCpuOn) window.__dmCpu.set(t, (window.__dmCpu.get(t) ?? 0) + performance.now() - t0); }
  });

  const ID_OUT = `int id = (uDraw << ${ID_SHIFT}) | (vId + 1); o = vec4(float(id & 255), float((id >> 8) & 255), float((id >> 16) & 255), 255.0) / 255.0;`;
  const swap = (s, from, to, what) => { const r = s.replace(from, to); if (r === s) throw new Error(`the painter's ${what} no longer has the anchor the id pass patches`); return r; };
  const variants = new Map();
  const variantOf = (p) => {
    if (variants.has(p)) return variants.get(p);
    const [vsSrc, fsSrc] = (shadersOf.get(p) ?? []).map((s) => src.get(s) ?? '').sort((a, b) => Number(b.includes('gl_Position')) - Number(a.includes('gl_Position')));
    // a line's count plate (iValue) is drawn over the lines: its own pass marks where it covers them (colourRing), never an item of the others
    const kind = vsSrc?.includes('iC0') ? 'quad' : vsSrc?.includes('iWidth') ? 'line' : vsSrc?.includes('iValue') ? 'count' : null;
    let v = null;
    if (kind) {
      const vs = swap(vsSrc, 'void main() {', 'flat out int vId;\nvoid main() {\n  vId = gl_InstanceID;', 'vertex shader');
      let fs = swap(fsSrc, 'out vec4 o;', 'flat in int vId; uniform int uDraw;\nout vec4 o;', 'fragment shader');
      if (kind === 'quad') {
        // only the colour the painter outputs last is replaced; its depth pass is never patched (the id pass replays it as the painter runs it), so whatever that pass reads is not the bench's concern
        fs = swap(fs, /\bo = c;/, ID_OUT, 'quad output');
        // a state band (QUAD_RING) is drawn round a box, not part of it: never an item
        fs = swap(fs, /void main\(\) \{\n/, 'void main() {\n  if (vLook.w > 2.5) discard;\n', 'quad main');
      } else if (kind === 'count') fs = swap(fs, /\bo = c;/, ID_OUT, 'count output');
      else fs = swap(fs, 'o = vec4(vCol.rgb, a);', ID_OUT, 'line output');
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
  /**
   * One id pass over `draws` (each with its index `k`), in the order and with the depth the painter draws them (painter.ts draw): the faces far to
   * near with no depth test, so a later face covers an earlier one; then the painter's own depth pass over the faces (its program, colour off), so
   * only a face that writes depth hides a line behind it, as in the picture; then the lines tested against that depth. `nearest` lets the lines
   * write depth too (the nearest line wins, a later one at equal depth), where the picture and the pick take the line drawn last. Answers the
   * top item's key `k:instance` at each pixel, rows top to bottom.
   */
  const idPass = (draws, nearest) => {
    const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight;
    target(W, H); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo); gl.viewport(0, 0, W, H);
    gl.disable(gl.BLEND); O.colorMask.call(gl, true, true, true, true); gl.clearColor(0, 0, 0, 0); gl.clearDepth(1); gl.depthMask(true); gl.enable(gl.DEPTH_TEST);
    O.clear.call(gl, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    for (const d of draws) {
      if (d.depthOnly) {
        O.useProgram.call(gl, d.prog); gl.uniform1f(gl.getUniformLocation(d.prog, 'uDepthPass'), 1);
        gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.depthMask(true); O.colorMask.call(gl, false, false, false, false);
        O.bindVertexArray.call(gl, d.vao); O.drawArraysInstanced.call(gl, d.mode, d.first, d.count, d.n);
        O.colorMask.call(gl, true, true, true, true);
        continue;
      }
      O.useProgram.call(gl, d.v.prog); copyUniforms(d.prog, d.v.prog); gl.uniform1i(gl.getUniformLocation(d.v.prog, 'uDraw'), d.k);
      if (d.v.kind !== 'quad') { gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.depthMask(nearest && d.v.kind === 'line'); } else { gl.disable(gl.DEPTH_TEST); gl.depthMask(false); }
      O.bindVertexArray.call(gl, d.vao); O.drawArraysInstanced.call(gl, d.mode, d.first, d.count, d.n);
    }
    const buf = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); O.bindVertexArray.call(gl, null); O.useProgram.call(gl, prog);
    const ids = new Int32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = ((H - 1 - y) * W + x) * 4; ids[y * W + x] = buf[o] | (buf[o + 1] << 8) | (buf[o + 2] << 16); }
    return ids;
  };
  const key = (id) => (id ? `${id >> ID_SHIFT}:${(id & ID_MASK) - 1}` : null);
  let T = null;
  const canvas = () => gl.canvas;
  window.__dmGl = {
    /** The last frame's id passes (all as the picture shows them, with lines at their nearest depth, lines alone) and its instances as drawn: quads with mode, size, opacity and corners; line pieces with their ends. */
    capture() {
      if (!gl || !frame.length) throw new Error('no frame of the scene was recorded');
      const all = frame.map((d, i) => ({ ...d, k: i + 1, v: variantOf(d.prog) })).filter((d) => d.v), draws = all.filter((d) => d.v.kind !== 'count');
      const A = idPass(draws, false), B = idPass(draws, true), Lo = idPass(draws.filter((d) => d.v.kind === 'line'), false);
      // the top of the lines and count plates in their drawing order, behind the faces' depth: where a plate is drawn over a line (colourRing)
      const LC = idPass(all.filter((d) => d.depthOnly || d.v.kind !== 'quad'), false);
      const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, ratio = W / canvas().clientWidth;
      const quads = [], segments = [], cased = new Set();
      for (const d of draws) {
        if (d.depthOnly) continue;
        if (d.v.kind === 'quad') {
          const { data, stride, offs } = instances(d, [1, 2, 3, 4, 7, 8]);
          for (let i = 0; i < d.n; i++) {
            const o = i * stride, c = [0, 1, 2, 3].flatMap((k) => [data[o + offs[k]], data[o + offs[k] + 1]]);
            quads.push({ draw: d.k, i, mode: data[o + offs[4] + 3], w: data[o + offs[5]], h: data[o + offs[5] + 1], op: data[o + offs[5] + 2], c });
          }
        } else {
          // iWidth (location 4) is (width, pad): a lit line's casing is the piece drawn with a pad (painter.ts PASS_CASE), every other piece with none
          const { data, stride, offs } = instances(d, [1, 2, 4]);
          for (let i = 0; i < d.n; i++) {
            const o = i * stride;
            segments.push({ draw: d.k, i, ax: data[o + offs[0]], ay: data[o + offs[0] + 1], bx: data[o + offs[1]], by: data[o + offs[1] + 1] });
            if (data[o + offs[2] + 1] > 0) cased.add((d.k << ID_SHIFT) | (i + 1));
          }
        }
      }
      O.bindVertexArray.call(gl, null);
      T = { A, B, Lo, LC, cased, W, H, ratio, segs: new Map(segments.map((s) => [`${s.draw}:${s.i}`, s])) };
      return { W, H, ratio, quads, segments };
    },
    /** Pixels of each item on top in the last capture: key to count. */
    pixels() { const n = {}; for (const id of T.A) { const k = key(id); if (k) n[k] = (n[k] ?? 0) + 1; } return n; },
    /** The top item at CSS point (x, y), and the nearest line there (the pass whose lines write depth) where that is another line than the one drawn last. */
    at(x, y) {
      const i = Math.min(T.H - 1, Math.floor(y * T.ratio)) * T.W + Math.min(T.W - 1, Math.floor(x * T.ratio));
      const top = key(T.A[i]), tie = key(T.B[i]);
      return { top, tie: tie !== top ? tie : null };
    },
    /**
     * Points to judge, at device pixel centres in CSS px, drawn from the last capture with a seeded choice: box pixels a line passes behind
     * (`boxOverLine`), box edges, line pixels on top (`line`, `lineOverBox` where a box lies under), open space beside a line.
     */
    sample(seed, per = 12) { return this.sampleOf(T, seed, per); },
    /**
     * `sample` over the ids of a capture (`S`: A, Lo, W, H, ratio and `segs`, the line pieces by key). A point is taken only where the pick and the
     * pixel cannot differ by a pixel (Q-1118 drive 3, D3-2): a box pixel, a box edge's near side and open space where the pixel's 3x3 holds one
     * item (a box edge is sampled two pixels in), and a line pixel on the ribbon's centreline (within half a CSS px of the piece's own line), never
     * its anti-aliased fringe, which no 3x3 of a 2 to 3 px ribbon can make unambiguous.
     */
    sampleOf({ A, Lo, W, H, ratio, segs }, seed, per = 12) {
      const M = 3;
      const one = (i) => { const a = A[i]; return A[i - 1] === a && A[i + 1] === a && A[i - W] === a && A[i + W] === a && A[i - W - 1] === a && A[i - W + 1] === a && A[i + W - 1] === a && A[i + W + 1] === a; };
      const onCentre = (i) => {
        const s = segs.get(key(A[i]));
        if (!s) return false;
        const x = ((i % W) + 0.5) / ratio, y = (Math.floor(i / W) + 0.5) / ratio, dx = s.bx - s.ax, dy = s.by - s.ay, len = dx * dx + dy * dy;
        const t = len > 0 ? Math.max(0, Math.min(1, ((x - s.ax) * dx + (y - s.ay) * dy) / len)) : 0;
        return Math.hypot(x - s.ax - t * dx, y - s.ay - t * dy) <= 0.5;
      };
      let s = 0; for (const ch of seed) s = (Math.imul(s, 31) + ch.charCodeAt(0)) >>> 0;
      const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
      const lists = { boxOverLine: [], boxEdge: [], line: [], lineOverBox: [], open: [] };
      const lineIds = new Set(); for (const id of Lo) if (id) lineIds.add(id);
      for (let y = M; y < H - M; y++) for (let x = M; x < W - M; x++) {
        const i = y * W + x, a = A[i];
        if (a && !lineIds.has(a)) {
          if (!one(i)) continue;
          if (Lo[i]) lists.boxOverLine.push(i);
          if (A[i - 2] !== a || A[i + 2] !== a || A[i - 2 * W] !== a || A[i + 2 * W] !== a) lists.boxEdge.push(i);
        } else if (a) {
          if (onCentre(i)) lists.line.push(i);
        } else if (x % 2 === 0 && y % 2 === 0 && one(i)) {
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
     * The colours round device pixel (px, py) of a capture (`S`: A, Lo, W; LC the lines and count plates, `cased` the ids of lit lines' casings) read
     * with `at(dx, dy)`: `covered`, the pixels within 2 device px a line is on top of and shown (any line's: in a hovered frame the joined lines lie
     * side by side, widened), its anti-aliased fringe among them, never a count plate drawn over it or a casing; and `ring`,
     * the pixels `radius` device px away, leaving out every pixel a line is on top of, so a neighbouring lit line is never the line's surroundings.
     */
    colourRing({ A, Lo, LC, cased, W }, px, py, radius, at) {
      const r = Math.ceil(radius), ring = [], covered = [], lineTop = (i) => Lo[i] !== 0 && A[i] === Lo[i];
      // the line as drawn: not a pixel a count plate is drawn over (LC), not a lit line's casing (Q-1120 drive 6: both stood in for the line)
      const lineShown = (i) => lineTop(i) && (!LC || LC[i] === A[i]) && !cased?.has(A[i]);
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
        const d = Math.hypot(dx, dy), i = (py + dy) * W + (px + dx);
        if (Math.abs(d - radius) <= 0.5 && !lineTop(i)) ring.push(at(dx, dy));
        if (Math.abs(dx) <= 2 && Math.abs(dy) <= 2 && lineShown(i)) covered.push(at(dx, dy));
      }
      return { covered, ring };
    },
    /**
     * The colours at CSS point (x, y) from the canvas (drawing buffer kept): the line pixels near it (`covered`; the caller picks the one the line
     * fully covers, `fullCoverPixel`) and the median colour of the ring `radius` device px round it, both from the last capture's id pass.
     */
    rgbRing(x, y, radius) {
      const H = gl.drawingBufferHeight, px = Math.floor(x * T.ratio), py = Math.floor(y * T.ratio), r = Math.ceil(radius), n = 2 * r + 1;
      const buf = new Uint8Array(n * n * 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(px - r, H - 1 - (py + r), n, n, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      const { covered, ring } = this.colourRing(T, px, py, radius, (dx, dy) => { const o = ((r - dy) * n + (dx + r)) * 4; return [buf[o], buf[o + 1], buf[o + 2]]; });
      const med = (k) => { const v = ring.map((c) => c[k]).sort((p, q) => p - q); return v[Math.floor(v.length / 2)] ?? 0; };
      return { covered, ring: ring.length ? [med(0), med(1), med(2)] : null };
    },
    /** The canvas colours ([r, g, b], null outside the buffer) at each CSS point, from the drawing buffer kept. */
    rgbAt(points) {
      const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, ratio = W / canvas().clientWidth, one = new Uint8Array(4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return points.map(({ x, y }) => {
        const px = Math.floor(x * ratio), py = Math.floor(y * ratio);
        if (px < 0 || py < 0 || px >= W || py >= H) return null;
        gl.readPixels(px, H - 1 - py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one);
        return [one[0], one[1], one[2]];
      });
    },
  };
}
