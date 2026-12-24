/**
 * A field that the person empties in the record drawer is removed by the save, and no field they did not empty is (Q-1155).
 *
 * ## What went wrong
 *
 * An update leaves alone what it does not name. The drawer left an emptied edge type and weight and an emptied chrono end and confidence out
 * of the request, so the save succeeded, the box was empty and the old value stayed stored.
 *
 * ## The rule
 *
 * A field counts as emptied when the form held a value as it was opened or last saved, and holds none now. The open record cannot be asked:
 * the answer to a save replaces it while the form stays, so a value stored elsewhere in between would look like one the person emptied.
 *
 * The server here is a record that merges, removes and refuses as the real one does, so each case reads what is stored at the end. An edge's
 * `type` cannot be removed there: its empty form is an empty text.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Observable, firstValueFrom, of, throwError } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import { httpFailure, refusalBody } from '../../testing/brain-editors-harness';
import { aChrono, anEdge } from '../../testing/records';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';
import { saveWithRetype } from './retype-flow';

type Props = Record<string, string | number | boolean>;
type Row = Record<string, unknown> & { properties?: Props };
type Body = Row & { deleteFields?: string[] };

const REMOVABLE = { edge: ['description', 'tags', 'weight'], chrono: ['description', 'tags', 'endsAt', 'confidence'] };
type Kind = keyof typeof REMOVABLE;

/** `row` after one update, as the server stores it; a removal it does not know is refused, as there. */
function updated(row: Row, { deleteFields = [], properties, ...fields }: Body, removable: string[]): Row & { properties: Props } {
  const next = { ...row, ...fields, properties: { ...row.properties, ...properties } } as Row & { properties: Props };
  for (const path of deleteFields) {
    const key = /^properties\.(.+)$/.exec(path)?.[1];
    if (key !== undefined) delete next.properties[key];
    else if (removable.includes(path)) delete next[path];
    else throw new Error(`the server refuses the removal of ${path}`);
  }
  return next;
}

/** One stored record behind the drawer, opened in it. */
function openOn(kind: Kind, over: Row) {
  let row: Row = { ...(kind === 'edge' ? anEdge() : aChrono()), ...over };
  const sent: Body[] = [];
  let answersLost = 0;
  const update = (_space: string, _id: string, body: Body) => {
    sent.push(structuredClone(body));
    row = updated(row, body, REMOVABLE[kind]);
    if (answersLost-- > 0) return throwError(() => httpFailure(0, null));
    return of(structuredClone(row));
  };
  TestBed.configureTestingModule({
    providers: [RecordDrawerState, BrainStore, EntityRefPicker, {
      provide: BrainApi,
      useValue: {
        getEntitiesByIds: () => of({ entities: [] }),
        withLinks: (_space: string, _kind: string, rows: object[]) => of(rows.map(r => ({ ...r, linkEntities: [], linkFacts: [] }))),
        updateEdge: update, updateChrono: update,
      },
    }],
  });
  const state = TestBed.inject(RecordDrawerState);
  state.spaceId.set('work');
  // The overloads pair a kind with its record; the first line did that already.
  (state.open as (kind: Kind, record: object) => void)(kind, structuredClone(row));
  return {
    save: (typed: Record<string, unknown> = {}) => {
      Object.assign(kind === 'edge' ? state.drawerEditEdge : state.drawerEditChrono, typed);
      state.save();
    },
    elsewhere: (fields: Row) => { row = { ...row, ...fields }; },
    /** The next save is stored, and its answer does not arrive. */
    loseNextAnswer: () => { answersLost = 1; },
    stored: (field: string) => row[field],
    sent,
  };
}

/** Every field the drawer left out when it was empty: a stored value, the same as the person types it, the emptied box, and what is stored then. */
const FIELDS: { kind: Kind; field: string; value: unknown; typed: unknown; empty: unknown; gone: unknown }[] = [
  { kind: 'edge', field: 'type', value: 'causal', typed: 'causal', empty: '', gone: '' },
  { kind: 'edge', field: 'weight', value: 0.5, typed: 0.5, empty: null, gone: undefined },
  { kind: 'chrono', field: 'endsAt', value: '2026-05-01T10:00:00.000Z', typed: '2026-05-01T10:00', empty: '', gone: undefined },
  { kind: 'chrono', field: 'confidence', value: 0.5, typed: 0.5, empty: null, gone: undefined },
];

