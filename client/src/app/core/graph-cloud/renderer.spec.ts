/**
 * The cloud's WebGL2 renderer (Q-1074), driven against a fake WebGL2 context that records every call, since the client unit tests run in jsdom
 * with no GPU. The fake keeps what each buffer holds and which buffer each attribute of each vertex array reads, so a case reads what the
 * renderer would draw, not which calls it made.
 *
 * Each case is a clause of row B1 of the f48 decomposition: dots sized by degree and coloured by type from the cloud's arrays; lines at the base
 * alpha between the positions of their two ends; a resize updates the viewport; destroy deletes every buffer, program, shader and vertex array it
 * made, the same objects it made; a context that cannot be made, or shaders that do not compile, answer with a named error the tab can show as
 * its no-WebGL state, and leave nothing behind.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA, type OrbitCamera } from './camera';
import { parseGraphCloud, type GraphCloud } from './cloud';
import {
  BASE_EDGE_ALPHA, MAX_PIXEL_RATIO, OTHER_TYPE_COLOUR, TYPE_PALETTE, WebGl2UnavailableError, baseEdgeAlpha, createCloudRenderer, dotSize,
  type CloudCanvas,
} from './renderer';
import { LINE_ATTRIBUTES, POINT_ATTRIBUTES } from './shaders';

type Kind = 'Buffer' | 'Program' | 'Shader' | 'VertexArray';
const KINDS: readonly Kind[] = ['Buffer', 'Program', 'Shader', 'VertexArray'];

/** What a fake WebGL2 context has been asked to do and holds now. */
class GlRecord {
  readonly made = new Map<Kind, object[]>(KINDS.map((k) => [k, []]));
  readonly deleted = new Map<Kind, object[]>(KINDS.map((k) => [k, []]));
  readonly contents = new Map<object, Float32Array>();
  readonly attributes = new Map<object | null, Map<number, object | null>>();
  readonly draws: Array<{ mode: number; count: number; vao: object | null }> = [];
  readonly viewports: number[][] = [];
  compiles = true;
  private buffer: object | null = null;
  private vao: object | null = null;

  call(name: string, args: unknown[]): unknown {
    const made = /^create(Buffer|Program|Shader|VertexArray)$/.exec(name);
    if (made) { const o = { kind: made[1], n: this.made.get(made[1] as Kind)?.length }; this.made.get(made[1] as Kind)?.push(o); return o; }
    const gone = /^delete(Buffer|Program|Shader|VertexArray)$/.exec(name);
    if (gone) { if (args[0]) this.deleted.get(gone[1] as Kind)?.push(args[0] as object); return undefined; }
    switch (name) {
      case 'bindBuffer': this.buffer = args[1] as object | null; return undefined;
      case 'bindVertexArray': this.vao = args[0] as object | null; return undefined;
      case 'bufferData': if (this.buffer) this.contents.set(this.buffer, Float32Array.from(args[1] as ArrayLike<number>)); return undefined;
      case 'bufferSubData': if (this.buffer) this.contents.get(this.buffer)?.set(args[2] as ArrayLike<number>, (args[1] as number) / Float32Array.BYTES_PER_ELEMENT); return undefined;
      case 'vertexAttribPointer': {
        const forVao = this.attributes.get(this.vao) ?? new Map<number, object | null>();
        forVao.set(args[0] as number, this.buffer);
        this.attributes.set(this.vao, forVao);
        return undefined;
      }
      case 'drawArrays': this.draws.push({ mode: args[0] as number, count: args[2] as number, vao: this.vao }); return undefined;
      case 'viewport': this.viewports.push(args as number[]); return undefined;
      case 'getShaderParameter': case 'getProgramParameter': return this.compiles;
      case 'getShaderInfoLog': case 'getProgramInfoLog': return 'fake: does not compile';
      case 'getUniformLocation': return {};
      default: return undefined;
    }
  }

  /** What attribute `location` of the vertex array drawn with `mode` reads. */
  attribute(mode: number, location: number): Float32Array {
    const draw = this.draws.find((d) => d.mode === mode);
    const buffer = draw ? this.attributes.get(draw.vao)?.get(location) : undefined;
    const data = buffer ? this.contents.get(buffer) : undefined;
    if (!data) throw new Error(`nothing drawn with mode ${mode} reads attribute ${location}`);
    return data;
  }
}

