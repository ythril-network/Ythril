/**
 * The scene's unavailable state (Q-1118, D7 as amended by V7): one state, built on the shared error state, for a browser with no WebGL2, a
 * context the browser took away, and a throw inside a draw, each with Retry.
 *
 * Each case is a rule of the design:
 * - getContext('webgl2') answering null shows the state with its message and Retry, and no exception reaches the page;
 * - a lost context (webglcontextlost on the scene's canvas) shows the state with Retry;
 * - a throw inside draw() shows the state with Retry, not a frozen picture or an error thrown at the page;
 * - Retry draws on a new canvas element (a lost canvas returns its dead context), the state goes, and focus goes to the scene host;
 * - its words, with the subject as a parameter ("the data model", not "the graph"), exist in en, de and pl, each its own.
 *
 * Names chosen here (the plan names none): the keys webgl2.unavailable.noContext, webgl2.unavailable.lost and webgl2.unavailable.failed, each
 * taking {{subject}}, and brain.dataModel.glSubject for this scene's subject; the state is the shared app-error-state (shared/error-state.component.ts)
 * with its Retry button (.retry-btn).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { EN, LANGS, canvasOf, endScene, fakeClock, installGpu, mountGl, sceneOf, tick, words } from './scene-gl.harness.fixture';

const KEYS = ['webgl2.unavailable.noContext', 'webgl2.unavailable.lost', 'webgl2.unavailable.failed'] as const;
const SUBJECT = 'brain.dataModel.glSubject';
const said = (key: string): string => (EN[key] ?? `<${key} missing>`).replace('{{subject}}', EN[SUBJECT] ?? `<${SUBJECT} missing>`);

const stateOf = (el: HTMLElement): HTMLElement | null => el.querySelector('app-error-state');
const titleOf = (el: HTMLElement): string => (stateOf(el)?.querySelector('.error-title')?.textContent ?? '').trim();
const retryOf = (el: HTMLElement): HTMLButtonElement | null => stateOf(el)?.querySelector<HTMLButtonElement>('.retry-btn') ?? null;

describe('the scene\'s unavailable state (D7, V7)', () => {
  beforeEach(() => TestBed.resetTestingModule());
  afterEach(endScene);

  it('no WebGL2 (getContext answers null): the state with its message and Retry; nothing is thrown at the page', async () => {
    fakeClock();
    const gpu = installGpu();
    gpu.webgl = false;
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 50);
    expect(stateOf(el), 'a browser with no WebGL2 is shown no unavailable state').not.toBeNull();
    expect(titleOf(el), 'the state does not say the browser has no WebGL2 for the data model').toBe(said(KEYS[0]));
    expect(retryOf(el), 'the state has no Retry').not.toBeNull();
    expect(reported, 'the missing context was thrown at the page').not.toHaveBeenCalled();
  });

  it('a lost context shows the state with Retry', async () => {
    fakeClock();
    const { fixture, el } = mountGl(true);
    await tick(fixture, 50);
    const canvas = canvasOf(el);
    expect(canvas, 'the scene has no canvas to lose').not.toBeNull();
    expect(stateOf(el), 'the state shows before anything was lost').toBeNull();
    canvas!.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    await tick(fixture, 50);
    expect(titleOf(el), 'a lost context is shown no state saying so').toBe(said(KEYS[1]));
    expect(retryOf(el), 'the lost state has no Retry').not.toBeNull();
  });

  it('a throw inside draw() shows the state with Retry, and is not thrown at the page', async () => {
    fakeClock();
    const gpu = installGpu();
    gpu.prepare = (r) => { r.throwOn.add('drawArraysInstanced'); r.throwOn.add('drawArrays'); r.throwOn.add('drawElementsInstanced'); };
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    const { fixture, el } = mountGl(true, undefined, gpu);
    let escaped: unknown = null;
    try { await tick(fixture, 100); } catch (e) { escaped = e; }
    expect(canvasOf(el), 'the scene has no canvas to draw on').not.toBeNull();
    expect(titleOf(el), 'a draw that threw is shown no state saying so').toBe(said(KEYS[2]));
    expect(retryOf(el), 'the failed-draw state has no Retry').not.toBeNull();
    expect(escaped, 'the draw\'s throw escaped the frame').toBeNull();
  });

  it('Retry draws on a new canvas element, the state goes, and focus goes to the scene host', async () => {
    fakeClock();
    const gpu = installGpu();
    gpu.webgl = false;
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 50);
    const before = canvasOf(el);
    expect(retryOf(el), 'no Retry to press').not.toBeNull();
    gpu.webgl = true;
    retryOf(el)!.click();
    await tick(fixture, 50);
    const after = canvasOf(el);
    expect(after, 'Retry left no canvas').not.toBeNull();
    expect(after, 'Retry drew on the same canvas element, whose context is dead').not.toBe(before);
    expect(gpu.asked, 'the new canvas was never asked for a WebGL2 context').toContain(after);
    expect(gpu.records.get(after!)?.draws.length ?? 0, 'nothing was drawn on the new canvas').toBeGreaterThan(0);
    expect(stateOf(el), 'the state stayed after Retry drew').toBeNull();
    expect(document.activeElement, 'focus did not go to the scene host after Retry').toBe(sceneOf(el));
  });
});

describe('the unavailable state\'s words (V7)', () => {
  it('each message takes the subject and exists in en, de and pl, each its own; the scene\'s subject exists in each', () => {
    const en = words('en');
    for (const lang of LANGS) {
      const w = words(lang);
      expect(w[SUBJECT], `${lang}: the data model's subject is missing`).toBeTruthy();
      for (const key of KEYS) {
        expect(w[key], `${lang}: ${key} is missing`).toBeTruthy();
        expect(w[key], `${lang}: ${key} does not take the subject`).toContain('{{subject}}');
        if (lang !== 'en') expect(w[key], `${lang}: ${key} is the English text`).not.toBe(en[key]);
      }
    }
  });
});
