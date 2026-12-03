/**
 * The focus plane of the Data model tab (Q-1047): selecting a type or a pair pulls its neighbours onto a plane facing the camera, mirror-symmetric
 * about the selection, a pair side by side and centred, the second ring pushed back by half of the others' push.
 *
 * Asserted on y-flows, as the ticket names them: Phase (the hub), Flow, and the pair Gate / Check-Item; on each the mirror symmetry, the margin
 * around the plane as drawn in perspective, and that no two boxes of the plane overlap.
 */
import { describe, expect, it } from 'vitest';
import { DEFAULT_FOCUS_LOOK, focusPlane, type FocusInput, type FocusPlan, type FocusSelection, type PlaneBox } from './focus-plane';
import { placeTypes3d, rotateToView, type Vec3 } from './placement-3d';
import { syntheticModel } from './synthetic-model.fixture';
import { YFLOWS_MODEL } from './yflows-model.fixture';

const CARD = 208;
const VIEW = { width: 1280, height: 720 };
const MARGIN = 8; // per cent of the view, the look's default
const DEPTH = 24; // px, the look's default box depth
const placed = placeTypes3d(YFLOWS_MODEL, { cardWidth: CARD });
const homes = new Map(YFLOWS_MODEL.names.map((n, i) => [n, placed[i]] as const));
const heights = new Map(YFLOWS_MODEL.names.map((n, i) => [n, YFLOWS_MODEL.heights[i]] as const));
const input = (selection: FocusSelection, look?: FocusInput['look']): FocusInput => ({ homes, heights, pairs: YFLOWS_MODEL.pairs, selection, view: VIEW, look, cardWidth: CARD });

/** The types joined to any of `core`, read from the fixture's pairs, not from the module. */
const joinedTo = (core: string[]): string[] => {
  const s = new Set<string>();
  for (const [a, b] of YFLOWS_MODEL.pairs) if (a !== b) { if (core.includes(a)) s.add(b); if (core.includes(b)) s.add(a); }
  for (const c of core) s.delete(c);
  return [...s].sort();
};
const overlaps = (p: PlaneBox, q: PlaneBox): boolean =>
  Math.min(p.x + p.w / 2, q.x + q.w / 2) - Math.max(p.x - p.w / 2, q.x - q.w / 2) > 0.01 &&
  Math.min(p.y + p.h / 2, q.y + q.h / 2) - Math.max(p.y - p.h / 2, q.y - q.h / 2) > 0.01;

/** The drawn extent, in px from the view's centre, of a box centred at view point v with half sizes (hw, hh, hd), in perspective at the plan's zoom. */
function extent(plan: FocusPlan, v: Vec3, hw: number, hh: number, hd: number) {
  const D = plan.distance, persp = (z: number) => D / (D - Math.min(z, 0.92 * D));
  let x = 0, y0 = 0, y1 = 0;
  for (const sx of [-1, 1]) for (const sy of [-1, 1]) for (const sz of [-1, 1]) {
    const s = persp(v[2] + sz * hd) * plan.zoom, px = (v[0] + sx * hw) * s, py = (v[1] + sy * hh) * s;
    x = Math.max(x, Math.abs(px)); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
  }
  return { x, y0, y1 };
}

const CASES: [string, FocusSelection, string[]][] = [
  ['Phase', { kind: 'type', name: 'Phase' }, ['Phase']],
  ['Flow', { kind: 'type', name: 'Flow' }, ['Flow']],
  ['the pair Gate / Check-Item', { kind: 'pair', a: 'Gate', b: 'Check-Item' }, ['Gate', 'Check-Item']],
];

describe('focusPlane, selections it cannot stand on a plane', () => {
  it('refuses a pair of a type with itself: one box cannot stand on the plane twice', () => {
    expect(() => focusPlane(input({ kind: 'pair', a: 'Phase', b: 'Phase' }))).toThrow(/two different types/);
  });
});

