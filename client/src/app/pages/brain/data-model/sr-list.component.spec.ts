/**
 * The Data model tab's visually hidden list (bundle-431, Q-1059; design 4, 8.7, 9.4, 9.10, 10.9, 10.10).
 *
 * Each case is a clause of the design:
 * - one item per drawn type, ordered by its count and then its name, then one per drawn kind box; each item's text begins with its name;
 * - a type's item names its count, its relationships (counted by their `count`) and each other end with its count;
 * - an undeclared type's item says "no schema declared";
 * - a switched-off kind drops its item, and its name from every type's item;
 * - `aria-current` marks the selected type or kind;
 * - the list is one Tab stop: one item's button has tabindex 0, the arrow keys move that stop and the focus;
 * - Enter or a click on an item emits `pick` with its selection, Enter once (the browser's own click from it is prevented);
 * - while focus is inside, the list carries the overlay class and is positioned out of the layout; when focus leaves, it is hidden again.
 *
 * The model is the spec's own: Phase 17 records (relationships: Gate 4, Flow 2, Raw 1 = 7; Memories link to it 3 times), Flow 5 (Files link 8),
 * Gate 5, Raw 2 (undeclared), Lonely 0 with no join (on the shelf, not drawn), and Chrono linking nowhere (on the shelf).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import type { ErModel } from '../../../core/er-model.types';
import { kindWordKey } from '../../../core/graph-cloud/record-kinds';
import type { RecordKind } from '../../../core/graph-cloud/record-kinds';
import { kindId, sceneModelOf, type SceneModel } from './er-scene-model';
import { shownScene } from './categories';
import type { Selection } from './selection';
import { DataModelSrListComponent } from './sr-list.component';

const UNDECLARED = 'no schema declared';
const LABEL = 'Types and kinds in the diagram';
const WORDS = {
  'brain.dataModel.list.label': LABEL,
  'brain.dataModel.list.undeclared': UNDECLARED,
  [kindWordKey('fact')]: 'Memories',
  [kindWordKey('chrono')]: 'Chrono',
  [kindWordKey('file')]: 'Files',
  'brain.dataModel.more': '+{{count}} more',
};

function model(): ErModel {
  const t = (type: string, count: number, links: Partial<ErModel['entityTypes'][number]['linkedFrom']> = {}, declared = true) =>
    ({ type, count, declared, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0, ...links } });
  return {
    spaceId: 's', danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 },
    entityTypes: [t('Gate', 5), t('Phase', 17, { facts: 3 }), t('Raw', 2, {}, false), t('Flow', 5, { files: 8 }), t('Lonely', 0)],
    relationships: [
      { from: 'Phase', to: 'Gate', label: 'joins', count: 3 },
      { from: 'Gate', to: 'Phase', label: 'blocks', count: 1 },
      { from: 'Phase', to: 'Flow', label: 'runs', count: 2 },
      { from: 'Raw', to: 'Phase', label: 'cites', count: 1 },
    ],
  };
}

/** The names in the order the list must hold them: types by count then name, then the kinds that link somewhere. */
const ORDER = ['Phase', 'Flow', 'Gate', 'Raw', 'Memories', 'Files'];

function mount(shown?: SceneModel, selection: Selection | null = null): { fixture: ComponentFixture<DataModelSrListComponent>; el: HTMLElement; picks: Selection[] } {
  TestBed.configureTestingModule({ imports: [DataModelSrListComponent, getTranslocoModule({ translation: { en: WORDS } })] });
  const fixture = TestBed.createComponent(DataModelSrListComponent);
  const m = model();
  fixture.componentRef.setInput('model', m);
  fixture.componentRef.setInput('shown', shown ?? sceneModelOf(m));
  fixture.componentRef.setInput('selection', selection);
  const picks: Selection[] = [];
  fixture.componentInstance.pick.subscribe((s) => picks.push(s));
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, picks };
}

