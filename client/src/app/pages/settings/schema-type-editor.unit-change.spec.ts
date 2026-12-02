/**
 * What the schema editor says before Save when a stored quantity's usual unit changes, and what it keeps saying after (Q-1005, rest; bundle-392, A8).
 *
 * ## The rule
 *
 * A usual-unit change no longer refuses: the save stamps the OLD unit onto the records that hold the number with none, so every stored value keeps
 * its meaning (`stampUnit`, Q-1002). The editor says so where the person changes the unit:
 *
 * - typing `g` over a stored `kg` asks for the count ONCE (`countHolding(property)`, the same records the server stamps: the type's, whose property is
 *   a number with no unit companion) and shows it: "412 Product records keep what they say; they compare in g from now on." The count does not
 *   depend on the unit, so a second keystroke asks nothing; counting, none and unreadable each have their words.
 * - under a layer that fixes the unit (the effective unit does not change) nothing is stamped: the editor says nothing changes, and counts nothing.
 * - a unit of another kind (`kg` to `m`) is refused by the save as `usual_unit_not_comparable`: the editor words it in the client's row for that
 *   code, never in the converter's raw sentence, and counts nothing.
 * - after the save, the rows it answered (`convert.unitStamps[i].outOfBounds`) say how many records now lie outside the new bounds, under the field.
 *
 * ## Seen red
 *
 * Red on a4ebd61bc: the editor has no `countHolding`, `layerUnits` or `unitStamps` input and shows no notice under the usual unit.
 */
import type { Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Subject, of, throwError, type Observable } from 'rxjs';
import { dictionary } from '../../testing/i18n-dictionary';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { provideUcumTableFromDisk } from '../../testing/ucum-table';
import type { PropertySchema } from '../../core/api.types';
import type { UnitStampNotice } from '../../core/conversion.types';
import { CompanionRulesService } from '../../core/companion-rules.service';
import { SchemaTypeEditorComponent } from './schema-type-editor.component';
import { emptyTypeSchemaState, type TypeSchemaState } from './space-settings-state.service';

type Entry = TypeSchemaState['propertySchemas'][number];

interface Inputs {
  countHolding?: (property: string) => Observable<number | null>;
  layerUnits?: Record<string, { unit: string; networkLabel: string }>;
  unitStamps?: UnitStampNotice[];
}

async function mount(props: Entry[], inputs: Inputs = {}, providers: Provider[] = [provideUcumTableFromDisk()]) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [SchemaTypeEditorComponent, getTranslocoModule({ translation: { en: dictionary('en') } })],
    providers,
  });
  await TestBed.inject(CompanionRulesService).ensure([{ any: { type: 'number', carries: { kind: 'quantity', unit: 'kg' } } }]);
  const fixture = TestBed.createComponent(SchemaTypeEditorComponent);
  document.body.appendChild(fixture.nativeElement);
  fixture.componentRef.setInput('knowledgeType', 'entity');
  fixture.componentRef.setInput('typeName', 'Product');
  fixture.componentRef.setInput('draft', emptyTypeSchemaState({ propertySchemas: props }));
  for (const [name, value] of Object.entries(inputs)) fixture.componentRef.setInput(name, value);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

const stored = (key: string, s: PropertySchema): Entry => ({ key, s, _enumInput: '', _stored: true, ...(s.carries ? { _storedCarries: { ...s.carries } } : {}) });
const weight = (): Entry => stored('weight', { type: 'number', carries: { kind: 'quantity', unit: 'kg' } });

function openUnit(m: { fixture: { detectChanges(): void }; el: HTMLElement }, name = 'weight'): HTMLInputElement {
  [...m.el.querySelectorAll<HTMLElement>('tr.prop-row')].find(r => r.querySelector('.prop-name-key')?.textContent?.trim() === name)!.click();
  m.fixture.detectChanges();
  return m.el.querySelector<HTMLInputElement>('input.carries-unit')!;
}

function type(m: { fixture: { detectChanges(): void } }, input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  m.fixture.detectChanges();
}

const notice = (el: HTMLElement) => el.querySelector<HTMLElement>('.carries-unit-change');
const noticeText = (el: HTMLElement) => notice(el)?.textContent?.replace(/\s+/g, ' ').trim();

