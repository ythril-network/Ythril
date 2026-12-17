/**
 * What fails inside the scene's painter reaches the console, once (Q-1118 pre-ship lens, L-O1). The unavailable state says only that drawing
 * failed; the shader's info log, the draw's throw and a dispose that threw were swallowed, so a failure only a reader's GPU shows left nothing to
 * diagnose. Each is now said once with its own message and nothing of the user's data (the precedent: the router's worker that never started,
 * core/diagram-layout/route-steps.ts).
 *
 * - a shader the GPU will not compile: the state shows, and the console is told once with the info log;
 * - a throw inside a draw: the same, with the throw's message;
 * - a dispose that throws, when the scene goes away: told once, with the throw's message, and the scene still goes;
 * - a context the browser took away is no failure of ours: the console is not told.
 *
 * What it prevents: a state that looks the same for every cause, so no one can tell a driver that will not compile from a draw that threw.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { canvasOf, endScene, fakeClock, installGpu, mountGl, tick } from './scene-gl.harness.fixture';

const titleOf = (el: HTMLElement): string => (el.querySelector('app-error-state .error-title')?.textContent ?? '').trim();
const told = (warn: { mock: { calls: unknown[][] } }): string[] => warn.mock.calls.map((c) => c.map(String).join(' '));

describe('a failure inside the painter reaches the console once (L-O1)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => { endScene(); vi.restoreAllMocks(); });

  it('a shader that does not compile: the state shows and the console is told once, with the info log', async () => {
    fakeClock();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gpu = installGpu();
    gpu.prepare = (r) => { r.compiles = false; };
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    expect(titleOf(el), 'premise: a shader that does not compile shows the state').not.toBe('');
    expect(told(warn).filter((t) => t.includes('fake: does not compile')), 'the shader\'s info log did not reach the console exactly once').toHaveLength(1);
    expect(warn, 'the console was told more than once for one failure').toHaveBeenCalledTimes(1);
  });

  it('a throw inside a draw: the console is told once, with the throw\'s message', async () => {
    fakeClock();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gpu = installGpu();
    gpu.prepare = (r) => { r.throwOn.add('drawArraysInstanced'); };
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    expect(titleOf(el), 'premise: a draw that threw shows the state').not.toBe('');
    expect(told(warn).filter((t) => t.includes('fake: drawArraysInstanced failed')), 'the draw\'s throw did not reach the console exactly once').toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a dispose that throws when the scene goes away: told once, with its message, and the scene still goes', async () => {
    fakeClock();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gpu = installGpu();
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    const rec = gpu.records.get(canvasOf(el)!)!;
    expect(warn, 'premise: nothing was told while the scene drew').not.toHaveBeenCalled();
    rec.throwOn.add('deleteProgram');
    expect(() => fixture.destroy(), 'a dispose that threw stopped the scene going away').not.toThrow();
    expect(told(warn).filter((t) => t.includes('fake: deleteProgram failed')), 'the dispose\'s throw did not reach the console exactly once').toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a context the browser took away tells the console nothing', async () => {
    fakeClock();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { fixture, el } = mountGl(true);
    await tick(fixture, 100);
    canvasOf(el)!.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    await tick(fixture, 100);
    expect(titleOf(el), 'premise: a lost context shows the state').not.toBe('');
    expect(warn, 'a lost context was told to the console as a failure').not.toHaveBeenCalled();
  });
});