const hiding = (...kinds: RecordKind[]): SceneModel => shownScene(sceneModelOf(model()), new Set(kinds));
const list = (el: HTMLElement): HTMLElement => {
  const ul = el.querySelector<HTMLElement>('ul');
  expect(ul, 'no list is drawn').not.toBeNull();
  return ul!;
};
const items = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('ul > li')];
const texts = (el: HTMLElement): string[] => items(el).map((li) => (li.textContent ?? '').replace(/\s+/g, ' ').trim());
const itemOf = (el: HTMLElement, name: string): string => {
  const t = texts(el).find((x) => x.startsWith(name));
  expect(t, `no item begins with ${name}`).toBeDefined();
  return t!;
};
const buttons = (el: HTMLElement): HTMLButtonElement[] => items(el).map((li) => {
  const b = li.querySelectorAll<HTMLButtonElement>('button');
  expect(b, 'an item does not hold exactly one button').toHaveLength(1);
  return b[0]!;
});
const buttonOf = (el: HTMLElement, name: string): HTMLButtonElement => {
  const b = buttons(el)[texts(el).findIndex((t) => t.startsWith(name))];
  expect(b, `no item's button begins with ${name}`).toBeDefined();
  return b!;
};
function key(fixture: ComponentFixture<DataModelSrListComponent>, target: Element, k: string): KeyboardEvent {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
  target.dispatchEvent(e);
  fixture.detectChanges();
  return e;
}

afterEach(() => { TestBed.resetTestingModule(); (document.activeElement as HTMLElement | null)?.blur?.(); });

