/**
 * An edit of one property leaves the values of all others as they are stored (Q-1200).
 *
 * The editor holds each value as text and read the type back from the schema. For a key that no schema declares there is nothing to read
 * it from, so an edit of any row sent the others as text: a stored 5 became "5", a stored false became "false", and a search for the number
 * no longer found the record. Under a schema, a stored value that does not fit its declared type was rewritten the same way.
 *
 * The rule: a value the person did not change is sent as it is stored. One they did change follows the declared type, as before; where no
 * schema says a type, it keeps the one it was stored with as long as the new text fits it.
 *
 * What the person changed is still theirs after they rename the key or give the record another type: the editor then has the same rows
 * under new keys, or builds them anew, and must not take a typed value for a stored one.
 */
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { PropertySchema, SpaceMetaResponse } from '../core/api.types';
import { BrainStore } from '../pages/brain/brain-store.service';
import { KnownProperties } from '../pages/brain/known-properties';
import { locale } from '../testing/files-page-harness';
import { getTranslocoModule } from '../testing/transloco-testing';
import { PropertiesEditorComponent } from './properties-editor.component';

type Props = Record<string, string | number | boolean>;
type Schema = Record<string, PropertySchema>;

async function openOn(value: Props, schema?: Schema) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [PropertiesEditorComponent, getTranslocoModule({ translation: { en: locale('en') } })],
    providers: [BrainStore],
  });
  const fixture = TestBed.createComponent(PropertiesEditorComponent);
  const el = fixture.nativeElement as HTMLElement;
  let sent: Props = value;
  const settle = async () => { for (let i = 0; i < 3; i++) { fixture.detectChanges(); await fixture.whenStable(); } };
  // What it emits comes straight back as its value, as with every parent of the editor.
  fixture.componentInstance.valueChange.subscribe(v => { sent = v; fixture.componentRef.setInput('value', v); });
  fixture.componentRef.setInput('schema', schema);
  fixture.componentRef.setInput('value', value);
  await settle();
  let stored: Props = value;
  const row = (key: string, nth = 0): HTMLElement => {
    const found = [...el.querySelectorAll<HTMLElement>('.prop-row')].filter(r => r.querySelector<HTMLInputElement>('.prop-key')!.value === key)[nth];
    if (!found) throw new Error(`no row of ${key}`);
    return found;
  };
  return {
    sent: () => sent,
    /** A save stored what the form holds now. */
    saved: () => { stored = sent; },
    /** Another record is opened in the same form: its values, with the schema of its type. */
    open: async (next: Props, nextSchema: Schema) => {
      fixture.componentRef.setInput('schema', nextSchema);
      fixture.componentRef.setInput('value', next);
      await settle();
    },
    /** The record gets another type, by the function every form calls for that. */
    retype: async (nextSchema: Schema) => {
      const store = TestBed.inject(BrainStore);
      const types = { was: { propertySchemas: fixture.componentInstance.schema ?? {} }, next: { propertySchemas: nextSchema } };
      store.spaceMeta.set({ typeSchemas: { entity: types } } as unknown as SpaceMetaResponse);
      sent = store.retypeProperties('entity', sent, 'was', 'next', new KnownProperties(stored));
      fixture.componentRef.setInput('schema', nextSchema);
      fixture.componentRef.setInput('value', sent);
      await settle();
    },
    rename: async (key: string, to: string) => {
      const input = row(key).querySelector<HTMLInputElement>('.prop-key')!;
      input.value = to;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await settle();
    },
    setSchema: async (next: Schema) => { fixture.componentRef.setInput('schema', next); await settle(); },
    edit: async (key: string, text: string, nth = 0) => {
      const control = row(key, nth).querySelector<HTMLInputElement | HTMLSelectElement>('.prop-val')!;
      Object.defineProperty(control, 'validity', { configurable: true, value: { badInput: false } });
      control.value = text;
      control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      await settle();
    },
    /**
     * The person goes into the value and types what the browser cannot read, after `on the way` of it was still readable. A browser then says
     * that the control holds nothing (`value` is '') and that its input is bad; jsdom has no such input, so the case sets what a browser says.
     */
    typeUnreadable: async (key: string, onTheWay: string[] = []) => {
      const control = row(key).querySelector<HTMLInputElement>('.prop-val')!;
      control.dispatchEvent(new Event('focus'));
      for (const [text, badInput] of [...onTheWay.map(t => [t, false] as const), ['', true] as const]) {
        Object.defineProperty(control, 'validity', { configurable: true, value: { badInput } });
        control.value = text;
        control.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
      }
    },
    /** The person clears the rest of it and leaves: the control said '' before and says it now, so there is no `input` event. */
    clearTheRest: async (key: string) => {
      const control = row(key).querySelector<HTMLInputElement>('.prop-val')!;
      Object.defineProperty(control, 'validity', { configurable: true, value: { badInput: false } });
      control.dispatchEvent(new Event('blur'));
      await settle();
    },
    /** What the value control shows. */
    shown: (key: string): string => row(key).querySelector<HTMLInputElement>('.prop-val')!.value,
    control: (key: string): Element => row(key).querySelector('.prop-val')!,
    /** The person goes into the value and out again, without typing. */
    passThrough: async (key: string) => {
      for (const event of ['focus', 'blur']) { row(key).querySelector('.prop-val')!.dispatchEvent(new Event(event)); await settle(); }
    },
    /** What the row says about its value, by the sentence its control points at; '' when it says nothing. */
    fault: (key: string): string => {
      const control = row(key).querySelector<HTMLInputElement>('.prop-val')!;
      const id = control.getAttribute('aria-invalid') === 'true' ? control.getAttribute('aria-describedby') : null;
      return (id && el.querySelector(`#${id}`)?.textContent?.trim()) || '';
    },
    remove: async (key: string) => { row(key).querySelector<HTMLButtonElement>('.prop-remove')!.click(); await settle(); },
    add: async (key: string, text: string) => {
      el.querySelector<HTMLButtonElement>('.prop-add')!.click();
      await settle();
      const fresh = [...el.querySelectorAll<HTMLElement>('.prop-row')].at(-1)!;
      for (const [part, typed] of [['.prop-key', key], ['.prop-val', text]] as const) {
        const input = fresh.querySelector<HTMLInputElement>(part)!;
        input.value = typed;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
      }
    },
  };
}