afterEach(() => { document.body.innerHTML = ''; });

describe('a stored quantity whose usual unit changes', () => {
  it('typing g asks for the count once and shows the server\'s count', async () => {
    const countHolding = vi.fn((_property: string) => of(412));
    const m = await mount([weight()], { countHolding });
    const unit = openUnit(m);
    expect(notice(m.el), 'a notice before the unit changed').toBeNull();
    type(m, unit, 'g');
    expect(countHolding).toHaveBeenCalledTimes(1);
    expect(countHolding).toHaveBeenCalledWith('weight');
    expect(noticeText(m.el)).toBe('412 Product records keep what they say; they compare in g from now on.');
    // The count does not depend on the unit: a second unit of the same kind asks nothing.
    type(m, unit, 'mg');
    expect(countHolding).toHaveBeenCalledTimes(1);
    expect(noticeText(m.el)).toBe('412 Product records keep what they say; they compare in mg from now on.');
  });

  it('says one record in the singular, none, counting and unreadable in their own words', async () => {
    const one = await mount([weight()], { countHolding: () => of(1) });
    type(one, openUnit(one), 'g');
    expect(noticeText(one.el)).toBe('1 Product record keeps what it says; it compares in g from now on.');

    const none = await mount([weight()], { countHolding: () => of(0) });
    type(none, openUnit(none), 'g');
    expect(noticeText(none.el)).toBe('No Product record holds weight yet.');

    const failed = await mount([weight()], { countHolding: () => of(null) });
    type(failed, openUnit(failed), 'g');
    expect(noticeText(failed.el)).toBe('The Product records that hold weight keep what they say; they compare in g from now on.');

    const thrown = await mount([weight()], { countHolding: () => throwError(() => new Error('x')) });
    type(thrown, openUnit(thrown), 'g');
    expect(noticeText(thrown.el)).toBe('The Product records that hold weight keep what they say; they compare in g from now on.');

    const pending = new Subject<number | null>();
    const counting = await mount([weight()], { countHolding: () => pending });
    type(counting, openUnit(counting), 'g');
    expect(noticeText(counting.el)).toBe('Counting the Product records that hold weight…');
    pending.next(7);
    counting.fixture.detectChanges();
    expect(noticeText(counting.el)).toBe('7 Product records keep what they say; they compare in g from now on.');
  });

  it('asks nothing and says nothing while the unit is the stored one', async () => {
    const countHolding = vi.fn((_property: string) => of(412));
    const m = await mount([weight()], { countHolding });
    const unit = openUnit(m);
    type(m, unit, 'kg');
    expect(countHolding).not.toHaveBeenCalled();
    expect(notice(m.el)).toBeNull();
  });

  it('under a layer that fixes the unit the editor says nothing changes, and counts nothing', async () => {
    const countHolding = vi.fn((_property: string) => of(412));
    const m = await mount([weight()], { countHolding, layerUnits: { weight: { unit: 'kg', networkLabel: 'Acme' } } });
    const unit = openUnit(m);
    type(m, unit, 'g');
    expect(noticeText(m.el)).toBe('The network Acme fixes this unit at kg, so nothing changes for the records.');
    expect(countHolding).not.toHaveBeenCalled();
  });

  it('a unit of another kind (m for kg) is put in the client\'s words for usual_unit_not_comparable, never the converter\'s sentence', async () => {
    const countHolding = vi.fn((_property: string) => of(412));
    const m = await mount([weight()], { countHolding });
    const unit = openUnit(m);
    type(m, unit, 'm');
    const text = noticeText(m.el);
    expect(text).toBe('The new usual unit does not compare with the one the values are stored in.');
    expect(text, 'the converter\'s raw sentence').not.toContain('cannot be compared');
    expect(notice(m.el)!.classList.contains('is-invalid')).toBe(true);
    expect(countHolding).not.toHaveBeenCalled();
  });

  it('a property renamed in the same sitting is counted under the name its records are stored under (final review, N9)', async () => {
    const countHolding = vi.fn((_property: string) => of(0));
    const renamed: Entry = { ...weight(), key: 'mass', _was: 'weight' };
    const m = await mount([renamed], { countHolding });
    type(m, openUnit(m, 'mass'), 'g');
    expect(countHolding).toHaveBeenCalledTimes(1);
    expect(countHolding).toHaveBeenCalledWith('weight');
    expect(noticeText(m.el), 'the records still carry the old name').toBe('No Product record holds weight yet.');
  });

  it('a unit of another kind marks the unit input invalid for assistive technology (drive, D3)', async () => {
    const m = await mount([weight()], { countHolding: () => of(412) });
    const unit = openUnit(m);
    expect(unit.getAttribute('aria-invalid')).toBeNull();
    type(m, unit, 'm');
    expect(unit.getAttribute('aria-invalid')).toBe('true');
    type(m, unit, 'g');
    expect(unit.getAttribute('aria-invalid')).toBeNull();
  });

  it('a count the save could not make is said as "could not count", never dropped or read as none (bundle-392 E1f)', async () => {
    const row: UnitStampNotice = { kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', counted: 'unknown', outOfBounds: { counted: 'unknown' } };
    const m = await mount([stored('weight', { type: 'number', carries: { kind: 'quantity', unit: 'g' } })], { unitStamps: [row] });
    openUnit(m);
    expect(m.el.querySelector('.carries-unit-bounds')?.textContent?.replace(/\s+/g, ' ').trim())
      .toBe('Could not count how many Product records now lie outside the bounds of weight, read in g; they are kept as they are.');
  });

  const stampRow: UnitStampNotice = { kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', records: 412, counted: 'all', outOfBounds: { records: 3, counted: 'all' } };

  it('the lines under the unit keep a gap from the line above (S-A3)', async () => {
    const m = await mount([weight()], { countHolding: () => of(412) });
    const unit = openUnit(m);
    type(m, unit, 'g');
    expect(getComputedStyle(m.el.querySelector('.carries-unit-change')!).marginTop).toBe('4px');
    m.fixture.componentRef.setInput('unitStamps', [stampRow]);
    type(m, unit, 'g');
    expect(getComputedStyle(m.el.querySelector('.carries-unit-bounds')!).marginTop).toBe('4px');
  });

  it('the field sits inside the card, not against its accent edge, so no first character is clipped (D4)', async () => {
    const m = await mount([weight()], { countHolding: () => of(412) });
    const unit = openUnit(m);
    type(m, unit, 'g');
    // The card has a 3px accent bar down its left edge and no padding of its own: the field sits in a padded wrapper, as the card's other fields do.
    const card = m.el.querySelector('.pdet')!;
    let inset = 0;
    for (let el: Element | null = m.el.querySelector('.carries-unit-change'); el && el !== card; el = el.parentElement) inset += parseFloat(getComputedStyle(el).paddingLeft) || 0;
    expect(inset, 'left padding between the card edge and the lines').toBeGreaterThanOrEqual(12);
  });

  it('after the save, the records the stamp leaves out of the new bounds are said under the field', async () => {
    const row: UnitStampNotice = { kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', records: 412, counted: 'all', outOfBounds: { records: 3, counted: 'all' } };
    // The save is stored: the draft's unit is the stored one, and the answered row names the unit it moved to.
    const m = await mount([stored('weight', { type: 'number', carries: { kind: 'quantity', unit: 'g' } })], { unitStamps: [row] });
    openUnit(m);
    const bounds = m.el.querySelector<HTMLElement>('.carries-unit-bounds');
    expect(bounds?.textContent?.replace(/\s+/g, ' ').trim()).toBe('3 Product records now lie outside the bounds of weight, read in g; they are kept as they are.');

    const cut: UnitStampNotice = { ...row, outOfBounds: { records: 3, counted: 'at_least' } };
    m.fixture.componentRef.setInput('unitStamps', [cut]);
    m.fixture.detectChanges();
    expect(m.el.querySelector('.carries-unit-bounds')?.textContent?.replace(/\s+/g, ' ').trim()).toContain('At least 3 Product records');

    m.fixture.componentRef.setInput('unitStamps', [{ ...row, outOfBounds: undefined }]);
    m.fixture.detectChanges();
    expect(m.el.querySelector('.carries-unit-bounds'), 'a stamp with no record out of bounds says nothing').toBeNull();
  });
});
