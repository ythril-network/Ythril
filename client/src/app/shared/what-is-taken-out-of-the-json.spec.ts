/**
 * What a person takes out of the record popup's JSON is removed, or the popup says by name what cannot be (Q-1195).
 *
 * The popup compared only the fields that were still there. A line deleted from the text was therefore sent as nothing at all, the
 * popup said "Saved", and the field stood in the text again. For each kind of record a field is now one of three things: removed by its
 * name, cleared by a value, or named as one that cannot be taken out, with nothing sent and the text left as typed.
 *
 * Text that is not a JSON object holds the save back: what was last readable is not what the person sees, and sending it would remove
 * the field they are in the middle of typing.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { of, Subject, throwError, type Observable } from 'rxjs';
import { BrainApi } from '../core/brain-api.service';
import { ConfirmDialogService } from '../core/confirm-dialog.service';
import { RetypeConfirmService } from '../core/retype-confirm.service';
import type { KnowledgeType } from '../core/api.types';
import { getTranslocoModule } from '../testing/transloco-testing';
import { locale } from '../testing/files-page-harness';
import { readRepoSource } from '../testing/server-source';
import { EntryPopupComponent } from './entry-popup.component';

type Doc = Record<string, unknown>;
const KINDS: readonly KnowledgeType[] = ['fact', 'entity', 'edge', 'chrono'];
const en = locale('en');
const T0 = '2026-11-25T00:00:00.000Z';

/** What the server keeps on every record, and what each kind holds beside it. */
const STAMPS = { _id: 'r1', spaceId: 'work', author: { instanceId: 'i1' }, createdAt: T0, updatedAt: T0, seq: 7 };
const BASE: Record<KnowledgeType, Doc> = {
  fact: { ...STAMPS, fact: 'a fact' },
  entity: { ...STAMPS, name: 'Ada' },
  edge: { ...STAMPS, from: 'a', to: 'b', label: 'knows' },
  chrono: { ...STAMPS, title: 'Standup', type: 'event', startsAt: T0, status: 'upcoming' },
};
/** A value for each field that is removed by its name. */
const VALUES: Doc = {
  description: 'words', tags: ['red', 'blue'], properties: { room: '12' }, weight: 0.5, validFrom: T0, validUntil: T0,
  recurrence: { freq: 'weekly', interval: 1 }, endsAt: T0, confidence: 0.5, suppressEmbeddings: true,
};
/** The fields that are cleared by a value, since the server takes no removal by name for them. */
const CLEARED: Record<KnowledgeType, [field: string, stored: unknown, cleared: unknown][]> = {
  fact: [['type', 'note', ''], ['linkEntities', ['e1'], []], ['superseded', true, false], ['suppressEmbeddings', true, false]],
  entity: [['type', 'person', ''], ['superseded', true, false], ['suppressEmbeddings', true, false]],
  edge: [['type', 'strong', ''], ['superseded', true, false], ['suppressEmbeddings', true, false]],
  chrono: [['linkEntities', ['e1'], []], ['linkFacts', ['f1'], []], ['superseded', true, false]],
};
/** The fields nobody can take out: what a kind cannot be without, the server's own stamps, and a name no table knows. */
const FIXED: Record<KnowledgeType, string[]> = {
  fact: ['fact'], entity: ['name'], edge: ['from', 'to', 'label'], chrono: ['title', 'type', 'startsAt', 'status'],
};
const OWN_STAMPS: Doc = { _expireAt: T0, forkOf: 'r0', somethingNew: 1 };

/** The fields the server removes by name, read from the table its writers use. */
function serverRemoves(kind: KnowledgeType): string[] {
  const table = /DELETABLE_FIELDS = \{([^}]*)\}/.exec(readRepoSource('server/src/brain/delete-fields.ts'))?.[1] ?? '';
  const row = new RegExp(`\\b${kind}: \\[([^\\]]*)\\]`).exec(table)?.[1] ?? '';
  const fields = [...row.matchAll(/'(\w+)'/g)].map(m => m[1]!);
  if (!fields.length) throw new Error(`no removable fields found for ${kind}: the server's table moved`);
  return fields;
}

