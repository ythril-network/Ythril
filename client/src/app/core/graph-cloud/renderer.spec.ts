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
  BASE_EDGE_ALPHA, HOVER_MIN_ALPHA, MAX_PIXEL_RATIO, OTHER_TYPE_COLOUR, TYPE_PALETTE, WebGl2UnavailableError, baseEdgeAlpha, createCloudRenderer, dotSize,
  type CloudCanvas,
} from './renderer';
import { LINE_ATTRIBUTES, POINT_ATTRIBUTES, POINT_VERTEX_SHADER } from './shaders';
import { projectDots } from './pick';
import { kindsCloudOf, type KindsGraph } from './synthetic-cloud.fixture';

import { GL_KINDS as KINDS, GlRecord, fakeGl } from './fake-webgl2.fixture';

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

  it('draws dots and lines at the alphas a pick sets, and no longer picks a faded dot (Q-1076)', () => {
    const { rec, gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.resize(800, 600, 1);
    const FADED = 0.05, LIT = 0.75;
    const dots = new Float32Array(RECORDS).fill(FADED);
    dots[1] = 1;
    const edges = new Float32Array(c.src.length).fill(FADED);
    edges[0] = LIT;
    r.setAlpha(dots, edges);
    r.draw(DEFAULT_CAMERA);
    expect(Array.from(rec.attribute(gl.POINTS, POINT_ATTRIBUTES.alpha))).toEqual(Array.from(dots));
    const colour = rec.attribute(gl.LINES, LINE_ATTRIBUTES.colour);
    for (let e = 0; e < c.src.length; e++) {
      expect(colour[e * 8 + 3]).toBeCloseTo(edges[e], 5);
      expect(colour[e * 8 + 7]).toBeCloseTo(edges[e], 5);
    }
    const cam: OrbitCamera = { ...DEFAULT_CAMERA, target: [0, 0, 0], distance: 400, theta: 0, phi: Math.PI / 2 };
    expect(r.pick(cam, 400, 300), 'the hub under the pointer is faded, and nothing opaque is within reach of it: a click on it moves the pick').toBe(0);
    dots[0] = 0;
    r.setAlpha(dots, edges);
    expect(r.pick(cam, 400, 300), 'a dot drawn at no alpha is not there').toBe(-1);
  });

  // Pre-ship lens sweep, T3: with Direction on, a line fades in from its start at the cue's share of its alpha and is brightest at its end.
  it('draws a directed line from a*0.12 at its start to min(1, a*1.9+0.04) at its end, and an undirected one at a throughout (r2)', () => {
    const { rec, gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.resize(800, 600, 1);
    const dots = new Float32Array(RECORDS).fill(1);
    const edges = new Float32Array(c.src.length).fill(0);
    edges[0] = 0.5; edges[1] = 0.9; edges[2] = 0.2;
    const from = Float32Array.from(edges, (a) => (a > 0 ? a * 0.12 : 0)), to = Float32Array.from(edges, (a) => (a > 0 ? Math.min(1, a * 1.9 + 0.04) : 0));
    r.setAlpha(dots, edges, { from, to });
    r.draw(DEFAULT_CAMERA);
    const colour = rec.attribute(gl.LINES, LINE_ATTRIBUTES.colour);
    for (let e = 0; e < 3; e++) {
      expect(colour[e * 8 + 3], `line ${e} starts at a*0.12`).toBeCloseTo(edges[e] * 0.12, 5);
      expect(colour[e * 8 + 7], `line ${e} ends at min(1, a*1.9+0.04)`).toBeCloseTo(Math.min(1, edges[e] * 1.9 + 0.04), 5);
    }
    expect(colour[1 * 8 + 7], 'a bright line is held at 1 at its end').toBe(1);
    expect(colour[5 * 8 + 3], 'a line of no alpha is no brighter at either end').toBe(0);
    expect(colour[5 * 8 + 7]).toBe(0);
    r.setAlpha(dots, edges);
    const plain = rec.attribute(gl.LINES, LINE_ATTRIBUTES.colour);
    expect([plain[3], plain[7]], 'with no direction both ends are the line\'s alpha').toEqual([edges[0], edges[0]]);
  });

  it('draws the picked and the hovered dot in the accent colour and larger, and puts them back (mockup C)', () => {
    const { rec, gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.resize(800, 600, 1);
    r.draw(DEFAULT_CAMERA);
    const colours = (): number[] => Array.from(rec.attribute(gl.POINTS, POINT_ATTRIBUTES.colour));
    const sizes = (): number[] => Array.from(rec.attribute(gl.POINTS, POINT_ATTRIBUTES.size));
    const base = colours(), baseSizes = sizes();
    r.setEmphasis(3, 5);
    const lit = colours(), litSizes = sizes();
    const accent = (i: number): number[] => [0, 1, 2].map((channel) => lit[i * 3 + channel]);
    expect(accent(3)).toEqual(accent(5));
    expect(accent(3)).not.toEqual(base.slice(9, 12));
    expect(litSizes[3]).toBeGreaterThan(baseSizes[3]);
    expect(litSizes[5]).toBeGreaterThan(baseSizes[5]);
    expect(lit.slice(0, 9), 'every other dot keeps its type colour').toEqual(base.slice(0, 9));
    expect(litSizes[4]).toBe(baseSizes[4]);
    r.setEmphasis(-1, -1);
    expect(colours()).toEqual(base);
    expect(sizes()).toEqual(baseSizes);
  });

  // bundle-441 (R15, guard G3): a dot a filter hides is drawn at no alpha; hovering where it stands must not lift it into view
  it('a hovered dot drawn at no alpha is not lifted out of it, where a faded one is', () => {
    const { rec, gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.resize(800, 600, 1);
    const HIDDEN = 5, FADED_DOT = 6, FADED = 0.05;
    const dots = new Float32Array(RECORDS).fill(1);
    dots[HIDDEN] = 0;
    dots[FADED_DOT] = FADED;
    r.setAlpha(dots, new Float32Array(c.src.length).fill(FADED));
    r.draw(DEFAULT_CAMERA);
    const alphaOf = (i: number): number => rec.attribute(gl.POINTS, POINT_ATTRIBUTES.alpha)[i];
    r.setEmphasis(-1, HIDDEN);
    expect(alphaOf(HIDDEN), 'a hidden dot under the pointer stays hidden').toBe(0);
    r.setEmphasis(-1, FADED_DOT);
    expect(alphaOf(FADED_DOT), 'a faded dot under the pointer is lifted').toBeGreaterThanOrEqual(Math.fround(HOVER_MIN_ALPHA));
    expect(alphaOf(HIDDEN)).toBe(0);
  });

  it('projects every dot as it draws it, for the labels', () => {
    const { gl, c, pos } = made();
    const r = createCloudRenderer(canvasWith(gl), c, pos);
    r.resize(800, 600, 1);
    const sizes = Float32Array.from(c.degree, (d) => dotSize(d));
    expect(Array.from(r.project(DEFAULT_CAMERA))).toEqual(Array.from(projectDots(pos, sizes, DEFAULT_CAMERA, 800, 600)));
  });

  describe('the shape and colour of each kind (bundle-443)', () => {
    /** Seven records: entities e0 to e2, facts f0 and f1, a chrono entry c0, a file x0; five links, one from each non-entity to an entity and one more from f1. */
    const MIX: KindsGraph = {
      records: [
        { id: 'e0', kind: 'entity' }, { id: 'e1', kind: 'entity' }, { id: 'e2', kind: 'entity' },
        { id: 'f0', kind: 'fact' }, { id: 'f1', kind: 'fact' }, { id: 'c0', kind: 'chrono' }, { id: 'x0', kind: 'file' },
      ],
      edges: [[0, 1], [1, 2]],
      links: [[3, 0], [4, 1], [5, 2], [6, 0], [4, 2]],
    };
    const mixMade = (): { rec: GlRecord; gl: WebGL2RenderingContext; c: GraphCloud; pos: Float32Array } => {
      const rec = new GlRecord();
      const c = kindsCloudOf(MIX);
      return { rec, gl: fakeGl(rec), c, pos: positionsFor(c.ids.length) };
    };

    it('gives every dot a shape attribute that holds its record\'s kind: 0 entity, 1 fact, 2 chrono, 3 file', () => {
      const { rec, gl, c, pos } = mixMade();
      const r = createCloudRenderer(canvasWith(gl), c, pos);
      r.draw(DEFAULT_CAMERA);
      const shape = rec.attribute(gl.POINTS, POINT_ATTRIBUTES.shape);
      expect(Array.from(shape)).toEqual([0, 0, 0, 1, 1, 2, 3]);
    });

    it('gives a cloud of the old shape, entities only, the shape 0 for every dot', () => {
      const { rec, gl, c, pos } = made();
      const r = createCloudRenderer(canvasWith(gl), c, pos);
      r.draw(DEFAULT_CAMERA);
      const shape = rec.attribute(gl.POINTS, POINT_ATTRIBUTES.shape);
      expect(shape).toHaveLength(RECORDS);
      expect(Array.from(shape).every((s) => s === 0)).toBe(true);
    });

    it('declares the shape in the dot shader at the location the renderer binds it to', () => {
      expect(POINT_VERTEX_SHADER).toMatch(new RegExp(`layout\\(location=${POINT_ATTRIBUTES.shape}\\)\\s*in\\s+float\\s+a_shape`));
    });

    it('puts a picked or hovered non-entity dot back in its kind colour, and keeps its shape throughout', () => {
      const { rec, gl, c, pos } = mixMade();
      const r = createCloudRenderer(canvasWith(gl), c, pos);
      r.draw(DEFAULT_CAMERA);
      const colours = (): number[] => Array.from(rec.attribute(gl.POINTS, POINT_ATTRIBUTES.colour));
      const base = colours();
      r.setEmphasis(5, 6);
      expect(colours().slice(15, 21), 'the picked and the hovered dot are drawn in the accent').not.toEqual(base.slice(15, 21));
      expect(Array.from(rec.attribute(gl.POINTS, POINT_ATTRIBUTES.shape))).toEqual([0, 0, 0, 1, 1, 2, 3]);
      r.setEmphasis(-1, -1);
      expect(colours()).toEqual(base);
    });

    it('draws a link as a line like an edge: one line per edge and per link, between the positions of its two ends', () => {
      const { rec, gl, c, pos } = mixMade();
      createCloudRenderer(canvasWith(gl), c, pos).draw(DEFAULT_CAMERA);
      expect(c.src, 'two edges and five links').toHaveLength(7);
      expect(rec.draws.find((d) => d.mode === gl.LINES)?.count).toBe(7 * 2);
      const ends = rec.attribute(gl.LINES, LINE_ATTRIBUTES.position);
      const link = 2;
      expect(Array.from(ends.subarray(link * 6, link * 6 + 3))).toEqual(Array.from(pos.subarray(c.src[link] * 3, c.src[link] * 3 + 3)));
      expect(c.ids[c.src[link]], 'the first link starts at the fact').toBe('f0');
    });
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
