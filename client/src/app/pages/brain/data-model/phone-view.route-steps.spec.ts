/**
 * The phone view draws a pick's lines while they are routed, as the 3D scene does (Q-1115): the same host (`ROUTE_STEPS`) and the same step
 * rule on its SVG polylines. A new line shoots with an electron, a changed one morphs, a gone one is dropped, the newest step wins, an older
 * pick's late step draws nothing, and under reduced motion each step replaces the last at once.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { HelpModeService } from '../../../core/help-mode.service';
import type { RoutedPlane } from '../../../core/diagram-layout';
import type { ErModel } from '../../../core/er-model.types';
import { sceneModelOf } from './er-scene-model';
import { PhoneViewComponent } from './phone-view.component';
import { yflowsErModel } from './er-model.fixture';
import { IdleWorker, heldRouteSteps, lastCallOf, leaveSpareWorker, nudged, routeStepsProvider, withoutKeys } from './route-steps-harness';
import { preloadRouteSteps } from './route-steps-token';
import { stubFrames, stubMotion } from './scene-test-harness';
import type { Selection } from './selection';

const undo: (() => void)[] = [];
const PICK = 'Phase';
const SETTLE_MS = 1500, FRAME_MS = 16, SHOT_MS = 350;
/** Above this many lines only the picked box's lines carry an electron; an early step keeps this many lines of each kind; a wave and a shot end within this long. */
const CAP = 40, KEEP = 5, WAVE_AND_SHOT_MS = 950;
/** The English words, as the app ships them: the boxes' plural labels and the routing's words. */
const WORDS = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/en.json`, 'utf8')) as Record<string, string>;
const HELP_PREFERENCE = 'ythril.help';
/** The y-flows model with one more type that holds records and has no join: it is drawn, and a pick on it has nothing to route. */
const SOLO = 'Solo';
const soloModel = (): ErModel => {
  const m = yflowsErModel();
  return { ...m, entityTypes: [...m.entityTypes, { type: SOLO, count: 5, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } }] };
};

function mount(reduced: boolean, selection: Selection = { kind: 'type', id: PICK }, model: ErModel = yflowsErModel()) {
  undo.push(stubMotion(reduced));
  const held = heldRouteSteps();
  TestBed.configureTestingModule({ imports: [PhoneViewComponent, getTranslocoModule({ translation: { en: WORDS } })], providers: [routeStepsProvider(held.host)] });
  const fixture = TestBed.createComponent(PhoneViewComponent);
  fixture.componentRef.setInput('shown', sceneModelOf(model));
  fixture.componentRef.setInput('selection', selection);
  const el = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  fixture.detectChanges();
  return { fixture, el, held };
}

const lines = (el: HTMLElement): SVGPolylineElement[] => [...el.querySelectorAll<SVGPolylineElement>('polyline.pv-line')];
const drawnKeys = (el: HTMLElement): string[] => lines(el).filter((l) => l.getAttribute('points')).map((l) => l.dataset['pair']!).sort();
const lineOf = (el: HTMLElement, key: string): SVGPolylineElement | undefined => lines(el).find((l) => l.dataset['pair'] === key);
const moving = (el: HTMLElement): string[] => lines(el).filter((l) => l.dataset['motion']).map((l) => l.dataset['pair']!);
const electrons = (el: HTMLElement): string[] => [...el.querySelectorAll<SVGElement>('.pv-electron')].map((e) => e.dataset['pair']!);
const keysOf = (plane: RoutedPlane): string[] => plane.edges.filter((e) => (plane.paths.get(e.key)?.length ?? 0) >= 2).map((e) => e.key).sort();
const lastCall = lastCallOf;
/** Each drawn line's points, by its key. */
const pointsOf = (el: HTMLElement): Map<string, string> => new Map(lines(el).filter((l) => l.getAttribute('points')).map((l) => [l.dataset['pair']!, l.getAttribute('points')!] as const));

async function tick(fixture: { detectChanges(): void }, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  fixture.detectChanges();
}

describe('the phone view draws a pick\'s lines while they are routed (Q-1115)', () => {
  afterEach(() => { while (undo.length) undo.pop()!(); vi.useRealTimers(); document.body.innerHTML = ''; TestBed.resetTestingModule(); localStorage.removeItem(HELP_PREFERENCE); });

  it('with motion: new lines shoot with an electron, a changed line morphs, a gone line is dropped, and all settle on the newest step', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, held } = mount(false);
    expect(held.calls.length, 'the phone view asked the host for no routing').toBe(1);
    const call = lastCall(held), final = call.final(), keys = keysOf(final);
    const kMorph = keys.find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    const kNew = keys.find((k) => k !== kMorph)!, kGone = keys.find((k) => k !== kMorph && k !== kNew)!;
    expect(kGone, 'premise: the plane has a line to drop').toBeDefined();
    // the page's own first lines (Q-1115, draw then refine): every line of the plane at once, before the router's first state, shot from the pick
    // (a shot still waiting in the wave has no points yet: the lines drawn are the polylines, whatever their points)
    expect(lines(el).map((l) => l.dataset['pair']!).sort(), 'the first lines were not drawn before the router\'s first step').toEqual(keys);
    expect(moving(el).length, 'the first lines do not shoot').toBeGreaterThan(0);
    call.step(withoutKeys(final, [kNew]));
    await tick(fixture, FRAME_MS * 2);
    expect(moving(el).length, 'the first step\'s lines do not shoot').toBeGreaterThan(0);
    const seen = new Set<string>();
    for (let t = 0; t < SETTLE_MS; t += FRAME_MS) { electrons(el).forEach((k) => seen.add(k)); await tick(fixture, FRAME_MS); }
    expect(seen.size, 'no line was shot by an electron').toBeGreaterThan(0);
    expect(electrons(el), 'an electron is left after its shot').toEqual([]);
    expect(moving(el), 'a line still moves after the wave').toEqual([]);
    const before = lineOf(el, kMorph)!.getAttribute('points');
    call.step(withoutKeys(nudged(final, kMorph, 6), [kGone]));
    await tick(fixture, FRAME_MS * 2);
    expect(lineOf(el, kNew)?.dataset['motion'], `${kNew}, new in the step, does not shoot`).toBe('shoot');
    expect(lineOf(el, kMorph)?.dataset['motion'], `${kMorph}, changed in the step, does not morph`).toBe('morph');
    expect(lineOf(el, kGone), `${kGone}, gone from the step, is still drawn`).toBeUndefined();
    const during = new Set<string>();
    for (let t = 0; t < SHOT_MS; t += FRAME_MS) { electrons(el).forEach((k) => during.add(k)); await tick(fixture, FRAME_MS); }
    expect(during.has(kMorph), `${kMorph} morphed with an electron`).toBe(false);
    call.step(final, true);
    await tick(fixture, SETTLE_MS);
    expect(moving(el)).toEqual([]);
    expect(drawnKeys(el), 'the lines drawn are not the newest step\'s').toEqual(keys);
    expect(lineOf(el, kMorph)!.getAttribute('points'), `${kMorph} did not go back to the newest step's path`).toBe(before);
  });

  it('reduced motion: each step replaces the last at once, with no electron and no frame asked for', () => {
    const frames = stubFrames();
    undo.push(frames.undo);
    const { fixture, el, held } = mount(true);
    const call = lastCall(held), final = call.final(), keys = keysOf(final), kMorph = keys.find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    call.step(withoutKeys(final, [kMorph]));
    fixture.detectChanges();
    expect(drawnKeys(el), 'the first step was not drawn at once').toEqual(keys.filter((k) => k !== kMorph));
    // a step within the frame of the one drawn waits for the next frame (route-pump.ts): the frame is the pacing, the lines still replace at once
    call.step(final);
    // the first frame comes before the paint of the step drawn as it arrived and takes nothing; the next one takes the held step
    frames.flush();
    frames.flush();
    fixture.detectChanges();
    const first = lineOf(el, kMorph)!.getAttribute('points');
    call.step(nudged(final, kMorph, 6), true);
    frames.flush();
    fixture.detectChanges();
    expect(lineOf(el, kMorph)!.getAttribute('points'), 'a changed line did not jump to its new path').not.toBe(first);
    expect(electrons(el), 'an electron under reduced motion').toEqual([]);
    expect(moving(el), 'a line animates under reduced motion').toEqual([]);
    expect(frames.queued(), 'the phone view asked for an animation frame under reduced motion').toBe(0);
  });

  it('reduced motion: the page\'s own first lines stand at once, before the router\'s first step, which then replaces them', () => {
    const { fixture, el, held } = mount(true);
    const call = lastCall(held), final = call.final();
    expect(drawnKeys(el), 'the first lines were not drawn before the router\'s first step').toEqual(keysOf(final));
    expect(moving(el), 'a line animates under reduced motion').toEqual([]);
    const first = pointsOf(el);
    call.step(final, true);
    fixture.detectChanges();
    expect(drawnKeys(el)).toEqual(keysOf(final));
    expect([...pointsOf(el)].filter(([k, p]) => first.get(k) !== p).length, 'the router\'s first step did not move the first lines onto its routes').toBeGreaterThan(0);
  });

  it('a new pick aborts the old routing: a late step of the old pick draws nothing', () => {
    const { fixture, el, held } = mount(true);
    const old = lastCall(held);
    const other = sceneModelOf(yflowsErModel()).pairs.find((p) => !p.self && p.a === PICK)?.b ?? 'Gate';
    fixture.componentRef.setInput('selection', { kind: 'type', id: other });
    fixture.detectChanges();
    expect(held.calls.length, 'the new pick started no routing').toBe(2);
    expect(old.signal?.aborted, 'the old pick\'s routing was not aborted').toBe(true);
    const now = lastCall(held), first = pointsOf(el);
    expect([...first.keys()].sort(), 'premise: the new pick\'s first lines are drawn').toEqual(keysOf(now.final()));
    old.step(old.final(), true);
    fixture.detectChanges();
    expect(pointsOf(el), 'a late step of the old pick was drawn on the new pick\'s plane').toEqual(first);
    now.step(now.final(), true);
    fixture.detectChanges();
    expect(drawnKeys(el), 'the new pick\'s step was not drawn').toEqual(keysOf(now.final()));
  });

  const hair = (el: HTMLElement): HTMLElement | null => el.querySelector<HTMLElement>('.route-hair');
  const status = (el: HTMLElement): string | undefined => el.querySelector<HTMLElement>('[role="status"].route-status')?.textContent?.trim();

  it('F7: a hairline and a status while routing, the words and help line only in help mode, all gone after the last step', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, held } = mount(false);
    const call = lastCall(held), final = call.final();
    expect(hair(el), 'no hairline while the lines are routed').not.toBeNull();
    expect(status(el), 'the status does not say the lines are being routed').toBe(WORDS['brain.dataModel.routing']);
    expect(el.querySelector('.route-state'), 'the visible words show with help off').toBeNull();
    expect(el.querySelector('.route-help'), 'the help line shows with help off').toBeNull();
    call.step(withoutKeys(final, [keysOf(final)[0]!]));
    await tick(fixture, FRAME_MS * 2);
    const p0 = Number(hair(el)!.dataset['progress']);
    TestBed.inject(HelpModeService).setPreference('shown');
    call.step(final);
    await tick(fixture, FRAME_MS * 2);
    expect(Number(hair(el)!.dataset['progress']), 'the hairline did not grow with the step').toBeGreaterThan(p0);
    expect(el.querySelector('.route-state')?.textContent?.trim(), 'help mode shows no words for the routing').toBe(WORDS['brain.dataModel.routing']);
    expect(el.querySelector('.route-help')?.textContent?.trim(), 'help mode shows no help line for the routing').toBe(WORDS['brain.dataModel.phoneRoutingHelp']);
    call.step(final, true);
    await tick(fixture, SETTLE_MS);
    expect(hair(el), 'the hairline is left after the last step').toBeNull();
    expect(status(el), 'the status region went away: a live region must stay to be read').toBe('');
    expect(el.querySelector('.route-state'), 'the routing words are left after the last step').toBeNull();
  });

  it('the router\'s set-up progress before its first step advances the hairline, as in the 3D scene (Q-1115, perf round 4)', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, held } = mount(false);
    const call = lastCall(held);
    await tick(fixture, FRAME_MS * 2);
    const p0 = Number(hair(el)!.dataset['progress']);
    call.progress(-0.5);
    await tick(fixture, FRAME_MS * 2);
    expect(Number(hair(el)!.dataset['progress']), 'the set-up\'s progress did not advance the phone view\'s hairline').toBeGreaterThan(p0);
  });

  it('F7: the hairline and the status are gone after a routing fails', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const g = globalThis as { reportError?: unknown }, before = g.reportError, reported = vi.fn();
    g.reportError = reported;
    undo.push(() => { if (before === undefined) delete g.reportError; else g.reportError = before; });
    const { fixture, el, held } = mount(false);
    expect(hair(el), 'premise: the hairline shows while routing').not.toBeNull();
    lastCall(held).fail(new Error('the routing failed'));
    await tick(fixture, FRAME_MS * 2);
    expect(hair(el), 'the hairline stays after the routing failed').toBeNull();
    expect(status(el), 'the status still says routing after the failure').toBe('');
    expect(reported, 'the failure was not reported').toHaveBeenCalledTimes(1);
  });

  it('R1: a step held for the frame when the routing fails brings back no hairline and no status words', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const g = globalThis as { reportError?: unknown }, before = g.reportError;
    g.reportError = vi.fn();
    undo.push(() => { if (before === undefined) delete g.reportError; else g.reportError = before; });
    const { fixture, el, held } = mount(false);
    const call = lastCall(held), final = call.final();
    await tick(fixture, FRAME_MS * 2);
    // the first step is drawn as it arrives, the second is held for the next frame: it is what the failure leaves behind
    call.step(withoutKeys(final, [keysOf(final)[0]!]));
    call.step(final);
    call.fail(new Error('the routing failed'));
    await Promise.resolve();
    await Promise.resolve();
    await tick(fixture, FRAME_MS * 4);
    expect(hair(el), 'the hairline came back after the routing failed').toBeNull();
    expect(status(el), 'the status words came back after the routing failed').toBe('');
  });

  it('F6: a pick on a box with no joins shows no hairline and no status', () => {
    const { el, held } = mount(false, { kind: 'type', id: SOLO }, soloModel());
    expect(held.calls.length, 'premise: the view started a routing').toBe(1);
    expect(hair(el), 'a hairline for a plane with no joins').toBeNull();
    expect(status(el), 'a status for a plane with no joins').toBe('');
  });

  it('D4: a line whose shot has not left still carries a points attribute', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, held } = mount(false);
    const call = lastCall(held);
    call.step(call.final(), true);
    await tick(fixture, FRAME_MS);
    const waiting = lines(el).filter((l) => l.dataset['motion'] === 'shoot' && !l.getAttribute('points'));
    expect(waiting.length, 'premise: a shot is still waiting to leave').toBeGreaterThan(0);
    expect(lines(el).filter((l) => !l.hasAttribute('points')).map((l) => l.dataset['pair']), 'a line has no points attribute').toEqual([]);
  });

  it('an early small step of a large plane gives electrons only to the picked box\'s lines', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, held } = mount(false, { kind: 'type', id: PICK });
    const call = lastCall(held), final = call.final(), keys = keysOf(final), touches = (k: string): boolean => k.split('|').includes(PICK);
    expect(keys.length, 'premise: the plane has more lines than the cap').toBeGreaterThan(CAP);
    const early = withoutKeys(final, [...keys.filter(touches).slice(KEEP), ...keys.filter((k) => !touches(k)).slice(KEEP)]);
    expect(keysOf(early).some((k) => !touches(k)), 'premise: the early step has a line away from the picked box').toBe(true);
    call.step(early);
    const seen = new Set<string>();
    for (let t = 0; t < WAVE_AND_SHOT_MS; t += FRAME_MS) { electrons(el).forEach((k) => seen.add(k)); await tick(fixture, FRAME_MS); }
    expect(seen.size, 'no line carried an electron').toBeGreaterThan(0);
    expect([...seen].filter((k) => !touches(k)), 'a line away from the picked box carried an electron in an early step of a large plane').toEqual([]);
  });
});

/** F-RE1 (the pre-ship sweep): the phone view lets the routing host go as it closes, so the warm spare worker does not outlive the last view. */
describe('closing the phone view ends the idle spare worker (F-RE1)', () => {
  afterEach(() => { while (undo.length) undo.pop()!(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; TestBed.resetTestingModule(); localStorage.removeItem(HELP_PREFERENCE); });

  it('the spare worker is ended when the last view is destroyed', async () => {
    vi.stubGlobal('Worker', IdleWorker);
    const { fixture } = mount(true);
    await preloadRouteSteps();
    const spare = await leaveSpareWorker();
    expect(spare.terminated, 'premise: a spare waits while the phone view is open').toBe(false);
    fixture.destroy();
    expect(spare.terminated, 'the spare worker stayed after the phone view closed').toBe(true);
  });
});
