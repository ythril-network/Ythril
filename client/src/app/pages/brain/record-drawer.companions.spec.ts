/**
 * The record drawer saves a removed language as a removal, and marks the language line a refusal names (Q-1004, F1).
 *
 * ## The rule
 *
 * - An update MERGES `properties`, so a stored language left out of the map would stay stored: removing the German line of `label` sends
 *   `deleteFields: ['properties.label@de']` and no `label@de` in `properties` (the drawer's one save path, `saveWithRetype`).
 * - A server refusal at `properties.label@english` marks that language line's tag field (`aria-invalid`, and the sentence it is described by),
 *   not a loose row.
 *
 * Driven: the real `RecordDrawerComponent`, `RecordDrawerState` and `BrainStore` with a Product type marking `label` and `weight`, an API that
 * records the update body or answers the refusal.
 */
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { of, throwError } from 'rxjs';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { locale } from '../../testing/files-page-harness';
import { provideUcumTableFromDisk } from '../../testing/ucum-table';
import { PRODUCT } from '../../testing/companion-records';
import { anEntity } from '../../testing/records';
import { BrainApi } from '../../core/brain-api.service';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';
import { RecordDrawerComponent } from './record-drawer.component';

const WITH_COUNT = { ...PRODUCT, count: { type: 'number' } } as typeof PRODUCT;

async function create(update: (body: Record<string, unknown>) => unknown, schema: typeof PRODUCT = PRODUCT) {
  const api = { getEntitiesByIds: () => of({ entities: [] }), updateEntity: (_s: string, _id: string, body: Record<string, unknown>) => update(body) } as any;
  TestBed.configureTestingModule({
    imports: [RecordDrawerComponent, getTranslocoModule({ translation: { en: locale('en') } })],
    providers: [provideHttpClient(), provideHttpClientTesting(), provideUcumTableFromDisk(), RecordDrawerState, BrainStore, EntityRefPicker, { provide: BrainApi, useValue: api }],
  });
  TestBed.inject(BrainStore).spaceMeta.set({ typeSchemas: { entity: { product: { propertySchemas: schema } } } } as never);
  await TestBed.inject(CompanionRulesService).ensure([schema]);
  const fixture = TestBed.createComponent(RecordDrawerComponent);
  fixture.detectChanges();
  return fixture;
}

async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 3; i++) { fixture.detectChanges(); await fixture.whenStable(); }
  fixture.detectChanges();
}

const langNamed = (el: HTMLElement, tag: string) => [...el.querySelectorAll<HTMLElement>('.prop-lang')]
  .find(l => l.querySelector<HTMLInputElement>('.prop-tag')!.value === tag);

describe('RecordDrawerComponent: languages of a marked property', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('removing the German line sends deleteFields for label@de', async () => {
    const sent: Record<string, unknown>[] = [];
    const fixture = await create(body => { sent.push(body); return of(anEntity({ _id: 'e1', type: 'product', properties: body['properties'] as never })); });
    const state = TestBed.inject(RecordDrawerState);
    state.spaceId.set('work');
    state.open('entity', anEntity({ _id: 'e1', type: 'product', properties: { label: 'Chair', 'label@de': 'Stuhl', 'label@fr': 'Chaise' } }));
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const de = langNamed(el, 'de');
    expect(de, 'label@de is not a language line').toBeTruthy();
    de!.querySelector<HTMLButtonElement>('.prop-lang-remove')!.click();
    await settle(fixture);
    state.save();
    expect(sent).toHaveLength(1);
    expect(sent[0]!['deleteFields']).toEqual(['properties.label@de']);
    // The drawer also seeds the type's other declared properties (`weight`, `colour`): its own behaviour, not this rule's.
    expect(sent[0]!['properties']).toEqual(expect.objectContaining({ label: 'Chair', 'label@fr': 'Chaise' }));
    expect(Object.keys(sent[0]!['properties'] as object)).not.toContain('label@de');
  });

  it('a record that holds no number saves without one: an empty number input sends nothing, never 0', async () => {
    const sent: Record<string, unknown>[] = [];
    const fixture = await create(body => { sent.push(body); return of(anEntity({ _id: 'e1', type: 'product', properties: body['properties'] as never })); }, WITH_COUNT);
    const state = TestBed.inject(RecordDrawerState);
    state.spaceId.set('work');
    state.open('entity', anEntity({ _id: 'e1', type: 'product', properties: { label: 'Chair' } }));
    await settle(fixture);
    const numbers = [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLInputElement>('input[type=number]')];
    expect(numbers.map(n => n.value)).toEqual(['', '']);
    state.save();
    expect(sent).toHaveLength(1);
    expect(Object.keys(sent[0]!['properties'] as object)).toEqual(['label']);
  });

  it('a refusal at properties.label@english marks that language line', async () => {
    const refusal = {
      status: 422,
      error: {
        error: 'schema_violation',
        introduced: [{ field: 'properties.label@english', value: 'x', code: 'language_tag_invalid', params: { key: 'label@english', tag: 'english' }, reason: '"english" is not a language tag. Use a code such as en or en-GB.' }],
      },
    };
    const fixture = await create(() => throwError(() => refusal));
    const state = TestBed.inject(RecordDrawerState);
    state.spaceId.set('work');
    // A stored row the local check cannot see as wrong would be marked by the server alone; here both say it, and the server's wins.
    state.open('entity', anEntity({ _id: 'e1', type: 'product', properties: { label: 'Chair', 'label@english': 'x' } }));
    await settle(fixture);
    state.save();
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    const line = langNamed(el, 'english');
    expect(line, 'label@english is not a language line').toBeTruthy();
    const tag = line!.querySelector<HTMLInputElement>('.prop-tag')!;
    expect(tag.getAttribute('aria-invalid')).toBe('true');
    const said = el.ownerDocument.getElementById(tag.getAttribute('aria-describedby') ?? '')?.textContent?.trim();
    expect(said).toBe('"english" is not a language tag; use a code such as en or en-GB');
  });
});
