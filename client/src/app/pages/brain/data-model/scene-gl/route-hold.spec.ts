/**
 * Routes refine only when the scene is still (Q-1118, D6 as amended by V6 and mockup rounds 2 and 7; the owner's answer to round 1: "keep rough
 * paths, refine only on idle").
 *
 * Each case is a rule of the design:
 * - a route result that arrives while the camera moves is held: the lines drawn stay as they are;
 * - a route result that arrives while a line is hovered is held, for as long as the hover lasts;
 * - a held result is applied once the scene has been still for 1 s, by a 600 ms crossfade;
 * - a held result is dropped by a search or a filter change, and by a new pick;
 * - under reduced motion the result is applied at once, with no idle wait and no crossfade;
 * - a pass that moves no line more than 1 CSS px is kept as data and not crossfaded.
 *
 * Read through the scene's `snapshot()` (V8; `linesNow` falls back to the unchanged scene's line elements, so the hold's cases fail there on
 * the hold itself: its lines move at once).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { RoutedPlane } from '../../../../core/diagram-layout';
import { FOCUS_MS } from '../look-defaults';
import { lastCallOf } from '../route-steps-harness';
import { PICK, endScene, fakeClock, linesNow, mountGl, pickType, pointerLeave, pointerTo, routedPts, snap, tick, wheel } from './scene-gl.harness.fixture';

const IDLE_MS = 1000, CROSSFADE_MS = 600, FRAME_MS = 16;
/** Long enough for the boxes to land and the first lines to settle. */
const LAND_MS = FOCUS_MS + 1500;

/** Mount with motion, pick, and let the boxes land and the first lines settle; the routing host's call is waiting. */
async function landed(reduced = false) {
  fakeClock();
  const m = mountGl(reduced);
  pickType(m.fixture, PICK);
  await tick(m.fixture, reduced ? FRAME_MS : LAND_MS);
  const call = lastCallOf(m.held);
  return { ...m, call };
}

/** The keys whose drawn points differ between two readings. */
const changed = (a: Map<string, string>, b: Map<string, string>): string[] => [...b].filter(([k, p]) => a.get(k) !== p).map(([k]) => k);

/** The same plane with every route point moved by `d` on both axes. */
function nudged(plane: RoutedPlane, d: number): RoutedPlane {
  const paths = new Map([...plane.paths].map(([k, pts]) => [k, pts.map((p) => ({ ...p, x: p.x + d, y: p.y + d }))] as const));
  return { ...plane, paths } as RoutedPlane;
}

