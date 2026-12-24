/**
 * A number or date the browser cannot read yet holds the save of the record drawer back (Q-1155).
 *
 * A half-typed date or number ("1e", a day without a year) gives the form an empty value, exactly as an emptied field does. An emptied
 * field is now removed from the record, so a save in the middle of typing would remove the stored value the person was about to replace.
 *
 * The drawer therefore sends nothing while a field holds such an entry, and says which one: in its own words, read aloud, with the
 * focus on that field. The same holds for the start of a chrono entry, which cannot be removed.
 *
 * jsdom reads no half-typed entry, so each case marks its field the way a browser does (`validity.badInput`); the browser drive of the
 * bundle types them for real.
 */
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { of } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import type { SpaceMetaResponse } from '../../core/api.types';
import { locale } from '../../testing/files-page-harness';
import { aChrono, anEdge, anEntity } from '../../testing/records';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';
import { RecordDrawerComponent } from './record-drawer.component';

const en = locale('en');
type Kind = 'entity' | 'edge' | 'chrono';

const RECORDS: Record<Kind, object> = {
  entity: anEntity({ _id: 'r1', type: 'room', properties: { seats: 5 } }),
  edge: anEdge({ _id: 'r1', weight: 0.5 }),
  chrono: aChrono({ _id: 'r1', startsAt: '2026-11-25T09:00:00.000Z', endsAt: '2026-11-25T10:00:00.000Z', confidence: 0.5 }),
};
const FIELDS: [what: string, kind: Kind, control: string, label: string][] = [
  ['the weight of an edge', 'edge', 'input[name="drwEdgeWeight"]', en['common.form.weight']!],
  ['the start of a chrono entry', 'chrono', 'input[name="drwChronoStarts"]', en['common.form.startsAt']!],
  ['the end of a chrono entry', 'chrono', 'input[name="drwChronoEnds"]', en['common.form.endsAt']!],
  ['the confidence of a chrono entry', 'chrono', 'input[name="drwChronoConf"]', en['common.confidence']!],
  ['a number among the properties', 'entity', '.prop-row input[type="number"]', 'seats'],
];

async function openOn(kind: Kind, over: object = {}) {
  const sent: object[] = [];
  const update = (_space: string, _id: string, body: object) => { sent.push(body); return of({ ...RECORDS[kind], ...body }); };
  TestBed.configureTestingModule({
    imports: [RecordDrawerComponent, getTranslocoModule({ langs: { en }, translocoConfig: { availableLangs: ['en'], defaultLang: 'en' } })],
    providers: [
      provideHttpClient(), provideHttpClientTesting(), RecordDrawerState, BrainStore, EntityRefPicker,
      { provide: BrainApi, useValue: {
        getEntitiesByIds: () => of({ entities: [] }), getRecordsByIds: () => of([]),
        withLinks: (_s: string, _k: string, rows: object[]) => of(rows.map(r => ({ ...r, linkEntities: [], linkFacts: [] }))),
        updateEntity: update, updateEdge: update, updateChrono: update,
      } },
    ],
  });
  TestBed.inject(BrainStore).spaceMeta.set({ typeSchemas: { entity: { room: { propertySchemas: { seats: { type: 'number' } } } } } } as unknown as SpaceMetaResponse);
  const fixture = TestBed.createComponent(RecordDrawerComponent);
  const el = fixture.nativeElement as HTMLElement;
  document.body.appendChild(el);
  const settle = async () => { for (let i = 0; i < 3; i++) { fixture.detectChanges(); await fixture.whenStable(); } };
  const state = TestBed.inject(RecordDrawerState);
  state.spaceId.set('work');
  (state.open as (kind: Kind, record: object) => void)(kind, structuredClone({ ...RECORDS[kind], ...over }));
  await settle();
  return {
    el, sent, settle,
    field: (selector: string): HTMLInputElement => el.querySelector<HTMLInputElement>(selector)!,
    save: async () => { el.querySelector<HTMLButtonElement>('.drawer-header .btn-primary')!.click(); await settle(); },
    alerts: (): string => [...el.querySelectorAll('[role="alert"]')].map(a => a.textContent?.trim() ?? '').join('|'),
  };
}

