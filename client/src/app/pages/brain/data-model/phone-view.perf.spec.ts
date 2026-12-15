/**
 * The phone view takes the same pacing as the 3D scene (Q-1115, speed round): the forgettable second door. Steps that arrive within one frame are
 * drawn as one, the newest, and an older one is not converted; the host's progress advances the hairline when no new step comes.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import type { RoutedPlane } from '../../../core/diagram-layout';
import { sceneModelOf } from './er-scene-model';
import { PhoneViewComponent } from './phone-view.component';
import { yflowsErModel } from './er-model.fixture';
import { heldRouteSteps, lastCallOf, routeStepsProvider } from './route-steps-harness';
import { stubFrames, stubMotion } from './scene-test-harness';

const undo: (() => void)[] = [];
const PICK = 'Phase';
const WORDS = JSON.parse(readFileSync(`${process.cwd()}/public/assets/i18n/en.json`, 'utf8')) as Record<string, string>;
const EARLY_LINES = 5;

function mount() {
  undo.push(stubMotion(true));
  const frames = stubFrames();
  undo.push(frames.undo);
  const held = heldRouteSteps();
  TestBed.configureTestingModule({ imports: [PhoneViewComponent, getTranslocoModule({ translation: { en: WORDS } })], providers: [routeStepsProvider(held.host)] });
  const fixture = TestBed.createComponent(PhoneViewComponent);
  fixture.componentRef.setInput('shown', sceneModelOf(yflowsErModel()));
  fixture.componentRef.setInput('selection', { kind: 'type', id: PICK });
  const el = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  fixture.detectChanges();
  return { fixture, el, held, frames };
}

const drawnKeys = (el: HTMLElement): string[] => [...el.querySelectorAll<SVGPolylineElement>('polyline.pv-line')].filter((l) => l.getAttribute('points')).map((l) => l.dataset['pair']!).sort();
const keysOf = (plane: RoutedPlane): string[] => plane.edges.filter((e) => (plane.paths.get(e.key)?.length ?? 0) >= 2).map((e) => e.key).sort();
const cut = (plane: RoutedPlane, n: number): RoutedPlane => {
  const keep = new Set(keysOf(plane).slice(0, n));
  return { ...plane, edges: plane.edges.filter((e) => keep.has(e.key)), paths: new Map([...plane.paths].filter(([k]) => keep.has(k))) };
};
const poisoned = (plane: RoutedPlane): RoutedPlane => ({ ...plane, get edges(): never { throw new Error('a step that was not drawn was converted into lines'); } }) as RoutedPlane;

describe('the phone view paces a pick\'s routing as the scene does (Q-1115, speed round)', () => {
  afterEach(() => { while (undo.length) undo.pop()!(); document.body.innerHTML = ''; TestBed.resetTestingModule(); });

  it('steps that arrive within one frame are drawn as one, the newest; the older step is not converted', () => {
    const { fixture, el, held, frames } = mount();
    const call = lastCallOf(held), final = call.final();
    call.step(cut(final, EARLY_LINES));
    fixture.detectChanges();
    expect(drawnKeys(el).length, 'the first step was not drawn as it arrived').toBeGreaterThan(0);
    call.step(poisoned(cut(final, EARLY_LINES * 2)));
    call.step(final, true);
    // the first frame comes before the paint of the step drawn as it arrived and takes nothing; the next one takes the newest
    frames.flush();
    frames.flush();
    fixture.detectChanges();
    expect(drawnKeys(el), 'the lines drawn are not the newest step\'s').toEqual(keysOf(final));
  });

  it('progress shows with no new step: the hairline advances on the host\'s progress', () => {
    const { fixture, el, held, frames } = mount();
    const call = lastCallOf(held);
    call.step(cut(call.final(), EARLY_LINES));
    frames.flush();
    fixture.detectChanges();
    const hair = (): number => Number(el.querySelector<HTMLElement>('.route-hair')!.dataset['progress']);
    const before = hair();
    call.progress(7);
    frames.flush();
    frames.flush();
    fixture.detectChanges();
    expect(hair(), 'the hairline did not advance on the host\'s progress').toBeGreaterThan(before);
  });
});