describe('the hold: routes refine only when the scene is still (D6, V6)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('a result that arrives while the camera moves is held; applied after 1 s still, by a 600 ms crossfade', async () => {
    const { fixture, el, call } = await landed();
    const first = routedPts(fixture, el);
    expect(first.size, 'no first lines were drawn before the router answered').toBeGreaterThan(0);
    wheel(el);
    await tick(fixture, FRAME_MS);
    call.step(call.final(), true);
    await tick(fixture, FRAME_MS * 2);
    expect(changed(first, routedPts(fixture, el)), 'a result that arrived while the camera moved was drawn at once').toEqual([]);
    // the camera moves again before the second is up: the hold starts over
    await tick(fixture, IDLE_MS - FRAME_MS * 10);
    wheel(el);
    await tick(fixture, IDLE_MS - FRAME_MS * 4);
    expect(changed(first, routedPts(fixture, el)), 'the held result was drawn before the scene had been still for 1 s').toEqual([]);
    // still for 1 s: the crossfade runs, and has not ended half way through
    await tick(fixture, FRAME_MS * 4 + CROSSFADE_MS / 2);
    const mid = [...linesNow(fixture, el).values()].map((l) => l.motion);
    expect(mid, 'the held result is not crossfaded in once the scene is still').toContain('crossfade');
    await tick(fixture, CROSSFADE_MS);
    expect(changed(first, routedPts(fixture, el)).length, 'the held result was never drawn').toBeGreaterThan(0);
    expect([...linesNow(fixture, el).values()].filter((l) => l.motion !== null), 'a line still moves after the crossfade').toEqual([]);
  });

  it('a result that arrives while a line is hovered is held as long as the hover lasts', async () => {
    const { fixture, el, call } = await landed();
    await tick(fixture, IDLE_MS + FRAME_MS);
    const s = snap(fixture);
    const line = s?.lines.find((l) => l.at !== null && l.route);
    expect(line, 'the scene reports no routed line with a point to hover (snapshot, V8)').toBeDefined();
    pointerTo(el, line!.at![0], line!.at![1]);
    await tick(fixture, FRAME_MS);
    expect(snap(fixture)!.lines.find((l) => l.key === line!.key)?.hover, 'the line under the pointer is not hovered').toBe(true);
    const first = routedPts(fixture, el);
    call.step(call.final(), true);
    await tick(fixture, IDLE_MS * 3);
    expect(changed(first, routedPts(fixture, el)), 'a result that arrived under a hovered line was drawn while the hover lasted').toEqual([]);
    expect(snap(fixture)!.held, 'the result is not reported held under the hover').toBe(true);
    pointerLeave(el);
    await tick(fixture, IDLE_MS + CROSSFADE_MS + FRAME_MS * 4);
    expect(changed(first, routedPts(fixture, el)).length, 'the held result was not drawn after the hover ended and the scene was still').toBeGreaterThan(0);
  });

  it('a search drops the held result: it is never drawn', async () => {
    const { fixture, el, call } = await landed();
    const first = routedPts(fixture, el);
    wheel(el);
    call.step(call.final(), true);
    await tick(fixture, FRAME_MS);
    const heldBefore = snap(fixture)?.held;
    fixture.componentRef.setInput('marked', new Set(['Gate']));
    fixture.componentRef.setInput('current', 'Gate');
    fixture.detectChanges();
    const heldAfter = snap(fixture)?.held;
    await tick(fixture, IDLE_MS * 3);
    expect(changed(first, routedPts(fixture, el)), 'a result dropped by a search was drawn').toEqual([]);
    expect(heldBefore, 'a result that arrived while the camera moved is not held').toBe(true);
    expect(heldAfter, 'a search did not drop the held result').toBe(false);
  });

  it('a filter change drops the held result', async () => {
    const { fixture, el, call } = await landed();
    wheel(el);
    call.step(call.final(), true);
    await tick(fixture, FRAME_MS);
    expect(snap(fixture)?.held, 'a result that arrived while the camera moved is not held').toBe(true);
    fixture.componentRef.setInput('hidden', new Set(['file']));
    fixture.detectChanges();
    expect(snap(fixture)!.held, 'a filter change did not drop the held result').toBe(false);
    await tick(fixture, IDLE_MS * 3);
    expect([...linesNow(fixture, el).values()].filter((l) => l.motion === 'crossfade'), 'a dropped result was crossfaded in').toEqual([]);
  });

  it('a new pick drops the held result', async () => {
    const { fixture, el, call } = await landed();
    wheel(el);
    call.step(call.final(), true);
    await tick(fixture, FRAME_MS);
    expect(snap(fixture)?.held, 'a result that arrived while the camera moved is not held').toBe(true);
    pickType(fixture, 'Gate');
    expect(snap(fixture)!.held, 'a new pick did not drop the held result').toBe(false);
    const old = new Set(call.final().edges.map((e) => e.key));
    for (let t = 0; t < IDLE_MS * 3; t += 100) {
      await tick(fixture, 100);
      const fading = [...linesNow(fixture, el)].filter(([k, l]) => l.motion === 'crossfade' && old.has(k) && !k.split('|').includes('Gate'));
      expect(fading.map(([k]) => k), 'the old pick\'s dropped result was crossfaded in').toEqual([]);
    }
  });

  it('under reduced motion a result is applied at once, camera moving or not, with no crossfade', async () => {
    const { fixture, el, call } = await landed(true);
    const first = routedPts(fixture, el);
    wheel(el);
    call.step(call.final(), true);
    fixture.detectChanges();
    expect(snap(fixture)?.held, 'under reduced motion a result was held (snapshot, V8)').toBe(false);
    expect(changed(first, routedPts(fixture, el)).length, 'under reduced motion the result was not drawn at once').toBeGreaterThan(0);
    expect([...linesNow(fixture, el).values()].filter((l) => l.motion !== null), 'a line moves under reduced motion').toEqual([]);
  });

  it('a pass that moves no line more than 1 CSS px is kept as data and not crossfaded', async () => {
    const { fixture, el, call } = await landed();
    const final = call.final();
    call.step(final, false);
    await tick(fixture, IDLE_MS + CROSSFADE_MS + FRAME_MS * 4);
    const settled = routedPts(fixture, el);
    expect([...settled.values()].length, 'the first pass drew no route').toBeGreaterThan(0);
    // a second pass whose every point moves a tenth of a px: no line moves 1 CSS px
    call.step(nudged(final, 0.1), true);
    const motions: string[] = [];
    for (let t = 0; t < IDLE_MS + CROSSFADE_MS * 2; t += 50) {
      await tick(fixture, 50);
      for (const l of linesNow(fixture, el).values()) if (l.motion) motions.push(l.motion);
    }
    expect(motions, 'a pass that moves no line more than 1 px was animated in').toEqual([]);
    expect(changed(settled, routedPts(fixture, el)), 'a pass that moves no line more than 1 px replaced the drawn lines').toEqual([]);
  });
});