/** One of each type a property can hold, with the values that are easy to take for "empty" and a text that looks like a number. */
const STORED: Props = { seats: 5, none: 0, share: 0.25, lit: true, locked: false, code: '007', note: 'n' };

const SCHEMAS: [string, Schema | undefined][] = [
  ['no schema', undefined],
  ['a type that declares nothing', {}],
  ['a type that declares only the edited property', { note: {} }],
];

describe.each(SCHEMAS)('the untouched values of a record with %s', (_which, schema) => {
  it('are sent as they are stored when another property is edited', async () => {
    const e = await openOn(STORED, schema);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ ...STORED, note: 'changed' });
  });

  it('are sent as they are stored when another property is taken out', async () => {
    const e = await openOn(STORED, schema);
    await e.remove('note');
    const { note: _gone, ...rest } = STORED;
    expect(e.sent()).toStrictEqual(rest);
  });

  it('are sent as they are stored when a property is added, and through several edits', async () => {
    const e = await openOn(STORED, schema);
    await e.add('desk', 'north');
    await e.edit('note', 'one');
    await e.edit('note', 'two');
    expect(e.sent()).toStrictEqual({ ...STORED, desk: 'north', note: 'two' });
  });
});

describe('an edited value whose type no schema says', () => {
  it.each<[string | number | boolean, string, string | number | boolean]>([
    [5, '6', 6], [5, '0', 0], [5, '-0.25', -0.25], [5, '5', 5], [5, 'five', 'five'], [5, '5 kg', '5 kg'], [5, '0x10', '0x10'], [5, 'Infinity', 'Infinity'],
    [5, '.5', 0.5], [5, '5.', 5], [5, '1e3', 1000], [5, '007', '007'], [5, '12345678901234567890', '12345678901234567890'],
    [true, 'false', false], [false, 'true', true], [true, 'yes', 'yes'], ['7', '8', '8'], ['x', 'true', 'true'],
  ])('%j changed to "%s" is sent as %j', async (stored, typed, sent) => {
    const schemas: (Schema | undefined)[] = [undefined, { note: {} }, { value: {}, note: {} }];
    for (const schema of schemas) {
      const e = await openOn({ value: stored, note: 'n' }, schema);
      await e.edit('value', '1 more');
      await e.edit('value', typed);
      expect(e.sent()).toStrictEqual({ value: sent, note: 'n' });
    }
  });

  it('takes an option of a list with the type the options were stored with', async () => {
    const e = await openOn({ level: 1, note: 'n' }, { level: { enum: [1, 2] }, note: {} });
    await e.edit('level', '2');
    expect(e.sent()).toStrictEqual({ level: 2, note: 'n' });
  });

  it('is text in a row the person adds, whatever it looks like', async () => {
    const e = await openOn({ note: 'n' });
    await e.add('seats', '5');
    expect(e.sent()).toStrictEqual({ note: 'n', seats: '5' });
  });
});