/** A WebGL2 context that records into `rec`: every upper-case name is a distinct enum, every other name a method. */
function fakeGl(rec: GlRecord): WebGL2RenderingContext {
  const enums = new Map<string, number>();
  const ENUM_BASE = 0x1000;
  return new Proxy({}, {
    get(_t, name) {
      if (typeof name !== 'string') return undefined;
      if (/^[A-Z][A-Z0-9_]*$/.test(name)) {
        if (!enums.has(name)) enums.set(name, ENUM_BASE + enums.size);
        return enums.get(name);
      }
      return (...args: unknown[]) => rec.call(name, args);
    },
  }) as unknown as WebGL2RenderingContext;
}

function canvasWith(gl: WebGL2RenderingContext | null): CloudCanvas {
  return { width: 0, height: 0, getContext: () => gl };
}

/** Twelve types, so two records fall beyond the palette; record 0 is a hub joined to every other, and 1 and 2 are joined as well. */
const TYPES = 12;
const RECORDS = 14;
function cloud(): GraphCloud {
  const ids = Array.from({ length: RECORDS }, (_, i) => `r${i}`);
  const pairs: number[] = [];
  for (let i = 1; i < RECORDS; i++) pairs.push(0, i);
  pairs.push(1, 2);
  return parseGraphCloud({
    space: 's', revision: 'r', members: ['s'], memberRecords: [RECORDS], ids, names: ids,
    types: Array.from({ length: TYPES }, (_, t) => `T${t}`), type: ids.map((_, i) => i % TYPES),
    labels: ['joins'], edges: pairs, edgeLabel: pairs.filter((_, k) => k % 2 === 0).map(() => 0), edgesLeftOut: 0,
  });
}
/** Record i on the x axis, 100 apart, record 0 at the origin. */
const positionsFor = (n: number, step = 100): Float32Array => Float32Array.from({ length: n * 3 }, (_, k) => (k % 3 === 0 ? (k / 3) * step : 0));

/** `#rrggbb` as three channels in [0, 1], read pair by pair. */
const hex = (h: string): number[] => (h.match(/[0-9a-f]{2}/gi) ?? []).map((pair) => parseInt(pair, 16) / 255);

function made(): { rec: GlRecord; gl: WebGL2RenderingContext; c: GraphCloud; pos: Float32Array } {
  const rec = new GlRecord();
  const c = cloud();
  return { rec, gl: fakeGl(rec), c, pos: positionsFor(c.ids.length) };
}

