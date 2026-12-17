/**
 * The Data model scene painter's shaders (Q-1118, D2 as amended by V2; the green-lit mockup's QUAD, LINE, LABEL and DOT programs, ported to the
 * painter's screen-space frame). Every position arrives in CSS px on the scene with its view depth (the distance from the viewer, as the screen
 * pick measures it), so the picture and the pick read the same numbers. `w` is depth over the camera distance: the clip position is divided by
 * it, so a texture is interpolated with perspective (a line's band across it is screen-linear, see LINE_VERTEX), and the depth test orders what overlaps.
 *
 * Attribute locations are fixed in the source (`layout(location = n)`), and the painter binds its buffers to the same numbers ({@link QUAD_ATTR},
 * {@link LINE_ATTR}, {@link COUNT_ATTR}, {@link DOT_ATTR}), so no attribute is looked up by name.
 */

import { LINE_ALPHA_FLOOR, LINE_CAP_PX, LINE_EDGE_PX, MIN_DRAWN_LINE_PX, NO_LENGTH } from '../../../../core/webgl2/screen-pick';

/** Quad modes: a flat face (side), the face plane with its atlas text, the front glass (sheen and the state's border), a band outside the face. */
export const QUAD_FLAT = 0, QUAD_PLANE = 1, QUAD_FRONT = 2, QUAD_RING = 3;

/** The atlas pages one draw samples (one sampler each; GLSL ES 3.0 indexes samplers only by constant, so the page is chosen by branch). */
export const MAX_FACE_PAGES = 4;

export const QUAD_ATTR = { corner: 0, c0: 1, c1: 2, c2: 3, c3: 4, fill: 5, border: 6, look: 7, shape: 8, uv: 9, ring: 10, solid: 11 } as const;
export const LINE_ATTR = { corner: 0, a: 1, b: 2, colour: 3, width: 4 } as const;
export const COUNT_ATTR = { corner: 0, at: 1, value: 2, colour: 3 } as const;
export const DOT_ATTR = { corner: 0, at: 1, size: 2 } as const;

/** The projection every program shares: CSS px and depth to clip space. */
const PROJECT = `
uniform vec2 uView; uniform float uDist; uniform float uDepthScale;
vec4 clipOf(vec2 scr, float depth, float bias) {
  float w = max(depth, 1e-3) / uDist;
  vec2 ndc = vec2(scr.x / uView.x * 2.0 - 1.0, 1.0 - scr.y / uView.y * 2.0);
  return vec4(ndc * w, (clamp(depth * uDepthScale * 2.0 - 1.0, -0.999, 0.999) - bias) * w, w);
}`;

/** A number as GLSL source, exactly: JavaScript's own shortest text for it, with a point where it has none (a bare `1` is an int in GLSL). */
const glsl = (n: number): string => { const text = String(n); return /[.e]/.test(text) ? text : `${text}.0`; };

/** How many edge widths ({@link LINE_EDGE_PX}) a line's quad reaches past its drawn half width, so the edge smoothing is never cut at the quad's side. */
const QUAD_PAD_EDGES = 2;

const SD_ROUND =`float sdRound(vec2 p, vec2 hs, float r) { vec2 q = abs(p) - hs + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }`;

/**
 * A box quad: its four drawn corners (x, y, depth at local (0,0), (1,0), (0,1), (1,1), the screen pick's order), its size in its own units,
 * corner radius, fill, border and mode. A band (QUAD_RING) is drawn on the quad grown by its outer edge, so the band lies outside the face at
 * its CSS px offset whatever the zoom.
 */