describe('a stored value that does not fit its declared type', () => {
  const DECLARED: Schema = { weight: { type: 'number' }, open: { type: 'boolean' }, note: {} };

  it('is not rewritten by an edit of another property', async () => {
    const e = await openOn({ weight: '5 kg', open: 'yes', note: 'n' }, DECLARED);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ weight: '5 kg', open: 'yes', note: 'changed' });
  });

  it('takes the declared type once the person edits it, also when they type the same digits again', async () => {
    const e = await openOn({ weight: '5', open: 'true', note: 'n' }, DECLARED);
    await e.edit('weight', '6');
    await e.edit('weight', '5');
    await e.edit('open', 'false');
    expect(e.sent()).toStrictEqual({ weight: 5, open: false, note: 'n' });
  });

  it('is not rewritten because the record is given another type', async () => {
    const e = await openOn({ weight: '5 kg', note: 'n' }, { weight: {}, note: {} });
    await e.setSchema(DECLARED);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ weight: '5 kg', note: 'changed' });
  });
});

describe('a key', () => {
  it('that is stored with outer spaces is sent as it is stored when another property is edited', async () => {
    const e = await openOn({ ' seats ': 5, note: 'n' });
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ ' seats ': 5, note: 'changed' });
  });

  it('that the person renames keeps the number they typed, and later edits are sent too', async () => {
    const e = await openOn({ weight: 5, note: 'n' }, { weight: { type: 'number' }, note: {} });
    await e.edit('weight', '6');
    await e.rename('weight', 'weigh');
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ weigh: 6, note: 'changed' });
  });
});

describe('a declared number that the person clears', () => {
  it('is sent as an empty text, which a save reads as "emptied", and never as null', async () => {
    const e = await openOn({ weight: 5, note: 'n' }, { weight: { type: 'number' }, note: {} });
    await e.edit('weight', '');
    expect(e.sent()).toStrictEqual({ weight: '', note: 'n' });
  });
});

/**
 * A number or date field that holds something the browser cannot read ("5-10", a date without its day) says the same '' as an emptied one.
 * Taken for emptied, the next save removed the stored value while the field still showed what the person had typed.
 */
