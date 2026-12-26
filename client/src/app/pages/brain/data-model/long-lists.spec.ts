/**
 * The lists of the Data model tab's two side panels that may hold a row for each type or relationship of a large space (Q-1121): they are filled a
 * part at a time, one a turn of the page, and end with every row.
 *
 * What it prevents: a page that stands still while thousands of rows are made and laid out in one turn: as the panel opens, as the reader leaves a
 * pick or goes from one to the next, and as a kind that was switched off comes back. And what filling in turns could break: a row that is never
 * made, rows in another order, a list that is taken from under the reader and filled again because the model was read again, and turns spent on a
 * list nobody sees.
 *
 * Every list whose length grows with the space is a row of `LISTS`. The time itself is the bench's to measure.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import type { ErModel } from '../../../core/er-model.types';
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { shownScene } from './categories';
import { DetailsPanelComponent } from './details-panel.component';
import { sceneModelOf } from './er-scene-model';
import type { Selection } from './selection';
import { StatsPanelComponent } from './stats-panel.component';
import { heldTurns } from './turn-row.fixture';

/** The most rows one turn may add to a list, and a space of a few such parts. */
const A_TURN = 100, TYPES = 450;
const NAMES = Array.from({ length: TYPES }, (_, i) => `Type-${i}`);

/** A hub joined to every other type both ways; the others have no records, no schema, and a fact that links to each. Read again, it is equal and new. */
function read(): ErModel {
  const links = { facts: 1, chrono: 0, files: 0 };
  return {
    spaceId: 'large',
    entityTypes: [{ type: 'Hub', count: 1, declared: true, properties: [], linkedFrom: links }, ...NAMES.map((type) => ({ type, count: 0, declared: false, properties: [], linkedFrom: links }))],
    relationships: [...NAMES.map((to) => ({ from: 'Hub', to, label: 'holds', count: 1 })), ...NAMES.map((from) => ({ from, to: 'Hub', label: 'is held by', count: 1 }))],
    danglingEdges: 0, truncated: null, totals: { entities: 1, edges: 2 * TYPES },
  };
}
const MODEL = read(), SCENE = sceneModelOf(MODEL), WITHOUT_TYPES = shownScene(SCENE, new Set<RecordKind>(['entity']));

const HUB: Selection = { kind: 'type', id: 'Hub' }, ONE: Selection = { kind: 'type', id: 'Type-1' };
const FACTS: Selection = { kind: 'record-kind', key: 'facts' }, FILES: Selection = { kind: 'record-kind', key: 'files' };

/** A list, the selection that shows it, the selection the reader goes to meanwhile (one that keeps the list's place in the page where there is one), its rows. */
interface Listed { readonly panel: typeof StatsPanelComponent | typeof DetailsPanelComponent; readonly list: string; readonly at: Selection | null; readonly elsewhere: Selection | null; readonly names: readonly string[] }
const LISTS: readonly Listed[] = [
  { panel: StatsPanelComponent, list: '.sp-empty', at: null, elsewhere: HUB, names: NAMES },
  { panel: StatsPanelComponent, list: '.sp-undeclared', at: null, elsewhere: HUB, names: NAMES },
  { panel: StatsPanelComponent, list: '.sp-edges-out', at: HUB, elsewhere: ONE, names: NAMES },
  { panel: StatsPanelComponent, list: '.sp-edges-in', at: HUB, elsewhere: ONE, names: NAMES },
  { panel: StatsPanelComponent, list: '.sp-kind', at: FACTS, elsewhere: FILES, names: ['Hub', ...NAMES] },
  { panel: DetailsPanelComponent, list: '.dp-relationships', at: HUB, elsewhere: ONE, names: [...NAMES, ...NAMES] },
  { panel: DetailsPanelComponent, list: '.dp-kind', at: FACTS, elsewhere: FILES, names: ['Hub', ...NAMES] },
];

interface Panel {
  set(inputs: Record<string, unknown>): void; rows(): string[]; item(at: number): HTMLElement;
  /** How many rows stand in all the lists of the panel. */
  all(): number;
  /** The next turn begins; false when none was asked for. */
  turn(): boolean;
  /** The number of rows the list has, now and after each turn, until the panel asks for no further one. */
  whole(): number[];
}
let shownPanel: HTMLElement | null = null;

