/**
 * The one-sided plane of the phone view (Q-1060): the selected box in the left column, its neighbours in one column to its right, top to bottom
 * in the order given, routed by the desktop's router (`routeFocusPlane`). The probe that chose it (scratch b432/probe/one-sided.ts) is the model
 * of the y-flows case: every routed line's two ends on a drawn box face, none unrouted, the drawing at most 376 px wide, so its text stays near
 * 11 px on a 374 px phone.
 */
import { describe, it, expect } from 'vitest';
import { YFLOWS_MODEL } from './yflows-model.fixture';
import { COLUMN_LOOK, columnPlane, drawingBounds } from './column-plane';
import { routeFocusPlane } from './focus-plane-routes';
import type { RoutePoint } from './orthogonal-router';
import type { PlaneBox } from './focus-plane';
import { leastGithubMs } from '../../testing/machine-speed';

/** The widest drawing the probe measured on y-flows, px: about 11 px text on a 374 px phone. */
const WIDEST_YFLOWS = 376;
/** Half a pixel: a point this close to a face is on it (the probe's tolerance, after the router's rounding). */
const ON = 0.6;
/** The router spec's own bound for a dense plane (orthogonal-router.spec.ts), ms. */
const DENSE_BOUND_MS = 3000;

const heightsOf = (names: readonly string[]): Map<string, number> => new Map(names.map((n) => [n, COLUMN_LOOK.cardHeight] as const));
const lookOf = { cardWidth: COLUMN_LOOK.cardWidth, gap: COLUMN_LOOK.gap, rowGap: COLUMN_LOOK.rowGap };

/** A point on a face of a box (centre x, y; size w, h): on a left or right face within its height, or on a top or bottom face within its width. */
function onFace(pt: RoutePoint, b: PlaneBox): boolean {
  const dx = Math.abs(pt.x - b.x) - b.w / 2, dy = Math.abs(pt.y - b.y) - b.h / 2;
  return (Math.abs(dx) < ON && dy <= ON) || (Math.abs(dy) < ON && dx <= ON);
}

const PAIRS = YFLOWS_MODEL.pairs.filter(([a, b]) => a !== b);
/** The neighbours of a type in the fixture's own order (most joined first). */
const neighboursOf = (name: string): string[] =>
  YFLOWS_MODEL.names.filter((n) => n !== name && PAIRS.some(([a, b]) => (a === name && b === n) || (b === name && a === n)));

describe('columnPlane: the geometry (Q-1060)', () => {
  const plane = columnPlane({ selected: 'S', neighbours: ['A', 'B', 'C'], heights: new Map([['S', 44], ['A', 30], ['B', 60], ['C', 44]]), ...lookOf });

  it('stands the selected box at the centre, at its own width and height', () => {
    expect(plane.plane.selected).toEqual({ name: 'S', x: 0, y: 0, w: COLUMN_LOOK.cardWidth, h: 44 });
  });

  it('stands the neighbours in the given order in one column a card and a gap to the right, each row a row gap apart, the column centred on 0', () => {
    const [a, b, c] = plane.plane.boxes;
    expect(plane.plane.boxes.map((x) => x.name)).toEqual(['A', 'B', 'C']);
    for (const box of plane.plane.boxes) expect(box.x).toBe(COLUMN_LOOK.cardWidth + COLUMN_LOOK.gap);
    expect(b!.y - b!.h / 2 - (a!.y + a!.h / 2)).toBeCloseTo(COLUMN_LOOK.rowGap);
    expect(c!.y - c!.h / 2 - (b!.y + b!.h / 2)).toBeCloseTo(COLUMN_LOOK.rowGap);
    expect(a!.y - a!.h / 2 + (c!.y + c!.h / 2)).toBeCloseTo(0);
  });

  it('is pure: the same input gives the same plane', () => {
    const again = columnPlane({ selected: 'S', neighbours: ['A', 'B', 'C'], heights: new Map([['S', 44], ['A', 30], ['B', 60], ['C', 44]]), ...lookOf });
    expect(again).toEqual(plane);
  });

  it('throws, naming it, for a box with no height', () => {
    expect(() => columnPlane({ selected: 'S', neighbours: ['A', 'Gone'], heights: new Map([['S', 44], ['A', 44]]), ...lookOf })).toThrow(/Gone/);
    expect(() => columnPlane({ selected: 'Gone', neighbours: [], heights: new Map(), ...lookOf })).toThrow(/Gone/);
  });

  it('a type with no neighbours stands alone: an empty column, no line, and the drawing is its own box', () => {
    const alone = columnPlane({ selected: 'S', neighbours: [], heights: new Map([['S', 44]]), ...lookOf });
    expect(alone.plane.boxes).toEqual([]);
    const r = routeFocusPlane(alone, [['S', 'S']]);
    expect(r.edges).toEqual([]);
    expect(drawingBounds(alone, r.paths.values(), 0)).toEqual({ x: -COLUMN_LOOK.cardWidth / 2, y: -22, width: COLUMN_LOOK.cardWidth, height: 44 });
  });
});

