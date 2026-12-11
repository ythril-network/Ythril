/**
 * The phone view draws a pick's lines while they are routed, as the 3D scene does (Q-1115): the same host (`ROUTE_STEPS`) and the same step
 * rule on its SVG polylines. A new line shoots with an electron, a changed one morphs, a gone one is dropped, the newest step wins, an older
 * pick's late step draws nothing, and under reduced motion each step replaces the last at once.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import type { RoutedPlane } from '../../../core/diagram-layout';
import { sceneModelOf } from './er-scene-model';
import { PhoneViewComponent } from './phone-view.component';
import { yflowsErModel } from './er-model.fixture';
import { heldRouteSteps, lastCallOf, nudged, routeStepsProvider, withoutKeys } from './route-steps-harness';
import { stubFrames, stubMotion } from './scene-test-harness';
import type { Selection } from './selection';

const undo: (() => void)[] = [];
const PICK = 'Phase';
const SETTLE_MS = 1500, FRAME_MS = 16, SHOT_MS = 350;
/** The plural forms a box's name is read with, so the boxes' labels need no language file. */
const WORDS = { 'brain.dataModel.records.one': '{{name}}, {{count}} record', 'brain.dataModel.records.other': '{{name}}, {{count}} records' };

function mount(reduced: boolean, selection: Selection = { kind: 'type', id: PICK }) {
  undo.push(stubMotion(reduced));
  const held = heldRouteSteps();
  TestBed.configureTestingModule({ imports: [PhoneViewComponent, getTranslocoModule({ translation: { en: WORDS } })], providers: [routeStepsProvider(held.host)] });
  const fixture = TestBed.createComponent(PhoneViewComponent);
  fixture.componentRef.setInput('shown', sceneModelOf(yflowsErModel()));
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

async function tick(fixture: { detectChanges(): void }, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  fixture.detectChanges();
}

describe('the phone view draws a pick\'s lines while they are routed (Q-1115)', () => {
  afterEach(() => { while (undo.length) undo.pop()!(); vi.useRealTimers(); document.body.innerHTML = ''; TestBed.resetTestingModule(); });

  it('with motion: new lines shoot with an electron, a changed line morphs, a gone line is dropped, and all settle on the newest step', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] });
    const { fixture, el, held } = mount(false);
    expect(held.calls.length, 'the phone view asked the host for no routing').toBe(1);
    const call = lastCall(held), final = call.final(), keys = keysOf(final);
    const kMorph = keys.find((k) => (final.paths.get(k)?.length ?? 0) >= 3)!;
    const kNew = keys.find((k) => k !== kMorph)!, kGone = keys.find((k) => k !== kMorph && k !== kNew);
    expect(drawnKeys(el), 'a line was drawn before any step').toEqual([]);
    call.step(withoutKeys(final, [kNew]));
    await tick(fixture, FRAME_MS * 2);
    expect(moving(el).length, 'the first step\'s lines do not shoot').toBeGreaterThan(0);
    const seen = new Set<string>();
    for (let t = 0; t < SETTLE_MS; t += FRAME_MS) { electrons(el).forEach((k) => seen.add(k)); await tick(fixture, FRAME_MS); }
    expect(seen.size, 'no line was shot by an electron').toBeGreaterThan(0);
    expect(electrons(el), 'an electron is left after its shot').toEqual([]);
    expect(moving(el), 'a line still moves after the wave').toEqual([]);
    const before = lineOf(el, kMorph)!.getAttribute('points');
    call.step(withoutKeys(nudged(final, kMorph, 6), kGone ? [kGone] : []));
    await tick(fixture, FRAME_MS * 2);
    expect(lineOf(el, kNew)?.dataset['motion'], `${kNew}, new in the step, does not shoot`).toBe('shoot');
    expect(lineOf(el, kMorph)?.dataset['motion'], `${kMorph}, changed in the step, does not morph`).toBe('morph');
    if (kGone) expect(lineOf(el, kGone), `${kGone}, gone from the step, is still drawn`).toBeUndefined();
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
    call.step(final);
    fixture.detectChanges();
    const first = lineOf(el, kMorph)!.getAttribute('points');
    call.step(nudged(final, kMorph, 6), true);
    fixture.detectChanges();
    expect(lineOf(el, kMorph)!.getAttribute('points'), 'a changed line did not jump to its new path').not.toBe(first);
    expect(electrons(el), 'an electron under reduced motion').toEqual([]);
    expect(moving(el), 'a line animates under reduced motion').toEqual([]);
    expect(frames.queued(), 'the phone view asked for an animation frame under reduced motion').toBe(0);
  });

  it('a new pick aborts the old routing: a late step of the old pick draws nothing', () => {
    const { fixture, el, held } = mount(true);
    const old = lastCall(held);
    const other = sceneModelOf(yflowsErModel()).pairs.find((p) => !p.self && p.a === PICK)?.b ?? 'Gate';
    fixture.componentRef.setInput('selection', { kind: 'type', id: other });
    fixture.detectChanges();
    expect(held.calls.length, 'the new pick started no routing').toBe(2);
    expect(old.signal?.aborted, 'the old pick\'s routing was not aborted').toBe(true);
    old.step(old.final(), true);
    fixture.detectChanges();
    expect(drawnKeys(el), 'a late step of the old pick was drawn on the new pick\'s plane').toEqual([]);
    const now = lastCall(held);
    now.step(now.final(), true);
    fixture.detectChanges();
    expect(drawnKeys(el), 'the new pick\'s step was not drawn').toEqual(keysOf(now.final()));
  });
});