describe('focusPlane, how far the plane stands in front of the selected type', () => {
  const FARTHEST = 12, SYNTHETIC_TYPES = 300, SYNTHETIC_PAIRS = 600;
  const normOf = (p: Vec3) => Math.hypot(p[0], p[1], p[2]);
  const gapOf = (plan: FocusPlan) => plan.plane.z - plan.plane.origin[2];
  const FORWARD = DEFAULT_FOCUS_LOOK.focusForward;

  it('is the look\'s forward distance for every y-flows type, so no selected type is ever in front of its plane', () => {
    const gaps = YFLOWS_MODEL.names.map((n) => gapOf(focusPlane(input({ kind: 'type', name: n }))));
    console.log(`y-flows: plane in front of the selected type by ${Math.min(...gaps).toFixed(3)} to ${Math.max(...gaps).toFixed(3)} px, the look says ${FORWARD}`);
    for (const g of gaps) expect(g).toBeCloseTo(FORWARD, 6);
  });

  it(`is that distance for the ${FARTHEST} types farthest from the middle of a ${SYNTHETIC_TYPES}-type model`, () => {
    const model = syntheticModel(SYNTHETIC_TYPES, SYNTHETIC_PAIRS), P = placeTypes3d(model, { cardWidth: CARD });
    const big = new Map(model.names.map((n, i) => [n, P[i]] as const)), tall = new Map(model.names.map((n, i) => [n, model.heights[i]] as const));
    const far = model.names.map((n, i) => ({ n, d: normOf(P[i]) })).sort((a, b) => b.d - a.d).slice(0, FARTHEST);
    const gaps = far.map(({ n }) => gapOf(focusPlane({ homes: big, heights: tall, pairs: model.pairs, selection: { kind: 'type', name: n }, view: VIEW, cardWidth: CARD })));
    console.log(`${SYNTHETIC_TYPES} types: the farthest ${far[0].d.toFixed(0)} px from the middle, plane in front of its selected type by ${Math.min(...gaps).toFixed(3)} to ${Math.max(...gaps).toFixed(3)} px`);
    for (const g of gaps) expect(g).toBeCloseTo(FORWARD, 6);
  });
});

