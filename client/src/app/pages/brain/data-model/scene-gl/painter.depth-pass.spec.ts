/**
 * The painter's depth pass states, in order, with their arguments (Q-1118 pre-ship lens, L-T2): the box faces are drawn with the depth test off and
 * no depth written, then their depth alone is written where a face is at least half opaque (the depth test on with LESS, depth writes on, no colour
 * written), then the colour is written again and the lines are drawn depth tested against it (LEQUAL, no depth written).
 *
 * What it prevents: a reordered or dropped state call that no other spec sees, because the fake context draws whatever it is told: a face drawn
 * with the depth test on (a nearer face hides a farther one that should show through), a depth pass that writes colour, or a line drawn with
 * depth writes on (a line hides the lines behind it by what it wrote).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import type { GlRecord } from '../../../../core/graph-cloud/fake-webgl2.fixture';
import { canvasOf, endScene, fakeClock, installGpu, mountGl, tick } from './scene-gl.harness.fixture';

/** One state call as text: its name and arguments, an enum by its name, a uniform by the name it was asked for. */
const said = (rec: GlRecord, c: { name: string; args: unknown[] }): string =>
  `${c.name}(${c.args.map((a) => (typeof a === 'number' ? rec.enumNames.get(a) ?? String(a) : a && typeof a === 'object' && 'name' in a ? (a as { name: string }).name : String(a))).join(', ')})`;

/** The state calls of the last frame drawn: after its clear, as text, with the uniforms that are no pass flag left out. */
function lastFrame(rec: GlRecord): string[] {
  const at = rec.stateCalls.map((c) => c.name).lastIndexOf('clear');
  return rec.stateCalls.slice(at + 1).map((c) => said(rec, c)).filter((s) => !s.startsWith('uniform1f(') || s.startsWith('uniform1f(uDepthPass'));
}

describe('the painter\'s depth pass (L-T2)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('draws the faces with no depth test, writes their depth with no colour, then draws the lines depth tested with no depth written, each in that order', async () => {
    fakeClock();
    const gpu = installGpu();
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    const rec = gpu.records.get(canvasOf(el)!)!;
    const frame = lastFrame(rec);
    const draw = 'drawArraysInstanced(TRIANGLE_STRIP, 0, 4';
    const steps = [
      'uniform1f(uDepthPass, 0)', 'disable(DEPTH_TEST)', 'depthMask(false)', draw,
      'enable(DEPTH_TEST)', 'depthFunc(LESS)', 'depthMask(true)', 'colorMask(false, false, false, false)', 'uniform1f(uDepthPass, 1)', draw,
      'colorMask(true, true, true, true)',
      'enable(DEPTH_TEST)', 'depthMask(false)', 'depthFunc(LEQUAL)', draw,
    ];
    let from = frame.findIndex((s) => s === steps[0]);
    expect(from, `the frame never starts the faces' colour pass: ${frame.join(' | ')}`).toBeGreaterThanOrEqual(0);
    for (const step of steps) {
      const at = frame.findIndex((s, i) => i >= from && s.startsWith(step));
      expect(at, `"${step}" is missing or out of order after position ${from}: ${frame.join(' | ')}`).toBeGreaterThanOrEqual(from);
      from = at + 1;
    }
  });

  it('the depth pass is the box batch drawn again, with as many instances as the faces were drawn with', async () => {
    fakeClock();
    const gpu = installGpu();
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    const rec = gpu.records.get(canvasOf(el)!)!;
    const at = rec.stateCalls.map((c) => c.name).lastIndexOf('clear');
    const draws = rec.stateCalls.slice(at + 1).filter((c) => c.name === 'drawArraysInstanced');
    expect(draws.length, 'the faces, their depth and the lines are not three draws at least').toBeGreaterThanOrEqual(3);
    expect(draws[1]!.args[3], 'the depth pass drew another number of faces than the colour pass').toBe(draws[0]!.args[3]);
  });
});
