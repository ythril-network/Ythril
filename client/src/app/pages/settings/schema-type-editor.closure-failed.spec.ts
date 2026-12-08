/**
 * When the declaration tables fail to load, the type editor says so in place of the loading line (lens delta N1, bundle-276).
 *
 * The editor judges edge readings and type relations by tables it loads on first need (`CompanionRulesService.loadClosure`). While they load it
 * says so; when the load failed it said nothing, so a person saw an editor that marks no contradiction and could not tell that it was not
 * checking. The failed line takes the loading line's place (one status line, never two), in every language, on both panes that show
 * declarations: the edge pane and an entity type with RDF on.
 */
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { dictionary, LOCALES, type Locale } from '../../testing/i18n-dictionary';
import { getTranslocoModule } from '../../testing/transloco-testing';
import type { KnowledgeType } from '../../core/api.types';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { SchemaTypeEditorComponent } from './schema-type-editor.component';
import { emptyTypeSchemaState } from './space-settings-state.service';

const FAILED = '[data-testid="closure-failed"]';
const LOADING = '[data-testid="closure-loading"]';

/** The editor over a companion-rules service whose load is in the given state: never arrived (`loading`), or failed. */
function mount(kt: KnowledgeType, name: string, state: 'loading' | 'failed', lang: Locale = 'en'): HTMLElement {
  TestBed.resetTestingModule();
  const companions = { rules: signal(null), rulesFailed: signal(state === 'failed'), table: signal(null), ensure: () => Promise.resolve(), loadClosure: () => Promise.resolve() };
  TestBed.configureTestingModule({
    imports: [SchemaTypeEditorComponent, getTranslocoModule({ translation: { en: dictionary(lang) } })],
    providers: [{ provide: CompanionRulesService, useValue: companions }],
  });
  const f = TestBed.createComponent(SchemaTypeEditorComponent);
  document.body.appendChild(f.nativeElement);
  const map = { entity: { Cat: emptyTypeSchemaState() }, edge: { likes: emptyTypeSchemaState() } };
  f.componentRef.setInput('knowledgeType', kt);
  f.componentRef.setInput('draft', map[kt as 'entity' | 'edge'][name as never]);
  f.componentRef.setInput('typeName', name);
  f.componentRef.setInput('entityTypeNames', ['Cat']);
  f.componentRef.setInput('typeMap', map);
  f.componentRef.setInput('rdfOn', true);
  f.detectChanges();
  return f.nativeElement as HTMLElement;
}

afterEach(() => { document.body.innerHTML = ''; });

describe('a failed load of the declaration tables is said in the loading line\'s place (N1)', () => {
  for (const [kt, name] of [['entity', 'Cat'], ['edge', 'likes']] as const) {
    it(`${kt} pane: the failed line is shown and the loading line is not`, () => {
      const el = mount(kt, name, 'failed');
      expect(el.querySelector(FAILED)?.textContent?.trim(), 'the failed load is not said').toBeTruthy();
      expect(el.querySelector(FAILED)?.textContent?.trim()).toBe(dictionary('en')['spaces.schema.closureFailed']);
      expect(el.querySelector(LOADING), 'the loading line sits beside the failed one').toBeNull();
      expect(el.querySelectorAll('[data-testid^="closure-"]').length, 'one status line, never two').toBe(1);
    });

    it(`${kt} pane: while the tables load, the loading line is shown and the failed one is not`, () => {
      const el = mount(kt, name, 'loading');
      expect(el.querySelector(LOADING)?.textContent?.trim()).toBe(dictionary('en')['spaces.schema.closureLoading']);
      expect(el.querySelector(FAILED)).toBeNull();
    });
  }

  it('is worded in every language, and not in the English words', () => {
    for (const lang of LOCALES) {
      const said = dictionary(lang)['spaces.schema.closureFailed'];
      expect(said, `${lang}.json has no spaces.schema.closureFailed`).toBeTruthy();
      if (lang !== 'en') expect(said).not.toBe(dictionary('en')['spaces.schema.closureFailed']);
      expect(mount('edge', 'likes', 'failed', lang).querySelector(FAILED)?.textContent?.trim()).toBe(said);
    }
  });
});
