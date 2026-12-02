/**
 * The schema editor marks a property, checks the usual unit while it is typed, and shows the mark in the row (Q-1005, F2), without the
 * stored-unit count notice (it waits on bundle-392).
 *
 * ## The rule
 *
 * - "What a value carries" is a radio group of three: just the value, text in several languages, a quantity with a unit. A choice the
 *   save would refuse is disabled, its reason said under the group: languages need the type string (or none), a quantity needs number.
 * - Choosing a quantity shows "Usual unit (UCUM code)". A valid code is described from the table (`describeUcum`): "kilogram. Values in g or
 *   [lb_av] are converted for comparing."; a code that is none, once the field is left, gets the `unit_unknown` sentence the client words for
 *   the server's row, and the field is `aria-invalid`; an empty one says a quantity needs its usual unit.
 * - The row's Constraints cell shows the mark: "several languages", or the unit code named "Usual unit <code>".
 * - On a mark already stored, the other two choices are disabled with the reason that the mark cannot be removed or changed to another kind yet.
 * - A declared property whose name reads as a companion of a marked one says so before Save (the save refuses it).
 */
import type { Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { dictionary } from '../../testing/i18n-dictionary';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { provideUcumTableFromDisk } from '../../testing/ucum-table';
import type { PropertySchema } from '../../core/api.types';
import { CompanionRulesService, UCUM_TABLE_TEXT } from '../../core/companion-rules.service';
import { describeRefusal } from '../../core/refusal-text';
import { SchemaTypeEditorComponent } from './schema-type-editor.component';
import { emptyTypeSchemaState, type TypeSchemaState } from './space-settings-state.service';

type Entry = TypeSchemaState['propertySchemas'][number];

async function mount(props: Entry[], preload = true, providers: Provider[] = [provideUcumTableFromDisk()]) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [SchemaTypeEditorComponent, getTranslocoModule({ translation: { en: dictionary('en') } })],
    providers,
  });
  if (preload) await TestBed.inject(CompanionRulesService).ensure([{ any: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } } }]);
  const fixture = TestBed.createComponent(SchemaTypeEditorComponent);
  document.body.appendChild(fixture.nativeElement);
  fixture.componentRef.setInput('knowledgeType', 'entity');
  fixture.componentRef.setInput('draft', emptyTypeSchemaState({ propertySchemas: props }));
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

const prop = (key: string, s: PropertySchema, stored = false): Entry =>
  ({ key, s, _enumInput: '', ...(stored ? { _stored: true, ...(s.carries ? { _storedCarries: { ...s.carries } } : {}) } : {}) });

const rowOf = (el: HTMLElement, key: string) => [...el.querySelectorAll<HTMLElement>('tr.prop-row')].find(r => r.querySelector('.prop-name-key')?.textContent?.trim() === key);

function open(m: { fixture: { detectChanges(): void }; el: HTMLElement }, key: string): HTMLElement {
  rowOf(m.el, key)!.click();
  m.fixture.detectChanges();
  return m.el.querySelector<HTMLElement>('fieldset.carries')!;
}
const radio = (group: HTMLElement, v: string) => group.querySelector<HTMLInputElement>(`input[type=radio][value="${v}"]`)!;
const reasonOf = (el: HTMLElement, group: HTMLElement) => (group.getAttribute('aria-describedby') ?? '').split(/\s+/)
  .map(id => el.ownerDocument.getElementById(id)?.textContent?.trim() ?? '').filter(Boolean).join(' ');

function type(input: HTMLInputElement, text: string, leave = false): void {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (leave) input.dispatchEvent(new Event('change', { bubbles: true }));
}

afterEach(() => { document.body.innerHTML = ''; });

