/**
 * The shared WebGL2 kit (Q-1118, D1 as amended by V1): the shader, program, buffer and vertex-array helpers the Graph tab's renderer closes over
 * today (graph-cloud/renderer.ts), extracted so the Data model scene's painter makes and releases its objects the same way.
 *
 * Each case is a rule of the design:
 * - `release()` deletes every buffer, program, vertex array and texture the kit made, each once, and nothing it did not make;
 * - a shader that does not compile raises WebGl2UnavailableError ('shader') and leaves no shader behind;
 * - a buffer made with a divisor is read once per instance (the painter's boxes and line ribbons are instanced);
 * - `release()` never asks for WEBGL_lose_context: the Graph tab re-creates its renderer on the same canvas (V1), and a lost context there would be
 *   a dead canvas;
 * - `loseContext(gl)` survives a browser whose getExtension answers null, and loses the context once when it answers;
 * - `watchContextLost(canvas, onLost)` tells of a lost context (and keeps the browser from its default), and its undo stops telling.
 *
 * Signatures (chosen here, the plan names the module only): `createGlKit(gl)` -> { shader(type, source), program(vertex, fragment),
 * buffer(location, data, components, divisor?), texture(), vertexArray(), release() }; `loseContext(gl): void`;
 * `watchContextLost(canvas, onLost): () => void`.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { GlRecord, fakeGl } from '../graph-cloud/fake-webgl2.fixture';
import { WebGl2UnavailableError } from '../graph-cloud/renderer';
import type * as GlKit from './gl-kit';

let createGlKit: typeof GlKit.createGlKit, loseContext: typeof GlKit.loseContext, watchContextLost: typeof GlKit.watchContextLost;
// loaded through a computed name (vite resolves a literal one when it collects the file), so the file collects its cases while the module does
// not exist yet and each is counted red
beforeAll(async () => {
  const name = './gl-kit';
  ({ createGlKit, loseContext, watchContextLost } = (await import(/* @vite-ignore */ name)) as typeof GlKit);
});

const VS = '#version 300 es\nvoid main() { gl_Position = vec4(0.0); }';
const FS = '#version 300 es\nprecision mediump float; out vec4 c; void main() { c = vec4(1.0); }';

function kitOn(): { rec: GlRecord; gl: WebGL2RenderingContext; kit: ReturnType<typeof createGlKit> } {
  const rec = new GlRecord(), gl = fakeGl(rec);
  return { rec, gl, kit: createGlKit(gl) };
}

describe('gl-kit (Q-1118 D1, V1)', () => {
  it('release deletes every object the kit made, each once, by identity', () => {
    const { rec, gl, kit } = kitOn();
    const p = kit.program(VS, FS);
    const a = kit.vertexArray();
    const b1 = kit.buffer(0, new Float32Array([1, 2, 3, 4]), 2);
    const b2 = kit.buffer(1, new Float32Array([5, 6]), 2, 1);
    const t = kit.texture();
    // an object made outside the kit stays: it is not the kit's to delete
    const foreign = gl.createBuffer();
    kit.release();
    expect(rec.deleted.get('Program'), 'release left the kit\'s program').toEqual([p]);
    expect(rec.deleted.get('VertexArray'), 'release left the kit\'s vertex array').toEqual([a]);
    expect(new Set(rec.deleted.get('Buffer')), 'release left a buffer of the kit\'s, or deleted one it did not make').toEqual(new Set([b1, b2]));
    expect(rec.deleted.get('Buffer')).not.toContain(foreign);
    expect(rec.deleted.get('Texture'), 'release left the kit\'s texture').toEqual([t]);
    // every shader the program was linked from is gone once it is linked
    expect(new Set(rec.deleted.get('Shader')), 'a shader outlived its link').toEqual(new Set(rec.made.get('Shader')));
    kit.release();
    expect(rec.deleted.get('Program'), 'a second release deleted the program again').toHaveLength(1);
  });

  it('a shader that does not compile raises WebGl2UnavailableError (shader) and leaves no shader behind', () => {
    const { rec, kit } = kitOn();
    rec.compiles = false;
    let thrown: unknown;
    try { kit.program(VS, FS); } catch (e) { thrown = e; }
    expect(thrown, 'a shader that does not compile was not refused with WebGl2UnavailableError').toBeInstanceOf(WebGl2UnavailableError);
    expect((thrown as WebGl2UnavailableError).reason).toBe('shader');
    expect(new Set(rec.deleted.get('Shader')), 'a shader that failed was left behind').toEqual(new Set(rec.made.get('Shader')));
  });

  it('a buffer made with a divisor is read once per instance; one made without is read per vertex', () => {
    const { rec, kit } = kitOn();
    const vao = kit.vertexArray();
    kit.buffer(3, new Float32Array([0, 1, 0, 1]), 2, 1);
    kit.buffer(4, new Float32Array([0, 0, 1, 1]), 2);
    expect(rec.divisors.get(vao)?.get(3), 'the per-instance attribute has no divisor 1: instancing is not set up').toBe(1);
    expect(rec.divisors.get(vao)?.get(4) ?? 0, 'the per-vertex attribute was made per instance').toBe(0);
  });

  it('release never asks for WEBGL_lose_context (V1: the Graph tab re-creates its renderer on the same canvas)', () => {
    const { rec, kit } = kitOn();
    const lose = vi.fn();
    rec.extensions.set('WEBGL_lose_context', { loseContext: lose });
    kit.program(VS, FS);
    kit.buffer(0, new Float32Array(4), 2);
    kit.release();
    expect(rec.extensionAsks, 'release asked for WEBGL_lose_context').not.toContain('WEBGL_lose_context');
    expect(lose, 'release lost the context').not.toHaveBeenCalled();
  });

  it('loseContext survives a browser whose getExtension answers null, and loses the context once when it answers', () => {
    const { rec, gl } = kitOn();
    expect(() => loseContext(gl), 'loseContext threw on a null WEBGL_lose_context').not.toThrow();
    expect(rec.extensionAsks, 'loseContext did not ask for WEBGL_lose_context').toContain('WEBGL_lose_context');
    const lose = vi.fn();
    rec.extensions.set('WEBGL_lose_context', { loseContext: lose });
    loseContext(gl);
    expect(lose).toHaveBeenCalledTimes(1);
  });

  it('watchContextLost tells of a lost context and keeps the browser from its default; its undo stops telling', () => {
    const canvas = document.createElement('canvas');
    const onLost = vi.fn();
    const undo = watchContextLost(canvas, onLost);
    const first = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(first);
    expect(onLost, 'a lost context was not told').toHaveBeenCalledTimes(1);
    expect(first.defaultPrevented, 'the lost event was not prevented: the browser would never offer the context back').toBe(true);
    undo();
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    expect(onLost, 'the listener outlived its undo').toHaveBeenCalledTimes(1);
  });
});
