/**
 * The data model says what it does not show.
 *
 * The server lists every declared type and, of the rest, the ones with the most records; `notListed` numbers what is over that. A picture that leaves
 * types out and says nothing reads as the whole space, so the panel writes a note under it: how many types and how many relations are missing, in the
 * language of the page and with the numbers written the way that language writes them. A model with everything in it has no such note.
 */
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, beforeEach } from 'vitest';
import { of } from 'rxjs';
import { TranslocoService } from '@jsverse/transloco';
import { BrainApi } from '../../core/brain-api.service';
import { formatCount } from '../../core/plural-text';
import { ErModelPanelComponent } from './er-model-panel.component';
import { dictionary, LOCALES, type Locale } from '../../testing/i18n-dictionary';
import { LanguageLoads, settle, switchTo } from '../../testing/language-loads';

const LEFT_OUT = { entityTypes: 195_000, entities: 1_200_000, relationships: 34_567, edges: 40_000, limit: 5_000 };
/**
 * Each number beside its own word, so that two that changed places are seen. The limit is a highest number: with a relationship beside a type that is
 * not listed, fewer relationships than that are shown.
 */
const SAID: Record<Locale, (types: string, relations: string, limit: string) => string[]> = {
  en: (types, relations, limit) => [`Types not shown: ${types}.`, `Relationships not shown: ${relations}.`, `up to ${limit} other types`, `up to ${limit} relationships`],
  de: (types, relations, limit) => [`Nicht gezeigte Typen: ${types}.`, `Nicht gezeigte Beziehungen: ${relations}.`, `bis zu ${limit} weitere Typen`, `bis zu ${limit} Beziehungen`],
  pl: (types, relations, limit) => [`Niepokazane typy: ${types}.`, `Niepokazane relacje: ${relations}.`, `do ${limit} innych typów`, `do ${limit} relacji`],
};

async function notes(language: Locale, over: Record<string, unknown>): Promise<string[]> {
  const loads = LOCALES.reduce((all, locale) => all.now(locale, dictionary(locale)), new LanguageLoads());
  const model = {
    spaceId: 's',
    entityTypes: [{ type: 'service', count: 3, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } }],
    relationships: [], danglingEdges: 0, truncated: null, totals: { entities: 3, edges: 0 }, ...over,
  };
  TestBed.configureTestingModule({
    imports: [ErModelPanelComponent],
    providers: [...loads.providers(), provideRouter([]), { provide: BrainApi, useValue: { getErModel: () => of(model) } }],
  });
  const fixture = TestBed.createComponent(ErModelPanelComponent);
  fixture.componentRef.setInput('spaceId', 's');
  switchTo(TestBed.inject(TranslocoService), language);
  await settle();
  fixture.detectChanges();
  return [...(fixture.nativeElement as HTMLElement).querySelectorAll('.note')].map(note => (note.textContent ?? '').trim());
}

describe('the data model says what it does not show', () => {
  beforeEach(() => TestBed.resetTestingModule());

  for (const language of LOCALES) {
    it(`${language}: one note with the types and the relations that are missing`, async () => {
      const found = await notes(language, { notListed: LEFT_OUT });
      expect(found).toHaveLength(1);
      const [types, relations, limit] = [LEFT_OUT.entityTypes, LEFT_OUT.relationships, LEFT_OUT.limit].map(n => formatCount(language, n));
      for (const part of SAID[language](types!, relations!, limit!)) expect(found[0]).toContain(part);
    });
  }

  it('says it in the words of each language', async () => {
    const said: string[] = [];
    for (const language of LOCALES) {
      TestBed.resetTestingModule();
      said.push((await notes(language, { notListed: LEFT_OUT })).join(' ').replace(/[\d.,\s]/g, ''));
    }
    expect(said.every(text => text.length > 0)).toBe(true);
    expect(new Set(said).size).toBe(LOCALES.length);
  });

  it('a model with everything in it has no note', async () => {
    expect(await notes('en', {})).toEqual([]);
  });
});
