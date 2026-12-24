/**
 * The properties editor shows every language of a marked property on one compact line each and a quantity with its unit (Q-1004, F1,
 * layout A of the green-lit mockup).
 *
 * ## The three mockup states
 *
 * - **Typical**: `label` with its German and French texts as two sub-rows (`de`, `fr`), `weight` as 300 with the unit `g` and "compares as
 *   0.3 kg", an ordinary `colour`.
 * - **Empty**: no sub-row; the unit field holds the usual unit `kg`, and no "compares as".
 * - **Overfull**: nine sub-rows; `ar` with its `rtl` mark pressed and a right-to-left text field; `sr-latn` shown as `sr-Latn`; `english`
 *   marked invalid with the sentence the server says for that row (the bare sentence under a language line, the owner's U1 pick); `m` marked
 *   invalid with the unit sentence; the unmarked `note@de` "not declared".
 *
 * ## The edits
 *
 * Typing `zh-hant` into a new language and leaving shows `zh-Hant` and emits `label@zh-Hant`; `+ language` focuses the new tag field;
 * removing `fr` emits a map without `label@fr`; a key typed by hand into a new row stays where it was typed (design Q11).
 *
 * The rules arrive lazily (`CompanionRulesService`); each case waits for them, and the table is read from the repository.
 */
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { companionViolations, readUcumTable } from '@ythril-network/schema';
import type { PropertySchema, SpaceMetaResponse } from '../core/api.types';
import { CompanionRulesService, UCUM_TABLE_TEXT } from '../core/companion-rules.service';
import { describeRefusal } from '../core/refusal-text';
import { BrainStore } from '../pages/brain/brain-store.service';
import { getTranslocoModule } from '../testing/transloco-testing';
import { locale } from '../testing/files-page-harness';
import { provideUcumTableFromDisk, ucumTableText } from '../testing/ucum-table';
import { EMPTY, OVERFULL, PRODUCT, TYPICAL } from '../testing/companion-records';
import { PropertiesEditorComponent } from './properties-editor.component';

type Props = Record<string, string | number | boolean>;

async function make(value: Props, schema: Record<string, PropertySchema> = PRODUCT) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [PropertiesEditorComponent, getTranslocoModule({ translation: { en: locale('en') } })],
    providers: [provideUcumTableFromDisk()],
  });
  await TestBed.inject(CompanionRulesService).ensure([schema]);
  const fixture = TestBed.createComponent(PropertiesEditorComponent);
  fixture.componentRef.setInput('schema', schema);
  fixture.componentRef.setInput('value', value);
  const emitted: Props[] = [];
  fixture.componentInstance.valueChange.subscribe(v => emitted.push(v));
  document.body.appendChild(fixture.nativeElement);
  await settle(fixture);
  return { fixture, emitted, el: fixture.nativeElement as HTMLElement };
}

async function settle(fixture: { detectChanges(): void; whenStable(): Promise<unknown> }): Promise<void> {
  for (let i = 0; i < 3; i++) { fixture.detectChanges(); await fixture.whenStable(); }
  fixture.detectChanges();
}

const rows = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('.prop-row')];
const keysOnScreen = (el: HTMLElement) => rows(el).map(r => r.querySelector<HTMLInputElement>('.prop-key')!.value);
const langs = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>('.prop-lang')];
const tagOf = (lang: HTMLElement) => lang.querySelector<HTMLInputElement>('.prop-tag')!;
const textOf = (lang: HTMLElement) => lang.querySelector<HTMLInputElement>('.prop-val')!;
const langNamed = (el: HTMLElement, tag: string) => langs(el).find(l => tagOf(l).value === tag);
const rowOf = (el: HTMLElement, key: string) => rows(el).find(r => r.querySelector<HTMLInputElement>('.prop-key')!.value === key);
const describedText = (el: HTMLElement, input: Element) => {
  const id = input.getAttribute('aria-describedby');
  return id ? el.ownerDocument.getElementById(id)?.textContent?.trim() ?? '' : '';
};

function type(input: HTMLInputElement, text: string, leave = false): void {
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (leave) input.dispatchEvent(new Event('change', { bubbles: true }));
}

/** The reason the client words for a server row of the package, as the record drawer shows it after a refused save. */
function serverReason(props: Props, key: string): string {
  const rows = companionViolations(props, { propertySchemas: PRODUCT }, readUcumTable(ucumTableText()));
  const body = { error: 'schema_violation', introduced: rows };
  const view = describeRefusal(TestBed.inject(TranslocoService), 'en', { status: 422, error: body });
  return view.rows.find(r => r.key === key)?.reason ?? '(no row)';
}