describe('the Data model list', () => {
  it('is a visually hidden list with its label: one item per drawn type by count then name, then one per drawn kind', () => {
    const { el } = mount();
    expect(list(el).classList.contains('sr-only'), 'the list is not visually hidden').toBe(true);
    expect(list(el).getAttribute('aria-label')).toBe(LABEL);
    expect(texts(el).map((t) => ORDER.find((n) => t.startsWith(n)) ?? t)).toEqual(ORDER);
  });

  it('each type\'s item names its count, its relationships and each other end with its count', () => {
    const { el } = mount();
    const phase = itemOf(el, 'Phase');
    for (const n of ['17', '7', '4', '2', '1', '3']) expect(phase, `Phase's item does not say ${n}`).toMatch(new RegExp(`\\b${n}\\b`));
    for (const other of ['Gate', 'Flow', 'Raw', 'Memories']) expect(phase, `Phase's item does not name ${other}`).toContain(other);
    const flow = itemOf(el, 'Flow');
    for (const n of ['5', '8']) expect(flow, `Flow's item does not say ${n}`).toMatch(new RegExp(`\\b${n}\\b`));
    expect(flow, 'Flow\'s item does not name the Files linking to it').toContain('Files');
  });

  it('an undeclared type says "no schema declared", and a declared one does not', () => {
    const { el } = mount();
    expect(itemOf(el, 'Raw')).toContain(UNDECLARED);
    for (const n of ['Phase', 'Flow', 'Gate']) expect(itemOf(el, n), `${n} is declared`).not.toContain(UNDECLARED);
  });

  it('a switched-off kind drops its item, and its name from the types\' items', () => {
    const before = mount().el;
    expect(itemOf(before, 'Flow'), 'premise: Flow\'s item names the Files linking to it').toContain('Files');
    TestBed.resetTestingModule();
    const { el } = mount(hiding('file'));
    expect(texts(el).some((t) => t.startsWith('Files')), 'the Files item is still listed').toBe(false);
    expect(itemOf(el, 'Flow'), 'Flow\'s item still names the hidden Files').not.toContain('Files');
    TestBed.resetTestingModule();
    const types = mount(hiding('entity')).el;
    expect(texts(types).map((t) => ORDER.find((n) => t.startsWith(n)) ?? t), 'with Types off only the kinds are left').toEqual(['Memories', 'Files']);
  });

  it('aria-current marks the selected type or kind, and nothing else', () => {
    const current = (el: HTMLElement): string[] => items(el).filter((li) => li.querySelector('[aria-current="true"]')).map((li) => ORDER.find((n) => (li.textContent ?? '').trim().startsWith(n)) ?? '?');
    expect(current(mount(undefined, { kind: 'type', id: 'Gate' }).el)).toEqual(['Gate']);
    TestBed.resetTestingModule();
    expect(current(mount(undefined, { kind: 'record-kind', key: 'facts' }).el)).toEqual(['Memories']);
    TestBed.resetTestingModule();
    expect(current(mount(undefined, null).el)).toEqual([]);
  });

  it('is one Tab stop: only one item takes Tab, the selected one or else the first, and nothing else in it is focusable', () => {
    const stops = (el: HTMLElement): HTMLButtonElement[] => buttons(el).filter((b) => b.getAttribute('tabindex') !== '-1');
    const first = mount().el;
    expect(stops(first), 'more or fewer than one item takes Tab').toEqual([buttonOf(first, 'Phase')]);
    expect(first.querySelectorAll('a, input, select, textarea, [tabindex]:not(button)'), 'something other than the items takes focus').toHaveLength(0);
    TestBed.resetTestingModule();
    const sel = mount(undefined, { kind: 'type', id: 'Gate' }).el;
    expect(stops(sel), 'the stop is not on the selected item').toEqual([buttonOf(sel, 'Gate')]);
  });

  it('the arrow keys move the focus and the one Tab stop through the items in order', () => {
    const { fixture, el } = mount();
    const at = (name: string): void => {
      expect(document.activeElement, `the focus is not on ${name}`).toBe(buttonOf(el, name));
      expect(buttons(el).filter((b) => b.getAttribute('tabindex') === '0'), `the Tab stop did not follow to ${name}`).toEqual([buttonOf(el, name)]);
    };
    buttonOf(el, 'Phase').focus();
    fixture.detectChanges();
    key(fixture, buttonOf(el, 'Phase'), 'ArrowDown');
    at('Flow');
    key(fixture, buttonOf(el, 'Flow'), 'ArrowDown');
    at('Gate');
    key(fixture, buttonOf(el, 'Gate'), 'ArrowUp');
    at('Flow');
  });

  it('Enter on an item picks it once, and a click picks it too', () => {
    const { fixture, el, picks } = mount();
    const e = key(fixture, buttonOf(el, 'Gate'), 'Enter');
    expect(picks).toEqual([{ kind: 'type', id: 'Gate' }]);
    expect(e.defaultPrevented, 'the browser would click the button from Enter too: a second pick').toBe(true);
    buttonOf(el, 'Memories').click();
    fixture.detectChanges();
    expect(picks).toEqual([{ kind: 'type', id: 'Gate' }, { kind: 'record-kind', key: 'facts' }]);
  });

  it('while focus is inside, the list is an overlay out of the layout; when it leaves, the list is hidden again', () => {
    const { fixture, el } = mount();
    expect(list(el).classList.contains('sr-overlay'), 'the list is an overlay before it holds focus').toBe(false);
    buttonOf(el, 'Phase').focus();
    fixture.detectChanges();
    expect(list(el).classList.contains('sr-overlay'), 'the list holding focus is not an overlay').toBe(true);
    expect(getComputedStyle(list(el)).position, 'the overlay takes layout space').toBe('absolute');
    buttonOf(el, 'Phase').blur();
    fixture.detectChanges();
    expect(list(el).classList.contains('sr-overlay'), 'the list stayed an overlay after focus left').toBe(false);
    expect(list(el).classList.contains('sr-only')).toBe(true);
  });

  /**
   * Drive of 2026-12-11 (finding 3): an item's relationships ran past the overlay's edge and were cut ("...Pitf"). A browser's button keeps its
   * text on one line (`white-space: pre` in its own sheet, which the overlay's `white-space: normal` on the list never reaches), so the words
   * after the name say they wrap, and break inside a long name too. jsdom measures no layout: the declaration is what is read.
   */
  it('an item\'s words wrap inside the overlay: they declare their own white-space, which a button\'s own sheet would otherwise keep on one line (drive finding 3)', () => {
    const { fixture, el } = mount();
    buttonOf(el, 'Phase').focus();
    fixture.detectChanges();
    const words = el.querySelector<HTMLElement>('ul > li .dl-words');
    expect(words, 'an item holds its words').not.toBeNull();
    expect(getComputedStyle(words!).whiteSpace, 'the words do not wrap').toBe('normal');
    expect(getComputedStyle(words!).overflowWrap, 'a long name in the words does not break').toBe('anywhere');
  });
});

