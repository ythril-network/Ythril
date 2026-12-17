/**
 * The scene while its GL chunk loads, and when the load fails or never ends (Q-1118 pre-ship lens, L-R1, L-T1, L-U1, L-U2, L-U3). Every other spec of
 * the scene registers the modules before it mounts (`provideSceneGl`), so the scene starts on the same turn and these paths never run there; here the
 * modules are never at hand, and `loadSceneGl` is the spec's to settle.
 *
 * - a load that rejects shows the unavailable state with Retry and a sentence of its own for a failed load (the graphics did not fail, the download
 *   did), and Retry loads again and draws on a new canvas;
 * - a load that never settles shows that state once WAIT_GIVE_UP_MS has passed, not before, and its timer ends with the load and with the scene;
 * - until the painter begins the scene shows a loading state, and not once it has begun or has failed;
 * - the shelf is not in the page while the unavailable state covers the scene (its button was a Tab stop under the cover).
 *
 * What it prevents: a blank canvas with no words and no way back when a download stalls, a sentence that blames the browser's graphics for a
 * network failure, and a control the reader can reach but not see.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { WAIT_GIVE_UP_MS } from '../../../../core/wait-give-up';
import { EN, LANGS, canvasOf, endScene, fakeClock, installGpu, mountGl, pickType, tick, words } from './scene-gl.harness.fixture';

const control = vi.hoisted(() => ({ load: null as null | (() => Promise<unknown>), asked: 0 }));
vi.mock('./scene-gl-modules', async (importOriginal) => {
  const real = await importOriginal<typeof import('./scene-gl-modules')>();
  // the modules are never at hand: every scene asks, and the spec decides what the ask answers (the real chunk unless it says otherwise)
  return { ...real, provideSceneGl: () => undefined, sceneGlNow: () => null, loadSceneGl: () => { control.asked++; return control.load ? control.load() : real.loadSceneGl(); } };
});

const KEY = 'webgl2.unavailable.loadFailed';
const said = (key: string): string => (EN[key] ?? `<${key} missing>`).replace('{{subject}}', EN['brain.dataModel.glSubject'] ?? '<subject missing>');
const stateOf = (el: HTMLElement): HTMLElement | null => el.querySelector('app-error-state');
const titleOf = (el: HTMLElement): string => (stateOf(el)?.querySelector('.error-title')?.textContent ?? '').trim();
const retryOf = (el: HTMLElement): HTMLButtonElement | null => stateOf(el)?.querySelector<HTMLButtonElement>('.retry-btn') ?? null;
const told = (warn: { mock: { calls: unknown[][] } }): string[] => warn.mock.calls.map((c) => c.map(String).join(' '));
const loadingOf = (el: HTMLElement): string | null => el.querySelector('.scene-loading')?.textContent?.trim() ?? null;
/** A turn of the fake clock with the real chunk's imports let through between two halves of it: the load that really loads answers in real time. */
async function loaded(fixture: { detectChanges(): void }, ms: number): Promise<void> {
  await tick(fixture, ms);
  await vi.dynamicImportSettled();
  await tick(fixture, ms);
}