beforeEach(() => TestBed.resetTestingModule());

describe('typical: languages on their lines, a quantity with its unit', () => {
  it('groups label with de and fr, weight with g, and leaves colour plain', async () => {
    const { el } = await make(TYPICAL);
    expect(keysOnScreen(el)).toEqual(['label', 'weight', 'colour']);
    expect(langs(el).map(l => tagOf(l).value)).toEqual(['de', 'fr']);
    expect(langs(el).map(l => textOf(l).value)).toEqual(['Stuhl', 'Chaise']);
    const weight = rowOf(el, 'weight')!;
    expect(weight.querySelector<HTMLInputElement>('.prop-unit')!.value).toBe('g');
    expect(weight.querySelector('.prop-compares')?.textContent?.trim()).toBe('compares as 0.3 kg');
  });

  it('names every field: the plain text, each language\'s text and tag, the unit', async () => {
    const { el } = await make(TYPICAL);
    expect(rowOf(el, 'label')!.querySelector('.prop-val')!.getAttribute('aria-label')).toBe('label, no language');
    expect(textOf(langNamed(el, 'de')!).getAttribute('aria-label')).toBe('label in German');
    expect(tagOf(langNamed(el, 'de')!).getAttribute('aria-label')).toBe('Language of this label text');
    expect(rowOf(el, 'weight')!.querySelector('.prop-unit')!.getAttribute('aria-label')).toBe('Unit of weight');
    expect(langNamed(el, 'fr')!.querySelector('.prop-lang-remove')!.getAttribute('aria-label')).toBe('Remove the French text of label');
  });
});

describe('empty: no language line, the usual unit', () => {
  it('renders no sub-row, the unit kg and no "compares as"', async () => {
    const { el } = await make(EMPTY);
    expect(langs(el)).toHaveLength(0);
    const weight = rowOf(el, 'weight')!;
    expect(weight.querySelector<HTMLInputElement>('.prop-unit')!.value).toBe('kg');
    expect(weight.querySelector('.prop-compares')).toBeNull();
  });

  it('while the rules and the unit table are on their way a quantity says so', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [PropertiesEditorComponent, getTranslocoModule({ translation: { en: locale('en') } })],
      providers: [{ provide: UCUM_TABLE_TEXT, useValue: () => new Promise<string>(() => undefined) }],
    });
    const fixture = TestBed.createComponent(PropertiesEditorComponent);
    fixture.componentRef.setInput('schema', PRODUCT);
    fixture.componentRef.setInput('value', TYPICAL);
    document.body.appendChild(fixture.nativeElement);
    fixture.detectChanges();
    const hint = () => (fixture.nativeElement as HTMLElement).querySelector('.prop-editor > .prop-hint')?.textContent?.trim();
    expect(hint(), 'nothing says the units are loading').toBe('Loading the unit table…');
    await vi.waitFor(() => expect(TestBed.inject(CompanionRulesService).rules()).toBeTruthy());
    fixture.detectChanges();
    expect(hint(), 'the table never arrives here, so the hint stays').toBe('Loading the unit table…');
  });

  it('a number typed in the usual unit is sent without a unit', async () => {
    const { el, fixture, emitted } = await make(EMPTY);
    type(rowOf(el, 'weight')!.querySelector<HTMLInputElement>('.prop-val')!, '2');
    await settle(fixture);
    expect(emitted.at(-1)).toEqual({ label: '', weight: 2, colour: '' });
  });
});

