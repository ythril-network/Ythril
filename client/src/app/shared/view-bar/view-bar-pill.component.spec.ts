/**
 * The shared bar's pill button (bundle-441, design 4.3; R21 and R26).
 *
 * Each case is a clause of the design: one real button of type button showing its label; its purpose in its title when it has a hint (R26);
 * `aria-pressed` only when it is a toggle, so a plain action such as Zoom to fit is not read as a switch; a click emits `press`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { ViewBarPillComponent } from './view-bar-pill.component';

function mount(inputs: Record<string, unknown>): { fixture: ComponentFixture<ViewBarPillComponent>; button: HTMLButtonElement; presses: number[] } {
  TestBed.configureTestingModule({ imports: [ViewBarPillComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(ViewBarPillComponent);
  for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
  const presses: number[] = [];
  fixture.componentInstance.press.subscribe(() => presses.push(1));
  fixture.detectChanges();
  const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('button');
  expect(buttons, 'one button').toHaveLength(1);
  return { fixture, button: buttons[0], presses };
}

afterEach(() => TestBed.resetTestingModule());

describe('the shared pill', () => {
  it('is one button of type button showing its label, and a click presses it', () => {
    const m = mount({ label: 'Zoom to fit' });
    expect(m.button.type).toBe('button');
    expect(m.button.textContent?.trim()).toBe('Zoom to fit');
    m.button.click();
    expect(m.presses).toHaveLength(1);
  });

  it('the pill sets aria-pressed only when it is a toggle', () => {
    const plain = mount({ label: 'Zoom to fit' });
    expect(plain.button.hasAttribute('aria-pressed')).toBe(false);
    TestBed.resetTestingModule();
    const off = mount({ label: 'Pull forward', pressed: false });
    expect(off.button.getAttribute('aria-pressed')).toBe('false');
    off.fixture.componentRef.setInput('pressed', true);
    off.fixture.detectChanges();
    expect(off.button.getAttribute('aria-pressed')).toBe('true');
  });

  it('carries its purpose in its title when it has a hint, and no empty title when it has none', () => {
    const hinted = mount({ label: 'Reset view', hint: 'Show every type and label again and frame the whole cloud' });
    expect(hinted.button.getAttribute('title')).toBe('Show every type and label again and frame the whole cloud');
    TestBed.resetTestingModule();
    const bare = mount({ label: 'Reset view' });
    expect(bare.button.hasAttribute('title')).toBe(false);
  });
});

/**
 * bundle-443 (C-F8): the kind filters are this pill with a colour swatch, the bar's one on/off control, so a kind is told by its colour and its
 * word. Contract addition: the input `swatch` (a CSS colour; '' for none) draws a `.vb-swatch` mark inside the button, hidden from a screen reader
 * (the word is the name), and leaves the button's name, its `aria-pressed` and its click as they are.
 */
describe('the pill with a colour swatch (C-F8)', () => {
  it('draws the swatch in the colour given, hidden from assistive technology, and the name stays the label alone', () => {
    const m = mount({ label: 'Facts', pressed: true, swatch: '#12ab34' });
    const mark = m.button.querySelector<HTMLElement>('.vb-swatch');
    expect(mark, 'a swatch inside the button').not.toBeNull();
    expect(mark?.getAttribute('aria-hidden'), 'the colour is not read out').toBe('true');
    const probe = document.createElement('span');
    probe.style.backgroundColor = '#12ab34';
    expect(mark?.style.backgroundColor, 'in the colour it was given').toBe(probe.style.backgroundColor);
    expect(m.button.textContent?.trim(), 'the button\'s text is the label').toBe('Facts');
    expect(m.button.getAttribute('aria-pressed')).toBe('true');
    m.button.click();
    expect(m.presses, 'a click on the swatch pill presses it').toHaveLength(1);
    TestBed.resetTestingModule();
    const plain = mount({ label: 'Pull forward', pressed: false });
    expect(plain.button.querySelector('.vb-swatch'), 'no swatch when none is given').toBeNull();
  });
});

/**
 * bundle-443 (drive 2's D1, "One row, icon tools"): the pill's icon form. The input `icon` ('reset' or 'fit') draws an inline svg, hidden from a
 * screen reader, in place of the word; the label stays the button's accessible name (`aria-label`) and is said in its title, so the two words
 * that cost the bar the most width cost none and an icon is still named.
 */
describe('the pill in its icon form (D1)', () => {
  it('draws an svg hidden from assistive technology and no text, names the button by its label and says the label in its title', () => {
    for (const icon of ['reset', 'fit']) {
      TestBed.resetTestingModule();
      const m = mount({ label: 'Reset view', hint: 'Show every type again', icon });
      expect(m.button.querySelector('ph-icon .ph-icon-wrap')?.getAttribute('aria-hidden'), `${icon}: the icon is not read out`).toBe('true');
      expect(m.button.querySelector('ph-icon svg path'), `${icon}: the registry draws it (a name it lacks is a blank)`).not.toBeNull();
      expect(m.button.textContent?.trim(), `${icon}: no visible word`).toBe('');
      expect(m.button.getAttribute('aria-label'), `${icon}: the label is the name`).toBe('Reset view');
      expect(m.button.getAttribute('title'), `${icon}: the title says the label, then the purpose`).toBe('Reset view: Show every type again');
      expect(m.button.hasAttribute('aria-pressed'), `${icon}: still a plain action`).toBe(false);
      m.button.click();
      expect(m.presses, `${icon}: a click presses it`).toHaveLength(1);
    }
  });

  it('with no icon the pill keeps its word, no aria-label of its own and no svg, so no other pill changes', () => {
    const m = mount({ label: 'Direction', pressed: false });
    expect(m.button.querySelector('svg')).toBeNull();
    expect(m.button.hasAttribute('aria-label')).toBe(false);
    expect(m.button.textContent?.trim()).toBe('Direction');
  });

  it('with an icon and no hint the title is the label alone', () => {
    const m = mount({ label: 'Zoom to fit', icon: 'fit' });
    expect(m.button.getAttribute('title')).toBe('Zoom to fit');
  });
});