describe('focusPlane', () => {
  for (const [label, selection, core] of CASES) {
    describe(label, () => {
      const plan = focusPlane(input(selection));
      const nbBoxes = plan.plane.boxes.filter((b) => !core.includes(b.name));
      const view = (n: string) => rotateToView(plan.positions.get(n)!, plan.camera.turn, plan.camera.tilt);
      const home = (n: string) => rotateToView(homes.get(n)!, plan.camera.turn, plan.camera.tilt);

      it('puts exactly the joined types on the plane, at one depth, and keeps a selected type where it was', () => {
        expect([...plan.neighbours].sort()).toEqual(joinedTo(core));
        expect(nbBoxes.map((b) => b.name).sort()).toEqual(joinedTo(core));
        for (const n of plan.neighbours) expect(view(n)[2]).toBeCloseTo(plan.plane.z, 6);
        if (selection.kind === 'type') expect(plan.positions.get(selection.name)).toEqual(homes.get(selection.name));
      });

      it('is mirror-symmetric about the selection: as many left as right, each column mirrored above and below, an odd inner column level with it', () => {
        const left = nbBoxes.filter((b) => b.x < 0), right = nbBoxes.filter((b) => b.x > 0);
        expect(left.length + right.length).toBe(nbBoxes.length);
        expect(Math.abs(left.length - right.length)).toBeLessThanOrEqual(1);
        const cols = new Map<number, number[]>();
        for (const b of nbBoxes) { const k = Math.round(b.x); (cols.get(k) ?? cols.set(k, []).get(k)!).push(b.y); }
        let unmirrored = 0;
        for (const ys of cols.values()) { ys.sort((a, b) => a - b); ys.forEach((y, i) => { if (Math.abs(y + ys[ys.length - 1 - i]) > 0.01) unmirrored++; }); }
        expect(unmirrored).toBe(0);
        for (const side of [left, right]) {
          if (!side.length) continue;
          const innerX = Math.min(...side.map((b) => Math.abs(b.x))), inner = side.filter((b) => Math.abs(Math.abs(b.x) - innerX) < 0.01);
          if (inner.length % 2 === 1) expect(inner.some((b) => Math.abs(b.y) < 0.01)).toBe(true);
        }
        if (left.length && right.length) {
          expect(Math.min(...left.map((b) => -b.x))).toBeCloseTo(Math.min(...right.map((b) => b.x)), 6);
        }
        console.log(`${label}: ${left.length} neighbours left, ${right.length} right, ${cols.size} columns, ${unmirrored} unmirrored`);
      });

      if (selection.kind === 'pair') {
        it('stands the pair side by side on the plane, centred on the selection', () => {
          const pair = plan.plane.boxes.filter((b) => core.includes(b.name));
          expect(pair.map((b) => b.name).sort()).toEqual([...core].sort());
          expect(pair.every((b) => Math.abs(b.y) < 1e-9)).toBe(true);
          expect(pair[0].x + pair[1].x).toBeCloseTo(0, 9);
          expect(Math.abs(pair[0].x - pair[1].x)).toBeGreaterThanOrEqual(pair[0].w);
          expect(plan.plane.selected).toBeNull();
          for (const n of core) expect(view(n)[2]).toBeCloseTo(plan.plane.z, 6);
        });
      }

      it('no two boxes of the plane overlap, the selected box included', () => {
        const all = [...plan.plane.boxes, ...(plan.plane.selected ? [plan.plane.selected] : [])];
        let n = 0;
        for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) if (overlaps(all[i], all[j])) n++;
        expect(all.length).toBeGreaterThan(2);
        expect(n).toBe(0);
      });

      it(`leaves ${MARGIN}% of the view free on every side of the plane as drawn`, () => {
        const mx = (MARGIN / 100) * VIEW.width, my = (MARGIN / 100) * VIEW.height;
        let ex = 0, ey0 = 0, ey1 = 0;
        const add = (e: { x: number; y0: number; y1: number }) => { ex = Math.max(ex, e.x); ey0 = Math.min(ey0, e.y0); ey1 = Math.max(ey1, e.y1); };
        const s = plan.plane.scale, ss = plan.plane.selectedScale;
        for (const n of [...plan.neighbours, ...(selection.kind === 'pair' ? core : [])]) add(extent(plan, view(n), (CARD / 2) * s, (heights.get(n)! / 2) * s, (DEPTH / 2) * s));
        if (selection.kind === 'type') add(extent(plan, view(selection.name), (CARD / 2) * ss, (heights.get(selection.name)! / 2) * ss, (DEPTH / 2) * ss));
        console.log(`${label}: zoom ${plan.zoom.toFixed(3)}, free left/right ${(VIEW.width / 2 - ex).toFixed(0)} of ${mx.toFixed(0)} px, top ${(VIEW.height / 2 + ey0).toFixed(0)}, bottom ${(VIEW.height / 2 - ey1).toFixed(0)} of ${my.toFixed(0)} px`);
        expect(plan.zoom).toBeGreaterThan(0.05);
        expect(VIEW.width / 2 - ex).toBeGreaterThanOrEqual(mx);
        expect(VIEW.height / 2 + ey0).toBeGreaterThanOrEqual(my);
        expect(VIEW.height / 2 - ey1).toBeGreaterThanOrEqual(my);
      });

      it('pushes the second ring back by half of the others push, the others farther, each ring behind the one in front', () => {
        const push = 400, p = focusPlane(input(selection, { focusPush: push }));
        const v = (n: string) => rotateToView(p.positions.get(n)!, p.camera.turn, p.camera.tilt);
        const nb = new Set([...p.neighbours, ...core]);
        const ring = p.secondRing, rest = [...homes.keys()].filter((n) => !nb.has(n) && !ring.includes(n));
        expect([...ring].sort()).toEqual(joinedTo([...p.neighbours]).filter((n) => !nb.has(n)));
        const pushed = (n: string) => home(n)[2] - v(n)[2];
        for (const n of [...ring, ...rest]) { expect(v(n)[0]).toBeCloseTo(home(n)[0], 6); expect(v(n)[1]).toBeCloseTo(home(n)[1], 6); }
        const ringPush = ring.map(pushed), restPush = rest.map(pushed);
        console.log(`${label}: second ring ${ring.length} boxes pushed ${Math.min(...ringPush).toFixed(1)} px at least, the other ${rest.length} ${rest.length ? Math.min(...restPush).toFixed(1) : '-'} px at least`);
        expect(ring.length).toBeGreaterThan(0);
        expect(ringPush.every((d) => d >= push / 2 - 1e-6)).toBe(true);
        expect(Math.min(...ringPush)).toBeCloseTo(push / 2, 6);
        expect(restPush.every((d) => d >= push - 1e-6)).toBe(true);
        expect(ring.every((n) => v(n)[2] < p.plane.z)).toBe(true);
        if (rest.length) expect(Math.max(...rest.map((n) => v(n)[2]))).toBeLessThan(Math.min(...ring.map((n) => v(n)[2])));
      });

      it('gives the same plan on every run', () => {
        const again = focusPlane(input(selection));
        expect(again.plane).toEqual(plan.plane);
        expect([...again.positions]).toEqual([...plan.positions]);
      });
    });
  }
});