describe('overfull: nine languages, a direction, a bad tag, a unit of another kind', () => {
  it('renders nine sub-rows, each tag canonical', async () => {
    const { el } = await make(OVERFULL);
    expect(langs(el)).toHaveLength(9);
    expect(langs(el).map(l => tagOf(l).value)).toEqual(expect.arrayContaining(['sr-Latn', 'zh-Hant', 'ar', 'english']));
  });

  it('ar carries its rtl mark, a button that removes the direction (no pressed state, its name holds the text it shows), and a right-to-left text field; de reads by its own text', async () => {
    const { el } = await make(OVERFULL);
    const ar = langNamed(el, 'ar')!;
    const mark = ar.querySelector<HTMLButtonElement>('.prop-dir')!;
    expect(mark.hasAttribute('aria-pressed')).toBe(false);
    expect(mark.getAttribute('aria-label')).toContain('rtl');
    expect(mark.textContent?.trim()).toBe('rtl');
    expect(textOf(ar).getAttribute('dir')).toBe('rtl');
    expect(textOf(langNamed(el, 'de')!).getAttribute('dir')).toBe('auto');
    expect(langNamed(el, 'de')!.querySelector('.prop-dir')).toBeNull();
  });

  it('english is invalid, with the sentence the server says for that row', async () => {
    const { el } = await make(OVERFULL);
    const tag = tagOf(langNamed(el, 'english')!);
    expect(tag.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(el, tag)).toBe(serverReason(OVERFULL, 'label@english'));
  });

  it('m is invalid, with the unit sentence', async () => {
    const { el } = await make(OVERFULL);
    const unit = rowOf(el, 'weight')!.querySelector<HTMLInputElement>('.prop-unit')!;
    expect(unit.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(el, unit)).toBe(serverReason(OVERFULL, 'weight@unit'));
  });

  it('the unmarked note@de stays a row of its own, not declared', async () => {
    const { el } = await make(OVERFULL);
    const note = rowOf(el, 'note@de')!;
    expect(note, 'note@de is not a row').toBeTruthy();
    expect(note.hasAttribute('data-undeclared')).toBe(true);
  });
});

describe('editing languages', () => {
  it('+ language adds a line and moves focus to its tag field', async () => {
    const { el, fixture } = await make(TYPICAL);
    rowOf(el, 'label')!.querySelector<HTMLButtonElement>('.prop-add-lang')!.click();
    await settle(fixture);
    expect(langs(el)).toHaveLength(3);
    expect(document.activeElement).toBe(tagOf(langs(el)[2]!));
  });

  it('typing zh-hant and leaving shows zh-Hant and emits label@zh-Hant', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    rowOf(el, 'label')!.querySelector<HTMLButtonElement>('.prop-add-lang')!.click();
    await settle(fixture);
    const added = langs(el)[2]!;
    type(tagOf(added), 'zh-hant', true);
    type(textOf(added), '椅子');
    await settle(fixture);
    expect(tagOf(langs(el)[2]!).value).toBe('zh-Hant');
    expect(emitted.at(-1)?.['label@zh-Hant']).toBe('椅子');
    expect(Object.keys(emitted.at(-1)!).filter(k => k.startsWith('label@zh'))).toEqual(['label@zh-Hant']);
  });

  it('removing fr emits a map without label@fr', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    langNamed(el, 'fr')!.querySelector<HTMLButtonElement>('.prop-lang-remove')!.click();
    await settle(fixture);
    expect(emitted.at(-1)).toEqual({ label: 'Chair', 'label@de': 'Stuhl', weight: 300, 'weight@unit': 'g', colour: 'red' });
  });

  it('a companion key typed by hand into a new row stays where it was typed', async () => {
    const { el, fixture } = await make({ label: 'Chair', colour: 'red' });
    el.querySelector<HTMLButtonElement>('.prop-add')!.click();
    await settle(fixture);
    type(rows(el).at(-1)!.querySelector<HTMLInputElement>('.prop-key')!, 'label@de');
    await settle(fixture);
    expect(keysOnScreen(el)).toEqual(['label', 'colour', 'label@de']);
    expect(langs(el)).toHaveLength(0);
  });
});

/**
 * ## What the editor never drops (review of Q-1004, Q-1005)
 *
 * A stored key leaves the record only by its own remove button: the save sends a stored key the editor no longer emits as a removal
 * (`deleteFields`), so every edit that merely stops emitting a key is a deletion the person never asked for.
 */
