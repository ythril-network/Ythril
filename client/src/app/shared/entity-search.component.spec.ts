/**
 * EntitySearchComponent — the A–Z / Semantic mode pill gating (2b-iii-d).
 *
 * Pickers must keep the toggle (a search by name matters when linking a known entity like "ADR002",
 * where semantic recall struggles). A `bar`-mode consumer can pass `showModeToggle=false` to become
 * semantic-only (the entities tab) — the pill hides AND the mode locks to semantic.
 */
import { SimpleChange } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Subject, of, throwError } from 'rxjs';
import { getTranslocoModule } from '../testing/transloco-testing';
import { BrainApi } from '../core/brain-api.service';
import { EntitySearchComponent } from './entity-search.component';

function make(props: Partial<EntitySearchComponent>) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [EntitySearchComponent, getTranslocoModule()],
    providers: [{ provide: BrainApi, useValue: { recallBrain: vi.fn(() => of({ results: [], count: 0 })), searchEntitiesByName: vi.fn(() => of({ entities: [] })) } }],
  });
  const fixture = TestBed.createComponent(EntitySearchComponent);
  Object.assign(fixture.componentInstance, { spaceId: 'work', ...props });
  fixture.detectChanges(); // ngOnInit
  return fixture;
}

const hasPill = (f: { nativeElement: HTMLElement }) => !!f.nativeElement.querySelector('.pill-group');

describe('EntitySearchComponent — mode pill gating', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('bar mode shows the pill by default (showModeToggle defaults true)', () => {
    expect(hasPill(make({ mode: 'bar' }))).toBe(true);
  });

  it('bar mode with showModeToggle=false hides the pill and locks to semantic', () => {
    const f = make({ mode: 'bar', showModeToggle: false, defaultMode: 'semantic' });
    expect(hasPill(f)).toBe(false);
    expect(f.componentInstance.searchMode()).toBe('semantic');
  });

  it('showModeToggle=false forces semantic even if defaultMode is name', () => {
    const f = make({ mode: 'bar', showModeToggle: false, defaultMode: 'name' });
    expect(hasPill(f)).toBe(false);
    expect(f.componentInstance.searchMode()).toBe('semantic');
  });

  it('picker mode ALWAYS keeps the pill (even if showModeToggle=false) and defaults to name', () => {
    const f = make({ mode: 'picker', showModeToggle: false });
    expect(hasPill(f)).toBe(true);
    expect(f.componentInstance.searchMode()).toBe('name');
  });
});

// Q-87: a recall hit is {score, spaceId, type, record}; the picker read name and id off the envelope, so every
// semantic hit in the Graph picker and every entity picker was a blank row with an undefined id.
describe('EntitySearchComponent — a semantic hit', () => {
  it('shows the entity the hit carries: its id, name and type', () => {
    vi.useFakeTimers();
    const recallBrain = vi.fn(() => of({ count: 1, results: [{
      type: 'entity', score: 0.9, spaceId: 'work',
      record: { _id: 'ent-1', name: 'Ada Lovelace', type: 'person', tags: [], properties: {}, createdAt: '2026-09-01T00:00:00Z' },
    }] }));
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [EntitySearchComponent, getTranslocoModule()],
      providers: [{ provide: BrainApi, useValue: { recallBrain, searchEntitiesByName: vi.fn(() => of({ entities: [] })) } }],
    });
    const f = TestBed.createComponent(EntitySearchComponent);
    Object.assign(f.componentInstance, { spaceId: 'work', mode: 'bar', showModeToggle: false, defaultMode: 'semantic' });
    f.detectChanges();
    f.componentInstance.onInput('mathematician');
    vi.advanceTimersByTime(2000);
    vi.useRealTimers();
    // A picker the owner types into skips the cross-encoder (Q-88).
    expect(recallBrain).toHaveBeenCalledWith('work', { query: 'mathematician', types: ['entity'], topK: 10, rerank: false });
    expect(f.componentInstance.results().map(e => [e._id, e.name, e.type])).toEqual([['ent-1', 'Ada Lovelace', 'person']]);
  });
});