/**
 * Q-1118, drive 6 (D6-3): on the bench's 120 types an item listed all 63 relationships of its type and was taller than the overlay (max-height the
 * scene's height less 16 px); a script-focused item scrolled to its middle and no edge of its ring showed, a Tab-focused one showed its top. An item
 * is never taller than the overlay: its words end at the last whole line that fits, the full text stays in the button's text (its accessible name),
 * and a focused item is scrolled to with its ring inside the overlay.
 *
 * jsdom measures no layout, so the rules are read where they are declared (the component's own style text, as the drive-finding-3 case above reads
 * the wrap): what only a browser shows (the heights, the scroll) is a drive's to see.
 */
describe('the Data model list: an item never outgrows the overlay (Q-1118 drive 6, D6-3)', () => {
  const OTHERS = 63;

  function hubMount(): { fixture: ComponentFixture<DataModelSrListComponent>; el: HTMLElement } {
    const t = (type: string, count: number) => ({ type, count, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } });
    const others = Array.from({ length: OTHERS }, (_, i) => `Relationship-${String(i).padStart(2, '0')}`);
    const m: ErModel = {
      spaceId: 's', danglingEdges: 0, truncated: null, totals: { entities: 0, edges: 0 },
      entityTypes: [t('Hub', 100), ...others.map((o) => t(o, 1))],
      relationships: others.map((o) => ({ from: 'Hub', to: o, label: 'joins', count: 1 })),
    };
    TestBed.configureTestingModule({ imports: [DataModelSrListComponent, getTranslocoModule({ translation: { en: WORDS } })] });
    const fixture = TestBed.createComponent(DataModelSrListComponent);
    fixture.componentRef.setInput('model', m);
    fixture.componentRef.setInput('shown', sceneModelOf(m));
    fixture.detectChanges();
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }

  /** The declarations of every rule of the component's style text whose selector holds `selector`, as one string ('' when none). */
  function declared(selector: string): string {
    const text = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n');
    const out: string[] = [];
    for (const m of text.matchAll(/(?:^|[}\s])([^{}@]*)\{([^{}]*)\}/g)) {
      // the emulated encapsulation adds an attribute to each compound selector: the rule is read by the selector it was written with
      if (m[1]!.split(',').some((s) => s.replace(/\[[^\]]*\]/g, '').trim() === selector)) out.push(m[2]!);
    }
    return out.join(' ');
  }

  /** The text a screen reader reads of a button: its content less every subtree marked aria-hidden. */
  const nameOf = (b: HTMLElement): string => {
    const read = (n: Node): string => n.nodeType === Node.TEXT_NODE ? (n.textContent ?? '')
      : (n as Element).getAttribute?.('aria-hidden') === 'true' ? '' : [...n.childNodes].map(read).join('');
    return read(b).replace(/\s+/g, ' ');
  };

  it('an item keeps every relationship in its accessible name, however many: the words a sighted reader sees are the first few, a hidden copy holds them all', () => {
    const { el } = hubMount();
    const hub = items(el).find((li) => (li.textContent ?? '').trim().startsWith('Hub'));
    expect(hub, 'the hub has an item').toBeDefined();
    const name = nameOf(hub!.querySelector('button')!);
    for (let i = 0; i < OTHERS; i++) expect(name, `relationship ${i} is missing from the item's accessible name`).toContain(`Relationship-${String(i).padStart(2, '0')}`);
    expect(name, 'the name says "more" for relationships it lists in full').not.toContain('more');
  });

  /**
   * G-1 (lens sweep of review 5): the clamp ended an item's words at a whole line with no sign that more follows. The words a sighted reader sees end
   * with "+K more", K the relationships left out, translated; the accessible name keeps all of them.
   */
  it('the words a sighted reader sees end with "+K more" for the K relationships left out, and K is the number left out', () => {
    const { el } = hubMount();
    const hub = items(el).find((li) => (li.textContent ?? '').trim().startsWith('Hub'))!;
    const visible = hub.querySelector<HTMLElement>('.dl-words');
    expect(visible, 'the item holds its words').not.toBeNull();
    expect(visible!.getAttribute('aria-hidden'), 'the shortened words are read twice by a screen reader').toBe('true');
    const text = (visible!.textContent ?? '').replace(/\s+/g, ' ').trim();
    const shown = OTHERS - Number(/\+(\d+) more$/.exec(text)?.[1] ?? Number.NaN);
    expect(text, 'the visible words do not end with a translated "+K more"').toMatch(/\+\d+ more$/);
    expect(shown, 'at least one relationship is shown, and some are left out').toBeGreaterThan(0);
    expect(shown).toBeLessThan(OTHERS);
    for (let i = 0; i < shown; i++) expect(text, `relationship ${i} is not among the first ${shown}`).toContain(`Relationship-${String(i).padStart(2, '0')}`);
    expect(text, 'a relationship counted in "+K more" is also written out').not.toContain(`Relationship-${String(shown).padStart(2, '0')}`);
  });

  it('an item whose relationships all fit shows no "+K more" and keeps one copy of its words', () => {
    const { el } = mount();
    const phase = items(el).find((li) => (li.textContent ?? '').trim().startsWith('Phase'))!;
    expect(phase.textContent, 'a short item says more follows').not.toMatch(/more/);
    expect(phase.querySelector('[aria-hidden="true"]:not(.pr-swatch)'), 'a short item is read twice').toBeNull();
  });

  it('the overlay is held in a box of its own size, and an item\'s words are held to that box\'s height less what the overlay and the item spend', () => {
    const { fixture, el } = hubMount();
    buttonOf(el, 'Hub').focus();
    fixture.detectChanges();
    const frame = list(el).closest('.sr-frame');
    expect(frame, 'the list is not inside a box that gives the overlay its room').not.toBeNull();
    expect(declared('.sr-frame'), 'the box takes the pointer from the scene').toMatch(/pointer-events:\s*none/);
    expect(declared('.sr-only.sr-overlay'), 'the overlay can be taller than its box').toMatch(/max-height:\s*100%/);
    const words = declared('.dl-words');
    expect(words, 'the words of an item can be taller than the overlay: they are not held to its height').toMatch(/max-height:\s*calc\(var\(--sr-room\)\s*-\s*var\(--sr-chrome\)\)/);
    expect(words, 'the words past the last line that fits are not cut').toMatch(/overflow:\s*hidden/);
    expect(words, 'the cut is not at a whole line').toMatch(/max-height:\s*round\(down,\s*calc\(var\(--sr-room\)\s*-\s*var\(--sr-chrome\)\),\s*1lh\)/);
  });

  it('the items are told the height of that box when it changes, and nothing when only its width does; the watch ends with the list (Q-1121)', () => {
    let height = 0;
    const watches: { tell: () => void; at: Element[]; live: boolean }[] = [];
    class HeldObserver {
      private readonly watch: (typeof watches)[number];
      constructor(tell: () => void) { this.watch = { tell, at: [], live: true }; watches.push(this.watch); }
      observe(e: Element): void { this.watch.at.push(e); }
      unobserve(): void { /* nothing here stops watching one element */ }
      disconnect(): void { this.watch.live = false; }
    }
    const size = vi.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => height);
    vi.stubGlobal('ResizeObserver', HeldObserver);
    try {
      const { fixture, el } = hubMount(), frame = list(el).closest<HTMLElement>('.sr-frame')!;
      const watch = watches.find((w) => w.at.includes(frame));
      expect(watch, 'nobody watches the box').toBeDefined();
      const room = (): string => frame.style.getPropertyValue('--sr-room'), told = vi.spyOn(frame.style, 'setProperty');
      height = 700; watch!.tell();
      expect(room(), 'the items are not told the height').toBe('700px');
      watch!.tell();
      expect(told, 'the same height told again has every item worked out again').toHaveBeenCalledTimes(1);
      height = 400; watch!.tell();
      expect(room(), 'the items keep the height of before').toBe('400px');
      fixture.destroy();
      expect(watch!.live, 'the box is watched after the list went').toBe(false);
    } finally { size.mockRestore(); vi.unstubAllGlobals(); }
  });

  /*
   * Opening the list changes nothing its items take from it (Q-1121). A style they inherit has the browser work out the style of every item again,
   * and a width lay every item out again: a tenth of a second each for 2,000 items, in which the page does not answer. And at the one pixel the
   * page's own sr-only rule gives a hidden box, the words of an item break at every letter: thousands of items took seconds to lay out.
   */
  it('opening as an overlay changes nothing the items take from the list: no style they inherit, and no width', () => {
    const { fixture, el } = hubMount();
    buttonOf(el, 'Hub').focus();
    fixture.detectChanges();
    const INHERITED = ['white-space', 'pointer-events', 'color', 'font', 'font-size', 'line-height', 'cursor', 'visibility', 'text-align', 'letter-spacing', 'overflow-wrap', 'list-style'];
    const WIDTH = ['width', 'min-width', 'max-width', 'margin', 'padding', 'border', 'border-width', 'box-sizing', 'display', 'scrollbar-gutter', 'scrollbar-width'];
    const names = declared('.sr-only.sr-overlay').split(';').map((d) => d.split(':')[0]!.trim());
    expect(names, 'premise: the overlay\'s rule was not read').toContain('max-height');
    expect(names.filter((n) => INHERITED.includes(n)), 'opening the list has every item\'s style worked out again').toEqual([]);
    expect(names.filter((n) => WIDTH.includes(n)), 'opening the list has every item laid out again').toEqual([]);
    // what the overlay needs of both stands on the list in either state. The selector names the class, so it wins over the page's own sr-only rule
    // by itself; and the room of the scrollbar is kept, or the one that comes as the list opens makes every item narrower
    const list = declared('ul.sr-only');
    for (const [needs, why] of [
      [/white-space:\s*normal/, 'the words stay on one line'], [/pointer-events:\s*auto/, 'the open list takes no pointer'],
      [/(?:^|[\s;])width:\s*auto/, 'the hidden list is one pixel wide'], [/max-width:\s*min\(420px,\s*100%\)/, 'the list may be wider than the overlay'],
      [/scrollbar-gutter:\s*stable/, 'the list keeps no room for its scrollbar'],
    ] as const) expect(list, why).toMatch(needs);
  });

  it('a focused item is scrolled to with its whole ring inside the overlay: the overlay\'s scrollport and the item keep room for the ring (2 px at 1 px out)', () => {
    const { fixture, el } = hubMount();
    buttonOf(el, 'Hub').focus();
    fixture.detectChanges();
    const ring = 2 + 1;
    const padding = /scroll-padding:\s*(\d+)px/.exec(declared('.sr-only.sr-overlay'));
    expect(padding, 'the overlay does not keep room at its scrollport\'s edges for a scrolled-to item\'s ring').not.toBeNull();
    expect(Number(padding![1]), 'the overlay\'s room is less than the ring').toBeGreaterThanOrEqual(ring);
    // a scroll-margin on the li would do nothing: focus() scrolls the button, which the margin does not reach (G-2); the ring inside the overlay is checked in the browser (tools/flow-checks/_axe-scenes.mjs)
    expect(declared('li'), 'a scroll-margin on the item scrolls nothing: the button is what focus scrolls to').not.toMatch(/scroll-margin/);
  });
});

