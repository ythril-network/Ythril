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
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { of, throwError } from 'rxjs';
import type { PropertySchema, SpaceMetaResponse } from '../../core/api.types';
import { BrainApi } from '../../core/brain-api.service';
import { aChrono, aMemory, anEdge, anEntity } from '../../testing/records';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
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
  let answers = true;
  const update = (_space: string, _id: string, { deleteFields = [], properties: sent, ...fields }: Body) => {
    const merged = { ...row.properties, ...sent };
    for (const path of deleteFields) delete merged[path.replace(/^properties\./, '')];
    row = { ...row, ...fields, properties: merged };
    return answers ? of(structuredClone(row)) : throwError(() => ({ status: 0 }));
  };
  TestBed.configureTestingModule({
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
  if (schema) TestBed.inject(BrainStore).spaceMeta.set({ typeSchemas: { [kind]: { declared: { propertySchemas: schema } } } } as unknown as SpaceMetaResponse);
  // The overloads pair a kind with its record; the table above did that already.
  (state.open as (kind: Kind, record: object) => void)(kind, structuredClone(row));
  const form = (): Form =>
    ({ fact: state.drawerEditMemory, entity: state.drawerEditEntity, edge: state.drawerEditEdge, chrono: state.drawerEditChrono })[kind];
  return {
    form,
    stored: (): Props => row.properties,
    elsewhere: (added: Props) => { row = { ...row, properties: { ...row.properties, ...added } }; },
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
    empty: (key: string) => { form().properties = { ...form().properties, [key]: '' }; },
    remove: (key: string) => {
      const { [key]: _gone, ...kept } = form().properties;
      form().properties = kept;
    },
  };
}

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

  it('keep a property the person took out in the first when somebody stores it again after it', () => {
    const r = openOn(kind, { owner: 'Ada', floor: '3' });
    r.remove('floor');
    r.save('first');
    r.elsewhere({ floor: '4' });
    r.save('second');
    r.save('third');
    expect(r.stored()).toEqual({ owner: 'Ada', floor: '4' });
  });
});