describe.each(FIELDS)('the $field of the $kind in the drawer', ({ kind, field, value, typed, empty, gone }) => {
  beforeEach(() => TestBed.resetTestingModule());

  it('is removed when the person empties it', () => {
    const r = openOn(kind, { [field]: value });
    r.save({ [field]: empty });
    expect(r.stored(field)).toBe(gone);
  });

  it('is removed when the person typed it in one save and empties it in the next', () => {
    const r = openOn(kind, {});
    r.save({ [field]: typed });
    expect(r.stored(field)).toBeTruthy();
    r.save({ [field]: empty });
    expect(r.stored(field)).toBe(gone);
  });

  it('is removed when the save that stored it got no answer and the person empties it after that', () => {
    const r = openOn(kind, {});
    r.loseNextAnswer();
    r.save({ [field]: typed });
    expect(r.stored(field)).toBeTruthy();
    r.save({ [field]: empty });
    expect(r.stored(field)).toBe(gone);
  });

  it('stays when somebody else stored it while the form showed it empty, however often the form is saved', () => {
    const r = openOn(kind, {});
    r.elsewhere({ [field]: value });
    r.save({ description: 'first' });
    r.save({ description: 'second' });
    expect(r.stored(field)).toBe(value);
  });
});

describe('a form in which nothing was emptied', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it.each([{ was: 'holds', over: { type: 'causal', weight: 0.5 } }, { was: 'never had', over: {} }])('names no removal for the fields it $was', ({ over }) => {
    const r = openOn('edge', over);
    r.save({ description: 'new' });
    expect(r.stored('description')).toBe('new');
    expect(r.sent[0]!.deleteFields ?? []).toEqual([]);
  });

  it.each([{ kind: 'edge', field: 'weight' }, { kind: 'chrono', field: 'confidence' }] as const)('stores 0 as the $field of the $kind', ({ kind, field }) => {
    const r = openOn(kind, { [field]: 0.5 });
    r.save({ [field]: 0 });
    expect(r.stored(field)).toBe(0);
  });

  it('keeps a stored end that is no date: its box shows nothing, and nobody emptied it', () => {
    const r = openOn('chrono', { endsAt: 'end of May' });
    r.save({ description: 'new' });
    expect(r.stored('endsAt')).toBe('end of May');
  });
});

describe('a removal that is sent again after the question about undeclared properties', () => {
  /** A strict server: it refuses a write that leaves one of `undeclared` in the record, and stores every other one. */
  function strictOn(start: Row, undeclared: string[]) {
    let row = start;
    const send = (body: Body): Observable<Row> => {
      const next = updated(row, body, REMOVABLE.edge);
      const introduced = undeclared.filter(key => key in next.properties)
        .map(key => ({ field: `properties.${key}`, value: next.properties[key], reason: `property '${key}' is not declared on this type`, declared: [] }));
      if (introduced.length) return throwError(() => httpFailure(422, refusalBody({ introduced })));
      row = next;
      return of(row);
    };
    return { send, stored: () => row };
  }
  /** One save of an edge whose label changed and whose weight was emptied, with a yes to every question. */
  const retype = (server: ReturnType<typeof strictOn>, properties: Props) =>
    firstValueFrom(saveWithRetype<Row, Body>({ confirm: async () => true }, server.send,
      { label: 'works_at', properties, deleteFields: ['weight'] }, true, { stored: Object.keys(properties) }));

  it('still removes the field `weight` when a property of the same name goes too', async () => {
    const properties: Props = { weight: 'heavy' };
    const server = strictOn({ label: 'knows', weight: 0.5, properties }, ['weight']);
    await retype(server, properties);
    expect(server.stored()).toEqual({ label: 'works_at', properties: {} });
  });
});
