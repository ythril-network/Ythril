/**
 * The shared help link's accessible name (drive of 2026-12-11, finding 6): its `aria-label` ("Open the documentation section for this page")
 * did not contain its visible text ("Help"), which axe reports as label-content-name-mismatch (serious) on every Brain tab, and which a voice
 * user saying "click Help" cannot reach. The name is the visible words; the title stays as the link's description.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { getTranslocoModule } from '../testing/transloco-testing';
import { CLIENT_ROOT } from '../testing/tracked-sources';
import { HelpLinkComponent } from './help-link.component';

const LANGS = ['en', 'de', 'pl'] as const;
const words = (lang: string): Record<string, string> => JSON.parse(readFileSync(resolve(CLIENT_ROOT, `public/assets/i18n/${lang}.json`), 'utf8')) as Record<string, string>;

/** The link's accessible name as a browser computes it for an `a` with content: its `aria-label` when it has one, else its text. */
function accessibleName(a: HTMLElement): string {
  return (a.getAttribute('aria-label') ?? a.textContent ?? '').replace(/\s+/g, ' ').trim();
}

afterEach(() => TestBed.resetTestingModule());

describe('the shared help link', () => {
  for (const lang of LANGS) {
    it(`in ${lang}: its accessible name contains its visible text, and its title describes it`, () => {
      TestBed.configureTestingModule({
        imports: [HelpLinkComponent, getTranslocoModule({ translation: { en: words(lang) } })],
        providers: [provideRouter([])],
      });
      const fixture = TestBed.createComponent(HelpLinkComponent);
      fixture.componentRef.setInput('doc', 'user-guide');
      fixture.componentRef.setInput('anchor', 'data-model');
      fixture.detectChanges();
      const a = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('a')!;
      const visible = (a.textContent ?? '').replace(/\s+/g, ' ').trim();
      expect(visible, 'premise: the link shows words').not.toBe('');
      expect(accessibleName(a).toLowerCase(), 'the name leaves out the visible text (label-content-name-mismatch)').toContain(visible.toLowerCase());
      expect(a.getAttribute('title'), 'the title is the description').toBe(words(lang)['help.link.title']);
    });
  }

  it('no language keeps a label the link no longer uses', () => {
    for (const lang of LANGS) expect(words(lang)['help.link.aria'], `${lang} still carries help.link.aria`).toBeUndefined();
  });
});