/**
 * Q-1118 (D5 as amended by V5): the scene's boxes are drawn on a canvas, so the list is the keyboard route to a box and the scene draws the focus
 * ring on the box whose item holds focus. The list gains `focusItem(id)` (the tab focuses a box's item after a panel pick and after the 600 px
 * flip) and a `focusedId` output, which follows focusin and focusout, null when focus leaves the list (not the arrow keys' private stop, which the
 * selection resets).
 */
describe('the Data model list: focusItem and focusedId (Q-1118 D5, V5)', () => {
  type Focusable = { focusItem?: (id: string) => void; focusedId?: { subscribe(fn: (id: string | null) => void): unknown } };

  it('focusItem(id) moves focus to that item\'s button and makes it the Tab stop', () => {
    const { fixture, el } = mount();
    buttonOf(el, 'Phase').focus();
    const c = fixture.componentInstance as unknown as Focusable;
    expect(typeof c.focusItem, 'the list has no focusItem(id)').toBe('function');
    c.focusItem!('Gate');
    fixture.detectChanges();
    expect(document.activeElement, 'focusItem did not move focus to the item').toBe(buttonOf(el, 'Gate'));
    expect(buttonOf(el, 'Gate').tabIndex, 'the focused item is not the Tab stop').toBe(0);
    expect(buttonOf(el, 'Phase').tabIndex, 'the item focus left is still a Tab stop').toBe(-1);
  });

  it('focusItem of an id the list does not hold leaves focus where it was', () => {
    const { fixture, el } = mount();
    buttonOf(el, 'Flow').focus();
    const c = fixture.componentInstance as unknown as Focusable;
    expect(typeof c.focusItem, 'the list has no focusItem(id)').toBe('function');
    c.focusItem!('Lonely');
    fixture.detectChanges();
    expect(document.activeElement, 'focusItem of an undrawn box moved focus').toBe(buttonOf(el, 'Flow'));
  });

  it('focusItem opens the overlay when the canvas draws no ring (the scene unavailable or still loading), and not when it does (lens D, accessibility)', () => {
    const { fixture, el } = mount();
    const c = fixture.componentInstance as unknown as Focusable;
    c.focusItem!('Gate');
    fixture.detectChanges();
    expect(list(el).classList.contains('sr-overlay'), 'premise: with the canvas drawing, focusItem keeps the overlay closed (its ring shows the focus)').toBe(false);
    (document.activeElement as HTMLElement | null)?.blur();
    fixture.detectChanges();
    fixture.componentRef.setInput('canvasRings', false);
    fixture.detectChanges();
    c.focusItem!('Flow');
    fixture.detectChanges();
    expect(document.activeElement, 'focusItem did not move focus to the item').toBe(buttonOf(el, 'Flow'));
    expect(list(el).classList.contains('sr-overlay'), 'focus landed on a hidden item with no canvas ring and no overlay (WCAG 2.4.7)').toBe(true);
  });

  it('an item focused from the panel while the canvas drew keeps an indicator when the canvas then stops drawing (context lost, out of memory; WCAG 2.4.7, R4-F1)', () => {
    const { fixture, el } = mount();
    const c = fixture.componentInstance as unknown as Focusable;
    c.focusItem!('Gate');
    fixture.detectChanges();
    expect(list(el).classList.contains('sr-overlay'), 'premise: with the canvas drawing, focusItem keeps the overlay closed (its ring shows the focus)').toBe(false);
    fixture.componentRef.setInput('canvasRings', false);
    fixture.detectChanges();
    expect(document.activeElement, 'premise: focus stays on the item').toBe(buttonOf(el, 'Gate'));
    expect(list(el).classList.contains('sr-overlay'), 'the canvas stopped drawing its ring and the focused item shows no overlay either').toBe(true);
  });

  /**
   * D7-2 (drive 7, host GPU): an item focused while the overlay is closed was scrolled to inside the list's 1 px clipped box, so the overlay that
   * opened afterwards showed the item off its top. The list scrolls the item that holds focus into the overlay once the overlay box exists. jsdom
   * has no layout, so scrollTop is not readable: the spec spies on `scrollIntoView` (jsdom has none; the spy installs one) and records whether the
   * overlay class was already on the list at the call, which is what makes the scroll reach the overlay's box and not the clipped one.
   */
  describe('the item that holds focus is scrolled into the overlay when it opens (D7-2)', () => {
    type Scroll = { target: Element; options: ScrollIntoViewOptions | undefined; overlayOpen: boolean };
    let original: unknown;
    let scrolls: Scroll[];
    beforeEach(() => {
      original = (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      scrolls = [];
      Element.prototype.scrollIntoView = function (this: Element, options?: boolean | ScrollIntoViewOptions) {
        scrolls.push({ target: this, options: typeof options === 'object' ? options : undefined, overlayOpen: this.closest('ul')?.classList.contains('sr-overlay') ?? false });
      };
    });
    afterEach(() => {
      if (original === undefined) delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      else Element.prototype.scrollIntoView = original as Element['scrollIntoView'];
    });
    const last = (el: HTMLElement): HTMLButtonElement => buttons(el)[buttons(el).length - 1]!;

    it('focusItem of an item far down the list, with the canvas drawing no ring, scrolls that item into the opened overlay', () => {
      const { fixture, el } = mount();
      fixture.componentRef.setInput('canvasRings', false);
      fixture.detectChanges();
      (fixture.componentInstance as unknown as Focusable).focusItem!(kindId('files'));
      fixture.detectChanges();
      expect(document.activeElement, 'premise: focus is on the last item').toBe(last(el));
      expect(list(el).classList.contains('sr-overlay'), 'premise: the overlay is open').toBe(true);
      const mine = scrolls.filter((s) => s.target === last(el));
      expect(mine.length, 'the focused item was not scrolled into the overlay: it stays where the closed 1 px box left it (D7-2)').toBeGreaterThan(0);
      expect(mine.every((s) => s.overlayOpen), 'the item was scrolled while the overlay was still the clipped box').toBe(true);
      expect(mine[mine.length - 1]!.options?.block, 'the scroll must move the item only as far as it needs').toBe('nearest');
    });

    it('an item focused quietly while the canvas drew is scrolled into the overlay when the canvas then stops drawing', () => {
      const { fixture, el } = mount();
      (fixture.componentInstance as unknown as Focusable).focusItem!(kindId('files'));
      fixture.detectChanges();
      expect(list(el).classList.contains('sr-overlay'), 'premise: the overlay is closed while the canvas draws the ring').toBe(false);
      expect(scrolls.filter((s) => s.overlayOpen), 'premise: nothing is scrolled in an open overlay yet').toEqual([]);
      fixture.componentRef.setInput('canvasRings', false);
      fixture.detectChanges();
      expect(list(el).classList.contains('sr-overlay'), 'premise: the overlay opened').toBe(true);
      const mine = scrolls.filter((s) => s.target === last(el) && s.overlayOpen);
      expect(mine.length, 'the item that held focus was not scrolled into the overlay when it opened (D7-2)').toBeGreaterThan(0);
      expect(mine[mine.length - 1]!.options?.block).toBe('nearest');
    });

    it('focus coming in by script without the canvas ring opens the overlay and scrolls the focused item into it as well', () => {
      const { fixture, el } = mount();
      last(el).focus();
      fixture.detectChanges();
      expect(list(el).classList.contains('sr-overlay'), 'premise: focus that is not quiet opens the overlay').toBe(true);
      expect(scrolls.some((s) => s.target === last(el) && s.overlayOpen), 'the item focused as the overlay opened was not scrolled into it').toBe(true);
    });
  });

  it('focusedId follows focusin and focusout: each item focused, then null when focus leaves the list', () => {
    const { fixture, el } = mount();
    const c = fixture.componentInstance as unknown as Focusable;
    expect(c.focusedId, 'the list has no focusedId output').toBeDefined();
    const seen: (string | null)[] = [];
    c.focusedId!.subscribe((id) => seen.push(id));
    buttonOf(el, 'Flow').focus();
    fixture.detectChanges();
    buttonOf(el, 'Gate').focus();
    fixture.detectChanges();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    try {
      outside.focus();
      fixture.detectChanges();
    } finally { outside.remove(); }
    expect(seen, 'focusedId did not follow the focus into each item and out of the list').toEqual(['Flow', 'Gate', null]);
  });
});