describe.each<{ type: 'number' | 'date'; stored: string | number; next: string; saved: string | number; way: string }>([
  { type: 'number', stored: 5, next: '7', saved: 7, way: '12' },
  { type: 'date', stored: '2026-03-01', next: '2026-04-02', saved: '2026-04-02', way: '2026-05-03' },
])('an entry the browser cannot read, in a declared $type', ({ type, stored, next, saved, way }) => {
  const SCHEMA: Schema = { value: { type }, note: {} };

  it('leaves the value as it was before that entry, and the row says so', async () => {
    const e = await openOn({ value: stored, note: 'n' }, SCHEMA);
    expect(e.fault('value')).toBe('');
    await e.typeUnreadable('value', [way]);
    expect(e.sent()).toStrictEqual({ value: stored, note: 'n' });
    expect(e.fault('value')).toBe(locale('en')['propertiesEditor.unreadable']);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ value: stored, note: 'changed' });
  });

  it('leaves an earlier edit of the person as it was', async () => {
    const e = await openOn({ value: stored, note: 'n' }, SCHEMA);
    await e.edit('value', next);
    await e.typeUnreadable('value', [way]);
    expect(e.sent()).toStrictEqual({ value: saved, note: 'n' });
  });

  it('counts no longer once the person types a readable one', async () => {
    const e = await openOn({ value: stored, note: 'n' }, SCHEMA);
    await e.typeUnreadable('value', [way]);
    await e.edit('value', next);
    expect(e.sent()).toStrictEqual({ value: saved, note: 'n' });
    expect(e.fault('value')).toBe('');
  });

  it('is an emptied value once the person clears the rest of it, also when the browser reports no further input', async () => {
    const e = await openOn({ value: stored, note: 'n' }, SCHEMA);
    await e.typeUnreadable('value');
    await e.clearTheRest('value');
    expect(e.sent()).toStrictEqual({ value: '', note: 'n' });
    expect(e.fault('value')).toBe('');
  });

  it('is nothing in a row the person added', async () => {
    const e = await openOn({ note: 'n' }, { note: {}, value: { type } });
    await e.add('value', '');
    await e.typeUnreadable('value');
    expect(e.sent()).toStrictEqual({ note: 'n', value: '' });
    expect(e.fault('value')).toBe(locale('en')['propertiesEditor.unreadable']);
  });

  it('gives way to the kept value when its control is filled anew, and going through the field changes nothing', async () => {
    const e = await openOn({ value: stored }, SCHEMA);
    await e.typeUnreadable('value');
    await e.setSchema({ value: {}, note: {} });
    await e.setSchema(SCHEMA);
    await e.passThrough('value');
    expect(e.sent()).toStrictEqual({ value: stored });
    expect(e.shown('value')).toBe(String(stored));
    expect(e.fault('value')).toBe('');
  });

  it('stays in its own control when the row above is taken out, and goes with its row when that one is', async () => {
    const above = await openOn({ note: 'n', value: stored }, SCHEMA);
    await above.typeUnreadable('value');
    const control = above.control('value');
    await above.remove('note');
    expect(above.control('value')).toBe(control);
    expect(above.fault('value')).toBe(locale('en')['propertiesEditor.unreadable']);
    expect(above.sent()).toStrictEqual({ value: stored });

    const own = await openOn({ value: stored, next: '' }, { value: { type }, next: { type } });
    await own.typeUnreadable('value');
    const below = own.control('next');
    await own.remove('value');
    expect(own.control('next'), 'the row below keeps its control, so the rest of the entry is not in it').toBe(below);
    expect(own.sent()).toStrictEqual({ next: '' });
  });

  it.each<Props[string]>(type === 'number' ? ['5', '007', 1e20, 0] : ['2026-03-01'])(
    'gives way to the kept value %j in the type it is stored with, until the person types again', async (kept) => {
      const e = await openOn({ value: kept, note: 'n', other: 'o' }, { ...SCHEMA, other: {} });
      await e.typeUnreadable('value');
      await e.remove('other');
      expect(e.sent()).toStrictEqual({ value: kept, note: 'n' });
      await e.passThrough('value');
      await e.edit('note', 'changed');
      expect(e.sent()).toStrictEqual({ value: kept, note: 'changed' });
      await e.edit('value', next);
      expect(e.sent()).toStrictEqual({ value: saved, note: 'changed' });
    });

  it('is not carried into another record', async () => {
    const e = await openOn({ value: stored, note: 'n' }, SCHEMA);
    await e.typeUnreadable('value');
    await e.open({ value: saved, note: 'm' }, SCHEMA);
    expect(e.fault('value')).toBe('');
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ value: saved, note: 'changed' });
  });
});