describe('the cloud renderer', () => {
  it('draws one dot per record, sized by its degree and coloured by its type, at its position', () => {
    const { rec, gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.resize(400, 300, 1);
    r.draw(DEFAULT_CAMERA);
    const points = rec.draws.find((d) => d.mode === gl.POINTS);
    expect(points?.count).toBe(RECORDS);
    const size = rec.attribute(gl.POINTS, POINT_ATTRIBUTES.size);
    const colour = rec.attribute(gl.POINTS, POINT_ATTRIBUTES.colour);
    expect(Array.from(rec.attribute(gl.POINTS, POINT_ATTRIBUTES.position))).toEqual(Array.from(pos));
    expect(size[0]).toBeGreaterThan(size[3]);
    for (let i = 0; i < RECORDS; i++) {
      expect(size[i]).toBeCloseTo(dotSize(c.degree[i]), 5);
      const t = c.type[i];
      const want = hex(t < TYPE_PALETTE.length ? TYPE_PALETTE[t] : OTHER_TYPE_COLOUR);
      for (let k = 0; k < 3; k++) expect(colour[i * 3 + k]).toBeCloseTo(want[k], 5);
    }
    expect(TYPE_PALETTE.length).toBeLessThan(TYPES);
  });

  it('sizes a dot by its degree up to a cap: one more edge is a larger dot, a hub past the cap no larger', () => {
    expect(dotSize(2)).toBeGreaterThan(dotSize(1));
    expect(dotSize(1)).toBeGreaterThan(dotSize(0));
    expect(dotSize(5000)).toBe(dotSize(500));
  });

  it('draws one line per edge between its two ends, at the base alpha', () => {
    const { rec, gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.draw(DEFAULT_CAMERA);
    const edges = c.src.length;
    expect(rec.draws.find((d) => d.mode === gl.LINES)?.count).toBe(edges * 2);
    const ends = rec.attribute(gl.LINES, LINE_ATTRIBUTES.position);
    const colour = rec.attribute(gl.LINES, LINE_ATTRIBUTES.colour);
    for (let e = 0; e < edges; e++) {
      expect(Array.from(ends.subarray(e * 6, e * 6 + 3))).toEqual(Array.from(pos.subarray(c.src[e] * 3, c.src[e] * 3 + 3)));
      expect(Array.from(ends.subarray(e * 6 + 3, e * 6 + 6))).toEqual(Array.from(pos.subarray(c.dst[e] * 3, c.dst[e] * 3 + 3)));
      expect(colour[e * 8 + 3]).toBeCloseTo(BASE_EDGE_ALPHA, 5);
      expect(colour[e * 8 + 7]).toBeCloseTo(BASE_EDGE_ALPHA, 5);
    }
    expect(baseEdgeAlpha(edges)).toBeCloseTo(BASE_EDGE_ALPHA, 5);
    expect(baseEdgeAlpha(100_000)).toBeLessThan(BASE_EDGE_ALPHA);
    expect(baseEdgeAlpha(100_000)).toBeGreaterThan(0);
  });

  it('moves dots and lines with new positions, as a streaming layout sends them', () => {
    const { rec, gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    const next = positionsFor(c.ids.length, 7);
    r.setPositions(next);
    r.draw(DEFAULT_CAMERA);
    expect(Array.from(rec.attribute(gl.POINTS, POINT_ATTRIBUTES.position))).toEqual(Array.from(next));
    const ends = rec.attribute(gl.LINES, LINE_ATTRIBUTES.position);
    expect(Array.from(ends.subarray(3, 6))).toEqual(Array.from(next.subarray(c.dst[0] * 3, c.dst[0] * 3 + 3)));
  });

  it('sizes the canvas and the viewport to the view in device pixels on a resize, the pixel ratio capped', () => {
    const { gl, rec, c, pos } = made();
    const canvas = canvasWith(gl);
    const r = createCloudRenderer(canvas, c, pos);
    r.resize(300, 200, 2);
    expect([canvas.width, canvas.height]).toEqual([600, 400]);
    expect(rec.viewports.at(-1)).toEqual([0, 0, 600, 400]);
    r.resize(300, 200, MAX_PIXEL_RATIO + 1);
    expect(rec.viewports.at(-1)).toEqual([0, 0, 300 * MAX_PIXEL_RATIO, 200 * MAX_PIXEL_RATIO]);
  });

  it('picks the dot under the pointer from what it draws', () => {
    const { gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.resize(800, 600, 1);
    const cam: OrbitCamera = { ...DEFAULT_CAMERA, target: [0, 0, 0], distance: 400, theta: 0, phi: Math.PI / 2 };
    expect(r.pick(cam, 400, 300)).toBe(0);
    expect(r.pick(cam, 400, 20)).toBe(-1);
  });

  it('deletes on destroy every buffer, program, shader and vertex array it made, and draws nothing after', () => {
    const { rec, gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.draw(DEFAULT_CAMERA);
    r.destroy();
    expect(rec.made.get('Program')?.length).toBe(2);
    expect(rec.made.get('VertexArray')?.length).toBe(2);
    expect(rec.made.get('Buffer')?.length).toBeGreaterThanOrEqual(6);
    for (const k of KINDS) expect(new Set(rec.deleted.get(k))).toEqual(new Set(rec.made.get(k)));
    const drawn = rec.draws.length;
    r.draw(DEFAULT_CAMERA);
    expect(rec.draws.length).toBe(drawn);
  });

  it('answers a canvas with no WebGL2 with a named error the tab can show', () => {
    const { c, pos } = made();
    let caught: unknown;
    try { createCloudRenderer(canvasWith(null), c, pos); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(WebGl2UnavailableError);
    expect((caught as WebGl2UnavailableError).reason).toBe('no-context');
  });

  it('answers shaders that do not compile with the same named error, and leaves nothing it made behind', () => {
    const { rec, gl, c, pos } = made();
    rec.compiles = false;
    let caught: unknown;
    try { createCloudRenderer(canvasWith(gl), c, pos); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(WebGl2UnavailableError);
    expect((caught as WebGl2UnavailableError).reason).toBe('shader');
    expect(rec.made.get('Shader')?.length).toBeGreaterThan(0);
    for (const k of KINDS) expect(new Set(rec.deleted.get(k))).toEqual(new Set(rec.made.get(k)));
  });
});