function openPopup(kind: KnowledgeType, record: Doc, answer?: (body: Doc) => Observable<unknown>) {
  const sent: { id: string; body: Doc }[] = [];
  const update = (_space: string, id: string, body: Doc): Observable<unknown> => {
    sent.push({ id, body });
    return answer ? answer(body) : of(structuredClone(record));
  };
  const asked = { count: 0 };
  const retype = vi.fn(() => Promise.resolve(true));
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [EntryPopupComponent, getTranslocoModule({
      langs: { en }, translocoConfig: { availableLangs: ['en'], defaultLang: 'en' },
    })],
    providers: [
      { provide: BrainApi, useValue: { updateFact: update, updateEntity: update, updateEdge: update, updateChrono: update } },
      { provide: RetypeConfirmService, useValue: { confirm: retype } },
      { provide: ConfirmDialogService, useValue: { confirm: () => { asked.count++; return Promise.resolve(false); } } },
    ],
  });
  const fixture = TestBed.createComponent(EntryPopupComponent);
  const el = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  fixture.componentRef.setInput('record', structuredClone(record));
  fixture.componentRef.setInput('recordType', kind);
  fixture.componentRef.setInput('spaceId', 'work');
  fixture.componentRef.setInput('canEdit', true);
  const settle = async (): Promise<void> => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
  const press = async (key: string): Promise<void> => {
    [...el.querySelectorAll<HTMLButtonElement>('.popup-footer button')].find(b => b.textContent?.trim() === en[key])!.click();
    await settle();
  };
  const area = (): HTMLTextAreaElement | null => el.querySelector('textarea.raw-json');
  const type = async (text: string): Promise<void> => {
    area()!.value = text;
    area()!.dispatchEvent(new Event('input'));
    await settle();
  };
  const toggle = async (): Promise<void> => { el.querySelector<HTMLInputElement>('.toggle-row input')!.click(); await settle(); };
  const alert = (): string => el.querySelector('.status-msg[role="alert"]')?.textContent?.trim() ?? '';
  return {
    el, sent, asked, retype, settle, press, area, type, toggle, alert,
    /** Take `fields` out of the text, as a person who deletes their lines, and save. */
    takeOut: async (...fields: string[]): Promise<void> => {
      await type(JSON.stringify(Object.fromEntries(Object.entries(record).filter(([k]) => !fields.includes(k))), null, 2));
      await press('common.save');
    },
  };
}

/** The popup over `record`, with its JSON on screen. */
async function openJson(kind: KnowledgeType, record: Doc, answer?: (body: Doc) => Observable<unknown>) {
  const p = openPopup(kind, record, answer);
  await p.settle();
  await p.toggle();
  return p;
}

afterEach(() => { document.body.innerHTML = ''; });

describe.each(KINDS)('a field taken out of the JSON of a %s', (kind) => {
  it('is removed by its name, for every field the server removes', async () => {
    for (const field of serverRemoves(kind)) {
      expect(Object.keys(VALUES), 'this spec has a value for each field the server removes').toContain(field);
      const p = await openJson(kind, { ...BASE[kind], [field]: VALUES[field] });
      await p.takeOut(field);
      // Properties go one by one, so that one another writer added meanwhile stays.
      expect(p.sent.map(s => s.body), field).toEqual([{ deleteFields: [field === 'properties' ? 'properties.room' : field] }]);
    }
  });

  it.each(CLEARED[kind])('is cleared by a value: %s', async (field, stored, cleared) => {
    const p = await openJson(kind, { ...BASE[kind], [field]: stored });
    await p.takeOut(field);
    expect(p.sent.map(s => s.body)).toEqual([{ [field]: cleared }]);
  });

  it.each(CLEARED[kind])('sends no edit when it held its cleared value already: %s', async (field, _stored, cleared) => {
    const p = await openJson(kind, { ...BASE[kind], [field]: cleared });
    await p.takeOut(field);
    expect(p.sent.filter(s => Object.keys(s.body).length > 0)).toEqual([]);
    expect(p.alert(), 'and is not called impossible').toBe('');
  });

  it('is named when nobody can take it out, with nothing sent and the text left as typed', async () => {
    const record = { ...BASE[kind], ...OWN_STAMPS };
    for (const field of [...FIXED[kind], ...Object.keys(STAMPS).filter(k => k !== '_id'), ...Object.keys(OWN_STAMPS)]) {
      const p = await openJson(kind, record);
      await p.takeOut(field);
      expect(p.sent, field).toEqual([]);
      expect(p.alert(), field).toContain(field);
      expect(JSON.parse(p.area()!.value), 'the text is as the person left it').not.toHaveProperty(field);
    }
  });

  it('holds back the whole save when only one of several can go', async () => {
    const fixed = FIXED[kind][0]!;
    const p = await openJson(kind, { ...BASE[kind], description: 'words' });
    await p.takeOut('description', fixed);
    expect(p.sent).toEqual([]);
    expect(p.alert()).toContain(fixed);
    expect(p.alert(), 'a field that can go is not named').not.toContain('description');
  });

  it('never moves the save to another record: an id changed or taken out is named', async () => {
    for (const other of [{ _id: 'r2' }, { _id: undefined }]) {
      const p = await openJson(kind, BASE[kind]);
      await p.type(JSON.stringify({ ...BASE[kind], description: 'new', ...other }));
      await p.press('common.save');
      expect(p.sent).toEqual([]);
      expect(p.alert()).toContain('_id');
    }
  });
});