/** A number or date control shows nothing for a text it cannot hold, so a person who types there and clears it again would remove what they never saw. */
describe.each<{ type: 'number' | 'date'; texts: string[]; next: string; saved: string | number }>([
  { type: 'number', texts: ['5 kg', 'yes', '0x10', 'Infinity'], next: '6', saved: 6 },
  { type: 'date', texts: ['2024-01-05T10:00:00Z', 'tomorrow', '2024-02-31', '0000-01-01'], next: '2024-01-06', saved: '2024-01-06' },
])('a stored text that a $type field cannot show', ({ type, texts, next, saved }) => {
  it.each(texts)('is shown as the text it is ("%s"), and changed or emptied only by who sees it', async (text) => {
    const e = await openOn({ value: text, note: 'n' }, { value: { type }, note: {} });
    expect(e.shown('value')).toBe(text);
    await e.edit('value', next);
    expect(e.sent()).toStrictEqual({ value: saved, note: 'n' });
    await e.edit('value', text);
    expect(e.sent()).toStrictEqual({ value: text, note: 'n' });
    await e.edit('value', '');
    expect(e.sent()).toStrictEqual({ value: '', note: 'n' });
  });
});

describe('a row the person adds under a name another row has', () => {
  it.each<[string, Props[string], PropertySchema]>([['text', 'red', {}], ['number', 5, { type: 'number' }], ['yes/no', true, { type: 'boolean' }]])(
    'leaves the stored %s as it is while nobody typed a value there, and replaces it once somebody did', async (_what, stored, declared) => {
      const e = await openOn({ value: stored, note: 'n' }, { value: declared, note: {} });
      await e.add('value', '');
      expect(e.sent()).toStrictEqual({ value: stored, note: 'n' });
      const other = await openOn({ value: 'red', note: 'n' }, { value: {}, note: {} });
      await other.add('value', 'blue');
      expect(other.sent()).toStrictEqual({ value: 'blue', note: 'n' });
    });
});

/** The natural repair of a row marked "not declared": the declared name has a row with its start value already. */
describe('a property the person gives the name of a declared one that has only its start value', () => {
  it.each<[string, Props[string], Props[string], PropertySchema]>([
    ['number', 7, 0, { type: 'number' }], ['yes/no', true, false, { type: 'boolean' }], ['list', 'b', 'a', { enum: ['a', 'b'] }],
  ])('keeps its value (%s)', async (_what, stored, start, declared) => {
    const e = await openOn({ old: stored, note: 'n', value: start }, { value: declared, note: {} });
    await e.rename('old', 'value');
    expect(e.sent()).toStrictEqual({ value: stored, note: 'n' });
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ value: stored, note: 'changed' });
  });

  it('keeps a value that equals the start value, also when the record then gets a type that does not declare it', async () => {
    const e = await openOn({ old: 0, note: 'n' }, { value: { type: 'number' }, note: {} });
    await e.rename('old', 'value');
    await e.retype({ note: {} });
    expect(e.sent()).toStrictEqual({ value: 0, note: 'n' });
  });

  it('keeps its value when it gets back the name it is stored under, which a new type declares meanwhile', async () => {
    const e = await openOn({ limit: 5, note: 'n' }, { note: {} });
    await e.rename('limit', 'old');
    await e.retype({ limit: { type: 'number' }, note: {} });
    await e.rename('old', 'limit');
    expect(e.sent()).toStrictEqual({ limit: 5, note: 'n' });
  });

  it('does not come back after a change of type over the value a save stored under that name', async () => {
    const e = await openOn({ old: 7, limit: 5, note: 'n' }, { limit: { type: 'number' }, note: {} });
    await e.rename('old', 'limit');
    await e.edit('limit', '6', 1);
    expect(e.sent()).toStrictEqual({ limit: 6, note: 'n' });
    e.saved();
    await e.retype({ limit: { type: 'number' }, note: {}, room: {} });
    expect(e.sent()).toStrictEqual({ limit: 6, note: 'n', room: '' });
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ limit: 6, note: 'changed', room: '' });
  });
});

