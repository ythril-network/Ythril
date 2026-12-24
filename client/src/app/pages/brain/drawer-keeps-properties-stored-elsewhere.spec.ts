/**
 * A save in the record drawer removes the properties the person took out of the form, and no other one (Q-1197).
 *
 * ## What was lost
 *
 * An update merges `properties`, so a property that the form no longer holds is sent as a removal. Which properties are stored was read
 * from the open record, and the answer to a save replaces that record while the form stays as it is. A property that a tool, another tab or
 * a synced instance stored in the meantime came with the first answer, was not in the form, and the second save removed it, with no message.
 *
 * ## The rule
 *
 * Only a property the form has shown as stored, or has stored itself, can be missing from it because the person removed it. The server here
 * is a record that merges and removes as the real one does, so each case reads what is stored at the end and not what was sent.
 */
import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Subject, of, throwError, type Observable } from 'rxjs';
import type { PropertySchema, SpaceMetaResponse } from '../../core/api.types';
import { BrainApi } from '../../core/brain-api.service';
import { RetypeConfirmService } from '../../core/retype-confirm.service';
import { httpFailure, refusalBody } from '../../testing/brain-editors-harness';
import { aChrono, aMemory, anEdge, anEntity } from '../../testing/records';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';
import { RecordDrawerComponent } from './record-drawer.component';

type Props = Record<string, string | number | boolean>;
type Stored = { _id: string; properties: Props; tags?: string[] };
type Body = { properties?: Props; tags?: string[]; deleteFields?: string[] };
type Form = { description: string; tags: string[]; properties: Props };

const KINDS = ['fact', 'entity', 'edge', 'chrono'] as const;
type Kind = typeof KINDS[number];

/** A language key as the server stores it. */
const spelled = (key: string): string => key.replace(/@[a-z]+$/i, tag => tag.toLowerCase());

