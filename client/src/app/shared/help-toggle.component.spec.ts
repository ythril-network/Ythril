/**
 * Every "?" toggle starts from the app-wide help default, keeps the reader's click, and follows a change of the default (F-47).
 *
 * The toggle was closed by default with no way to change that. Now each toggle's `open` follows HelpModeService's
 * `openByDefault` until it is clicked; a click holds only until the default changes, and then every toggle takes the new
 * default (the design's linkedSignal, whose seven steps the premise probe ran on bare signals: E:/TMP/Ythril/scratch/f47/probe).
 * These are the probe's seven steps on real components: two toggles, and a third created after the change, read through
 * the button's `aria-expanded` and the box's `hidden`, which is what a reader and a screen reader get.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../testing/transloco-testing';
import { HelpToggleComponent } from './help-toggle.component';
import { HelpModeService } from '../core/help-mode.service';

type Toggle = ComponentFixture<HelpToggleComponent>;

function make(): Toggle {
  const f = TestBed.createComponent(HelpToggleComponent);
  f.componentRef.setInput('label', 'f47.label');
  f.detectChanges();
  return f;
}
const button = (f: Toggle) => (f.nativeElement as HTMLElement).querySelector('button')!;
const box = (f: Toggle) => (f.nativeElement as HTMLElement).querySelector<HTMLElement>('.explain')!;
/** What the reader sees: the button's state, and the box shown or not. Both must agree. */
function isOpen(f: Toggle): boolean {
  f.detectChanges();
  const expanded = button(f).getAttribute('aria-expanded');
  expect(expanded === 'true', 'aria-expanded and the box agree').toBe(!box(f).hidden);
  return expanded === 'true';
}
function click(f: Toggle): void { button(f).click(); f.detectChanges(); }

describe('HelpToggleComponent — follows the app-wide help default', () => {
  beforeEach(() => {
    localStorage.clear(); sessionStorage.clear();
    window.history.replaceState(null, '', '/brain');
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [HelpToggleComponent, getTranslocoModule()] });
  });
  afterEach(() => { TestBed.resetTestingModule(); localStorage.clear(); sessionStorage.clear(); });

  it('the probe\'s seven steps: a click holds until the default changes, then every toggle takes the default', () => {
    const help = TestBed.inject(HelpModeService);
    const a = make(), b = make();
    const state = () => [isOpen(a), isOpen(b)];

    expect(state(), '1 default closed').toEqual([false, false]);
    click(a);
    expect(state(), '2 click a open').toEqual([true, false]);
    help.setPreference('shown');
    expect(state(), '3 default open: both open').toEqual([true, true]);
    click(a);
    expect(state(), '4 click a closed').toEqual([false, true]);
    help.setPreference('hidden');
    expect(state(), '5 default closed: both closed').toEqual([false, false]);
    help.setPreference('shown');
    expect(state(), '6 default open: both open').toEqual([true, true]);
    const c = make();
    expect(isOpen(c), '7 a toggle created after the change starts open').toBe(true);
  });

  // In the seven steps a click always lands where the next default goes, so a toggle that kept its click would show the same as
  // one that took the default: toggle a cannot fail steps 3 and 5. Clicking it back to where it started makes the reset visible.
  it('a toggle clicked back to the default it started from still takes the next default', () => {
    const help = TestBed.inject(HelpModeService);
    const a = make();
    click(a); click(a);
    expect(isOpen(a), 'two clicks leave it where the default put it').toBe(false);
    help.setPreference('shown');
    expect(isOpen(a), 'the default opened: a, though clicked, opens').toBe(true);
    click(a); click(a);
    expect(isOpen(a)).toBe(true);
    help.setPreference('hidden');
    expect(isOpen(a), 'the default closed: a closes').toBe(false);
  });

  it('a reader who chose open finds every toggle open on a fresh page', () => {
    localStorage.setItem('ythril.help', 'shown');
    expect(isOpen(make())).toBe(true);
  });

  it('a host value for the tab opens them, and the reader\'s own choice beats it', () => {
    sessionStorage.setItem('ythril.help.host', 'shown');
    const help = TestBed.inject(HelpModeService);
    const a = make();
    expect(isOpen(a)).toBe(true);
    help.setPreference('hidden');
    expect(isOpen(a)).toBe(false);
  });
});