describe('after the record is given another type', () => {
  const SEATS: Schema = { seats: { type: 'number' }, note: {} };

  it('a value the person typed by hand takes the type that is declared now', async () => {
    const e = await openOn({ note: 'n' });
    await e.add('seats', '5');
    await e.retype(SEATS);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ note: 'changed', seats: 5 });
  });

  it('a value the person typed by hand takes the type that is declared now, also when the change of type is the last thing they do', async () => {
    const e = await openOn({ note: 'n', seats: 4 }, { note: {}, seats: {} });
    await e.add('desk', '5');
    await e.edit('seats', 'five');
    await e.edit('seats', '6');
    await e.retype({ ...SEATS, desk: { type: 'number' } });
    expect(e.sent()).toStrictEqual({ note: 'n', seats: 6, desk: 5 });
    await e.retype({ note: {}, seats: { type: 'string' }, desk: { type: 'string' } });
    expect(e.sent()).toStrictEqual({ note: 'n', seats: '6', desk: '5' });
  });

  it('a stored value stays as it is stored when the change of type is the last thing they do', async () => {
    const e = await openOn({ note: 'n', seats: '5' });
    await e.edit('note', 'changed');
    await e.retype(SEATS);
    expect(e.sent()).toStrictEqual({ note: 'changed', seats: '5' });
  });

  it('a number the person typed stays a number where nothing declares its type', async () => {
    const e = await openOn({ note: 'n' }, SEATS);
    await e.add('seats', '5');
    await e.retype({ note: {} });
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ note: 'changed', seats: 5 });
  });

  it.each(['1.10', '1e3', '5.0', '0'])('the text "%s" the person typed is that text again once no type declares it, whatever the types in between made of it', async (text) => {
    const e = await openOn({ note: 'n' }, { note: {} });
    await e.add('seats', text);
    await e.retype(SEATS);
    expect(e.sent()).toStrictEqual({ note: 'n', seats: Number(text) });
    await e.retype({ note: {} });
    expect(e.sent()).toStrictEqual({ note: 'n', seats: text });
    expect(e.shown('seats')).toBe(text);
  });

  it('a start value the person chose stays, and one nobody touched goes with its type', async () => {
    const e = await openOn({ note: 'n' }, { note: {} });
    await e.retype({ ...SEATS, lit: { type: 'boolean' }, open: { type: 'boolean' } });
    await e.edit('seats', '0');
    await e.edit('lit', 'false');
    await e.retype({ note: {} });
    expect(e.sent()).toStrictEqual({ note: 'n', seats: 0, lit: false });
  });

  it('a start value the person chose stays under an entry the browser cannot read, and one nobody touched still goes', async () => {
    const e = await openOn({ note: 'n' }, { note: {} });
    await e.retype({ ...SEATS, desks: { type: 'number' } });
    await e.edit('seats', '0');
    await e.typeUnreadable('seats');
    await e.typeUnreadable('desks');
    await e.retype({ note: {} });
    expect(e.sent()).toStrictEqual({ note: 'n', seats: 0 });
  });

  it('the text the person typed is that text again, not what they typed on the way to an entry the browser cannot read', async () => {
    const e = await openOn({ note: 'n' }, { note: {} });
    await e.add('seats', '5');
    await e.retype(SEATS);
    await e.typeUnreadable('seats', ['12']);
    await e.retype({ note: {} });
    expect(e.sent()).toStrictEqual({ note: 'n', seats: '5' });
    expect(e.shown('seats')).toBe('5');
  });

  it('a yes/no value the person emptied is still empty', async () => {
    const e = await openOn({ open: true, note: 'n' }, { note: {} });
    await e.edit('open', '');
    await e.retype({ note: {}, open: { type: 'boolean' } });
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ open: '', note: 'changed' });
  });

  it('a value typed under a type that made it text stays text where nothing declares its type', async () => {
    const e = await openOn({ seats: 5, note: 'n' }, { seats: { type: 'string' }, note: {} });
    await e.edit('seats', '6');
    expect(e.sent()).toStrictEqual({ seats: '6', note: 'n' });
    await e.retype({ note: {} });
    expect(e.sent()).toStrictEqual({ seats: '6', note: 'n' });
  });

  it('a value the person typed before its name is still there', async () => {
    const e = await openOn({ note: 'n' }, { note: {} });
    await e.add('', 'north');
    await e.retype(SEATS);
    await e.rename('', 'desk');
    expect(e.sent()).toStrictEqual({ note: 'n', seats: 0, desk: 'north' });
  });

  it('an entry the browser cannot read stays in its control, over the value the person typed before it', async () => {
    const e = await openOn({ seats: '4', note: 'n' });
    await e.edit('seats', '5');
    await e.retype(SEATS);
    await e.typeUnreadable('seats');
    await e.retype({ ...SEATS, room: {} });
    expect(e.fault('seats')).toBe(locale('en')['propertiesEditor.unreadable']);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ seats: 5, note: 'changed', room: '' });
  });

  it('a stored text is still not a typed one when the person added an empty row of the same name', async () => {
    const e = await openOn({ seats: '5', note: 'n' });
    await e.add('seats', '');
    await e.retype(SEATS);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ seats: '5', note: 'changed' });
  });

  it('a value the person typed by hand is still theirs after two changes of the type in a row', async () => {
    const e = await openOn({ note: 'n' });
    await e.add('seats', '5');
    await e.retype({ note: {} });
    await e.retype(SEATS);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ note: 'changed', seats: 5 });
  });

  it('a stored text that was kept under an unreadable entry is sent as it is stored', async () => {
    const e = await openOn({ seats: '5', note: 'n' }, SEATS);
    await e.typeUnreadable('seats');
    await e.retype({ ...SEATS, room: {} });
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ seats: '5', note: 'changed', room: '' });
  });

  it('a value the person had changed to another kind of text still keeps the type it was stored with', async () => {
    const e = await openOn({ seats: 5, note: 'n' });
    await e.edit('seats', 'five');
    await e.retype({ note: {} });
    await e.edit('seats', '6');
    expect(e.sent()).toStrictEqual({ seats: 6, note: 'n' });
  });

  it('a text the person typed that the declared type cannot hold stays that text until they edit it', async () => {
    const e = await openOn({ note: 'n' });
    await e.add('seats', '5 kg');
    await e.add('open', 'yes');
    await e.retype({ ...SEATS, open: { type: 'boolean' } });
    expect(e.shown('seats'), 'the person sees what is sent').toBe('5 kg');
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ note: 'changed', seats: '5 kg', open: 'yes' });
    await e.edit('seats', '6');
    await e.edit('open', 'false');
    expect(e.sent()).toStrictEqual({ note: 'changed', seats: 6, open: false });
  });

  it('a text of the next record that equals the one typed in the last is not rewritten by the type of the next', async () => {
    const e = await openOn({ open: 'no', note: 'n' });
    await e.edit('open', 'yes');
    await e.open({ open: 'yes', note: 'n' }, { open: { type: 'boolean' }, note: {} });
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ open: 'yes', note: 'changed' });
  });

  it('nothing typed in one record is taken over into another that is opened after it', async () => {
    const e = await openOn({ seats: '4', note: 'n' });
    await e.edit('seats', '5');
    await e.open({ seats: '5', note: 'of another record' }, SEATS);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ seats: '5', note: 'changed' });
  });

  it('nothing typed in one record is taken over into another whose properties are all equal to it', async () => {
    const e = await openOn({ seats: '4', note: 'n' });
    await e.edit('seats', '5');
    await e.open({ seats: '5', note: 'n' }, SEATS);
    await e.edit('note', 'changed');
    expect(e.sent()).toStrictEqual({ seats: '5', note: 'changed' });
  });
});

/** The row sends a value its new control would not show: a person who types there and clears it again would remove what they never saw. */
describe('a row whose control changes with its new name', () => {
  it('shows the value it kept under an entry the browser could not read', async () => {
    const e = await openOn({ seats: 5, note: 'n' }, { seats: { type: 'number' }, note: {} });
    await e.typeUnreadable('seats');
    await e.rename('seats', 'places');
    expect(e.sent()).toStrictEqual({ places: 5, note: 'n' });
    expect(e.shown('places')).toBe('5');
    expect(e.fault('places')).toBe('');
  });

  it('shows a text that a number field cannot hold, when the new name is one of a declared number', async () => {
    const e = await openOn({ note: 'n' }, { note: {}, weight: { type: 'number' } });
    await e.add('load', '5 kg');
    await e.rename('load', 'weight');
    expect(e.sent()).toStrictEqual({ note: 'n', weight: '5 kg' });
    expect(e.shown('weight')).toBe('5 kg');
  });
});