describe('a part of a field taken out of the JSON', () => {
  it.each(KINDS)('%s: one property goes by its path, the others stay out of the removal', async (kind) => {
    const record = { ...BASE[kind], properties: { room: '12', floor: 3 } };
    const p = await openJson(kind, record);
    await p.type(JSON.stringify({ ...record, properties: { floor: 3 } }));
    await p.press('common.save');
    expect(p.sent.map(s => s.body['deleteFields'])).toEqual([['properties.room']]);
  });

  it.each(KINDS)('%s: a property with a dot in its name has no path, so it is named', async (kind) => {
    const record = { ...BASE[kind], properties: { 'room.no': '12', floor: 3 } };
    const p = await openJson(kind, record);
    await p.type(JSON.stringify({ ...record, properties: { floor: 3 } }));
    await p.press('common.save');
    expect(p.sent).toEqual([]);
    expect(p.alert()).toContain('room.no');
  });

  it.each(['entity', 'edge'] as const)('%s: one tag cannot go, since the server unites the tags, so it is named', async (kind) => {
    const record = { ...BASE[kind], tags: ['red', 'blue'] };
    const p = await openJson(kind, record);
    await p.type(JSON.stringify({ ...record, tags: ['red'] }));
    await p.press('common.save');
    expect(p.sent).toEqual([]);
    expect(p.alert()).toContain('blue');
    expect(p.alert(), 'a tag that stays is not named').not.toContain('red');
  });

  it.each(['fact', 'chrono'] as const)('%s: one tag goes with the list that is left', async (kind) => {
    const record = { ...BASE[kind], tags: ['red', 'blue'] };
    const p = await openJson(kind, record);
    await p.type(JSON.stringify({ ...record, tags: ['red'] }));
    await p.press('common.save');
    expect(p.sent.map(s => s.body)).toEqual([{ tags: ['red'] }]);
  });

  it('more removals than one save takes are refused with the number, and none is dropped in silence', async () => {
    const properties = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`p${i}`, i]));
    const p = await openJson('entity', { ...BASE.entity, properties });
    await p.takeOut('properties');
    expect(p.sent).toEqual([]);
    expect(p.alert()).toContain('100');
  });

  it('a removal stays in the save that is sent again after the question about a new type', async () => {
    const record = { ...BASE.entity, type: 'person', description: 'words', properties: { age: 36 } };
    const refused = {
      status: 400,
      error: { error: 'schema_violation', introduced: [{ field: 'properties.age', value: 36, code: 'undeclared', reason: 'undeclared', declared: ['wheels'] }] },
    };
    let calls = 0;
    const p = await openJson('entity', record, () => (calls++ === 0 ? throwError(() => refused) : of(structuredClone(record))));
    await p.type(JSON.stringify({ ...STAMPS, name: 'Ada', type: 'car', properties: { age: 36 } }));
    await p.press('common.save');
    await p.settle();
    expect(p.retype, 'the question about the key the new type does not declare').toHaveBeenCalledTimes(1);
    expect([...(p.sent[1]!.body['deleteFields'] as string[])].sort()).toEqual(['description', 'properties.age']);
  });
});

