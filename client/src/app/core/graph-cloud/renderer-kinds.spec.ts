/**
 * The colour of each kind of dot (bundle-443): a fact, a chrono entry and a file are drawn in their kind's colour from `kind-palette.ts`
 * (`KIND_HEX`, which `kind-palette.spec.ts` holds equal to the stylesheet's tokens), an entity in its type's. Apart from `renderer.spec.ts` so that
 * the palette module, which this imports, cannot take that file's other cases down with it.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_CAMERA } from './camera';
import { KIND_HEX } from '../kind-palette';
import { TYPE_PALETTE, createCloudRenderer, type CloudCanvas } from './renderer';
import { POINT_ATTRIBUTES } from './shaders';
import { GlRecord, fakeGl } from './fake-webgl2.fixture';
import { kindsCloudOf, type KindsGraph } from './synthetic-cloud.fixture';

/** `#rrggbb` as three channels in [0, 1]. */
const hex = (h: string): number[] => (h.match(/[0-9a-f]{2}/gi) ?? []).map((pair) => parseInt(pair, 16) / 255);

/** Entities e0 to e2, facts f0 and f1, a chrono entry c0, a file x0, each non-entity linked to an entity. */
const MIX: KindsGraph = {
  records: [
    { id: 'e0', kind: 'entity' }, { id: 'e1', kind: 'entity' }, { id: 'e2', kind: 'entity' },
    { id: 'f0', kind: 'fact' }, { id: 'f1', kind: 'fact' }, { id: 'c0', kind: 'chrono' }, { id: 'x0', kind: 'file' },
  ],
  edges: [[0, 1], [1, 2]],
  links: [[3, 0], [4, 1], [5, 2], [6, 0], [4, 2]],
};

describe('the colour of each kind of dot (bundle-443)', () => {
  it('colours a fact, a chrono entry and a file by their kind and an entity by its type', () => {
    const rec = new GlRecord(), gl = fakeGl(rec);
    const cloud = kindsCloudOf(MIX);
    const canvas: CloudCanvas = { width: 0, height: 0, getContext: () => gl };
    createCloudRenderer(canvas, cloud, Float32Array.from({ length: cloud.ids.length * 3 }, (_, k) => (k % 3 === 0 ? (k / 3) * 100 : 0))).draw(DEFAULT_CAMERA);
    const colour = rec.attribute(gl.POINTS, POINT_ATTRIBUTES.colour);
    const rgb = (i: number): number[] => [0, 1, 2].map((k) => colour[i * 3 + k]);
    const near = (got: number[], want: number[], what: string): void => got.forEach((v, k) => expect(v, what).toBeCloseTo(want[k], 5));
    near(rgb(0), hex(TYPE_PALETTE[cloud.type[0]]), 'an entity keeps its type colour');
    near(rgb(3), hex(KIND_HEX[1] ?? ''), 'a fact is the fact colour');
    near(rgb(4), hex(KIND_HEX[1] ?? ''), 'every fact is');
    near(rgb(5), hex(KIND_HEX[2] ?? ''), 'a chrono entry is the chrono colour');
    near(rgb(6), hex(KIND_HEX[3] ?? ''), 'a file is the file colour');
  });
});
