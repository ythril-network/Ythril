/**
 * The shared bar's checkbox menu (bundle-441, design 4.4; R11, R12, R13, guard G4b, vet g1's keyboard fixes, vet g2 P4).
 *
 * Each case is a clause of the design: one checkbox per entry with its count, checked when shown (R11); All and None emit a new set and never
 * change the one they were given (R12); the menu is marked, and says "some hidden" to a screen reader, while any entry it holds is off, and a
 * hidden key it does not hold marks nothing (R13); Escape inside the open menu closes it, is the menu's own (default prevented, so it never
 * clears the Graph tab's pick) and puts the focus on its summary (G4b); a press outside or the focus leaving closes it (vet g1); a long list
 * shows its first 500 entries while All and None still act on every entry (P4).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { ViewBarMenuComponent, type MenuEntry } from './view-bar-menu.component';

const LABEL = 'Entity types';
const ENTRIES: MenuEntry[] = [
  { key: 'thing', label: 'thing', count: 30 },
  { key: 'person', label: 'person', count: 12 },
  { key: 'org', label: 'org', count: 1 },
];
/** The most entries the menu lists (vet g2 P4). */
const LISTED_CAP = 500;

interface Mounted { fixture: ComponentFixture<ViewBarMenuComponent>; host: HTMLElement; emitted: Array<ReadonlySet<string>> }

function mount(hidden: ReadonlySet<string> = new Set(), entries: MenuEntry[] = ENTRIES): Mounted {
  TestBed.configureTestingModule({
    imports: [ViewBarMenuComponent, getTranslocoModule({ translation: { en: { 'viewBar.menu.all': 'All', 'viewBar.menu.none': 'None', 'viewBar.menu.marked': 'some hidden' } } })],
  });
  const fixture = TestBed.createComponent(ViewBarMenuComponent);
  fixture.componentRef.setInput('label', LABEL);
  fixture.componentRef.setInput('entries', entries);
  fixture.componentRef.setInput('hidden', hidden);
  const emitted: Array<ReadonlySet<string>> = [];
  fixture.componentInstance.hiddenChange.subscribe((s: ReadonlySet<string>) => emitted.push(s));
  const host = fixture.nativeElement as HTMLElement;
  document.body.appendChild(host);
  fixture.detectChanges();
  return { fixture, host, emitted };
}
const details = (m: Mounted): HTMLDetailsElement => m.host.querySelector('details') as HTMLDetailsElement;
const summary = (m: Mounted): HTMLElement => m.host.querySelector('summary') as HTMLElement;
const boxes = (m: Mounted): HTMLInputElement[] => Array.from(m.host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
const buttonNamed = (m: Mounted, word: string): HTMLButtonElement =>
  Array.from(m.host.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === word) as HTMLButtonElement;
function open(m: Mounted): void { details(m).open = true; details(m).dispatchEvent(new Event('toggle')); m.fixture.detectChanges(); }

afterEach(() => {
  document.body.innerHTML = '';
  TestBed.resetTestingModule();
});

describe('the shared checkbox menu', () => {
  it('lists one checkbox per entry with its count, checked when shown', () => {
    const m = mount(new Set(['person']));
    open(m);
    const rows = boxes(m).map((b) => ({ text: b.closest('label')?.textContent?.replace(/\s+/g, ' ').trim(), checked: b.checked }));
    expect(rows).toEqual([
      { text: 'thing 30', checked: true },
      { text: 'person 12', checked: false },
      { text: 'org 1', checked: true },
    ]);
    expect(m.host.querySelector('fieldset legend')?.textContent?.trim()).toBe(LABEL);
  });

  it('a checkbox unticked hides its entry and ticked shows it again, emitting a new set', () => {
    const given = new Set(['person']);
    const m = mount(given);
    open(m);
    boxes(m)[0].click();
    boxes(m)[1].click();
    expect([...m.emitted[0]].sort()).toEqual(['person', 'thing']);
    expect(m.emitted.every((s) => s !== given)).toBe(true);
    expect([...given], 'the set it was given is not changed').toEqual(['person']);
  });

  it('All shows every entry and None hides every entry, emitting a new set', () => {
    const given = new Set(['org']);
    const m = mount(given);
    open(m);
    buttonNamed(m, 'None').click();
    buttonNamed(m, 'All').click();
    expect([...m.emitted[0]].sort()).toEqual(['org', 'person', 'thing']);
    expect([...m.emitted[1]]).toEqual([]);
    expect(m.emitted[0]).not.toBe(given);
    expect([...given]).toEqual(['org']);
  });

  it('the menu is marked, and its name says some are hidden, when any entry is off', () => {
    const shown = mount();
    expect(details(shown).classList.contains('marked')).toBe(false);
    expect(summary(shown).textContent).not.toContain('some hidden');
    document.body.innerHTML = '';
    TestBed.resetTestingModule();
    const m = mount(new Set(['org']));
    expect(details(m).classList.contains('marked')).toBe(true);
    expect(summary(m).textContent).toContain(LABEL);
    expect(summary(m).textContent).toContain('some hidden');
  });

  it('a hidden key the entries do not hold does not mark the menu', () => {
    const m = mount(new Set(['planet']));
    expect(details(m).classList.contains('marked')).toBe(false);
  });

  it('Escape inside the open menu closes it, is not passed on, and puts the focus on its summary (G4b)', () => {
    const m = mount();
    open(m);
    const box = boxes(m)[0];
    box.focus();
    const ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    box.dispatchEvent(ev);
    m.fixture.detectChanges();
    expect(details(m).open).toBe(false);
    expect(ev.defaultPrevented, 'the Escape is the menu\'s, not the pick\'s').toBe(true);
    expect(document.activeElement).toBe(summary(m));
  });

  it('a press outside the open menu closes it, and a press inside does not', () => {
    const m = mount();
    open(m);
    boxes(m)[0].dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    m.fixture.detectChanges();
    expect(details(m).open).toBe(true);
    document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    m.fixture.detectChanges();
    expect(details(m).open).toBe(false);
  });

  it('closes when the focus leaves it', () => {
    const m = mount();
    const outside = document.createElement('button');
    document.body.appendChild(outside);
    open(m);
    boxes(m)[0].focus();
    boxes(m)[0].dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: outside }));
    outside.focus();
    m.fixture.detectChanges();
    expect(details(m).open).toBe(false);
  });

  it('lists at most 500 entries, and All and None act on every entry', () => {
    const many: MenuEntry[] = Array.from({ length: LISTED_CAP + 100 }, (_, i) => ({ key: `label-${i}`, label: `label-${i}`, count: 1 }));
    const m = mount(new Set(), many);
    open(m);
    expect(boxes(m)).toHaveLength(LISTED_CAP);
    expect(m.host.textContent).toContain('100');
    buttonNamed(m, 'None').click();
    expect(m.emitted[0].size).toBe(many.length);
    expect(m.emitted[0].has(`label-${many.length - 1}`), 'an entry past the listed ones is hidden too').toBe(true);
  });
});
