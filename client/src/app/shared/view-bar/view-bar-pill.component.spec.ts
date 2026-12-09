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
