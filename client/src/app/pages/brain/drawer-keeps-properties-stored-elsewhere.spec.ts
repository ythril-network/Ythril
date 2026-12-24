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
 *
 * A value the form shows is out of date once somebody changes it elsewhere. A save therefore sends only what the person changed, or the old
 * value on the form replaces the newer one with no message (Q-1209).
 */
import { ChangeDetectorRef } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import type { PropertySchema, SpaceMetaResponse } from '../../core/api.types';
import { BrainApi } from '../../core/brain-api.service';
import { refusalText } from '../../core/refusal-text';
import { RetypeConfirmService } from '../../core/retype-confirm.service';
import { httpFailure, refusalBody } from '../../testing/brain-editors-harness';
import { dictionary, LOCALES } from '../../testing/i18n-dictionary';
import { aChrono, aMemory, anEdge, anEntity } from '../../testing/records';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerComponent } from './record-drawer.component';
import { RecordDrawerState } from './record-drawer-state.service';

type Props = Record<string, string | number | boolean>;
type Stored = { _id: string; properties: Props };
type Body = { properties?: Props; deleteFields?: string[] };
type Form = { description: string; properties: Props };

const KINDS = ['fact', 'entity', 'edge', 'chrono'] as const;
type Kind = typeof KINDS[number];