describe('text that is not a JSON object', () => {
  const record = { ...BASE.entity, description: 'words' };
  /** The line of the description deleted and typed again halfway, and values that parse to something other than a record. */
  const TEXTS = [`${JSON.stringify(BASE.entity).slice(0, -1)}, "descr`, 'null', '[1]', '7', ''];

  it.each(TEXTS)('%s: Save sends nothing and says so, Validate says the same', async (text) => {
    const p = await openJson('entity', record);
    await p.type(text);
    await p.press('common.confirm');
    expect(p.alert()).toBe(en['entryPopup.invalidJson']);
    await p.press('common.save');
    expect(p.sent).toEqual([]);
    expect(p.alert()).toBe(en['entryPopup.invalidJson']);
    expect(p.area()!.value).toBe(text);
  });

  it('a line deleted first and then typed again halfway removes nothing', async () => {
    const p = await openJson('entity', record);
    await p.type(JSON.stringify(BASE.entity));
    await p.type(TEXTS[0]!);
    await p.press('common.save');
    expect(p.sent).toEqual([]);
  });

  it('stays on screen when the form view is asked for, with the reason', async () => {
    const p = await openJson('entity', record);
    await p.type(TEXTS[0]!);
    await p.toggle();
    expect(p.area()?.value).toBe(TEXTS[0]);
    expect(p.alert()).toBe(en['entryPopup.invalidJson']);
  });

  it('is an unsaved edit: Cancel asks, and Reset brings the stored text back', async () => {
    const p = await openJson('entity', record);
    const stored = p.area()!.value;
    await p.type(TEXTS[0]!);
    await p.press('common.cancel');
    expect(p.asked.count).toBe(1);
    await p.press('common.reset');
    expect(p.area()!.value).toBe(stored);
    expect(p.alert()).toBe('');
  });
});

describe('what the popup says about the JSON', () => {
  it('Validate names what cannot be taken out, before anything is saved', async () => {
    const p = await openJson('entity', BASE.entity);
    await p.type(JSON.stringify({ ...BASE.entity, name: undefined }));
    await p.press('common.confirm');
    expect(p.alert()).toContain('name');
  });

  it('a message goes with the next change, also one that leaves the text unreadable', async () => {
    const p = await openJson('entity', BASE.entity);
    await p.takeOut('name');
    expect(p.alert()).not.toBe('');
    await p.type('{');
    expect(p.alert()).toBe('');
  });

  it('the same message twice is a new alert, so it is read aloud again', async () => {
    const p = await openJson('entity', BASE.entity);
    await p.takeOut('name');
    const first = p.el.querySelector('.status-msg[role="alert"]');
    expect(first).not.toBeNull();
    await p.press('common.save');
    const second = p.el.querySelector('.status-msg[role="alert"]');
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it('the text area has a name, and its message is its description', async () => {
    const p = await openJson('entity', BASE.entity);
    const area = p.area()!;
    expect(area.getAttribute('aria-label') ?? area.labels?.[0]?.textContent ?? '').not.toBe('');
    await p.takeOut('name');
    const described = p.area()!.getAttribute('aria-describedby') ?? '';
    expect(described).not.toBe('');
    expect(document.getElementById(described)?.textContent).toContain('name');
  });

  it('the text and the fields cannot be edited while a save is under way', async () => {
    const answer = new Subject<unknown>();
    const p = await openJson('entity', BASE.entity, () => answer);
    await p.type(JSON.stringify({ ...BASE.entity, description: 'new' }));
    await p.press('common.save');
    expect(p.area()!.readOnly || p.area()!.disabled, 'the text').toBe(true);
    await p.toggle();
    const fields = [...p.el.querySelectorAll<HTMLInputElement>('.field-value input')];
    expect(fields.length).toBeGreaterThan(1);
    expect(fields.filter(f => !f.disabled && !f.readOnly).length, 'the fields').toBe(0);
    answer.next({ ...BASE.entity, description: 'new' });
    answer.complete();
    await p.settle();
    await p.toggle();
    expect(p.area()!.readOnly || p.area()!.disabled, 'after the answer').toBe(false);
  });

  it('what the server says about an edge it normalised is no field of the record', async () => {
    const p = await openJson('edge', BASE.edge, () => of({ ...BASE.edge, normalisedFrom: { label: 'Knows' } }));
    await p.press('common.save');
    expect(JSON.parse(p.area()!.value)).not.toHaveProperty('normalisedFrom');
  });
});
