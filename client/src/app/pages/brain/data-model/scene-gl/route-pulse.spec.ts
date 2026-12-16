/**
 * The pulse, and no hairline (Q-1118: mockup round 7 and the owner's note after round 6, "then we dont need the loading bar on the bottom
 * anymore"; amends D5, D6 and V6).
 *
 * Each case is a rule of the design:
 * - from a pick until the first routed result is applied, the picked box's lines' drawn opacity varies between their rest opacity and 70 % of it,
 *   with a 1 s period; the other lines do not pulse; once the result is applied the picked box's lines stand at rest;
 * - under reduced motion nothing pulses;
 * - no hairline is drawn at the foot of the view while the lines are routed; the role=status text still says the lines are being routed, then
 *   stops saying so.
 *
 * Read through the scene's `snapshot()` (V8; `linesNow` falls back to the unchanged scene's line elements, whose opacity never pulses).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { FOCUS_MS } from '../look-defaults';
import { lastCallOf } from '../route-steps-harness';
import { EN, PICK, endScene, fakeClock, linesNow, mountGl, pickType, snap, tick, touches } from './scene-gl.harness.fixture';

const PERIOD_MS = 1000, PULSE_FLOOR = 0.7, IDLE_MS = 1000, CROSSFADE_MS = 600, EASE_OUT_MS = 200, SAMPLE_MS = 50;

/** Each line's drawn opacity, sampled every 50 ms over `ms`. */
async function sample(fixture: Parameters<typeof tick>[0] & Parameters<typeof linesNow>[0], el: HTMLElement, ms: number): Promise<Map<string, number[]>> {
  const out = new Map<string, number[]>();
  for (let t = 0; t < ms; t += SAMPLE_MS) {
    await tick(fixture, SAMPLE_MS);
    for (const [k, l] of linesNow(fixture, el)) out.set(k, [...(out.get(k) ?? []), l.opacity]);
  }
  return out;
}
const spread = (xs: number[]): { min: number; max: number } => ({ min: Math.min(...xs), max: Math.max(...xs) });

describe('the pulse of the picked box\'s lines until the first routed result (round 7)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('the picked box\'s lines pulse between rest and 70 % of rest with a 1 s period until the first result is applied; the others do not', async () => {
    fakeClock();
    const { fixture, el, held } = mountGl(false);
    pickType(fixture, PICK);
    await tick(fixture, FOCUS_MS + 200);
    const during = await sample(fixture, el, PERIOD_MS * 2);
    const picked = [...during].filter(([k]) => touches(k, PICK)), others = [...during].filter(([k]) => !touches(k, PICK));
    expect(picked.length, 'no line of the picked box is drawn while it is routed').toBeGreaterThan(0);
    // the first routed result, applied once the scene is still, ends the pulse; afterwards the lines stand at their rest opacity
    const call = lastCallOf(held);
    call.step(call.final(), true);
    await tick(fixture, IDLE_MS + CROSSFADE_MS + EASE_OUT_MS + SAMPLE_MS * 4);
    const after = await sample(fixture, el, PERIOD_MS);
    for (const [k, xs] of picked) {
      const { min, max } = spread(xs), rest = spread(after.get(k) ?? [NaN]);
      expect(max - min, `${k}: a picked box's line does not pulse while it is routed`).toBeGreaterThan(0.2 * max);
      expect(min / max, `${k}: the pulse does not go down to 70 % of rest`).toBeCloseTo(PULSE_FLOOR, 1);
      expect(max, `${k}: the pulse does not come up to the rest opacity`).toBeCloseTo(rest.max, 2);
      expect(rest.max - rest.min, `${k}: the line still pulses after the first result was applied`).toBeLessThan(1e-6);
      // one period: the opacity 1 s later is the opacity now
      const perPeriod = PERIOD_MS / SAMPLE_MS;
      for (let i = 0; i + perPeriod < xs.length; i++) expect(xs[i + perPeriod]!, `${k}: the pulse's period is not 1 s`).toBeCloseTo(xs[i]!, 2);
    }
    for (const [k, xs] of others) {
      const { min, max } = spread(xs);
      expect(max - min, `${k}: a line not of the picked box pulses`).toBeLessThan(1e-6);
    }
  });

  it('under reduced motion nothing pulses', async () => {
    fakeClock();
    const { fixture, el } = mountGl(true);
    pickType(fixture, PICK);
    await tick(fixture, SAMPLE_MS);
    // the unchanged scene never pulses: this case holds the built scene to it through its own report of what it draws
    expect(snap(fixture)?.lines.length ?? 0, 'the scene reports no drawn line to read the pulse from (snapshot, V8)').toBeGreaterThan(0);
    const during = await sample(fixture, el, PERIOD_MS * 2);
    expect(during.size, 'no line is drawn while the pick is routed').toBeGreaterThan(0);
    for (const [k, xs] of during) {
      const { min, max } = spread(xs);
      expect(max - min, `${k}: a line pulses under reduced motion`).toBeLessThan(1e-6);
    }
  });
});

describe('no hairline; the status still speaks (the note after round 6)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('while the lines are routed no hairline is drawn and the status says routing; when the first result is applied the status stops saying it', async () => {
    fakeClock();
    const { fixture, el, held } = mountGl(false);
    pickType(fixture, PICK);
    await tick(fixture, FOCUS_MS + 200);
    const status = (): string => (el.querySelector('[role="status"].route-status')?.textContent ?? '').trim();
    expect(status(), 'the status does not say the lines are being routed').toBe(EN['brain.dataModel.routing']);
    expect(el.querySelector('.route-hair'), 'a hairline is drawn at the foot of the view while the lines are routed').toBeNull();
    const call = lastCallOf(held);
    call.step(call.final(), true);
    await tick(fixture, IDLE_MS + CROSSFADE_MS + EASE_OUT_MS);
    expect(status(), 'the status still says routing after the routing ended').not.toBe(EN['brain.dataModel.routing']);
    expect(el.querySelector('.route-hair'), 'a hairline is left after the routing').toBeNull();
  });
});
