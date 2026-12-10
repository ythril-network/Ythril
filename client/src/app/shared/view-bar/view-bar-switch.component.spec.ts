/**
 * The shared bar's switch (bundle-431, Q-1056; design 1, 9.4; b441 design-full 4.5): the Data model tab's category switches.
 *
 * Each case is a clause of the design:
 * - one real button of type button with the switch role, named by its label, its `aria-checked` following `checked`;
 * - a click emits the flipped value and leaves the state to the host;
 * - its colour reaches the swatch only as `var(--<token>)`: a colour that is not a token name never reaches the page;
 * - its styles carry a forced-colours block (the swatch keeps its colour, drawn with a CanvasText border) and a reduced-motion guard.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { CLIENT_ROOT } from '../../testing/tracked-sources';
import { ViewBarSwitchComponent } from './view-bar-switch.component';

function mount(inputs: Record<string, unknown>): { fixture: ComponentFixture<ViewBarSwitchComponent>; host: HTMLElement; button: HTMLButtonElement; emitted: boolean[] } {
  TestBed.configureTestingModule({ imports: [ViewBarSwitchComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(ViewBarSwitchComponent);
  for (const [k, v] of Object.entries({ label: 'Memories', colour: 'kind-facts', ...inputs })) fixture.componentRef.setInput(k, v);
  const emitted: boolean[] = [];
  fixture.componentInstance.checkedChange.subscribe((v) => emitted.push(v));
  fixture.detectChanges();
  const host = fixture.nativeElement as HTMLElement;
  const buttons = host.querySelectorAll<HTMLButtonElement>('button');
  expect(buttons, 'one button').toHaveLength(1);
  return { fixture, host, button: buttons[0]!, emitted };
}

/** Every inline style the switch writes, as written. */
const stylesIn = (host: HTMLElement): string => [...host.querySelectorAll<HTMLElement>('[style]')].map((e) => e.getAttribute('style') ?? '').join(' ; ');

afterEach(() => TestBed.resetTestingModule());

describe('the shared switch', () => {
  it('is one button of type button with the switch role, named by its label', () => {
    const m = mount({ checked: true });
    expect(m.button.type).toBe('button');
    expect(m.button.getAttribute('role')).toBe('switch');
    expect(m.button.textContent?.trim()).toBe('Memories');
  });

  it('says whether it is on in aria-checked, and follows checked when it changes', () => {
    const m = mount({ checked: true });
    expect(m.button.getAttribute('aria-checked')).toBe('true');
    m.fixture.componentRef.setInput('checked', false);
    m.fixture.detectChanges();
    expect(m.button.getAttribute('aria-checked')).toBe('false');
  });

  it('a click emits the flipped value, from on and from off, and leaves aria-checked to the host', () => {
    for (const checked of [true, false]) {
      TestBed.resetTestingModule();
      const m = mount({ checked });
      m.button.click();
      m.fixture.detectChanges();
      expect(m.emitted, `from ${checked}`).toEqual([!checked]);
      expect(m.button.getAttribute('aria-checked'), `from ${checked}: the switch flipped itself`).toBe(String(checked));
    }
  });

  it('draws a swatch hidden from assistive technology, in the token it is given as var(--token) and in nothing else', () => {
    const m = mount({ checked: true, colour: 'kind-chrono' });
    const swatch = m.button.querySelector<HTMLElement>('.vb-swatch');
    expect(swatch, 'a swatch inside the button').not.toBeNull();
    expect(swatch?.getAttribute('aria-hidden')).toBe('true');
    const written = stylesIn(m.host);
    expect(written, 'the token as a CSS variable').toContain('var(--kind-chrono)');
    expect(written.replace(/var\(--kind-chrono\)/g, ''), 'a colour beside the token').not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(|var\(--(?!kind-chrono\))/i);
  });

  it('a colour that is not a token name never reaches the page', () => {
    for (const colour of ['#12ab34', 'red', 'rgb(1, 2, 3)', 'kind-facts); background: url(x']) {
      TestBed.resetTestingModule();
      const m = mount({ checked: true, colour });
      const written = stylesIn(m.host);
      expect(written, colour).not.toContain(colour);
      expect(written, colour).not.toMatch(/url\(/);
    }
  });
});

describe('the shared switch\'s styles', () => {
  /** The component's source without its comments, so a docblock that names a rule cannot pass for it. */
  const source = readFileSync(resolve(CLIENT_ROOT, 'src/app/shared/view-bar/view-bar-switch.component.ts'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  /** The text of the `@media (<query>)` block of the styles. */
  function block(query: string): string {
    const at = source.indexOf(`@media (${query})`);
    expect(at, `a ${query} block`).toBeGreaterThanOrEqual(0);
    let depth = 0;
    for (let k = source.indexOf('{', at); k < source.length; k++) {
      if (source[k] === '{') depth++;
      else if (source[k] === '}' && --depth === 0) return source.slice(at, k + 1);
    }
    throw new Error(`an unclosed ${query} block`);
  }

  it('carries a forced-colours block that draws the swatch with a CanvasText border, and keeps the swatch\'s own colour there', () => {
    expect(block('forced-colors: active')).toMatch(/CanvasText/);
    expect(source).toMatch(/\.vb-swatch[^{]*\{[^}]*forced-color-adjust:\s*none/);
  });

  it('guards its transition for a reader who asks for reduced motion', () => {
    expect(block('prefers-reduced-motion: reduce')).toMatch(/transition:\s*none/);
  });
});