describe('stored keys the editor never drops', () => {
  const ARABIC = 'كرسي';

  it('retyping the tag of a stored right-to-left line keeps its direction and its key', async () => {
    const { el, fixture, emitted } = await make({ label: 'Chair', 'label@ar--rtl': ARABIC, weight: 2, colour: 'red' });
    type(tagOf(langNamed(el, 'ar')!), 'ar', true);
    await settle(fixture);
    expect(Object.keys(emitted.at(-1)!).filter(k => k.startsWith('label@'))).toEqual(['label@ar--rtl']);
    expect(emitted.at(-1)!['label@ar--rtl']).toBe(ARABIC);
    expect(langNamed(el, 'ar')!.querySelector('.prop-dir')?.textContent?.trim()).toBe('rtl');
  });

  it('a tag typed with its own direction takes it', async () => {
    const { el, fixture, emitted } = await make({ label: 'Chair', 'label@ar--rtl': ARABIC, weight: 2, colour: 'red' });
    type(tagOf(langNamed(el, 'ar')!), 'ar--ltr', true);
    await settle(fixture);
    expect(Object.keys(emitted.at(-1)!).filter(k => k.startsWith('label@'))).toEqual(['label@ar--ltr']);
  });

  it('a second line for a language already held says so and is not sent', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    rowOf(el, 'label')!.querySelector<HTMLButtonElement>('.prop-add-lang')!.click();
    await settle(fixture);
    const added = langs(el)[2]!;
    type(tagOf(added), 'DE', true);
    type(textOf(added), 'Tisch');
    await settle(fixture);
    expect(emitted.at(-1)!['label@de']).toBe('Stuhl');
    expect(Object.keys(emitted.at(-1)!).filter(k => k.startsWith('label@')).sort()).toEqual(['label@de', 'label@fr']);
    const tag = tagOf(langs(el)[2]!);
    expect(tag.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(el, tag)).toBe('label names the language de twice (label@de and label@DE); keep one');
  });

  it('a tag retyped to the language of a stored right-to-left line is held: the language is compared, not the key', async () => {
    const { el, fixture, emitted } = await make({ label: 'Chair', 'label@ar--rtl': ARABIC, 'label@de': 'Stuhl', weight: 2, colour: 'red' });
    type(tagOf(langNamed(el, 'de')!), 'ar', true);
    await settle(fixture);
    const sent = Object.keys(emitted.at(-1)!).filter(k => k.startsWith('label@')).sort();
    expect(sent, 'label@ar is a second key for the language the stored label@ar--rtl holds').toEqual(['label@ar--rtl', 'label@de']);
    expect(emitted.at(-1)!['label@de']).toBe('Stuhl');
    expect(tagOf(langs(el)[1]!).getAttribute('aria-invalid')).toBe('true');
  });

  it('a new line typed in a different case than a stored key is held', async () => {
    const { el, fixture, emitted } = await make({ label: 'Chair', 'label@DE': 'Stuhl', weight: 2, colour: 'red' });
    rowOf(el, 'label')!.querySelector<HTMLButtonElement>('.prop-add-lang')!.click();
    await settle(fixture);
    const added = langs(el)[1]!;
    type(tagOf(added), 'de', true);
    type(textOf(added), 'Tisch');
    await settle(fixture);
    expect(Object.keys(emitted.at(-1)!).filter(k => k.startsWith('label@'))).toEqual(['label@DE']);
    expect(emitted.at(-1)!['label@DE']).toBe('Stuhl');
    expect(tagOf(langs(el)[1]!).getAttribute('aria-invalid')).toBe('true');
  });

  it('a new line typed in a different case than a stored key is held before its field is left too', async () => {
    const { el, fixture, emitted } = await make({ label: 'Chair', 'label@DE': 'Stuhl', weight: 2, colour: 'red' });
    rowOf(el, 'label')!.querySelector<HTMLButtonElement>('.prop-add-lang')!.click();
    await settle(fixture);
    const added = langs(el)[1]!;
    type(tagOf(added), 'de');
    type(textOf(added), 'Tisch');
    await settle(fixture);
    expect(Object.keys(emitted.at(-1)!).filter(k => k.startsWith('label@'))).toEqual(['label@DE']);
    expect(emitted.at(-1)!['label@DE']).toBe('Stuhl');
  });

  it('a line held back by a retyped tag sends the stored text under its stored key, never the edited one', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    type(tagOf(langNamed(el, 'fr')!), 'de', true);
    type(textOf(langs(el)[1]!), 'Tisch');
    await settle(fixture);
    expect(emitted.at(-1)!['label@fr'], 'the edited text went out under the stored key of the line').toBe('Chaise');
    expect(emitted.at(-1)!['label@de']).toBe('Stuhl');
  });

  it('a text edited before its tag is retyped to a held language is not sent either', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    type(textOf(langNamed(el, 'fr')!), 'Tisch');
    type(tagOf(langNamed(el, 'fr')!), 'de', true);
    await settle(fixture);
    expect(emitted.at(-1)!['label@fr']).toBe('Chaise');
  });

  it('a line whose tag was cleared sends the stored text, never the edited one', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    type(tagOf(langNamed(el, 'de')!), '', true);
    type(textOf(langs(el)[0]!), 'Tisch');
    await settle(fixture);
    expect(emitted.at(-1)!['label@de']).toBe('Stuhl');
  });

  it('a line typed new, then given a held language, sends nothing of its own', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    rowOf(el, 'label')!.querySelector<HTMLButtonElement>('.prop-add-lang')!.click();
    await settle(fixture);
    const added = langs(el)[2]!;
    type(tagOf(added), 'it', true);
    type(textOf(added), 'Sedia');
    type(tagOf(added), 'de', true);
    await settle(fixture);
    expect(emitted.at(-1)!['label@de']).toBe('Stuhl');
    expect(Object.values(emitted.at(-1)!)).not.toContain('Sedia');
  });

  it('a cleared tag keeps the stored key and shows a sentence', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    type(tagOf(langNamed(el, 'de')!), '', true);
    await settle(fixture);
    expect(emitted.at(-1)!['label@de']).toBe('Stuhl');
    const tag = tagOf(langs(el)[0]!);
    expect(tag.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(el, tag)).toBe('Give this text a language, or remove the line.');
  });

  it('a stored unit with no number is kept untouched when another property is edited', async () => {
    const { el, fixture, emitted } = await make({ label: '', 'weight@unit': 'g', colour: 'red' });
    type(rowOf(el, 'colour')!.querySelector<HTMLInputElement>('.prop-val')!, 'blue');
    await settle(fixture);
    expect(emitted.at(-1)).toEqual({ label: '', colour: 'blue', 'weight@unit': 'g' });
  });

  it('a tag typed in a new line and not yet left is already sent with its text (a save before the field is left loses nothing)', async () => {
    const { el, fixture, emitted } = await make({ label: 'Chair', weight: 2, colour: 'red' });
    rowOf(el, 'label')!.querySelector<HTMLButtonElement>('.prop-add-lang')!.click();
    await settle(fixture);
    const added = langs(el)[0]!;
    type(tagOf(added), 'de');
    type(textOf(added), 'Stuhl');
    await settle(fixture);
    expect(emitted.at(-1)!['label@de']).toBe('Stuhl');
  });

  it('emptying the unit of a stored g removes the unit, so the number reads in the usual unit (accepted by the design, pinned here)', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    type(rowOf(el, 'weight')!.querySelector<HTMLInputElement>('.prop-unit')!, '', true);
    await settle(fixture);
    expect(emitted.at(-1)!['weight']).toBe(300);
    expect(emitted.at(-1)).not.toHaveProperty('weight@unit');
  });

  it('a quantity keeps its number while the browser cannot read what is typed, and says so', async () => {
    const { el, fixture, emitted } = await make({ label: '', weight: 5, 'weight@unit': 'kg', colour: 'red' });
    const amount = rowOf(el, 'weight')!.querySelector<HTMLInputElement>('.prop-val')!;
    amount.dispatchEvent(new Event('focus'));
    // jsdom reads no half-typed entry: the case says what a browser says about "5-10", an empty value and a bad input.
    Object.defineProperty(amount, 'validity', { configurable: true, value: { badInput: true } });
    type(amount, '');
    await settle(fixture);
    expect(emitted.at(-1)).toEqual({ label: '', weight: 5, 'weight@unit': 'kg', colour: 'red' });
    expect(amount.getAttribute('aria-invalid')).toBe('true');
    expect(describedText(el, amount)).toBe(locale('en')['propertiesEditor.unreadable']);
  });

  it('a quantity shows a stored text that a number field cannot hold, and sends it as it is', async () => {
    const { el, fixture, emitted } = await make({ label: '', weight: '5 to 6', colour: 'red' });
    expect(rowOf(el, 'weight')!.querySelector<HTMLInputElement>('.prop-val')!.value).toBe('5 to 6');
    type(rowOf(el, 'colour')!.querySelector<HTMLInputElement>('.prop-val')!, 'blue');
    await settle(fixture);
    expect(emitted.at(-1)).toMatchObject({ weight: '5 to 6', colour: 'blue' });
  });

  it('a cleared number input sends no number, never 0 or null', async () => {
    const { el, fixture, emitted } = await make({ label: '', weight: 5, colour: '', count: 3 }, { ...PRODUCT, count: { type: 'number' } });
    for (const key of ['weight', 'count']) type(rowOf(el, key)!.querySelector<HTMLInputElement>('.prop-val')!, '');
    await settle(fixture);
    expect(emitted.at(-1)!['weight']).toBe('');
    expect(emitted.at(-1)!['count']).toBe('');
  });
});

