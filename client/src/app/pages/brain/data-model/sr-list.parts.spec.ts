/**
 * The Data model tab's keyboard list on a large space (Q-1121): it is made a part at a time, one a turn of the page.
 *
 * What it prevents: a tab that stands still for seconds as it opens, because the items of 2,000 types are made in one turn, or because the first of
 * them stand before the list is told how high an item may be and are worked out twice. And what growing could break: an item asked for before it is
 * there (a pick in a panel, the End key) that takes no focus, or an order that differs from the scene's.
 *
 * What the browser lays out is held by sr-list.component.spec.ts (the width of the hidden list); the time itself is the bench's to measure.
 */
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import type { ErModel } from '../../../core/er-model.types';
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import { PluralText } from '../../../core/plural-text.service';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { manyTypes } from './er-model-many.fixture';
import { shownScene } from './categories';
import { sceneModelOf, type SceneModel } from './er-scene-model';
import { listOrderOf } from './scene-geometry';
import { PLACE_AT_ONCE_MAX } from './scene-placing';
import { DataModelSrListComponent } from './sr-list.component';
import { heldTurns } from './turn-row.fixture';

/** The most items one turn may add, and a space of a few such parts. */
const A_TURN = 100, TYPES = 450;
/** `count` types with a join each: thousands of joins would only cost the spec time. */
const typesOf = (count: number): ErModel => { const m = manyTypes(count); return { ...m, relationships: m.relationships.slice(0, count) }; };
const large = typesOf(TYPES);
const ORDER = listOrderOf(sceneModelOf(large)).map((n) => n.id);

interface Mounted {
  readonly fixture: ComponentFixture<DataModelSrListComponent>; readonly el: HTMLElement; readonly phrases: MockInstance<PluralText['text']>;
  /** The next turn begins; false when none was asked for. */
  turn(): boolean;
}
function mount(model: ErModel = large): Mounted {
  const turns = heldTurns();
  TestBed.configureTestingModule({ imports: [DataModelSrListComponent, getTranslocoModule()], providers: [turns.provider] });
  const phrases = vi.spyOn(TestBed.inject(PluralText), 'text');
  const fixture = TestBed.createComponent(DataModelSrListComponent);
  fixture.componentRef.setInput('model', model);
  fixture.componentRef.setInput('shown', sceneModelOf(model));
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, phrases, turn: () => { const began = turns.run(); fixture.detectChanges(); return began; } };
}
const names = (el: HTMLElement): string[] => [...el.querySelectorAll('li .pr-name')].map((n) => n.textContent!.trim());
const focusedName = (): string | undefined => document.activeElement?.querySelector('.pr-name')?.textContent?.trim();
/** The number of items the list has, now and after each turn, until it asks for no further one. */
function growth({ el, turn }: Mounted): number[] {
  const seen = [names(el).length];
  while (turn()) seen.push(names(el).length);
  return seen;
}
const mostInATurn = (seen: readonly number[]): number => Math.max(...seen.map((n, i) => n - (seen[i - 1] ?? 0)));

afterEach(() => { vi.restoreAllMocks(); (document.activeElement as HTMLElement | null)?.blur?.(); TestBed.resetTestingModule(); });

describe('the Data model list of a large space', () => {
  it('starts empty, no turn adds more than a part of it, and it ends with every box in the scene\'s order', () => {
    const list = mount(), seen = growth(list);
    expect(seen[0], 'items stand before the list was told how high one may be').toBe(0);
    expect(mostInATurn(seen), `a turn made too many items at once: ${seen.join(', ')}`).toBeLessThanOrEqual(A_TURN);
    expect(names(list.el), 'the order is not the scene\'s').toEqual(ORDER);
  });

  it.each([40, PLACE_AT_ONCE_MAX])('the list of a small space (%i types) stands at once and asks for no turn', (count) => {
    const small = typesOf(count), list = mount(small);
    expect(names(list.el)).toEqual(listOrderOf(sceneModelOf(small)).map((n) => n.id));
    expect(list.turn(), 'a list that is whole asked for a turn').toBe(false);
  });

  it('the words of an item are made with its part, not all of them in the first turn', () => {
    const { phrases, turn } = mount();
    turn();
    expect(phrases, 'premise: the first part is made').toHaveBeenCalled();
    // each item says two counted phrases: its records and its relationships
    expect(phrases.mock.calls.length, 'the first turn made the words of items it does not show').toBeLessThanOrEqual(2 * A_TURN);
  });

  it('an item asked for before it is there is made and takes the focus and the Tab stop', () => {
    const { fixture, el } = mount(), last = ORDER.at(-1)!;
    expect(names(el), 'premise: the last item is not there yet').not.toContain(last);
    fixture.componentInstance.focusItem(last);
    fixture.detectChanges();
    expect(focusedName(), 'the item asked for has no focus').toBe(last);
    expect([...el.querySelectorAll('button[tabindex="0"] .pr-name')].map((n) => n.textContent!.trim()), 'the Tab stop is not the item asked for').toEqual([last]);
  });

  it('End goes to the last box of the scene while the list is still growing, and the arrows go on from there', () => {
    const { fixture, el, turn } = mount();
    const press = (key: string): void => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); fixture.detectChanges(); };
    turn();
    el.querySelector<HTMLButtonElement>('li button')!.focus();
    fixture.detectChanges();
    press('End');
    expect(focusedName(), 'End stopped at the last item made so far').toBe(ORDER.at(-1));
    press('ArrowUp');
    expect(focusedName()).toBe(ORDER.at(-2));
  });

  it('a whole list stays whole when the model is read again, and is made in parts again when its types were switched off and on', () => {
    const list = mount(), { fixture, el } = list;
    growth(list);
    const show = (shown: SceneModel): void => { fixture.componentRef.setInput('shown', shown); fixture.detectChanges(); };
    show(sceneModelOf({ ...large }));
    expect(names(el).length, 'items were taken away').toBe(ORDER.length);
    show(shownScene(sceneModelOf(large), new Set<RecordKind>(['entity'])));
    expect(names(el), 'premise: with the types switched off the list has no item').toEqual([]);
    show(sceneModelOf(large));
    const seen = growth(list);
    expect(mostInATurn(seen), `a turn made too many items at once: ${seen.join(', ')}`).toBeLessThanOrEqual(A_TURN);
    expect(names(el)).toEqual(ORDER);
  });
});