export const QUAD_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 iC0; layout(location = 2) in vec3 iC1; layout(location = 3) in vec3 iC2; layout(location = 4) in vec3 iC3;
layout(location = 5) in vec4 iFill; layout(location = 6) in vec4 iBorder; layout(location = 7) in vec4 iLook; layout(location = 8) in vec4 iShape;
layout(location = 9) in vec4 iUV; layout(location = 10) in vec2 iRing; layout(location = 11) in float iSolid;
${PROJECT}
out vec2 vLocal; out vec4 vFill; out vec4 vBorder; out vec4 vLook; out vec4 vShape; out vec4 vUV; out vec2 vRing; out float vLpp; out float vSolid;
void main() {
  float across = max(length(iC1.xy - iC0.xy), 1e-3), down = max(length(iC2.xy - iC0.xy), 1e-3);
  float grow = iLook.w > 2.5 ? iRing.x + iLook.y + 1.5 : 0.0;
  vec2 g = vec2(grow / across, grow / down);
  vec2 uv = -g + aCorner * (1.0 + 2.0 * g);
  vec3 p = mix(mix(iC0, iC1, uv.x), mix(iC2, iC3, uv.x), uv.y);
  gl_Position = clipOf(p.xy, p.z, 0.0);
  vLocal = uv; vFill = iFill; vBorder = iBorder; vLook = iLook; vShape = iShape; vUV = iUV; vRing = iRing;
  vLpp = 0.5 * (iShape.x / across + iShape.y / down);
  vSolid = iSolid;
}`;

export const QUAD_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vLocal; in vec4 vFill; in vec4 vBorder; in vec4 vLook; in vec4 vShape; in vec4 vUV; in vec2 vRing; in float vLpp; in float vSolid;
uniform sampler2D uPage0; uniform sampler2D uPage1; uniform sampler2D uPage2; uniform sampler2D uPage3; uniform float uDepthPass;
out vec4 o;
${SD_ROUND}
vec4 over(vec4 top, vec4 under) { float a = top.a + under.a * (1.0 - top.a); return vec4(a > 0.0 ? (top.rgb * top.a + under.rgb * under.a * (1.0 - top.a)) / a : vec3(0.0), a); }
vec4 page(vec2 at) {
  float n = vRing.y;
  return n < 0.5 ? texture(uPage0, at, -0.35) : n < 1.5 ? texture(uPage1, at, -0.35) : n < 2.5 ? texture(uPage2, at, -0.35) : texture(uPage3, at, -0.35);
}
float dash(vec2 p, vec2 hs) { float t = abs(p.x) / hs.x > abs(p.y) / hs.y ? p.y : p.x; return step(0.5, fract(t / (6.0 * vLpp))); }
void main() {
  vec2 size = vShape.xy; vec2 p = vLocal * size - size * 0.5;
  float r = vLook.x, bw = vLook.y * vLpp, sheen = vLook.z, mode = vLook.w;
  float d = sdRound(p, size * 0.5, r), aa = max(fwidth(d), 1e-4);
  float inside = clamp(0.5 - d / aa, 0.0, 1.0);
  vec4 c;
  if (mode > 2.5) {
    if (uDepthPass > 0.5) discard;
    float inner = vRing.x * vLpp, outer = inner + bw;
    float band = clamp(0.5 + (d - inner) / aa, 0.0, 1.0) * clamp(0.5 - (d - outer) / aa, 0.0, 1.0);
    c = vec4(vBorder.rgb, vBorder.a * band * (vShape.w > 0.5 ? dash(p, size * 0.5) : 1.0));
  } else {
    c = vFill;
    if (mode > 0.5 && mode < 1.5) { vec4 t = page(mix(vUV.xy, vUV.zw, vLocal)); c = over(t.a > 0.0 ? vec4(t.rgb / t.a, t.a) : vec4(0.0), c); }
    if (sheen > 0.0) { float tt = dot(vLocal * size, vec2(0.70710678)) / ((size.x + size.y) * 0.70710678); c = over(vec4(1.0, 1.0, 1.0, sheen * clamp(1.0 - tt / 0.45, 0.0, 1.0)), c); }
    if (bw > 0.0 && vBorder.a > 0.0) {
      float bm = clamp(0.5 + (d + bw) / aa, 0.0, 1.0) * (vShape.w > 0.5 ? dash(p, size * 0.5) : 1.0);
      c = over(vec4(vBorder.rgb, vBorder.a * bm), c);
    }
    c.a *= inside;
  }
  c.a *= vShape.z;
  // a face writes depth where the frame marks it solid (its fill's alpha times its opacity at rest, the flag the screen pick reads too), inside its rounded shape
  if (uDepthPass > 0.5) { if (vSolid < 0.5 || inside < 0.5) discard; o = vec4(0.0); return; }
  if (c.a < 0.002) discard;
  o = c;
}`;