/** The lines and the unit are values like any other: the person's own text is sent, also after the record gets another type. */
describe('a text of a language and a unit the person changed', () => {
  /** The record gets another type, by the function every form calls for that. */
  async function retype(fixture: Awaited<ReturnType<typeof make>>['fixture'], from: Record<string, PropertySchema>, to: Record<string, PropertySchema>, current: Props) {
    const store = new BrainStore();
    store.spaceMeta.set({ typeSchemas: { entity: { was: { propertySchemas: from }, next: { propertySchemas: to } } } } as unknown as SpaceMetaResponse);
    fixture.componentRef.setInput('schema', to);
    fixture.componentRef.setInput('value', store.retypeProperties('entity', current, 'was', 'next', new Map(Object.entries(TYPICAL))));
    await settle(fixture);
  }
  const edit = async ({ el, fixture }: Awaited<ReturnType<typeof make>>) => {
    type(textOf(langNamed(el, 'de')!), 'Sessel');
    type(rowOf(el, 'weight')!.querySelector<HTMLInputElement>('.prop-unit')!, 'mg', true);
    await settle(fixture);
  };
  const EDITED: Props = { ...TYPICAL, 'label@de': 'Sessel', 'weight@unit': 'mg' };

  it('are sent, beside the ones nobody touched', async () => {
    const page = await make(TYPICAL);
    await edit(page);
    expect(page.emitted.at(-1)).toEqual(EDITED);
  });

  it('stay on their lines under a type that marks the same properties', async () => {
    const page = await make(TYPICAL), { el, fixture, emitted } = page;
    await edit(page);
    await retype(fixture, PRODUCT, { ...PRODUCT, room: { type: 'string' } }, emitted.at(-1)!);
    expect(keysOnScreen(el)).toEqual(['label', 'weight', 'colour', 'room']);
    expect(langs(el).map(l => [tagOf(l).value, textOf(l).value])).toEqual([['de', 'Sessel'], ['fr', 'Chaise']]);
    type(rowOf(el, 'colour')!.querySelector<HTMLInputElement>('.prop-val')!, 'blue');
    await settle(fixture);
    expect(emitted.at(-1)).toEqual({ ...EDITED, colour: 'blue', room: '' });
  });

  it('stand in rows of their own under a type that marks nothing, with no row the record has no value for', async () => {
    const plain: Record<string, PropertySchema> = { label: { type: 'string' }, weight: { type: 'number' }, colour: { type: 'string' } };
    const page = await make(TYPICAL), { el, fixture, emitted } = page;
    await edit(page);
    await retype(fixture, PRODUCT, plain, emitted.at(-1)!);
    expect(langs(el)).toHaveLength(0);
    expect(keysOnScreen(el).sort()).toEqual(Object.keys(TYPICAL).sort());
    type(rowOf(el, 'colour')!.querySelector<HTMLInputElement>('.prop-val')!, 'blue');
    await settle(fixture);
    expect(emitted.at(-1)).toEqual({ ...EDITED, colour: 'blue' });

    const unitless = await make({ label: 'Chair', weight: 2 });
    await retype(unitless.fixture, PRODUCT, plain, { label: 'Chair', weight: 2 });
    expect(keysOnScreen(unitless.el), 'the usual unit was shown, never stored').toEqual(['label', 'weight', 'colour']);
  });

  it('a line held back keeps its stored text and what was typed into it under another type', async () => {
    const { el, fixture, emitted } = await make(TYPICAL);
    type(tagOf(langNamed(el, 'fr')!), 'de', true);
    type(textOf(langs(el)[1]!), 'Tisch');
    await settle(fixture);
    await retype(fixture, PRODUCT, { ...PRODUCT, room: { type: 'string' } }, emitted.at(-1)!);
    expect(textOf(langs(el)[1]!).value).toBe('Tisch');
    type(rowOf(el, 'colour')!.querySelector<HTMLInputElement>('.prop-val')!, 'blue');
    await settle(fixture);
    expect(emitted.at(-1)).toEqual({ ...TYPICAL, colour: 'blue', room: '' });
  });
});