/** One stored record behind the drawer, opened in it, of a type that declares `schema`; `elsewhere` is a write by somebody else. */
function openOn(kind: Kind, properties: Props, schema?: Record<string, PropertySchema>) {
  const fixture = { fact: aMemory, entity: anEntity, edge: anEdge, chrono: aChrono }[kind]({ _id: 'r1', properties: { ...properties } });
  let row = { ...fixture, ...(schema ? { [kind === 'edge' ? 'label' : 'type']: 'declared' } : {}) } as unknown as Stored;
  let arrives = true;
  let answers = true;
  let late: Subject<Stored> | null = null;
  let undeclared: string | null = null;
  const update = (_space: string, _id: string, { deleteFields = [], properties: sent, ...fields }: Body): Observable<Stored> => {
    // A removal is a path: a name that ends in a dot has an empty part, which is refused, and one with a dot inside names something deeper.
    if (deleteFields.some(path => path.split('.').includes(''))) return throwError(() => ({ status: 400 }));
    if (!arrives) return throwError(() => ({ status: 503 }));
    // One language is one key, in the server's spelling, whichever way it is written.
    const merged = { ...row.properties, ...Object.fromEntries(Object.entries(sent ?? {}).map(([key, value]) => [spelled(key), value])) };
    for (const path of deleteFields.map(p => p.split('.'))) if (path.length === 2) delete merged[spelled(path[1]!)];
    if (undeclared !== null && undeclared in merged) {
      const introduced = [{ field: `properties.${undeclared}`, value: merged[undeclared], reason: 'not declared on this type', declared: [] }];
      return throwError(() => httpFailure(422, refusalBody({ introduced })));
    }
    // The tags of these two kinds are united with the stored ones, so a shorter list takes none away.
    const tags = kind === 'entity' || kind === 'edge' ? [...new Set([...row.tags ?? [], ...fields.tags ?? []])] : fields.tags;
    row = { ...row, ...fields, tags, properties: merged };
    if (late) return late;
    return answers ? of(structuredClone(row)) : throwError(() => ({ status: 0 }));
  };
  TestBed.configureTestingModule({
    imports: [RecordDrawerComponent, getTranslocoModule()],
    providers: [RecordDrawerState, BrainStore, EntityRefPicker, {
      provide: BrainApi,
      useValue: {
        getEntitiesByIds: () => of({ entities: [] }),
        withLinks: (_space: string, _kind: string, rows: object[]) => of(rows.map(r => ({ ...r, linkEntities: [], linkFacts: [] }))),
        updateFact: update, updateEntity: update, updateEdge: update, updateChrono: update,
      },
    }, { provide: RetypeConfirmService, useValue: { confirm: () => Promise.resolve(true) } }],
  });
  const state = TestBed.inject(RecordDrawerState);
  state.spaceId.set('work');
  // Beside the record's own type stands one that declares only an optional `room`.
  if (schema) TestBed.inject(BrainStore).spaceMeta.set({
    typeSchemas: { [kind]: { declared: { propertySchemas: schema }, other: { propertySchemas: { room: {} } } } },
  } as unknown as SpaceMetaResponse);
  // The overloads pair a kind with its record; the table above did that already.
  const open = (record: Stored) => (state.open as (kind: Kind, record: object) => void)(kind, structuredClone(record));
  open(row);
  const form = (): Form =>
    ({ fact: state.drawerEditMemory, entity: state.drawerEditEntity, edge: state.drawerEditEdge, chrono: state.drawerEditChrono })[kind];
  const toType = (type: string) => ({
    fact: () => state.onMemoryTypeChange(type), entity: () => state.onEntityTypeChange(type),
    edge: () => state.onEdgeLabelChange(type), chrono: () => state.onChronoKindChange(type),
  })[kind]();
  return {
    form,
    stored: (): Props => row.properties,
    elsewhere: (added: Props) => { row = { ...row, properties: { ...row.properties, ...added } }; },
    tagElsewhere: (tag: string) => { row = { ...row, tags: [...row.tags ?? [], tag] }; },
    save: (description: string) => {
      form().description = description;
      state.save();
      expect(row, 'the save was stored').toMatchObject({ description });
    },
    /** The save is stored, and the connection breaks before its answer comes. */
    saveWithoutAnswer: (description: string) => {
      answers = false;
      form().description = description;
      state.save();
      answers = true;
      expect(row, 'the save was stored').toMatchObject({ description });
      expect(state.drawerFailure(), 'the drawer shows a failure').not.toBeNull();
    },
    /** The save does not reach the record: nothing is stored, and the drawer cannot know that. */
    saveThatIsLost: (description: string) => {
      arrives = false;
      form().description = description;
      state.save();
      arrives = true;
      expect(row, 'nothing was stored').not.toMatchObject({ description });
      expect(state.drawerFailure(), 'the drawer shows a failure').not.toBeNull();
    },
    toOtherType: () => toType('other'),
    /** From now on the server refuses a record that holds `key`, which the person agrees to remove with the change of the type. */
    refuses: (key: string) => { undeclared = key; },
    /** Save, and wait for the question about the change of the type and the save after it; `meanwhile` is typed while the question stands. */
    saveAndAgree: async (description: string, meanwhile: () => void = () => undefined) => {
      form().description = description;
      state.save();
      meanwhile();
      await new Promise(done => setTimeout(done));
      expect(row, 'the save was stored').toMatchObject({ description });
    },
    unsaved: () => state.isDirty(),
    /** The save is stored; the function it returns breaks the connection before the answer comes. */
    saveUnderWay: (description: string) => {
      const waits = late = new Subject<Stored>();
      form().description = description;
      state.save();
      late = null;
      return () => waits.error({ status: 0 });
    },
    /** The save is stored and the record opened again from the row of before; the function it returns brings the answer. */
    openedAgainBeforeTheAnswer: (description: string) => {
      const before = structuredClone(row), waits = late = new Subject<Stored>();
      form().description = description;
      state.save();
      late = null;
      const answer = structuredClone(row);
      open(before);
      return () => waits.next(answer);
    },
    /** The drawer as a person sees it. */
    render: async () => {
      const page = TestBed.createComponent(RecordDrawerComponent);
      const settle = async () => { for (let i = 0; i < 3; i++) { page.detectChanges(); await page.whenStable(); } };
      await settle();
      const el = page.nativeElement as HTMLElement;
      return {
        settle,
        values: () => [...el.querySelectorAll<HTMLInputElement>('.prop-val')].map(input => input.value),
        /** The person chooses another type: the event of the control repaints the drawer, which the call alone does not. */
        toType: async (name: string) => {
          toType(name);
          page.componentRef.injector.get(ChangeDetectorRef).markForCheck();
          await settle();
        },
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
    },
    empty: (key: string) => { form().properties = { ...form().properties, [key]: '' }; },
    remove: (key: string) => {
      const { [key]: _gone, ...kept } = form().properties;
      form().properties = kept;
    },
  };
}

describe.each(['entity', 'edge'] as const)('the tags in the form of an open %s, which the server unites with the stored ones', (kind) => {
  it('are the stored ones after a save, one that somebody else added included', () => {
    const r = openOn(kind, {});
    r.form().tags = ['a'];
    r.tagElsewhere('b');
    r.save('first');
    expect([...r.form().tags].sort()).toEqual(['a', 'b']);
    expect(r.unsaved()).toBe(false);
  });

  it('show again what a save without an answer added and the next one could not take off', () => {
    const r = openOn(kind, {});
    r.form().tags = ['a'];
    r.saveWithoutAnswer('first');
    r.form().tags = ['b'];
    r.save('second');
    expect([...r.form().tags].sort()).toEqual(['a', 'b']);
    expect(r.unsaved()).toBe(false);
  });

  it('are those of the answer and those typed since, when the record was opened again before the answer came', () => {
    const r = openOn(kind, {});
    r.form().tags = ['a', 'b'];
    const answer = r.openedAgainBeforeTheAnswer('first');
    r.form().tags = ['c'];
    answer();
    expect([...r.form().tags].sort()).toEqual(['a', 'b', 'c']);
  });
});

describe.each(KINDS)('two saves of an open %s', (kind) => {
  beforeEach(() => TestBed.resetTestingModule());

  it('keep a property that was stored elsewhere since it was opened', () => {
    const r = openOn(kind, { owner: 'Ada' });
    r.elsewhere({ room: '12' });
    r.save('first');
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada', room: '12' });
  });

  it('keep a property that was stored elsewhere between the two', () => {
    const r = openOn(kind, { owner: 'Ada' });
    r.save('first');
    r.elsewhere({ room: '12' });
    r.save('second');
    r.save('third');
    expect(r.stored()).toEqual({ owner: 'Ada', room: '12' });
  });

  it('remove what the person takes out, before the first or after it', () => {
    const r = openOn(kind, { owner: 'Ada', floor: '3' });
    r.remove('owner');
    r.save('first');
    expect(r.stored()).toEqual({ floor: '3' });
    r.remove('floor');
    r.save('second');
    expect(r.stored()).toEqual({});
  });

  it.each([{ value: 'north' }, { value: '' }, { value: 0 }, { value: false }])('remove a property the person added in the first, with the value "$value", and takes out again in the second', ({ value }) => {
    const r = openOn(kind, { owner: 'Ada' });
    r.form().properties = { ...r.form().properties, desk: value };
    r.save('first');
    expect(r.stored()).toEqual({ owner: 'Ada', desk: value });
    r.remove('desk');
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada' });
  });

  it.each<{ was: Props; how: string }>([{ was: {}, how: 'the record did not have' }, { was: { room: '' }, how: 'was stored empty' }])(
    'keep a declared property that $how when somebody fills it', ({ was }) => {
      const r = openOn(kind, { owner: 'Ada', ...was }, { owner: {}, room: {} });
      r.elsewhere({ room: '12' });
      r.save('first');
      r.save('second');
      expect(r.stored()).toEqual({ owner: 'Ada', room: '12' });
    });

  it('remove a declared property the person emptied, once: what somebody stores there afterwards stays', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' }, { owner: {}, room: {} });
    r.empty('room');
    r.save('first');
    expect(r.stored()).toEqual({ owner: 'Ada' });
    r.elsewhere({ room: '14' });
    r.save('second');
    r.save('third');
    expect(r.stored()).toEqual({ owner: 'Ada', room: '14' });
  });

  it('remove a property the person added in the first and takes out again, also when the answer to the first was lost', () => {
    const r = openOn(kind, { owner: 'Ada' });
    r.form().properties = { ...r.form().properties, desk: 'north' };
    r.saveWithoutAnswer('first');
    expect(r.stored()).toEqual({ owner: 'Ada', desk: 'north' });
    r.remove('desk');
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada' });
  });

  it('keep a start value that a save without an answer stored when the record gets a type that does not declare it', () => {
    const r = openOn(kind, { owner: 'Ada' }, { owner: {}, open: { type: 'boolean' } });
    r.saveWithoutAnswer('first');
    expect(r.stored()).toEqual({ owner: 'Ada', open: false });
    r.toOtherType();
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada', open: false });
  });

  it('remove a value the person emptied in a save that was lost, once the record gets a type that does not require it', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' }, { owner: {}, room: { required: true } });
    r.empty('room');
    r.saveThatIsLost('first');
    expect(r.stored()).toEqual({ owner: 'Ada', room: '12' });
    r.toOtherType();
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada' });
  });

  it.each(['No.', 'a.b'])('store the other edits when the person empties a property whose name has a dot ("%s"), which keeps its value', (key) => {
    const r = openOn(kind, { owner: 'Ada', [key]: '7' }, { owner: {}, [key]: {} });
    r.empty(key);
    r.form().properties = { ...r.form().properties, owner: 'Bea' };
    r.save('first');
    expect(r.stored()).toEqual({ owner: 'Bea', [key]: '7' });
  });

  it('keep a property the person took out in the first when somebody stores it again after it', () => {
    const r = openOn(kind, { owner: 'Ada', floor: '3' });
    r.remove('floor');
    r.save('first');
    r.elsewhere({ floor: '4' });
    r.save('second');
    r.save('third');
    expect(r.stored()).toEqual({ owner: 'Ada', floor: '4' });
  });

  it('remove a text whose language the person typed in capitals, which the server stored in small letters', () => {
    const r = openOn(kind, { owner: 'Ada' });
    r.form().properties = { ...r.form().properties, 'label@DE': 'Stuhl' };
    r.save('first');
    expect(r.stored()).toEqual({ owner: 'Ada', 'label@de': 'Stuhl' });
    r.remove('label@DE');
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada' });
  });

  it('remove what a save without an answer stored, also when the answer to an earlier opening came in between', () => {
    const r = openOn(kind, { owner: 'Ada' });
    const answer = r.openedAgainBeforeTheAnswer('first');
    r.form().properties = { ...r.form().properties, desk: 'north' };
    const breaks = r.saveUnderWay('second');
    answer();
    breaks();
    expect(r.stored()).toEqual({ owner: 'Ada', desk: 'north' });
    r.remove('desk');
    r.save('third');
    expect(r.stored()).toEqual({ owner: 'Ada' });
  });

  it('leave a property out that went with a confirmed change of the type: it is gone from the form too', async () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' }, { owner: {}, room: {} });
    r.toOtherType();
    r.refuses('owner');
    await r.saveAndAgree('first');
    expect(r.stored()).toEqual({ room: '12' });
    expect(r.form().properties).toEqual({ room: '12' });
    expect(r.unsaved(), 'nothing is left to save').toBe(false);
    r.save('second');
    expect(r.stored()).toEqual({ room: '12' });
  });

  it('keep such a property in the form when the person typed another value while the save was under way', async () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' }, { owner: {}, room: {} });
    r.toOtherType();
    r.refuses('owner');
    await r.saveAndAgree('first', () => { r.form().properties = { ...r.form().properties, owner: 'Bea' }; });
    expect(r.form().properties).toEqual({ owner: 'Bea', room: '12' });
    expect(r.unsaved()).toBe(true);
  });

  it('store what the person typed as the type they choose last declares it, without another edit', async () => {
    const r = openOn(kind, { owner: 'Ada' }, { owner: {}, seats: { type: 'number' } });
    const page = await r.render();
    await page.toType('other');
    await page.add('seats', '5');
    await page.toType('declared');
    r.save('first');
    expect(r.stored()).toEqual({ owner: 'Ada', seats: 5 });
  });

  it('store it that way too when the answer to an earlier save of the record comes while they type', async () => {
    const r = openOn(kind, { owner: 'Ada' }, { owner: {}, seats: { type: 'number' } });
    const answer = r.openedAgainBeforeTheAnswer('first');
    const page = await r.render();
    await page.toType('other');
    await page.add('seats', '5');
    await page.add('', 'north');
    answer();
    await page.settle();
    expect(page.values(), 'a value typed before its name is still there').toContain('north');
    await page.toType('declared');
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada', seats: 5 });
  });
});
