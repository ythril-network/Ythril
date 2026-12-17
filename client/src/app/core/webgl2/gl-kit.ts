/**
 * The WebGL2 kit (Q-1118, D1 as amended by V1): makes shaders, programs, buffers, textures and vertex arrays on one context, and deletes every
 * one of them in `release`. The Graph tab's renderer (graph-cloud/renderer.ts) and the Data model scene's painter make their GPU objects through
 * it, so the two cannot drift in how they make or release them.
 *
 * What it prevents:
 * - GPU memory kept after a view is gone: `release` deletes every program, buffer, texture and vertex array the kit made, each once, and nothing
 *   it did not make; a second `release` deletes nothing. A shader goes once its program is linked, or at `release` when it never was.
 * - A blank canvas that says nothing: a shader the GPU will not compile, or a program it will not link, throws {@link WebGl2UnavailableError}
 *   (`shader`), and a shader that failed is deleted first.
 * - A dead canvas: `release` never asks for WEBGL_lose_context, because the Graph tab re-creates its renderer on the same canvas (V1); a view
 *   whose canvas leaves the page calls {@link loseContext} itself.
 */
export { loseContext, watchContextLost, type ContextLostSource } from './context-lost';

/**
 * The canvas has no WebGL2 context (`no-context`); the GPU would not compile or link a view's shaders (`shader`); the context would not make an
 * object (`no-object`: a buffer, texture or vertex array, as a lost context or one out of memory answers); or the browser gave no 2D context to
 * draw text with (`no-2d`). Only `no-context` means the browser has no WebGL2: a view says "no WebGL2" for that and for nothing else.
 */
export class WebGl2UnavailableError extends Error {
  constructor(readonly reason: 'no-context' | 'shader' | 'no-object' | 'no-2d', detail: string) {
    super(`no WebGL2 to draw with (${reason}): ${detail}`);
    this.name = 'WebGl2UnavailableError';
  }
}

/** Device pixels per CSS pixel are capped here: a 3x screen draws at 2x, which looks the same on a cloud of soft dots and costs less than half. */
export const MAX_PIXEL_RATIO = 2;
/** The ratio a canvas is drawn at: `ratio` capped at {@link MAX_PIXEL_RATIO}, and 1 for one that is no positive number (an unknown one, 0 or NaN). */
export const clampedPixelRatio = (ratio: number): number => (ratio > 0 ? Math.min(ratio, MAX_PIXEL_RATIO) : 1);

export interface GlKit {
  /** A compiled shader of `type` (VERTEX_SHADER or FRAGMENT_SHADER); deleted by `release` unless a program took it. */
  shader(type: GLenum, source: string): WebGLShader;
  /** A program linked from the two sources; its shaders are deleted once it is linked. */
  program(vertex: string, fragment: string): WebGLProgram;
  /**
   * A buffer holding `data`, bound as ARRAY_BUFFER and read by attribute `location` of the bound vertex array, `components` floats a vertex;
   * with `divisor` (1: once per instance) it is read per instance instead.
   */
  buffer(location: number, data: Float32Array, components: number, divisor?: number): WebGLBuffer;
  /** A texture, bound as TEXTURE_2D. */
  texture(): WebGLTexture;
  /** A vertex array, bound. */
  vertexArray(): WebGLVertexArrayObject;
  /** Delete every object the kit made and has not deleted yet. */
  release(): void;
}

/** A kit making its objects on `gl`. */
export function createGlKit(gl: WebGL2RenderingContext): GlKit {
  const shaders = new Set<WebGLShader>();
  const buffers: WebGLBuffer[] = [], programs: WebGLProgram[] = [], textures: WebGLTexture[] = [], arrays: WebGLVertexArrayObject[] = [];
  const dropShader = (s: WebGLShader): void => { shaders.delete(s); gl.deleteShader(s); };

  const shader = (type: GLenum, source: string): WebGLShader => {
    const s = gl.createShader(type);
    if (!s) throw new WebGl2UnavailableError('shader', 'no shader could be made');
    shaders.add(s);
    gl.shaderSource(s, source);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s) ?? '';
      dropShader(s);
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
    try { fs = shader(gl.FRAGMENT_SHADER, fragment); } catch (e) { dropShader(vs); throw e; }
    gl.attachShader(p, vs); gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.detachShader(p, vs); gl.detachShader(p, fs);
    dropShader(vs); dropShader(fs);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new WebGl2UnavailableError('shader', gl.getProgramInfoLog(p) ?? '');
    return p;
  };
  const buffer = (location: number, data: Float32Array, components: number, divisor?: number): WebGLBuffer => {
    const b = gl.createBuffer();
    if (!b) throw new WebGl2UnavailableError('no-object', 'no buffer could be made');
    buffers.push(b);
    gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, components, gl.FLOAT, false, 0, 0);
    if (divisor !== undefined) gl.vertexAttribDivisor(location, divisor);
    return b;
  };
  const texture = (): WebGLTexture => {
    const t = gl.createTexture();
    if (!t) throw new WebGl2UnavailableError('no-object', 'no texture could be made');
    textures.push(t);
    gl.bindTexture(gl.TEXTURE_2D, t);
    return t;
  };
  const vertexArray = (): WebGLVertexArrayObject => {
    const a = gl.createVertexArray();
    if (!a) throw new WebGl2UnavailableError('no-object', 'no vertex array could be made');
    arrays.push(a);
    gl.bindVertexArray(a);
    return a;
  };
  const release = (): void => {
    for (const s of [...shaders]) dropShader(s);
    for (const b of buffers) gl.deleteBuffer(b);
    for (const p of programs) gl.deleteProgram(p);
    for (const t of textures) gl.deleteTexture(t);
    for (const a of arrays) gl.deleteVertexArray(a);
    buffers.length = 0; programs.length = 0; textures.length = 0; arrays.length = 0;
  };
  return { shader, program, buffer, texture, vertexArray, release };
}