/** A line piece: a ribbon between two screen ends, `iWidth.x` CSS px wide (never under MIN_DRAWN_LINE_PX drawn, a thinner one with less coverage), plus a casing pad. */
export const LINE_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 iA; layout(location = 2) in vec3 iB; layout(location = 3) in vec4 iCol; layout(location = 4) in vec2 iWidth;
${PROJECT}
out vec4 vCol; out float vSide; out float vHalf; out float vCov;
void main() {
  vec2 dd = iB.xy - iA.xy; float len = length(dd);
  vec2 dir = len > ${glsl(NO_LENGTH)} ? dd / len : vec2(1.0, 0.0), nrm = vec2(-dir.y, dir.x);
  float t = aCorner.x, side = aCorner.y;
  float w = iWidth.x + iWidth.y, drawn = max(w, ${glsl(MIN_DRAWN_LINE_PX)}), hw = drawn * 0.5 + ${glsl(LINE_EDGE_PX * QUAD_PAD_EDGES)};
  vec2 scr = mix(iA.xy, iB.xy, t) + dir * (t * 2.0 - 1.0) * ${glsl(LINE_CAP_PX)} + nrm * side * hw;
  vec4 clip = clipOf(scr, mix(iA.z, iB.z, t), 0.0);
  gl_Position = clip;
  // GLSL ES 3.00 cannot interpolate in screen space: the side is written times the clip w and read times gl_FragCoord.w (1 / w, linear on the screen), which cancels the perspective, so the band is where the pick measures it
  vCol = iCol; vSide = side * hw * clip.w; vHalf = drawn * 0.5; vCov = min(w, ${glsl(MIN_DRAWN_LINE_PX)});
}`;

export const LINE_FRAGMENT = `#version 300 es
precision highp float;
in vec4 vCol; in float vSide; in float vHalf; in float vCov;
out vec4 o;
void main() { float a = clamp(vHalf + ${glsl(LINE_EDGE_PX)} - abs(vSide * gl_FragCoord.w), 0.0, 1.0) * vCov * vCol.a; if (a < ${glsl(LINE_ALPHA_FLOOR)}) discard; o = vec4(vCol.rgb, a); }`;

/** A line's count: its digits from the digit strip on a rounded plate in the background colour, `iValue` = (count, digits, scale, opacity). */
export const COUNT_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 iAt; layout(location = 2) in vec4 iValue; layout(location = 3) in vec3 iCol;
uniform vec2 uCell;
${PROJECT}
out vec2 vLocal; out vec4 vValue; out vec3 vCol;
void main() {
  vec2 box = vec2(iValue.y * uCell.x + 6.0, uCell.y);
  gl_Position = clipOf(iAt.xy + (aCorner - 0.5) * box * iValue.z, iAt.z, 0.0006);
  vLocal = aCorner * box; vValue = iValue; vCol = iCol;
}`;

export const COUNT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vLocal; in vec4 vValue; in vec3 vCol;
uniform vec2 uCell; uniform sampler2D uDigits; uniform vec3 uDigU; uniform vec4 uPlate;
out vec4 o;
${SD_ROUND}
void main() {
  float n = vValue.y;
  vec2 box = vec2(n * uCell.x + 6.0, uCell.y);
  float d = sdRound(vLocal - box * 0.5, box * 0.5, 3.0), aa = max(fwidth(d), 1e-4), inside = clamp(0.5 - d / aa, 0.0, 1.0);
  vec4 c = uPlate;
  float gx = (vLocal.x - 3.0) / uCell.x, gi = floor(gx);
  if (gi >= 0.0 && gi < n) {
    uint v = uint(vValue.x + 0.5), div = 1u;
    for (int k = 0; k < 9; k++) { if (float(k) >= n - 1.0 - gi) break; div *= 10u; }
    float code = float((v / div) % 10u);
    float ta = texture(uDigits, vec2(code * uDigU.x + uDigU.y + fract(gx) * uDigU.z, vLocal.y / uCell.y)).a;
    float a = ta + c.a * (1.0 - ta); c = vec4((vCol * ta + c.rgb * c.a * (1.0 - ta)) / a, a);
  }
  c.a *= inside * vValue.w; if (c.a < 0.003) discard; o = c;
}`;

/** An electron: a dot in the accent with its glow (the page's box-shadow 0 0 6px 2px), `iSize` = (radius px, opacity). */
export const DOT_VERTEX = `#version 300 es
precision highp float;
layout(location = 0) in vec2 aCorner;
layout(location = 1) in vec3 iAt; layout(location = 2) in vec2 iSize;
${PROJECT}
out vec2 vLocal; out float vAlpha;
void main() {
  float R = iSize.x + 11.0;
  gl_Position = clipOf(iAt.xy + (aCorner * 2.0 - 1.0) * R, iAt.z, 0.001);
  vLocal = (aCorner * 2.0 - 1.0) * R; vAlpha = iSize.y;
}`;

export const DOT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vLocal; in float vAlpha;
uniform vec3 uAccent;
out vec4 o;
void main() {
  float r = length(vLocal), core = clamp(3.5 - r + 0.5, 0.0, 1.0);
  float glow = exp(-0.5 * pow(max(r - 5.5, 0.0) / 3.0, 2.0)) * 0.85;
  float a = max(core, glow) * vAlpha; if (a < 0.003) discard; o = vec4(uAccent, a);
}`;
