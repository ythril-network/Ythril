/**
 * The 3D placement of the Data model tab (Q-1046): types, pairs and card heights go in, one centre per type comes out, the same on every run.
 *
 * Each number below is a clause of the ticket's doneWhen: on the y-flows model (31 types, 55 pairs) and a 120-type synthetic model the
 * spread on each axis is at least 0.6 of the largest, no two centres are closer than 1.4 card widths, the mean distance of joined types is at
 * most 0.7 of that of unjoined ones, and two runs give the same output; 300 types and 600 pairs place in at most 1 s.
 */
import { describe, expect, it, vi } from 'vitest';
import { placeTypes3d, type Vec3 } from './placement-3d';
import { YFLOWS_MODEL, type DiagramModelFixture } from './yflows-model.fixture';
import { syntheticModel } from './synthetic-model.fixture';

const CARD = 208;

function measure(model: DiagramModelFixture, P: readonly Vec3[]) {
  const n = P.length;
  const c = [0, 1, 2].map((k) => P.reduce((a, p) => a + p[k], 0) / n);
  const sd = [0, 1, 2].map((k) => Math.sqrt(P.reduce((a, p) => a + (p[k] - c[k]) ** 2, 0) / n));
  const d = (a: Vec3, b: Vec3) => Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
  const idx = new Map(model.names.map((x, i) => [x, i]));
  const joined = new Set(model.pairs.filter(([a, b]) => a !== b).map(([a, b]) => `${Math.min(idx.get(a)!, idx.get(b)!)}|${Math.max(idx.get(a)!, idx.get(b)!)}`));
  let minD = Infinity, js = 0, jn = 0, us = 0, un = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
    const v = d(P[i], P[j]);
    minD = Math.min(minD, v);
    if (joined.has(`${i}|${j}`)) { js += v; jn++; } else { us += v; un++; }
  }
  return { spreadRatio: Math.min(...sd) / Math.max(...sd), sd, minWidths: minD / CARD, joinedRatio: js / jn / (us / un), jn, un };
}

const MODELS: [string, DiagramModelFixture][] = [
  ['y-flows (31 types, 55 pairs)', YFLOWS_MODEL],
  ['synthetic (120 types)', syntheticModel(120, 240)],
];

describe('placeTypes3d', () => {
  it('the y-flows fixture is a model the placement reads: distinct names, every pair between two of them, a positive card height per type', () => {
    const known = new Set(YFLOWS_MODEL.names);
    expect(known.size).toBe(YFLOWS_MODEL.names.length);
    expect(YFLOWS_MODEL.pairs.every(([a, b]) => known.has(a) && known.has(b))).toBe(true);
    expect(YFLOWS_MODEL.heights.length).toBe(YFLOWS_MODEL.names.length);
    expect(YFLOWS_MODEL.heights.every((h) => h > 0)).toBe(true);
    expect(placeTypes3d(YFLOWS_MODEL, { cardWidth: CARD })).toHaveLength(YFLOWS_MODEL.names.length);
  });

  for (const [label, model] of MODELS) {
    describe(label, () => {
      const P = placeTypes3d(model, { cardWidth: CARD });
      const m = measure(model, P);

      it('gives one finite centre per type', () => {
        expect(P.length).toBe(model.names.length);
        expect(P.every((p) => p.length === 3 && p.every(Number.isFinite))).toBe(true);
      });

      it('fills a volume: the spread on each axis is at least 0.6 of the largest', () => {
        console.log(`${label}: spread per axis ${m.sd.map((s) => s.toFixed(0)).join(' / ')}, smallest / largest ${m.spreadRatio.toFixed(3)}`);
        expect(m.spreadRatio).toBeGreaterThanOrEqual(0.6);
      });

      it('no two centres are closer than 1.4 card widths', () => {
        console.log(`${label}: nearest two centres ${m.minWidths.toFixed(3)} card widths apart`);
        expect(m.minWidths).toBeGreaterThanOrEqual(1.4);
      });

      it('joined types stand closer: mean joined distance at most 0.7 of the mean unjoined', () => {
        console.log(`${label}: mean joined / mean unjoined ${m.joinedRatio.toFixed(3)} (${m.jn} joined, ${m.un} unjoined pairs of centres)`);
        expect(m.jn).toBeGreaterThan(0);
        expect(m.joinedRatio).toBeLessThanOrEqual(0.7);
      });

      it('places the same way on every run, and draws no random number', () => {
        const random = vi.spyOn(Math, 'random');
        try {
          const again = placeTypes3d(model, { cardWidth: CARD });
          expect(again).toEqual(P);
          expect(random).not.toHaveBeenCalled();
        } finally {
          random.mockRestore();
        }
      });
    });
  }

  it('places 300 types and 600 pairs in at most 1 s (a miss is tried once more before it counts)', () => {
    const big = syntheticModel(300, 600);
    const timeOnce = () => {
      const t0 = performance.now();
      const P = placeTypes3d(big, { cardWidth: CARD });
      const ms = performance.now() - t0;
      expect(P.length).toBe(300);
      return ms;
    };
    let ms = timeOnce();
    if (ms > 1000) { console.log(`300 types: first run ${ms.toFixed(0)} ms over the 1 s bound, tried once more`); ms = timeOnce(); }
    console.log(`300 types, 600 pairs: placed in ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThanOrEqual(1000);
  });
});
