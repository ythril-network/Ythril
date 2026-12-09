/**
 * The cloud's two WebGL2 programs (Q-1074), as green-lit in mockup C (F-48): Galaxy's dot and line shaders.
 *
 * - Dots: one point per record, its size scaled by the projection and the record's depth and never under {@link MIN_POINT_PX}, drawn as a soft disc
 *   brighter at its middle and fading at its rim; a dot whose alpha is all but zero is discarded, so a faded record costs no blending.
 * - Lines: one segment per edge, coloured per end, discarded when all but transparent.
 *
 * The attribute locations are written into the sources from {@link POINT_ATTRIBUTES} and {@link LINE_ATTRIBUTES}, the same values the renderer
 * binds its buffers to, so a shader and its buffers cannot disagree about which input is which.
 */

/** Where each input of the dot program is bound; `shape` is the record's kind (bundle-443), see {@link POINT_FRAGMENT_SHADER}. */
export const POINT_ATTRIBUTES = Object.freeze({ position: 0, colour: 1, alpha: 2, size: 3, shape: 4 });
/** Where each input of the line program is bound. */
export const LINE_ATTRIBUTES = Object.freeze({ position: 0, colour: 1 });

/** The names of the uniforms both programs read: the view-projection matrix, and the dots' pixels per unit of size at depth one. */
export const UNIFORMS = Object.freeze({ viewProjection: 'mvp', pointScale: 'scale' });

/**
 * The smallest point a dot is drawn at, pixels across: the dot shader's floor (`gl_PointSize` is in device pixels) and the floor pick measures the
 * drawn disc with (`projectDots`, in CSS pixels, which is the same at a pixel ratio of 1 and only sets the hit's reach above its own minimum
 * past it). One value, so the picture and the pick cannot disagree about how small a speck is.
 */
export const MIN_POINT_PX = 2;

const P = POINT_ATTRIBUTES, L = LINE_ATTRIBUTES, U = UNIFORMS;

export const POINT_VERTEX_SHADER = `#version 300 es
layout(location=${P.position}) in vec3 p; layout(location=${P.colour}) in vec3 c; layout(location=${P.alpha}) in float a; layout(location=${P.size}) in float s;
layout(location=${P.shape}) in float a_shape;
uniform mat4 ${U.viewProjection}; uniform float ${U.pointScale}; out vec4 vC; flat out int vK;
void main(){ gl_Position = ${U.viewProjection} * vec4(p,1.0); gl_PointSize = max(${MIN_POINT_PX.toFixed(1)}, s *${U.pointScale} / gl_Position.w); vC = vec4(c,a); vK = int(a_shape + 0.5); }`;

/**
 * A dot's shape by its record's kind, as the r2 mockup draws them: 0 an entity, a soft disc; 1 a fact, a ring; 2 a chrono entry, a diamond;
 * 3 a file, a square.
 */
export const POINT_FRAGMENT_SHADER = `#version 300 es
precision mediump float; in vec4 vC; flat in int vK; out vec4 o;
void main(){ vec2 q = gl_PointCoord*2.0-1.0; if (vC.a < 0.005) discard;
 if (vK == 1) { float d = length(q); if (d > 1.0 || d < 0.52) discard; o = vec4(vC.rgb, vC.a*smoothstep(1.0,0.86,d)*smoothstep(0.52,0.64,d)); return; }
 if (vK == 2) { float m = abs(q.x)+abs(q.y); if (m > 1.0) discard; o = vec4(vC.rgb*(0.82+0.25*(1.0-m)), vC.a*smoothstep(1.0,0.86,m)); return; }
 if (vK == 3) { float m = max(abs(q.x),abs(q.y)); if (m > 0.8) discard; o = vec4(vC.rgb*(0.85+0.2*(1.0-m)), vC.a*smoothstep(0.8,0.7,m)); return; }
 float r = dot(q,q); if (r > 1.0) discard; o = vec4(vC.rgb*(0.78+0.32*(1.0-r)), vC.a*smoothstep(1.0,0.72,r)); }`;

export const LINE_VERTEX_SHADER = `#version 300 es
layout(location=${L.position}) in vec3 p; layout(location=${L.colour}) in vec4 c; uniform mat4 ${U.viewProjection}; out vec4 vC;
void main(){ gl_Position = ${U.viewProjection}*vec4(p,1.0); vC = c; }`;

export const LINE_FRAGMENT_SHADER = `#version 300 es
precision mediump float; in vec4 vC; out vec4 o; void main(){ if (vC.a < 0.004) discard; o = vC; }`;
