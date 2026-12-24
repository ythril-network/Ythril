/**
 * An edit of one property leaves the values of all others as they are stored (Q-1200).
 *
 * The editor holds each value as text and read the type back from the schema. For a key that no schema declares there is nothing to read
 * it from, so an edit of any row sent the others as text: a stored 5 became "5", a stored false became "false", and a search for the number
 * no longer found the record. Under a schema, a stored value that does not fit its declared type was rewritten the same way.
 *
 * The rule: a value the person did not change is sent as it is stored. One they did change follows the declared type, as before; where no
 * schema says a type, it keeps the one it was stored with as long as the new text fits it.
 */
import { TestBed } from '@angular/core/testing';
import { describe, expect, it } from 'vitest';
import type { PropertySchema } from '../core/api.types';
import { locale } from '../testing/files-page-harness';
import { getTranslocoModule } from '../testing/transloco-testing';
import { PropertiesEditorComponent } from './properties-editor.component';

type Props = Record<string, string | number | boolean>;
type Schema = Record<string, PropertySchema>;

async function openOn(value: Props, schema?: Schema) {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [PropertiesEditorComponent, getTranslocoModule({ translation: { en: locale('en') } })],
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
  const row = (key: string): HTMLElement => {
    const found = [...el.querySelectorAll<HTMLElement>('.prop-row')].find(r => r.querySelector<HTMLInputElement>('.prop-key')!.value === key);
    if (!found) throw new Error(`no row of ${key}`);
    return found;
  };
  return {
    sent: () => sent,
    setSchema: async (next: Schema) => { fixture.componentRef.setInput('schema', next); await settle(); },
    edit: async (key: string, text: string) => {
      const control = row(key).querySelector<HTMLInputElement | HTMLSelectElement>('.prop-val')!;
      control.value = text;
      control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      await settle();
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