/** One stored record behind the drawer, opened in it, of a type that declares `schema`; `elsewhere` is a write by somebody else. */
function openOn(kind: Kind, properties: Props, schema?: Record<string, PropertySchema>) {
  const fixture = { fact: aMemory, entity: anEntity, edge: anEdge, chrono: aChrono }[kind]({ _id: 'r1', properties: { ...properties } });
  let row = { ...fixture, ...(schema ? { [kind === 'edge' ? 'label' : 'type']: 'declared' } : {}) } as unknown as Stored;
  let arrives = true;
  let notStored: { status: number; error?: unknown } = { status: 503 };
  let answers = true;
  let demanded = '';
  const update = (_space: string, _id: string, { deleteFields = [], properties: sent, ...fields }: Body) => {
    // A removal is a path: a name that ends in a dot has an empty part, which is refused, and one with a dot inside names something deeper.
    if (deleteFields.some(path => path.split('.').includes(''))) return throwError(() => ({ status: 400 }));
    if (!arrives) return throwError(() => notStored);
    const merged = { ...row.properties, ...sent };
    for (const path of deleteFields.map(p => p.split('.'))) if (path.length === 2) delete merged[path[1]];
    if (demanded && !merged[demanded]) {
      return throwError(() => httpFailure(422, refusalBody({ introduced: [{ field: `properties.${demanded}`, value: null, reason: 'missing or empty' }] })));
    }
    row = { ...row, ...fields, properties: merged };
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
    }],
  });
  const state = TestBed.inject(RecordDrawerState);
  state.spaceId.set('work');
  // Beside the record's own type stands one that declares only an optional `room`.
  if (schema) TestBed.inject(BrainStore).spaceMeta.set({
    typeSchemas: { [kind]: { declared: { propertySchemas: schema }, other: { propertySchemas: { room: {} } } } },
  } as unknown as SpaceMetaResponse);
  // The overloads pair a kind with its record; the table above did that already.
  (state.open as (kind: Kind, record: object) => void)(kind, structuredClone(row));
  const form = (): Form =>
    ({ fact: state.drawerEditMemory, entity: state.drawerEditEntity, edge: state.drawerEditEdge, chrono: state.drawerEditChrono })[kind];
  const toType = (type: string) => ({
    fact: () => state.onMemoryTypeChange(type), entity: () => state.onEntityTypeChange(type),
    edge: () => state.onEdgeLabelChange(type), chrono: () => state.onChronoKindChange(type),
  })[kind]();
  return {
    form,
    toType,
    toOtherType: () => toType('other'),
    stored: (): Props => row.properties,
    elsewhere: (added: Props) => { row = { ...row, properties: { ...row.properties, ...added } }; },
    removedElsewhere: (key: string) => {
      const { [key]: _gone, ...properties } = row.properties;
      row = { ...row, properties };
    },
    /** From now on the server refuses a save that leaves the record without `key`, and it refuses this one. */
    saveRefusedWithout: (key: string) => {
      demanded = key;
      state.save();
      expect(state.drawerFailure(), 'the drawer shows the refusal').not.toBeNull();
    },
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
    saveThatIsLost: (description: string, answer: typeof notStored = { status: 503 }) => {
      arrives = false;
      notStored = answer;
      form().description = description;
      state.save();
      arrives = true;
      expect(row, 'nothing was stored').not.toMatchObject({ description });
      expect(state.drawerFailure(), 'the drawer shows a failure').not.toBeNull();
    },
    /** The drawer as a person sees it. */
    render: async () => {
      const page = TestBed.createComponent(RecordDrawerComponent);
      const settle = async () => { for (let i = 0; i < 3; i++) { page.detectChanges(); await page.whenStable(); } };
      await settle();
      const rows = () => [...(page.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.prop-row')];
      const keyOf = (r: HTMLElement) => r.querySelector<HTMLInputElement>('.prop-key')!.value;
      const type = async (row: HTMLElement, part: '.prop-key' | '.prop-val', text: string) => {
        const input = row.querySelector<HTMLInputElement>(part)!;
        input.value = text;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await settle();
      };
      return {
        settle,
        /** The person chooses another type: the event of the control repaints the drawer, which the call alone does not. */
        toType: async (name: string) => {
          toType(name);
          page.componentRef.injector.get(ChangeDetectorRef).markForCheck();
          await settle();
        },
        rename: (key: string, to: string) => type(rows().find(r => keyOf(r) === key)!, '.prop-key', to),
        add: async (key: string, text: string) => {
          (page.nativeElement as HTMLElement).querySelector<HTMLButtonElement>('.prop-add')!.click();
          await settle();
          const fresh = rows().at(-1)!;
          await type(fresh, '.prop-key', key);
          await type(fresh, '.prop-val', text);
        },
        keys: () => rows().map(keyOf),
        control: (key: string) => rows().find(r => keyOf(r) === key)!.querySelector<HTMLInputElement>('.prop-val')!,
      };
    },
    /** A strict space refuses the save of a changed type for `owner`; while the question about it waits, another record is opened, and then the answer is no. */
    declinedAfterOpeningAnother: async () => {
      const confirm = vi.spyOn(TestBed.inject(RetypeConfirmService), 'confirm').mockImplementation(() => {
        (state.open as (kind: Kind, record: object) => void)(kind, { ...structuredClone(row), _id: 'r2', [kind === 'edge' ? 'label' : 'type']: 'other', properties: { room: '7' } });
        return Promise.resolve(false);
      });
      arrives = false;
      notStored = httpFailure(422, refusalBody({ introduced: [{ field: 'properties.owner', value: 'Ada', reason: 'not declared', declared: ['room'] }] }));
      state.save();
      expect(confirm, 'the question was asked').toHaveBeenCalledTimes(1);
      const opened = structuredClone(form());
      await new Promise(done => setTimeout(done));
      return { opened, now: form() };
    },
    empty: (key: string) => { form().properties = { ...form().properties, [key]: '' }; },
    remove: (key: string) => {
      const { [key]: _gone, ...kept } = form().properties;
      form().properties = kept;
    },
  };
}

/** The server's answer when other writes changed the record at each of its tries. */
const RACE_LOST = { status: 409, error: { error: 'The server says it in English.', code: 'write_race_lost', id: 'r1' } };

describe.each(LOCALES)('a save that other writes got in the way of, in %s', (locale) => {
  it('is said in the words of the language, with the record', () => {
    const words = dictionary(locale);
    const transloco = {
      translate: (key: string, params: Record<string, unknown> = {}) => (words[key] ?? key).replace(/\{\{\s*(\w+)\s*\}\}/g, (_all, name: string) => String(params[name])),
      getActiveLang: () => locale,
    };
    const said = refusalText(transloco, RACE_LOST, 'common.error');
    expect(said).toContain('r1');
    expect(said).not.toContain('English');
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
    const r = openOn(kind, { owner: 'Ada' }, { owner: {}, seats: { type: 'number' } });
    r.saveWithoutAnswer('first');
    expect(r.stored()).toEqual({ owner: 'Ada', seats: 0 });
    r.toOtherType();
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada', seats: 0 });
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

  it.each(['first', 'second'])('leave a value alone that somebody changed elsewhere before the %s, when the person edits another property', (when) => {
    const r = openOn(kind, { owner: 'Ada', room: '12' });
    if (when === 'second') r.save('first');
    r.elsewhere({ room: '14' });
    r.form().properties = { ...r.form().properties, owner: 'Bea' };
    r.save(`${when}, with an edit`);
    r.save('last');
    expect(r.stored()).toEqual({ owner: 'Bea', room: '14' });
  });

  it.each<{ how: string; schema?: Record<string, PropertySchema> }>([
    { how: 'does not declare' }, { how: 'declares', schema: { owner: {}, room: {} } },
  ])('leave a property removed that somebody removed elsewhere, when the type $how it', ({ schema }) => {
    const r = openOn(kind, { owner: 'Ada', room: '12' }, schema);
    r.removedElsewhere('room');
    r.save('first');
    r.save('second');
    r.save('third');
    expect(r.stored()).toEqual({ owner: 'Ada' });
  });

  it('send a value the form shows once the server has said that the record misses it', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' }, { owner: {}, room: {} });
    r.removedElsewhere('room');
    r.saveRefusedWithout('room');
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada', room: '12' });
  });

  it('show a declared property the record no longer has as empty', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' }, { owner: {}, room: {} });
    r.removedElsewhere('room');
    r.save('first');
    expect(r.form().properties).toEqual({ owner: 'Ada', room: '' });
  });

  it('take an undeclared property the record no longer has out of the form, and store it when the person adds it again', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' });
    r.removedElsewhere('room');
    r.save('first');
    expect(r.form().properties).toEqual({ owner: 'Ada' });
    r.form().properties = { ...r.form().properties, room: '12' };
    r.save('second');
    expect(r.stored(), 'the person added it again').toEqual({ owner: 'Ada', room: '12' });
  });

  it('leave the person in the property they are typing in when the answer takes the one above it out of the form', async () => {
    const r = openOn(kind, { room: '12', seats: 's', desk: 'd' });
    const page = await r.render();
    const [seats, desk] = [page.control('seats'), page.control('desk')];
    r.removedElsewhere('room');
    r.save('first');
    await page.settle();
    expect(page.keys()).toEqual(['seats', 'desk']);
    expect(page.control('seats')).toBe(seats);
    expect(page.control('desk')).toBe(desk);
  });

  it('keep a number the person goes on typing in after the answer came, when the browser cannot read what they type', async () => {
    const r = openOn(kind, { room: '12', seats: 5 }, { seats: { type: 'number' } });
    const page = await r.render();
    page.control('seats').dispatchEvent(new Event('focus'));
    r.removedElsewhere('room');
    r.save('first');
    await page.settle();
    // Still in the control, so there is no second `focus`; a browser reports "5-" as empty and as a bad input.
    const control = page.control('seats');
    Object.defineProperty(control, 'validity', { configurable: true, value: { badInput: true } });
    control.value = '';
    control.dispatchEvent(new Event('input', { bubbles: true }));
    await page.settle();
    r.save('second');
    expect(r.stored()).toEqual({ seats: 5 });
  });

  it('keep the value of a property the person gives the name the type declares', async () => {
    const r = openOn(kind, { seat: 7 }, { seats: { type: 'number' } });
    const page = await r.render();
    await page.rename('seat', 'seats');
    r.save('first');
    expect(r.stored()).toEqual({ seats: 7 });
  });

  it('leave a value alone that somebody changed after the first, when the record then gets another type', async () => {
    const r = openOn(kind, { owner: 'Ada' }, { owner: {}, seats: { type: 'number' } });
    const page = await r.render();
    await page.toType('other');
    await page.add('seats', '5');
    await page.toType('declared');
    r.save('first');
    expect(r.stored(), 'the first save stored what the person typed').toEqual({ owner: 'Ada', seats: 5 });
    r.elsewhere({ seats: 7 });
    await page.toType('other');
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada', seats: 7 });
  });

  it('leave a property removed that somebody removed elsewhere, when the record then gets a type without a schema', () => {
    const r = openOn(kind, { seats: 5 }, { seats: { type: 'number' } });
    r.removedElsewhere('seats');
    r.save('first');
    r.toType('free');
    r.save('second');
    expect(r.stored()).toEqual({});
  });

  it('leave a record alone that is opened while the question about the last one waits for its answer', async () => {
    const r = openOn(kind, { owner: 'Ada' }, { owner: {}, floor: {} });
    r.toOtherType();
    const { opened, now } = await r.declinedAfterOpeningAnother();
    expect(now).toEqual(opened);
  });

  it('store the value the person gives a property that somebody changed elsewhere meanwhile', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' });
    r.elsewhere({ room: '14' });
    r.form().properties = { ...r.form().properties, room: '15' };
    r.save('first');
    expect(r.stored()).toEqual({ owner: 'Ada', room: '15' });
  });

  it('store with the second what the person typed when other writes got in the way of the first', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' });
    r.form().properties = { ...r.form().properties, owner: 'Bea' };
    r.saveThatIsLost('first', RACE_LOST);
    expect(r.form(), 'the form keeps what was typed').toMatchObject({ description: 'first', properties: { owner: 'Bea' } });
    r.elsewhere({ room: '14' });
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Bea', room: '14' });
  });

  it('store a value the person set back after a save whose answer was lost', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' });
    r.form().properties = { ...r.form().properties, room: '14' };
    r.saveWithoutAnswer('first');
    r.form().properties = { ...r.form().properties, room: '12' };
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada', room: '12' });
  });

  it('store a property again that the person took out in a save whose answer was lost, and put back', () => {
    const r = openOn(kind, { owner: 'Ada', room: '12' });
    r.remove('room');
    r.saveWithoutAnswer('first');
    expect(r.stored()).toEqual({ owner: 'Ada' });
    r.form().properties = { ...r.form().properties, room: '12' };
    r.save('second');
    expect(r.stored()).toEqual({ owner: 'Ada', room: '12' });
  });
});
