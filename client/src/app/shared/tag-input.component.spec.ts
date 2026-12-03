/**
 * The tag input's suggestions are options a keyboard reaches (Q-944).
 *
 * A suggestion bound `(mousedown)` alone did nothing from the keyboard: a reader who cannot point had no way to take one. They are now
 * `role="option"` in a listbox the input owns (`aria-activedescendant`), moved with the arrow keys and taken with Enter, and a click takes
 * one (the `mousedown` only keeps the focus in the input).
 *
 * The suggestion list also follows what is typed: it was a `computed` over plain fields, so it read once and never again.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { getTranslocoModule } from '../testing/transloco-testing';
import { TagInputComponent } from './tag-input.component';

function make(props: Partial<TagInputComponent> = {}) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [TagInputComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(TagInputComponent);
  const emitted: string[][] = [];
  fixture.componentInstance.valueChange.subscribe(v => emitted.push(v));
  Object.assign(fixture.componentInstance, { suggestions: ['alpha', 'beta', 'gamma'], ...props });
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const input = el.querySelector('input') as HTMLInputElement;
  const options = () => [...el.querySelectorAll<HTMLElement>('[role="option"]')];
  const key = (k: string) => { input.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); fixture.detectChanges(); };
  const open = () => { input.dispatchEvent(new Event('focus')); fixture.detectChanges(); };
  return { fixture, emitted, el, input, options, key, open };
}

describe('TagInputComponent suggestions (Q-944)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('are options in a listbox, and a click takes one while a mousedown only keeps the focus', () => {
    const { options, emitted, fixture, el, open } = make();
    open();
    expect(el.querySelector('[role="listbox"]'), 'a listbox holds the options').not.toBeNull();
    expect(options().map(o => o.textContent?.trim())).toEqual(['alpha', 'beta', 'gamma']);

    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    options()[1]!.dispatchEvent(down);
    expect(down.defaultPrevented, 'mousedown must not pull the focus out of the input').toBe(true);
    expect(emitted, 'a mousedown alone takes nothing').toEqual([]);

    options()[1]!.click();
    fixture.detectChanges();
    expect(emitted).toEqual([['beta']]);
  });

  it('the arrow keys move through the options, the input names the active one, and Enter takes it', () => {
    const { options, emitted, input, key, open } = make();
    open();
    key('ArrowDown');
    key('ArrowDown');
    expect(options().map(o => o.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[1]!.id);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    key('ArrowUp');
    expect(options().map(o => o.getAttribute('aria-selected'))).toEqual(['true', 'false', 'false']);
    key('ArrowDown');
    key('Enter');
    expect(emitted).toEqual([['beta']]);
  });

  it('Enter with no option chosen still takes the typed text', () => {
    const { emitted, fixture, input, key, open } = make();
    open();
    input.value = 'delta';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    key('Enter');
    expect(emitted).toEqual([['delta']]);
  });

  it('follow what is typed and what is already taken', () => {
    const { fixture, input, options, open } = make({ value: ['alpha'] });
    open();
    expect(options().map(o => o.textContent?.trim()), 'a taken tag is not offered again').toEqual(['beta', 'gamma']);
    input.value = 'ga';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(options().map(o => o.textContent?.trim()), 'the list narrows to what is typed').toEqual(['gamma']);
  });
});