describe('columnPlane on every y-flows type, routed by the desktop router (Q-1060, the probe)', () => {
  let lines = 0, widest = 0;
  for (const name of YFLOWS_MODEL.names) {
    it(`${name}: every line's two ends lie on a drawn box face, none unrouted, the drawing at most ${WIDEST_YFLOWS} px wide`, () => {
      const nbs = neighboursOf(name);
      const p = columnPlane({ selected: name, neighbours: nbs, heights: heightsOf([name, ...nbs]), ...lookOf });
      const r = routeFocusPlane(p, PAIRS);
      const drawn = new Map([p.plane.selected, ...p.plane.boxes].map((b) => [b.name, b] as const));
      expect(r.unrouted).toEqual([]);
      for (const e of r.edges) {
        const P = r.paths.get(e.key)!, A = drawn.get(e.a)!, B = drawn.get(e.b)!;
        expect(onFace(P[0]!, A) || onFace(P[0]!, B), `${e.key} starts off its boxes`).toBe(true);
        expect(onFace(P.at(-1)!, A) || onFace(P.at(-1)!, B), `${e.key} ends off its boxes`).toBe(true);
      }
      // every join of the selection is drawn
      for (const n of nbs) expect(r.paths.has(n < name ? `${n}|${name}` : `${name}|${n}`), `${name} - ${n} has no line`).toBe(true);
      const b = drawingBounds(p, r.paths.values(), 0);
      lines += r.edges.length;
      widest = Math.max(widest, b.width);
      expect(b.width).toBeLessThanOrEqual(WIDEST_YFLOWS);
    });
  }
  it('routes lines on y-flows at all (the loop above ran)', () => {
    expect(lines).toBeGreaterThan(0);
    expect(widest).toBeGreaterThan(0);
  });
});

describe('columnPlane on a dense plane (Q-1060, vet B4, A10, A11)', () => {
  const N = 40;
  const names = ['Hub', ...Array.from({ length: N }, (_, i) => `T-${String(i).padStart(2, '0')}`)];
  const pairs: [string, string][] = [];
  for (let i = 0; i < names.length; i++) for (let j = i + 1; j < names.length; j++) pairs.push([names[i]!, names[j]!]);
  const p = columnPlane({ selected: 'Hub', neighbours: names.slice(1), heights: heightsOf(names), ...lookOf });
  const r = routeFocusPlane(p, pairs);
  const b = drawingBounds(p, r.paths.values(), 8);
  const scale = (374 / b.width) * 12;

  it(`40 neighbours, every pair joined: the drawing (${Math.round(b.width)} x ${Math.round(b.height)} px, 12 px text drawn at ${scale.toFixed(1)} px on a 374 px phone) covers every route point and every box`, () => {
    const inside = (x: number, y: number): boolean => x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height;
    for (const P of r.paths.values()) for (const q of P) expect(inside(q.x, q.y), `(${q.x}, ${q.y}) lies outside the drawing`).toBe(true);
    for (const box of [p.plane.selected, ...p.plane.boxes]) {
      expect(inside(box.x - box.w / 2, box.y - box.h / 2) && inside(box.x + box.w / 2, box.y + box.h / 2), `${box.name} is cut`).toBe(true);
    }
    expect(r.edges.length + r.unrouted.length).toBe(pairs.length);
  });

  it(`a hub of 60 neighbours is planed and routed within ${DENSE_BOUND_MS} ms (the least of five passes)`, () => {
    const hub = ['Hub', ...Array.from({ length: 60 }, (_, i) => `H-${String(i).padStart(2, '0')}`)];
    const spokes = hub.slice(1).map((n) => ['Hub', n] as const);
    const { result, ms } = leastGithubMs(() => routeFocusPlane(columnPlane({ selected: 'Hub', neighbours: hub.slice(1), heights: heightsOf(hub), ...lookOf }), spokes));
    expect(result.unrouted).toEqual([]);
    expect(result.edges).toHaveLength(60);
    expect(ms).toBeLessThanOrEqual(DENSE_BOUND_MS);
    // a hub's spokes only join it: the drawing stays two columns wide however tall, so its text is drawn as large as on y-flows (review 1060 #5)
    const hubPlane = columnPlane({ selected: 'Hub', neighbours: hub.slice(1), heights: heightsOf(hub), ...lookOf });
    const width = drawingBounds(hubPlane, result.paths.values(), 0).width;
    expect(width, `the 60-spoke drawing is ${width} px wide; 12 px text would draw at ${((374 / width) * 12).toFixed(1)} px`).toBeLessThanOrEqual(WIDEST_YFLOWS);
  }, 60_000); // five passes near the limit on a slow machine
});