function mount({ panel, list, at }: Listed): Panel {
  const turns = heldTurns();
  TestBed.configureTestingModule({ imports: [StatsPanelComponent, DetailsPanelComponent, getTranslocoModule()], providers: [provideRouter([]), turns.provider] });
  const fixture: ComponentFixture<unknown> = panel === StatsPanelComponent ? TestBed.createComponent(StatsPanelComponent) : TestBed.createComponent(DetailsPanelComponent);
  const el = shownPanel = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  const set = (inputs: Record<string, unknown>): void => { for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value); fixture.detectChanges(); };
  const items = (): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(`${list} li`)];
  // each row names the hub, a type or both: it is read by the type, off the button that picks it, since a count may stand right behind the name
  const namesIn = (li: HTMLElement): string[] => [...li.querySelectorAll('button')].map((b) => (b.textContent ?? '').trim());
  const rows = (): string[] => items().map((li) => namesIn(li).find((name) => /^Type-\d+$/.test(name)) ?? 'Hub');
  set({ model: MODEL, shown: SCENE, selection: at, ...(panel === DetailsPanelComponent ? { meta: null, spaceId: 'large' } : {}) });
  const turn = (): boolean => { const began = turns.run(); fixture.detectChanges(); return began; };
  const whole = (): number[] => { const seen = [items().length]; while (turn()) seen.push(items().length); return seen; };
  return { set, rows, turn, whole, item: (i) => items()[i]!, all: () => el.querySelectorAll('li').length };
}
const mostInATurn = (seen: readonly number[]): number => Math.max(...seen.map((n, i) => n - (seen[i - 1] ?? 0)));

afterEach(() => { shownPanel?.remove(); shownPanel = null; TestBed.resetTestingModule(); });

describe('a list of a large space in the side panels', () => {
  it.each(LISTS)('$list: no turn adds more than a part of it, and it ends with every row in order', (listed) => {
    const panel = mount(listed), seen = panel.whole();
    expect(mostInATurn(seen), `a turn made too many rows at once: ${seen.join(', ')}`).toBeLessThanOrEqual(A_TURN);
    expect(panel.rows()).toEqual(listed.names);
  });

  it.each(LISTS)('$list: it is filled in turns again when the reader comes back to it, and when its rows were switched off and on', (listed) => {
    const panel = mount(listed);
    panel.whole();
    panel.set({ selection: listed.elsewhere });
    panel.set({ selection: listed.at });
    expect(mostInATurn(panel.whole()), 'coming back made too many rows at once').toBeLessThanOrEqual(A_TURN);
    panel.set({ shown: WITHOUT_TYPES });
    expect(panel.rows(), 'premise: with the types switched off the list has no row').toEqual([]);
    panel.set({ shown: SCENE });
    expect(mostInATurn(panel.whole()), 'switching the types on again made too many rows at once').toBeLessThanOrEqual(A_TURN);
    expect(panel.rows()).toEqual(listed.names);
  });

  it('two lists of one panel take turns: no turn adds rows to both', () => {
    const panel = mount(LISTS[0]!), seen = [panel.all()];
    while (panel.turn()) seen.push(panel.all());
    expect(seen.at(-1), 'premise: both lists end whole').toBeGreaterThanOrEqual(2 * TYPES);
    // the first number is what the panel opens with, a part of each
    expect(Math.max(...seen.slice(1).map((n, i) => n - seen[i]!)), `a turn made too many rows at once: ${seen.join(', ')}`).toBeLessThanOrEqual(A_TURN);
  });

  it('a list that is not drawn takes no turn from the ones that are', () => {
    const panel = mount({ ...LISTS[0]!, at: HUB }), partsLeft = Math.ceil(TYPES / A_TURN) - 1;
    // with the hub picked its relationships out and in are drawn, and neither the types with no records nor the undeclared ones
    let turns = 0;
    while (panel.turn()) turns++;
    expect(turns).toBe(2 * partsLeft);
  });

  it.each(LISTS)('$list: a model read again leaves a whole list whole, with the focus where it is', (listed) => {
    const panel = mount(listed);
    panel.whole();
    const held = panel.item(listed.names.length - 1).querySelector('button')!;
    held.focus();
    const again = read();
    panel.set({ model: again, shown: sceneModelOf(again), selection: listed.at && { ...listed.at } });
    expect(panel.rows().length, 'rows were taken away').toBe(listed.names.length);
    expect(document.activeElement, 'the row that held the focus is gone').toBe(held);
  });
});