/** The field as a browser reports it while its entry is half typed: an empty value, marked as one it could not read. */
async function halfType(input: HTMLInputElement, settle: () => Promise<void>): Promise<() => void> {
  input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true, valid: false } });
  await settle();
  return () => Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: false, valid: true } });
}

/** The name a screen reader gives the control; the placeholder is none. */
function nameOf(input: HTMLInputElement): string {
  const by = input.getAttribute('aria-labelledby')?.split(/\s+/).map(id => document.getElementById(id)?.textContent ?? '').join(' ');
  return (input.getAttribute('aria-label') ?? by ?? input.labels?.[0]?.textContent ?? '').trim();
}

beforeEach(() => TestBed.resetTestingModule());
afterEach(() => { document.body.innerHTML = ''; });

describe.each(FIELDS)('%s', (_what, kind, control, label) => {
  it('holds the save back while it is half typed, and the drawer names it aloud and goes to it', async () => {
    const d = await openOn(kind);
    const input = d.field(control);
    await halfType(input, d.settle);
    await d.save();
    expect(d.sent).toEqual([]);
    expect(d.alerts()).toContain(label);
    expect(document.activeElement).toBe(input);
  });

  it('lets the save go once the entry can be read, and the message is gone', async () => {
    const d = await openOn(kind);
    const input = d.field(control);
    const value = input.value;
    const readable = await halfType(input, d.settle);
    await d.save();
    readable();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await d.settle();
    await d.save();
    expect(d.sent).toHaveLength(1);
    expect(d.alerts()).not.toContain(label);
  });

  it('has a name for a screen reader', async () => {
    const d = await openOn(kind);
    expect(nameOf(d.field(control))).toContain(label);
  });
});

/** The tag's own remove button, as a person presses it. */
const takeTag = async (d: Awaited<ReturnType<typeof openOn>>, tag: string): Promise<void> => {
  d.el.querySelector<HTMLButtonElement>(`app-tag-input button[aria-label*="${tag}"]`)!.click();
  await d.settle();
};

// The server unites the tags of these two kinds with the stored ones: a list with one tag less removes nothing, and said "saved" (Q-1198).
it.each(['entity', 'edge'] as const)(
  'one tag taken off an %s holds the save back and is named; all of them off is a removal', async kind => {
    const d = await openOn(kind, { tags: ['red', 'blue'] });
    await takeTag(d, 'blue');
    await d.save();
    expect(d.sent).toEqual([]);
    expect(d.alerts()).toContain('blue');
    expect(d.alerts(), 'a tag that stays is not named').not.toContain('red');
    expect(document.activeElement).toBe(d.field('app-tag-input input'));
    await takeTag(d, 'red');
    await d.save();
    expect(d.sent).toHaveLength(1);
    expect(d.sent[0]).toMatchObject({ deleteFields: ['tags'] });
    expect(d.alerts()).toBe('');
  });

it('one tag taken off a chrono entry is saved: there the list that is sent is the list that is stored', async () => {
  const d = await openOn('chrono', { tags: ['red', 'blue'] });
  await takeTag(d, 'blue');
  await d.save();
  expect(d.sent).toHaveLength(1);
  expect(d.sent[0]).toMatchObject({ tags: ['red'] });
});

it('an emptied start holds the save back too: a chrono entry cannot be without one', async () => {
  const d = await openOn('chrono');
  const start = d.field('input[name="drwChronoStarts"]');
  start.value = '';
  start.dispatchEvent(new Event('input', { bubbles: true }));
  await d.settle();
  await d.save();
  expect(d.sent).toEqual([]);
  expect(d.alerts()).toContain(en['common.form.startsAt']);
  expect(document.activeElement).toBe(start);
});
