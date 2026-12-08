/**
 * The webhook editor's multi-picker for the keyboard (Q-149, page review items 6 and 9, lens findings L1.1 and L1.2).
 *
 * - **A chip's remove button keeps its keys**: Enter or Space on it must not reach the box, which opens the list and cancels the key.
 * - **The popup is not a listbox without options**: it holds a search box and checkboxes, so it is a dialog with a name.
 * - **"All spaces" stays ticked** when it is clicked while nothing is picked: the selection stays all, so the box says so.
 * - **Escape** with the list open closes the list and goes no further (the dialog around it stays); with the list closed it goes on.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { WebhookMultiPickerComponent } from './webhook-multi-picker.component';

const en = JSON.parse(readFileSync(resolve(__dirname, '../../../../public/assets/i18n/en.json'), 'utf8')) as Record<string, string>;

async function mount(selected: string[] = []): Promise<{ fixture: ComponentFixture<WebhookMultiPickerComponent>; el: HTMLElement }> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [WebhookMultiPickerComponent, TranslocoTestingModule.forRoot({ langs: { en }, translocoConfig: { availableLangs: ['en'], defaultLang: 'en' }, preloadLangs: true })],
  });
  TestBed.inject(TranslocoService).setActiveLang('en');
  const fixture = TestBed.createComponent(WebhookMultiPickerComponent);
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.componentRef.setInput('kind', 'spaces');
  fixture.componentRef.setInput('options', [{ id: 'notes', label: 'Notes' }, { id: 'general', label: 'General' }]);
  fixture.componentRef.setInput('selected', selected);
  fixture.detectChanges();
  await fixture.whenStable();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

const settle = async (f: ComponentFixture<unknown>) => { f.detectChanges(); await f.whenStable(); f.detectChanges(); };
const key = (k: string) => new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true });
const box = (el: HTMLElement) => el.querySelector<HTMLElement>('[data-testid="picker-box"]')!;
const pop = (el: HTMLElement) => el.querySelector('.mp-pop');

describe('the webhook multi-picker for the keyboard', () => {
  for (const k of ['Enter', ' ']) {
    it(`${JSON.stringify(k)} on a chip's remove button is left to the button: the list stays closed and the key is not cancelled`, async () => {
      const { fixture, el } = await mount(['notes']);
      const ev = key(k);
      el.querySelector<HTMLElement>('[data-testid="picker-remove"]')!.dispatchEvent(ev);
      await settle(fixture);
      expect(ev.defaultPrevented, 'the box cancelled the key, so the button never clicks').toBe(false);
      expect(pop(el), 'the key on a remove button opened the list').toBeNull();
    });

    it(`${JSON.stringify(k)} on the box itself opens the list`, async () => {
      const { fixture, el } = await mount(['notes']);
      box(el).dispatchEvent(key(k));
      await settle(fixture);
      expect(pop(el)).toBeTruthy();
    });
  }

  it('the popup is a dialog with a name, never a listbox without options', async () => {
    const { fixture, el } = await mount();
    box(el).click();
    await settle(fixture);
    const popup = pop(el)!;
    expect(popup.getAttribute('role'), 'a popup of a search box and checkboxes is no listbox').not.toBe('listbox');
    expect(popup.getAttribute('role')).toBe('dialog');
    expect((popup.getAttribute('aria-label') ?? '').length, 'the popup has no name').toBeGreaterThan(0);
    expect(box(el).getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('clicking "All spaces" while nothing is picked leaves its box ticked', async () => {
    const { fixture, el } = await mount();
    box(el).click();
    await settle(fixture);
    const all = el.querySelector<HTMLInputElement>('.mp-opt.every input')!;
    expect(all.checked).toBe(true);
    all.click();
    await settle(fixture);
    expect(el.querySelector<HTMLInputElement>('.mp-opt.every input')!.checked, 'the all box unticked while the selection is all').toBe(true);
  });

  it('Escape closes the open list and goes no further, from the search box and from the box; with the list closed it goes on', async () => {
    const { fixture, el } = await mount();
    let reached = 0;
    const onKey = (e: Event) => { if ((e as KeyboardEvent).key === 'Escape') reached++; };
    document.addEventListener('keydown', onKey);
    try {
      box(el).click();
      await settle(fixture);
      el.querySelector('input[type=search]')!.dispatchEvent(key('Escape'));
      await settle(fixture);
      expect(pop(el), 'Escape in the search box left the list open').toBeNull();
      expect(reached, 'Escape in the search box reached the dialog around it').toBe(0);
      box(el).click();
      await settle(fixture);
      box(el).dispatchEvent(key('Escape'));
      await settle(fixture);
      expect(pop(el), 'Escape on the box left the list open').toBeNull();
      expect(reached, 'Escape on the box reached the dialog around it').toBe(0);
      box(el).dispatchEvent(key('Escape'));
      expect(reached, 'Escape with the list closed was swallowed').toBe(1);
    } finally {
      document.removeEventListener('keydown', onKey);
    }
  });
});
