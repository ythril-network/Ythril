/**
 * The Data model tab's keyboard list on a large space (Q-1121): it is made a part at a time, one a turn of the page.
 *
 * What it prevents: a tab that stands still for seconds as it opens, because the items of 2,000 types are made in one turn. And what growing could
 * break: an item asked for before it is there (a pick in a panel, the End key) that takes no focus, or an order that differs from the scene's.
 *
 * What the browser lays out is held by sr-list.component.spec.ts (the width of the hidden list); the time itself is the bench's to measure.
 */
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import { PluralText } from '../../../core/plural-text.service';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { manyTypes } from './er-model-many.fixture';
import { shownScene } from './categories';
import { sceneModelOf, type SceneModel } from './er-scene-model';
import { listOrderOf } from './scene-geometry';
import { DataModelSrListComponent } from './sr-list.component';

/** The most items one turn may add, and a space of a few such parts with a join a type (thousands of joins would only cost the spec time). */
const A_TURN = 250, TYPES = 900;
const large = (() => { const m = manyTypes(TYPES); return { ...m, relationships: m.relationships.slice(0, TYPES) }; })();
const ORDER = listOrderOf(sceneModelOf(large)).map((n) => n.id);

function mount(): { fixture: ComponentFixture<DataModelSrListComponent>; el: HTMLElement; phrases: MockInstance<PluralText['text']> } {
  TestBed.configureTestingModule({ imports: [DataModelSrListComponent, getTranslocoModule()] });
  const phrases = vi.spyOn(TestBed.inject(PluralText), 'text');
  const fixture = TestBed.createComponent(DataModelSrListComponent);
  fixture.componentRef.setInput('model', large);
  fixture.componentRef.setInput('shown', sceneModelOf(large));
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, phrases };
}
const names = (el: HTMLElement): string[] => [...el.querySelectorAll('li .pr-name')].map((n) => n.textContent!.trim());
const focusedName = (): string | undefined => document.activeElement?.querySelector('.pr-name')?.textContent?.trim();
/** Every number of items the list has had, turn by turn, until it holds them all. */
async function growth(fixture: ComponentFixture<DataModelSrListComponent>, el: HTMLElement): Promise<number[]> {
  const seen = [names(el).length];
  await vi.waitFor(() => {
    fixture.detectChanges();
    const n = names(el).length;
    if (n !== seen.at(-1)) seen.push(n);
    expect(n).toBe(ORDER.length);
  }, { timeout: 20_000, interval: 1 });
  return seen;
}

afterEach(() => { vi.restoreAllMocks(); (document.activeElement as HTMLElement | null)?.blur?.(); TestBed.resetTestingModule(); });

describe('the Data model list of a large space', () => {
  it('no turn adds more than a part of it, and it ends with every box in the scene\'s order', async () => {
    const { fixture, el } = mount(), seen = await growth(fixture, el);
    const steps = seen.map((n, i) => n - (seen[i - 1] ?? 0));
    expect(Math.max(...steps), `a turn made too many items at once: ${seen.join(', ')}`).toBeLessThanOrEqual(A_TURN);
    expect(names(el), 'the order is not the scene\'s').toEqual(ORDER);
  });

  it('the words of an item are made with its part, not all of them in the first turn', () => {
    const { phrases } = mount();
    // each item says two counted phrases: its records and its relationships
    expect(phrases.mock.calls.length, 'the first turn made the words of items it does not show').toBeLessThanOrEqual(2 * A_TURN);
  });

  it('an item asked for before it is there is made and takes the focus and the Tab stop', async () => {
    const { fixture, el } = mount(), last = ORDER.at(-1)!;
    expect(names(el), 'premise: the last item is not there yet').not.toContain(last);
    fixture.componentInstance.focusItem(last);
    fixture.detectChanges();
    expect(focusedName(), 'the item asked for has no focus').toBe(last);
    expect([...el.querySelectorAll('button[tabindex="0"] .pr-name')].map((n) => n.textContent!.trim()), 'the Tab stop is not the item asked for').toEqual([last]);
  });

  it('End goes to the last box of the scene while the list is still growing, and the arrows go on from there', async () => {
    const { fixture, el } = mount();
    const press = (key: string): void => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); fixture.detectChanges(); };
    el.querySelector<HTMLButtonElement>('li button')!.focus();
    fixture.detectChanges();
    press('End');
    expect(focusedName(), 'End stopped at the last item made so far').toBe(ORDER.at(-1));
    press('ArrowUp');
    expect(focusedName()).toBe(ORDER.at(-2));
  });

  it('a whole list stays whole when the model is read again, and is made in parts again when its types were switched off and on', async () => {
    const { fixture, el } = mount();
    await growth(fixture, el);
    const show = (shown: SceneModel): void => { fixture.componentRef.setInput('shown', shown); fixture.detectChanges(); };
    show(sceneModelOf({ ...large }));
    expect(names(el).length, 'items were taken away').toBe(ORDER.length);
    show(shownScene(sceneModelOf(large), new Set<RecordKind>(['entity'])));
    expect(names(el), 'premise: with the types switched off the list has no item').toEqual([]);
    show(sceneModelOf(large));
    const seen = await growth(fixture, el);
    expect(Math.max(...seen.map((n, i) => n - (seen[i - 1] ?? 0))), `a turn made too many items at once: ${seen.join(', ')}`).toBeLessThanOrEqual(A_TURN);
  });
});