// Q-944: a result bound `(mousedown)` alone did nothing from the keyboard. They are options in a listbox the input owns, moved with the
// arrow keys and taken with Enter; a click takes one, and the mousedown only keeps the focus in the input.
describe('EntitySearchComponent — the results are options a keyboard reaches', () => {
  const ada = { _id: 'e1', spaceId: 'work', name: 'Ada', type: 'person', tags: [], properties: {}, createdAt: '', updatedAt: '', seq: 0 };
  const bob = { ...ada, _id: 'e2', name: 'Bob' };

  function open() {
    const f = make({ mode: 'picker' });
    const picked: string[] = [];
    f.componentInstance.selected.subscribe(e => picked.push(e._id));
    f.componentInstance.results.set([ada, bob]);
    f.componentInstance.focused.set(true);
    f.detectChanges();
    const el = f.nativeElement as HTMLElement;
    const input = el.querySelector('input[role="combobox"]') as HTMLInputElement | null;
    return {
      f, picked, el, input,
      options: () => [...el.querySelectorAll<HTMLElement>('[role="option"]')],
      key: (k: string, type: 'keydown' | 'keyup' = 'keydown') => { input!.dispatchEvent(new KeyboardEvent(type, { key: k, bubbles: true, cancelable: true })); f.detectChanges(); },
    };
  }

  it('a click takes the option, a mousedown only keeps the focus in the input', () => {
    const { f, picked, options, el } = open();
    expect(el.querySelector('[role="listbox"]'), 'a listbox holds the options').not.toBeNull();
    expect(options().map(o => o.querySelector('.item-name')?.textContent)).toEqual(['Ada', 'Bob']);
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    options()[1]!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(picked, 'a mousedown alone takes nothing').toEqual([]);
    options()[1]!.click();
    f.detectChanges();
    expect(picked).toEqual(['e2']);
  });

  it('the arrow keys move the active option, the input names it, and Enter takes it', () => {
    const { picked, options, input, key } = open();
    expect(input, 'the input is the combobox that owns the list').not.toBeNull();
    key('ArrowDown');
    key('ArrowDown');
    expect(options().map(o => o.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    expect(input!.getAttribute('aria-activedescendant')).toBe(options()[1]!.id);
    key('ArrowUp');
    expect(options().map(o => o.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    key('ArrowDown');
    key('Enter', 'keyup');
    expect(picked).toEqual(['e2']);
  });

  it('Enter with no option chosen still takes the first result', () => {
    const { picked, key } = open();
    key('Enter', 'keyup');
    expect(picked).toEqual(['e1']);
  });
});

// Q-1066: the box compared only the words with the last ones asked for, so a search that had to run again did not run.
describe('EntitySearchComponent — what is typed is searched whenever the answer can differ', () => {
  const ada = { _id: 'e1', spaceId: 'work', name: 'Ada', type: '', tags: [], properties: {}, createdAt: '', updatedAt: '', seq: 0 };

  function typing(defaultMode: 'name' | 'semantic') {
    vi.useFakeTimers();
    const f = make({ mode: 'picker', defaultMode });
    const api = TestBed.inject(BrainApi) as unknown as { recallBrain: ReturnType<typeof vi.fn>; searchEntitiesByName: ReturnType<typeof vi.fn> };
    const c = f.componentInstance;
    c.focused.set(true);
    return {
      c, api, root: f.nativeElement as HTMLElement,
      type: (words: string) => { c.onInput(words); vi.advanceTimersByTime(1000); f.detectChanges(); },
      dropdown: () => { f.detectChanges(); return (f.nativeElement as HTMLElement).querySelector('.dropdown'); },
    };
  }
  afterEach(() => vi.useRealTimers());

  it('switching from Semantic to A-Z searches the names for the words already typed', () => {
    const { c, api, type } = typing('semantic');
    type('Ad');
    expect(api.recallBrain).toHaveBeenCalledTimes(1);
    c.setMode('name');
    vi.advanceTimersByTime(1000);
    expect(api.searchEntitiesByName.mock.calls).toEqual([['work', 'Ad']]);
  });

  it('the same words typed again after a pick list their matches again', () => {
    const { c, api, type } = typing('name');
    api.searchEntitiesByName.mockReturnValue(of({ entities: [ada] }));
    type('Ad');
    c.pick(ada);
    expect(c.results()).toEqual([]);
    type('Ad');
    expect(c.results().map(e => e.name)).toEqual(['Ada']);
  });

  it('letters typed in one go are one search', () => {
    const { c, api } = typing('name');
    for (const words of ['A', 'Ad', 'Ada']) c.onInput(words);
    vi.advanceTimersByTime(1000);
    expect(api.searchEntitiesByName.mock.calls).toEqual([['work', 'Ada']]);
  });

  it('an answer without a match says so', () => {
    const { type, dropdown } = typing('name');
    type('Zz');
    expect(dropdown()?.querySelector('.dropdown-empty')?.textContent?.trim()).toBeTruthy();
  });

  it('a failed search does not claim there is no match, and an emptied box shows no list', () => {
    const { api, type, dropdown } = typing('name');
    api.searchEntitiesByName.mockReturnValue(throwError(() => new Error('down')));
    type('Ad');
    expect(dropdown()).toBeNull();
    api.searchEntitiesByName.mockReturnValue(of({ entities: [] }));
    type('Zz');
    type('');
    expect(dropdown()).toBeNull();
  });

  it('the list opens for the words typed after a pick, though the box never lost the focus', () => {
    const { c, api, type, dropdown } = typing('name');
    api.searchEntitiesByName.mockReturnValue(of({ entities: [ada] }));
    type('Ad');
    c.pick(ada);
    expect(dropdown()).toBeNull();
    type('Ad');
    expect(dropdown()?.textContent).toContain('Ada');
  });

  it('a box left for a moment and entered again keeps its list', () => {
    const { api, type, dropdown, root } = typing('name');
    api.searchEntitiesByName.mockReturnValue(of({ entities: [ada] }));
    type('Ad');
    const input = root.querySelector('input')!;
    input.dispatchEvent(new Event('blur'));
    vi.advanceTimersByTime(50);
    input.dispatchEvent(new Event('focus'));
    vi.advanceTimersByTime(1000);
    expect(dropdown()?.textContent).toContain('Ada');
  });

  it('pressing a mode button with the mouse leaves the focus in the box, so the new list shows there', () => {
    const { root, dropdown } = typing('semantic');
    dropdown();
    const pills = [...root.querySelectorAll('.pill-group button')];
    expect(pills).toHaveLength(2);
    for (const pill of pills) {
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      pill.dispatchEvent(press);
      expect(press.defaultPrevented, pill.textContent ?? '').toBe(true);
    }
  });

  it('an answer for words that were typed over is dropped, also before the next search starts', () => {
    const { c, api, type, dropdown } = typing('name');
    for (const rows of [[], [ada]]) {
      const late = new Subject<{ entities: typeof ada[] }>();
      api.searchEntitiesByName.mockReturnValue(late);
      type('Zz');
      c.onInput('Bob');
      late.next({ entities: rows });
      expect(c.results()).toEqual([]);
      expect(dropdown()?.querySelector('.dropdown-empty'), 'Bob was not searched yet').toBeFalsy();
    }
  });

  it('Enter never takes a row that was listed for other words', () => {
    const { c, api, type } = typing('name');
    const picked: string[] = [];
    c.selected.subscribe(e => picked.push(e.name));
    api.searchEntitiesByName.mockReturnValue(of({ entities: [ada] }));
    type('Ad');
    c.onInput('Bob');
    c.selectActive();
    expect(picked).toEqual([]);
  });

  it('an answer from the space that was left is dropped', () => {
    const { c, api, type } = typing('name');
    const late = new Subject<{ entities: typeof ada[] }>();
    api.searchEntitiesByName.mockReturnValue(late);
    type('Ad');
    c.spaceId = 'other';
    c.ngOnChanges({ spaceId: new SimpleChange('work', 'other', false) });
    expect(c.loading(), 'nothing is asked in the new space yet').toBe(false);
    c.onInput('B');
    late.next({ entities: [ada] });
    expect(c.results()).toEqual([]);
  });

  it('a mode switch takes back what the other mode said', () => {
    const { c, type, dropdown } = typing('semantic');
    type('Zz');
    expect(dropdown()?.querySelector('.dropdown-empty')).toBeTruthy();
    c.setMode('name');
    expect(dropdown()?.querySelector('.dropdown-empty'), 'the names were not searched yet').toBeFalsy();
  });

  it('an answer that arrives after the box was emptied lists nothing', () => {
    const { c, api, type, dropdown } = typing('name');
    const late = new Subject<{ entities: typeof ada[] }>();
    api.searchEntitiesByName.mockReturnValue(late);
    type('Ad');
    c.clear();
    late.next({ entities: [ada] });
    expect(dropdown()).toBeNull();
    expect(c.results()).toEqual([]);
  });
});
