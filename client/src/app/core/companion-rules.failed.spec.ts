/**
 * The companion rules chunk fails to load (Q-1004, Q-1005): a flaky connection, a stale deploy. Both surfaces that wait on it say so, in the
 * reader's language, instead of "Loading the unit table…" for ever, and nothing throws unhandled.
 *
 * The module is replaced by one whose load throws (`vi.doMock`, in this file only: vitest gives each spec file its own module registry, so no
 * other spec sees it). Every language the client ships is rendered.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, beforeAll } from 'vitest';
import type { PropertySchema } from './api.types';
import { PropertiesEditorComponent } from '../shared/properties-editor.component';
import { SchemaTypeEditorComponent } from '../pages/settings/schema-type-editor.component';
import { emptyTypeSchemaState } from '../pages/settings/space-settings-state.service';
import { getTranslocoModule } from '../testing/transloco-testing';
import { locale } from '../testing/files-page-harness';

const LANGUAGES = ['en', 'de', 'pl'] as const;
const WEIGHT: Record<string, PropertySchema> = { weight: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } } };
const LABEL: Record<string, PropertySchema> = { label: { type: 'string', carries: { kind: 'languages' } } };

beforeAll(() => {
  vi.doMock('./companion-rules', () => { throw new Error('the chunk did not load'); });
});

function configure(lang: (typeof LANGUAGES)[number]): void {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [PropertiesEditorComponent, SchemaTypeEditorComponent, getTranslocoModule({
      langs: { en: locale('en'), de: locale('de'), pl: locale('pl') },
      translocoConfig: { availableLangs: [...LANGUAGES], defaultLang: lang },
    })],
  });
}

describe.each(LANGUAGES)('the rules chunk fails to load (%s)', lang => {
  const said = () => locale(lang)['propertiesEditor.rulesFailed'];

  it('has its sentence in the language file, written in that language and not the key', () => {
    expect(said(), `${lang}.json has no propertiesEditor.rulesFailed`).toBeTruthy();
    if (lang !== 'en') expect(said()).not.toBe(locale('en')['propertiesEditor.rulesFailed']);
  });

  it.each([['a quantity', WEIGHT], ['languages', LABEL]] as const)('the record editor of %s says the checks did not load, and is not "loading"', async (_name, schema) => {
    configure(lang);
    const fixture = TestBed.createComponent(PropertiesEditorComponent);
    fixture.componentRef.setInput('schema', schema);
    fixture.componentRef.setInput('value', {});
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    const hints = () => [...(fixture.nativeElement as HTMLElement).querySelectorAll('.prop-editor > .prop-hint')].map(n => n.textContent?.trim());
    await vi.waitFor(() => { fixture.detectChanges(); expect(hints(), 'the editor never says the rules did not load').toEqual([said()]); });
    expect(hints()).not.toContain(locale(lang)['propertiesEditor.unitTableLoading']);
  });

  it('the schema editor\'s usual unit says it too', async () => {
    configure(lang);
    const fixture = TestBed.createComponent(SchemaTypeEditorComponent);
    document.body.appendChild(fixture.nativeElement);
    fixture.componentRef.setInput('knowledgeType', 'entity');
    fixture.componentRef.setInput('draft', emptyTypeSchemaState({ propertySchemas: [{ key: 'weight', s: WEIGHT['weight']!, _enumInput: '' }] }));
    fixture.detectChanges();
    (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('tr.prop-row')!.click();
    fixture.detectChanges();
    const line = () => (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('.carries-unit-said')?.textContent?.trim();
    await vi.waitFor(() => { fixture.detectChanges(); expect(line(), 'the usual unit never says the rules did not load').toBe(said()); });
  });
});
