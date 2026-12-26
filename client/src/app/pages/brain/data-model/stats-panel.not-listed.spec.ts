/**
 * The statistics panel says what the data model leaves out.
 *
 * The server lists every declared type and, of the rest, the ones with the most records; `notListed` numbers what is over that. A picture that leaves
 * types out and says nothing reads as the whole space, so the panel says it: how many types and how many relationships are missing, in the language of
 * the page and with the numbers written the way that language writes them. A model with everything in it has no such sentence.
 *
 * It says "not in the model" and not "not shown": the switches of the tab hide types too, and those are in the model.
 *
 * It says it whatever is selected: a type whose relationships all lead to types that are not listed shows none, and only this sentence says why.
 *
 * A share is of the records read. The records behind the types that are not listed were read as well, so they count in it.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { TranslocoService } from '@jsverse/transloco';
import type { ErModel } from '../../../core/er-model.types';
import { formatCount } from '../../../core/plural-text';
import { dictionary, LOCALES, type Locale } from '../../../testing/i18n-dictionary';
import { LanguageLoads, settle, switchTo } from '../../../testing/language-loads';
import { pairKeyOf, sceneModelOf } from './er-scene-model';
import type { Selection } from './selection';
import { StatsPanelComponent } from './stats-panel.component';

const LEFT_OUT = { entityTypes: 195_000, entities: 1_200_000, relationships: 34_567, edges: 40_000, limit: 5_000 };
/**
 * Each number beside its own word, so that two that changed places are seen. The limit is a highest number: with a relationship beside a type that is
 * not listed, fewer relationships than that are shown.
 */
const SAID: Record<Locale, (types: string, relations: string, limit: string) => string[]> = {
  en: (types, relations, limit) => [`Types not in the model: ${types}.`, `Relationships not in the model: ${relations}.`, 'the types in brackets', `up to ${limit} other types`, `up to ${limit} relationships`],
  de: (types, relations, limit) => [`Typen, die nicht im Modell sind: ${types}.`, `Beziehungen, die nicht im Modell sind: ${relations}.`, 'die Typen in Klammern', `bis zu ${limit} weitere Typen`, `bis zu ${limit} Beziehungen`],
  pl: (types, relations, limit) => [`Typy poza modelem: ${types}.`, `Relacje poza modelem: ${relations}.`, 'typy w nawiasach', `do ${limit} innych typów`, `do ${limit} relacji`],
};

/** What can be selected, one of each kind there is. */
const SELECTIONS: { readonly [K in Selection['kind']]: Extract<Selection, { kind: K }> } = {
  type: { kind: 'type', id: 'service' },
  'record-kind': { kind: 'record-kind', key: 'facts' },
  pair: { kind: 'pair', key: pairKeyOf('service', 'service'), a: 'service', b: 'service' },
};

async function panel(language: Locale, over: Partial<ErModel>, selection: Selection | null = null): Promise<HTMLElement> {
  const loads = LOCALES.reduce((all, locale) => all.now(locale, dictionary(locale)), new LanguageLoads());
  const model: ErModel = {
    spaceId: 's',
    entityTypes: [{ type: 'service', count: 30, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } }],
    relationships: [], danglingEdges: 0, truncated: null, totals: { entities: 30, edges: 0 }, ...over,
  };
  TestBed.configureTestingModule({ imports: [StatsPanelComponent], providers: [...loads.providers()] });
  const fixture = TestBed.createComponent(StatsPanelComponent);
  fixture.componentRef.setInput('model', model);
  fixture.componentRef.setInput('shown', sceneModelOf(model));
  fixture.componentRef.setInput('selection', selection);
  fixture.componentRef.setInput('stats', { status: 'idle' });
  switchTo(TestBed.inject(TranslocoService), language);
  await settle();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}
const said = (el: HTMLElement): string[] => [...el.querySelectorAll('.sp-not-listed')].map(p => (p.textContent ?? '').trim());

describe('the statistics panel says what the data model leaves out', () => {
  beforeEach(() => TestBed.resetTestingModule());

  for (const language of LOCALES) {
    it(`${language}: one sentence with the types and the relationships that are missing`, async () => {
      const found = said(await panel(language, { notListed: LEFT_OUT }));
      expect(found).toHaveLength(1);
      const [types, relations, limit] = [LEFT_OUT.entityTypes, LEFT_OUT.relationships, LEFT_OUT.limit].map(n => formatCount(language, n));
      for (const part of SAID[language](types!, relations!, limit!)) expect(found[0]).toContain(part);
    });
  }

  it('says it once whatever is selected, and in the same words', async () => {
    const whole = said(await panel('en', { notListed: LEFT_OUT }));
    expect(whole).toHaveLength(1);
    for (const [kind, selection] of Object.entries(SELECTIONS)) {
      TestBed.resetTestingModule();
      expect(said(await panel('en', { notListed: LEFT_OUT }, selection)), kind).toEqual(whole);
    }
  });

  it('says it in the words of each language', async () => {
    const words: string[] = [];
    for (const language of LOCALES) {
      TestBed.resetTestingModule();
      words.push(said(await panel(language, { notListed: LEFT_OUT })).join(' ').replace(/[\d.,\s]/g, ''));
    }
    expect(words.every(text => text.length > 0)).toBe(true);
    expect(new Set(words).size).toBe(LOCALES.length);
  });

  it('a share is of all records that were read, those of the types that are not listed too', async () => {
    const share = async (over: Partial<ErModel>) => {
      TestBed.resetTestingModule();
      return ((await panel('en', over)).querySelector('.sp-busiest .sp-share')?.textContent ?? '').replace(/\s/g, '');
    };
    expect(await share({ notListed: { ...LEFT_OUT, entities: 90 } })).toBe('25%');
    expect(await share({})).toBe('100%');
  });

  it('a model with everything in it has no such sentence', async () => {
    expect(said(await panel('en', {}))).toEqual([]);
  });
});