describe('the scene\'s GL chunk fails to load or never arrives (L-R1, L-T1, L-U3)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); control.load = null; control.asked = 0; });
  afterEach(() => { endScene(); vi.restoreAllMocks(); });

  it('a load that rejects shows the unavailable state with Retry and the sentence for a failed load; Retry loads again and the painter draws on a new canvas', async () => {
    fakeClock();
    control.load = () => Promise.reject(new Error('chunk failed to load'));
    const gpu = installGpu();
    const { fixture, el } = mountGl(true, undefined, gpu);
    await tick(fixture, 50);
    expect(stateOf(el), 'a chunk that failed to load shows no state').not.toBeNull();
    expect(titleOf(el), 'the sentence blames something other than the download').toBe(said(KEY));
    expect(retryOf(el), 'the state has no Retry').not.toBeNull();
    expect(gpu.asked.length, 'the painter began although its chunk never loaded').toBe(0);
    const before = canvasOf(el);
    control.load = null;
    retryOf(el)!.click();
    await loaded(fixture, 50);
    expect(control.asked, 'Retry did not ask for the chunk again').toBe(2);
    expect(stateOf(el), 'the state stayed after Retry loaded the chunk').toBeNull();
    const after = canvasOf(el);
    expect(after, 'Retry drew on the same canvas element').not.toBe(before);
    expect(gpu.records.get(after!)?.draws.length ?? 0, 'nothing was drawn on the new canvas').toBeGreaterThan(0);
  });

  it('a load that never settles shows a loading state until WAIT_GIVE_UP_MS, and then the unavailable state with Retry', async () => {
    fakeClock();
    control.load = () => new Promise(() => undefined);
    const { fixture, el } = mountGl(true);
    await tick(fixture, WAIT_GIVE_UP_MS - 1000);
    expect(stateOf(el), 'the scene gave up before the wait was over').toBeNull();
    expect(loadingOf(el), 'the scene shows nothing while its chunk loads').toBe(EN['common.loading']);
    await tick(fixture, 2000);
    expect(titleOf(el), 'a load that never settled shows no state after the wait').toBe(said(KEY));
    expect(retryOf(el), 'the state has no Retry').not.toBeNull();
    expect(loadingOf(el), 'the loading state stayed under the unavailable state').toBeNull();
  });

  for (const what of ['resolves', 'rejects'] as const) {
    it(`a load that ${what} after the give-up starts no painter, changes nothing shown and tells the console once (R-N1)`, async () => {
      const real = await vi.importActual<typeof import('./scene-gl-modules')>('./scene-gl-modules');
      const modules = await real.loadSceneGl();
      fakeClock();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      // the load settles only when the spec says, which is after the wait
      let settle = (): void => undefined;
      control.load = () => new Promise((resolve, reject) => { settle = () => { if (what === 'resolves') resolve(modules); else reject(new Error('late chunk failure')); }; });
      const gpu = installGpu();
      const { fixture, el } = mountGl(true, undefined, gpu);
      await tick(fixture, WAIT_GIVE_UP_MS + 1000);
      expect(titleOf(el), 'premise: the wait is over and the state shows').toBe(said(KEY));
      expect(told(warn), 'premise: the give-up told the console once').toHaveLength(1);
      settle();
      await tick(fixture, 100);
      expect(gpu.asked.length, `a load that ${what} after the give-up started a painter`).toBe(0);
      expect(titleOf(el), `a load that ${what} after the give-up changed the state shown`).toBe(said(KEY));
      expect(told(warn), `a load that ${what} after the give-up told the console again`).toHaveLength(1);
    });
  }

  it('a press and release on the scene while its chunk still loads leave the selection as it was (a picture not drawn yet is no click on empty space)', async () => {
    fakeClock();
    control.load = () => new Promise(() => undefined);
    const { fixture, el } = mountGl(true);
    await tick(fixture, 500);
    pickType(fixture, 'Phase');
    expect(loadingOf(el), 'premise: the scene is still loading').toBe(EN['common.loading']);
    const picked = fixture.componentInstance.selection();
    expect(picked, 'premise: a type is selected').toEqual({ kind: 'type', id: 'Phase' });
    const canvas = canvasOf(el)!;
    canvas.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, buttons: 1, clientX: 5, clientY: 5 }));
    canvas.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, buttons: 0, clientX: 5, clientY: 5 }));
    fixture.detectChanges();
    expect(fixture.componentInstance.selection(), 'a click on the scene while it loads dropped the selection').toEqual(picked);
  });

  it('the give-up timer is cleared when the load settles, and when the scene is destroyed first', async () => {
    fakeClock();
    const set = vi.spyOn(globalThis, 'setTimeout'), cleared = vi.spyOn(globalThis, 'clearTimeout');
    const handlesOf = (): unknown[] => set.mock.calls.flatMap((c, i) => (c[1] === WAIT_GIVE_UP_MS ? [set.mock.results[i]!.value] : []));
    // settled: the painter began and the timer was cleared, so nothing is shown after the wait
    const gpu = installGpu();
    const first = mountGl(true, undefined, gpu);
    await loaded(first.fixture, 500);
    expect(handlesOf().length, 'the scene set no give-up timer while its chunk loaded').toBeGreaterThan(0);
    expect(cleared.mock.calls.map((c) => c[0]), 'the give-up timer was not cleared when the load settled').toContain(handlesOf()[0]);
    await tick(first.fixture, WAIT_GIVE_UP_MS + 1000);
    expect(stateOf(first.el), 'a scene that began drawing gave up when the wait ended').toBeNull();
    expect(loadingOf(first.el), 'the loading state stayed after the painter began').toBeNull();
    // destroyed first: the timer is cleared with the scene
    TestBed.resetTestingModule();
    control.load = () => new Promise(() => undefined);
    const mark = handlesOf().length;
    const second = mountGl(true);
    await tick(second.fixture, 1000);
    const mine = handlesOf().slice(mark);
    expect(mine.length, 'the second scene set no give-up timer').toBe(1);
    second.fixture.destroy();
    expect(cleared.mock.calls.map((c) => c[0]), 'the give-up timer outlived the scene').toContain(mine[0]);
  });
});

describe('the unavailable scene has no shelf to reach (L-U1)', () => {
  beforeEach(() => { TestBed.resetTestingModule(); control.load = null; });
  afterEach(endScene);

  it('with the chunk loaded and drawing the shelf\'s button is in the page; under the unavailable state no control of the shelf is', async () => {
    fakeClock();
    const ok = mountGl(true);
    await loaded(ok.fixture, 100);
    expect(ok.el.querySelector('.shelf .shelf-toggle'), 'premise: the y-flows model has things on the shelf').not.toBeNull();
    TestBed.resetTestingModule();
    endScene();
    fakeClock();
    const gpu = installGpu();
    gpu.webgl = false;
    const { fixture, el } = mountGl(true, undefined, gpu);
    await loaded(fixture, 100);
    expect(retryOf(el), 'premise: the unavailable state is shown').not.toBeNull();
    const focusable = [...el.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])')];
    expect(focusable.filter((e) => e.closest('.shelf')).map((e) => e.className), 'a control of the shelf can be tabbed to under the unavailable state').toEqual([]);
    expect(el.querySelector('.shelf'), 'the shelf is in the page under the unavailable state').toBeNull();
  });
});

describe('the words of a failed load (L-U3)', () => {
  it('exist in en, de and pl, each its own, and take the subject', () => {
    const en = words('en');
    for (const lang of LANGS) {
      const w = words(lang);
      expect(w[KEY], `${lang}: ${KEY} is missing`).toBeTruthy();
      expect(w[KEY], `${lang}: ${KEY} does not take the subject`).toContain('{{subject}}');
      if (lang !== 'en') expect(w[KEY], `${lang}: ${KEY} is the English text`).not.toBe(en[KEY]);
    }
  });
});
