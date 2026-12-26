/**
 * The shared pick row (bundle-431, Q-1059; design 8.8, 9.10): the row the Graph's side lists and the Data model's panels and list draw.
 *
 * Each case is a clause of the design:
 * - one button of type button, its label as text (a name that is markup creates no element);
 * - a swatch hidden from assistive technology, drawn only as `var(--<token>)` from a token name; anything else never reaches the page;
 * - the count when there is one, nothing when it is null;
 * - `aria-current` from `current`, absent when false;
 * - the note when there is one ("no schema declared"), nothing when it is null;
 * - a click emits `press` once.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../testing/transloco-testing';
import { PickRowComponent } from './pick-row.component';

function mount(inputs: Record<string, unknown>): { fixture: ComponentFixture<PickRowComponent>; host: HTMLElement; button: HTMLButtonElement; pressed: number[] } {
  TestBed.configureTestingModule({ imports: [PickRowComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(PickRowComponent);
  for (const [k, v] of Object.entries({ label: 'Phase', colour: 'kind-facts', count: 17, current: false, note: null, ...inputs })) fixture.componentRef.setInput(k, v);
  const pressed: number[] = [];
  fixture.componentInstance.press.subscribe(() => pressed.push(1));
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const buttons = host.querySelectorAll<HTMLButtonElement>('button');
  expect(buttons, 'the row is one button').toHaveLength(1);
  return { fixture, host, button: buttons[0]!, pressed };
}

/** Every inline style the row writes, as written. */
const stylesIn = (host: HTMLElement): string => [...host.querySelectorAll<HTMLElement>('[style]')].map((e) => e.getAttribute('style') ?? '').join(' ; ');

afterEach(() => TestBed.resetTestingModule());

describe('the shared pick row', () => {
  it('is one button of type button whose text is its label; a label that is markup is text', () => {
    const m = mount({ label: 'Phase' });
    expect(m.button.type).toBe('button');
    expect(m.button.querySelector('.pr-name')?.textContent?.trim()).toBe('Phase');
    TestBed.resetTestingModule();
    const hostile = '<img src=x onerror=window.__pickRowHostile=1>';
    const h = mount({ label: hostile });
    expect(h.button.querySelector('.pr-name')?.textContent?.trim()).toBe(hostile);
    expect(h.button.querySelector('img'), 'the label created an element').toBeNull();
  });

  it('draws a swatch hidden from assistive technology in the token it is given, as var(--token)', () => {
    const m = mount({ colour: 'kind-chrono' });
    const swatch = m.button.querySelector<HTMLElement>('.pr-swatch');
    expect(swatch, 'no swatch in the row').not.toBeNull();
    expect(swatch?.getAttribute('aria-hidden')).toBe('true');
    expect(stylesIn(m.host), 'the token as a CSS variable').toContain('var(--kind-chrono)');
  });

  it('a colour that is not a token name never reaches the page, and a null colour draws no swatch', () => {
    const m = mount({ colour: 'kind-facts); background: url(x' });
    expect(stylesIn(m.host), 'a colour that is not a token name reached the page').not.toMatch(/url\(|background:/);
    TestBed.resetTestingModule();
    const none = mount({ colour: null });
    expect(none.button.querySelector('.pr-swatch'), 'a null colour drew a swatch').toBeNull();
  });

  it('shows the count when there is one and nothing when it is null', () => {
    const m = mount({ count: 17 });
    expect(m.button.querySelector('.pr-count')?.textContent?.trim()).toBe('17');
    TestBed.resetTestingModule();
    const none = mount({ count: null });
    expect(none.button.querySelector('.pr-count'), 'a null count drew a count').toBeNull();
    expect(none.button.textContent?.trim()).toBe('Phase');
  });

  it('carries aria-current from current, and follows it when it changes', () => {
    const m = mount({ current: true });
    expect(m.button.getAttribute('aria-current')).toBe('true');
    m.fixture.componentRef.setInput('current', false);
    m.fixture.detectChanges();
    expect(m.button.hasAttribute('aria-current'), 'aria-current stayed on a row that is not current').toBe(false);
  });

  it('shows the note when there is one and nothing when it is null', () => {
    const m = mount({ note: 'no schema declared' });
    expect(m.button.querySelector('.pr-note')?.textContent?.trim()).toBe('no schema declared');
    TestBed.resetTestingModule();
    const none = mount({ note: null });
    expect(none.button.querySelector('.pr-note')).toBeNull();
  });

  it('a long name breaks inside its own column: a button keeps its text on one line by the browser\'s own sheet, and the name ran into the note', () => {
    mount({ label: 'Assignment-100', note: 'no schema declared' });
    // jsdom lays nothing out: the rule is read where it is declared
    const name = [...document.querySelectorAll('style')].map((s) => s.textContent ?? '').join('\n').match(/\.pr-name(?:\[[^\]]*\])?\s*\{([^{}]*)\}/)?.[1] ?? '';
    expect(name, 'the name does not wrap').toMatch(/white-space:\s*normal/);
    expect(name, 'a name of one word does not break').toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('a click emits press once', () => {
    const m = mount({});
    m.button.click();
    m.fixture.detectChanges();
    expect(m.pressed).toEqual([1]);
  });
});