describe('what a value carries', () => {
  it('a string property offers languages and disables a quantity, saying why', async () => {
    const m = await mount([prop('label', { type: 'string' })]);
    const group = open(m, 'label');
    expect(group, 'no "what a value carries" group').toBeTruthy();
    expect(group.getAttribute('role')).toBe('radiogroup');
    expect(group.querySelector('legend')?.textContent?.trim()).toBe('What a value carries');
    expect(radio(group, 'value').checked).toBe(true);
    expect(radio(group, 'languages').disabled).toBe(false);
    expect(radio(group, 'quantity').disabled).toBe(true);
    expect(reasonOf(m.el, group)).toBe('A quantity needs the type number; this property is a string.');
  });

  it('a number property the reverse', async () => {
    const m = await mount([prop('weight', { type: 'number' })]);
    const group = open(m, 'weight');
    expect(radio(group, 'languages').disabled).toBe(true);
    expect(radio(group, 'quantity').disabled).toBe(false);
    expect(reasonOf(m.el, group)).toBe('Several languages needs the type string; this property is a number.');
  });

  it('choosing a quantity shows the usual unit, which says it needs one, then describes kg', async () => {
    const m = await mount([prop('weight', { type: 'number' })]);
    const group = open(m, 'weight');
    radio(group, 'quantity').click();
    m.fixture.detectChanges();
    const unit = m.el.querySelector<HTMLInputElement>('input.carries-unit')!;
    expect(unit, 'no usual unit field').toBeTruthy();
    const said = () => m.el.ownerDocument.getElementById(unit.getAttribute('aria-describedby') ?? '')?.textContent?.replace(/\s+/g, ' ').trim();
    expect(said()).toBe('A quantity needs its usual unit.');
    type(unit, 'kg');
    m.fixture.detectChanges();
    // "compared in this unit", not the mockup's "converted for comparing": "convert" is the product's word for rewriting records (Q-747).
    expect(said()).toBe('kilogram. Values in g or [lb_av] are compared in this unit.');
    expect(unit.getAttribute('aria-invalid')).toBeNull();
  });

  it('a code that is no unit, once left, gets the unit_unknown sentence and is invalid', async () => {
    const m = await mount([prop('weight', { type: 'number', carries: { kind: 'quantity', unit: '' } })]);
    open(m, 'weight');
    const unit = m.el.querySelector<HTMLInputElement>('input.carries-unit')!;
    type(unit, 'kilo', true);
    m.fixture.detectChanges();
    expect(unit.getAttribute('aria-invalid')).toBe('true');
    const said = m.el.ownerDocument.getElementById(unit.getAttribute('aria-describedby') ?? '')?.textContent?.trim();
    const body = { error: 'schema_violation', introduced: [
      { field: 'properties.weight@unit', code: 'unit_unknown', params: { unit: 'kilo', reason: 'unknown', suggestions: ['kg'] } }] };
    const server = describeRefusal(TestBed.inject(TranslocoService), 'en', { status: 422, error: body }).rows[0]!.reason;
    expect(said).toBe(server);
    expect(said).toContain('kilo');
  });

  it('the row shows the mark: several languages, or the unit code named as the usual unit', async () => {
    const m = await mount([prop('label', { type: 'string', carries: { kind: 'languages' } }), prop('weight', { type: 'number', carries: { kind: 'quantity', unit: 'kg' } })]);
    expect(rowOf(m.el, 'label')!.querySelector('.badge-mark')?.textContent?.trim()).toBe('several languages');
    const kg = rowOf(m.el, 'weight')!.querySelector('.badge-mark')!;
    expect(kg.textContent?.trim()).toBe('kg');
    expect(kg.getAttribute('aria-label')).toBe('Usual unit kg');
  });

  it('a stored mark disables the other two choices, saying it cannot be removed or changed yet', async () => {
    const m = await mount([prop('label', { type: 'string', carries: { kind: 'languages' } }, true)]);
    const group = open(m, 'label');
    expect(radio(group, 'languages').checked).toBe(true);
    expect(radio(group, 'value').disabled).toBe(true);
    expect(radio(group, 'quantity').disabled).toBe(true);
    expect(reasonOf(m.el, group)).toContain('The mark cannot be removed or changed to another kind yet');
  });

  it('choosing languages loads the rules, so a declared label@de is told it clashes before Save', async () => {
    const m = await mount([prop('label', { type: 'string' }), prop('label@de', { type: 'string' })], false);
    const service = TestBed.inject(CompanionRulesService);
    expect(service.rules(), 'the rules were loaded before any property was marked').toBeNull();
    radio(open(m, 'label'), 'languages').click();
    await vi.waitFor(() => expect(service.rules()).toBeTruthy());
    m.fixture.detectChanges();
    expect(rowOf(m.el, 'label@de')!.textContent).toContain('label@de would be read as a companion of label.');
  });

  it('while the unit table loads the usual unit says so', async () => {
    const pending: Provider = { provide: UCUM_TABLE_TEXT, useValue: () => new Promise<string>(() => undefined) };
    const m = await mount([prop('weight', { type: 'number', carries: { kind: 'quantity', unit: 'kg' } })], false, [pending]);
    open(m, 'weight');
    const service = TestBed.inject(CompanionRulesService);
    await vi.waitFor(() => expect(service.rules()).toBeTruthy());
    m.fixture.detectChanges();
    expect(m.el.querySelector<HTMLElement>('.carries-unit-said')!.textContent?.trim()).toBe('Loading the unit table…');
  });

  it('a unit UCUM names by its property alone puts that English property in a lang="en" span', async () => {
    const m = await mount([prop('density', { type: 'number', carries: { kind: 'quantity', unit: 'kg/m3' } })]);
    open(m, 'density');
    const said = m.el.querySelector<HTMLElement>('.carries-unit-said')!;
    const marked = [...said.querySelectorAll('[lang="en"]')].map(n => n.textContent?.trim());
    expect(marked, `"${said.textContent?.trim()}" holds no English property in a lang="en" span`).toHaveLength(1);
    expect(said.textContent).toContain(`(${marked[0]})`);
  });

  it('a declared property read as a companion of a marked one says so', async () => {
    const m = await mount([prop('label', { type: 'string', carries: { kind: 'languages' } }), prop('label@de', { type: 'string' })]);
    expect(rowOf(m.el, 'label@de')!.textContent).toContain('label@de would be read as a companion of label.');
  });
});
