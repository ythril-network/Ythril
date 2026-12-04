/**
 * The kind boxes are placed after the types, as the green-lit mockup places them (D-96, row C2): the types stand where the layout engine puts the
 * types alone, so a kind of record linking to a type never moves a type; each kind box then stands clear of every box placed before it.
 */
import { describe, it, expect } from 'vitest';
import { placeTypes3d } from '../../../core/diagram-layout';
import { sceneModelOf } from './er-scene-model';
import { cloudOf, placeScene } from './scene-geometry';
import { yflowsErModel } from './er-model.fixture';
import { BOX_W, LOOK } from './look-defaults';

/** The engine keeps two centres at least 1.4 card widths apart; a kind box keeps the same distance from every box placed before it. */
const MIN_APART = 1.4 * BOX_W;

describe('placeScene', () => {
  it('places the types as the engine places the types alone, and each kind box clear of every box before it', () => {
    const scene = sceneModelOf(yflowsErModel());
    const home = placeScene(scene);
    const types = cloudOf(scene).filter((n) => n.kind !== 'kind');
    const typeIds = new Set(types.map((n) => n.id));
    const alone = placeTypes3d({
      names: types.map((n) => n.id),
      pairs: scene.pairs.filter((p) => !p.self && typeIds.has(p.a) && typeIds.has(p.b)).map((p) => [p.a, p.b] as const),
      heights: types.map((n) => n.height),
    }, { cardWidth: BOX_W });
    types.forEach((n, i) => {
      const got = home.get(n.id)!;
      alone[i]!.forEach((v, k) => expect(got[k], `${n.id} moved because of a kind box`).toBeCloseTo(v * LOOK.spread, 6));
    });
    const kinds = cloudOf(scene).filter((n) => n.kind === 'kind');
    expect(kinds.length).toBeGreaterThan(0);
    const placed = types.map((n) => home.get(n.id)!);
    for (const k of kinds) {
      const p = home.get(k.id)!;
      for (const q of placed) expect(Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) / LOOK.spread, `${k.id} stands on a box`).toBeGreaterThanOrEqual(MIN_APART - 1e-6);
      placed.push(p);
    }
  });
});
