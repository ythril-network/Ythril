/**
 * The scene's unavailable state for what goes wrong inside the GPU and the 2D canvas (Q-1118 review 1, W2, U1, U2). The cases of
 * unavailable.spec.ts say which state each outside event shows; these say which state each failure inside shows, and that none is thrown at the page.
 *
 * - a throw inside a draw shows the failed state and `reportError` is never called;
 * - a GL out-of-memory error shows the failed state, also when an earlier error flag (INVALID_OPERATION) was set first: every pending error
 *   is read;
 * - a null 2D context (the faces cannot be drawn) is a failed draw, never "no WebGL2";
 * - a GL object the context would not make is "lost" when the context is lost and "failed" when it is not, never "no WebGL2".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { EN, endScene, fakeClock, installGpu, mountGl, tick } from './scene-gl.harness.fixture';

const KEYS = { noContext: 'webgl2.unavailable.noContext', lost: 'webgl2.unavailable.lost', failed: 'webgl2.unavailable.failed' } as const;
const GL_INVALID_OPERATION = 0x0502, GL_OUT_OF_MEMORY = 0x0505;
const said = (key: string): string => (EN[key] ?? `<${key} missing>`).replace('{{subject}}', EN['brain.dataModel.glSubject'] ?? '<subject missing>');
const titleOf = (el: HTMLElement): string => (el.querySelector('app-error-state .error-title')?.textContent ?? '').trim();

describe('the scene\'s unavailable state for failures inside the GPU and the 2D canvas', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(() => { endScene(); vi.unstubAllGlobals(); });

  it('a throw inside draw() is shown as the failed state and reportError is not called', async () => {
    fakeClock();
    const gpu = installGpu();
    gpu.prepare = (r) => { r.throwOn.add('drawArraysInstanced'); r.throwOn.add('drawArrays'); };
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    expect(titleOf(el), 'a draw that threw is shown no failed state').toBe(said(KEYS.failed));
    expect(reported, 'a draw\'s throw was reported at the page').not.toHaveBeenCalled();
  });

  it('a GL out-of-memory error is the failed state', async () => {
    fakeClock();
    const gpu = installGpu();
    gpu.prepare = (r) => { r.errors.push(GL_OUT_OF_MEMORY); };
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    expect(titleOf(el), 'an out-of-memory error left the picture incomplete and shows no state').toBe(said(KEYS.failed));
  });

  it('an out-of-memory error behind an earlier error flag is still found', async () => {
    fakeClock();
    const gpu = installGpu();
    gpu.prepare = (r) => { r.errors.push(GL_INVALID_OPERATION, GL_OUT_OF_MEMORY); };
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    expect(titleOf(el), 'an INVALID_OPERATION flag hid the out-of-memory error behind it').toBe(said(KEYS.failed));
  });

  it('an error flag that is not out of memory shows no state', async () => {
    fakeClock();
    const gpu = installGpu();
    gpu.prepare = (r) => { r.errors.push(GL_INVALID_OPERATION); };
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    expect(titleOf(el), 'an error flag other than out of memory showed a state').toBe('');
  });

  it('a null 2D context is the failed state, not "no WebGL2"', async () => {
    fakeClock();
    const gpu = installGpu();
    gpu.ctx2d.refuse = true;
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 100);
    expect(titleOf(el), 'a browser that gave no 2D context was told it has no WebGL2').toBe(said(KEYS.failed));
  });

  it('a GL object the context would not make: "lost" when the context is lost, "failed" when it is not', async () => {
    fakeClock();
    const lostGpu = installGpu();
    lostGpu.prepare = (r) => { r.nullOn.add('createBuffer'); r.lost = true; };
    const lost = mountGl(true, undefined, lostGpu);
    await tick(lost.fixture, 100);
    expect(titleOf(lost.el), 'a lost context that made no buffer was told it has no WebGL2').toBe(said(KEYS.lost));
    TestBed.resetTestingModule();
    endScene();
    fakeClock();
    const gpu = installGpu();
    gpu.prepare = (r) => { r.nullOn.add('createBuffer'); };
    const failed = mountGl(true, undefined, gpu);
    await tick(failed.fixture, 100);
    expect(titleOf(failed.el), 'a context that made no buffer was told it has no WebGL2').toBe(said(KEYS.failed));
  });
});
