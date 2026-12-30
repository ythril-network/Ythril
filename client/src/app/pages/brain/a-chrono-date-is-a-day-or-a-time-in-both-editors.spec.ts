/**
 * The start and the end of a chrono entry are a whole day or a time, in the create form and in the record drawer alike (Q-631).
 *
 * Both editors took a date and a time only. A whole day could not be entered, and one stored by another client was shown as a time. A date with no
 * clear meaning, stored before 7.0, was shown as an empty field, so nobody could see that the entry had one.
 *
 * The rule: a box beside each date says that it is a whole day. A day is sent as that day, a time as the moment it names. A date with no clear
 * meaning stands beside its empty field as it was written, and is replaced by the date a person chooses.
 */
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DRAWER_EDITORS, TAB_EDITORS, describedByText, mountDrawer, mountTab, settle } from '../../testing/brain-editors-harness';
import { locale } from '../../testing/files-page-harness';
import { aChrono } from '../../testing/records';

type Field = 'startsAt' | 'endsAt';
type Dates = { startsAt: string; endsAt?: string };
interface Editor {
  input(field: Field): HTMLInputElement;
  /** The box that says the date is a whole day. */
  box(field: Field): HTMLInputElement;
  hint(field: Field): string | null;
  type(field: Field, value: string): Promise<void>;
  tick(field: Field): Promise<void>;
  save(): Promise<void>;
  sent(): Partial<Dates>[];
}

const en = locale('en');
const TIME = '2027-01-31T10:00';

function editorOver(fixture: Parameters<typeof settle>[0], host: HTMLElement, names: Record<Field, string>, press: () => void, sent: () => Partial<Dates>[]): Editor {
  document.body.appendChild(host);
  const named = (name: string): HTMLInputElement => {
    const found = host.querySelector<HTMLInputElement>(`input[name="${name}"]`);
    expect(found, `the editor has no input called ${name}`).not.toBeNull();
    return found!;
  };
  const input = (field: Field) => named(names[field]);
  const box = (field: Field) => named(`${names[field]}WholeDay`);
  return {
    input, box, sent,
    hint: field => describedByText(host, input(field)),
    type: async (field, value) => {
      const el = input(field);
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      await settle(fixture);
    },
    tick: async field => { box(field).click(); await settle(fixture); },
    save: async () => { press(); await settle(fixture); },
  };
}

async function drawerOn(dates: Dates): Promise<Editor> {
  const d = mountDrawer(DRAWER_EDITORS.find(e => e.kind === 'chrono')!, en);
  d.state.open('chrono', aChrono({ _id: 'r1', title: 'Meeting', type: 'event', ...dates }));
  await settle(d.fixture);
  return editorOver(d.fixture, d.host, { startsAt: 'drwChronoStarts', endsAt: 'drwChronoEnds' },
    () => d.host.querySelector<HTMLButtonElement>('.drawer-header .btn-primary')!.click(),
    () => d.api['updateChrono']!.mock.calls.map(call => call[2] as Partial<Dates>));
}

async function createForm(): Promise<Editor> {
  const editor = TAB_EDITORS.find(e => e.kind === 'chrono')!;
  const t = mountTab(editor, en);
  editor.openCreate(t.c);
  Object.assign(t.c.chronoForm, { startsAt: '', endsAt: '' });
  await settle(t.fixture);
  return editorOver(t.fixture, t.host, { startsAt: 'startsAt', endsAt: 'endsAt' },
    () => editor.submitCreate(t.c),
    () => t.api['createChrono']!.mock.calls.map(call => call[1] as Partial<Dates>));
}

const EDITORS: [name: string, open: () => Promise<Editor>][] = [
  ['the create form', createForm],
  ['the record drawer', () => drawerOn({ startsAt: '2026-01-01T09:00:00.000Z', endsAt: '2026-01-02T09:00:00.000Z' })],
];
const FIELDS: Field[] = ['startsAt', 'endsAt'];

beforeEach(() => TestBed.resetTestingModule());
afterEach(() => { document.body.innerHTML = ''; });

describe.each(EDITORS)('%s', (_name, open) => {
  it('sends a whole day as that day and a time as the moment it names, each date by its own box', async () => {
    const e = await open();
    await e.tick('startsAt');
    await e.type('startsAt', '2026-12-24');
    await e.type('endsAt', TIME);
    await e.save();
    expect(e.sent()).toHaveLength(1);
    expect(e.sent()[0]).toMatchObject({ startsAt: '2026-12-24', endsAt: new Date(TIME).toISOString() });
  });

  it.each(FIELDS)('%s: the box keeps the day that was entered, and cleared again gives the time back', async field => {
    const e = await open();
    await e.type(field, TIME);
    await e.tick(field);
    expect([e.box(field).checked, e.input(field).type, e.input(field).value]).toEqual([true, 'date', '2027-01-31']);
    await e.tick(field);
    expect([e.box(field).checked, e.input(field).type, e.input(field).value]).toEqual([false, 'datetime-local', TIME]);
  });

  it.each(FIELDS)('%s: a screen reader calls the box by its date, in the words that stand beside it', async field => {
    const e = await open();
    const box = e.box(field), beside = box.closest('label')?.textContent?.trim() ?? '';
    const name = box.getAttribute('aria-label') ?? '';
    expect(beside).not.toBe('');
    expect(name.toLowerCase()).toContain(beside.toLowerCase());
    expect(name).toContain(en['common.form.' + field]);
  });
});

describe('the record drawer', () => {
  it('opens a stored whole day as a day and a stored time as a time, each beside the other', async () => {
    const e = await drawerOn({ startsAt: '2026-12-24', endsAt: '2026-12-31T09:00:00.000Z' });
    expect([e.box('startsAt').checked, e.input('startsAt').type, e.input('startsAt').value]).toEqual([true, 'date', '2026-12-24']);
    expect([e.box('endsAt').checked, e.input('endsAt').type]).toEqual([false, 'datetime-local']);
    expect(new Date(e.input('endsAt').value).toISOString()).toBe('2026-12-31T09:00:00.000Z');
    expect([e.hint('startsAt'), e.hint('endsAt')], 'a clear date needs no hint').toEqual([null, null]);
  });

  it('sends nothing for a box that was ticked and cleared again', async () => {
    const e = await drawerOn({ startsAt: '2026-12-24T09:00:30.500Z', endsAt: '2026-12-31' });
    for (const field of FIELDS) { await e.tick(field); await e.tick(field); }
    await e.save();
    expect(e.sent()).toHaveLength(1);
    expect(Object.keys(e.sent()[0]!).filter(key => FIELDS.includes(key as Field))).toEqual([]);
  });

  it.each(FIELDS.flatMap(field => ['03/04/2026', '2026-12-24T10:00', 'some time in spring'].map(written => [field, written] as const)))(
    '%s written as "%s" stands beside its empty field until a person chooses a date', async (field, written) => {
      const other = '2026-01-01T09:00:00.000Z';
      const e = await drawerOn(field === 'startsAt' ? { startsAt: written, endsAt: other } : { startsAt: other, endsAt: written });
      expect(e.input(field).value).toBe('');
      expect(e.hint(field)).toContain(written);
      await e.type(field, TIME);
      expect(e.hint(field)).toBeNull();
      await e.save();
      const [body] = e.sent();
      expect(body).toMatchObject({ [field]: new Date(TIME).toISOString() });
      expect(Object.keys(body!).filter(key => FIELDS.includes(key as Field)), 'the other date was not changed').toEqual([field]);
    });
});
