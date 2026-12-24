/**
 * Every field of the record drawer stores what the person types, and removes what they empty (Q-1155).
 *
 * The drawer named some fields in its request only while they held something, so an emptied one kept its old value and the save looked
 * successful. Each such field was a condition of its own, and a new field can bring the next.
 *
 * The rule, for every field of all four forms: filled, it is stored; changed, the new value is stored; emptied, it is gone from the record,
 * and the form and the list show it empty. The fields come from the forms themselves: one that this table does not name fails the first case.
 *
 * The server here is a record that merges and removes as the real one does and refuses the removal of any other field.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { of } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import { aChrono, aMemory, anEdge, anEntity } from '../../testing/records';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';

type Row = Record<string, unknown> & { _id: string; properties: Record<string, unknown> };
type Body = Record<string, unknown> & { properties?: Record<string, unknown>; deleteFields?: string[] };
type Kind = 'fact' | 'entity' | 'edge' | 'chrono';

/** What the server lets an update remove by name; `type` is a system field there, so the empty form of a type is an empty text. */
const REMOVABLE: Record<Kind, string[]> = {
  fact: ['description', 'tags'],entity: ['description', 'tags'], edge: ['description', 'tags', 'weight'],
  chrono: ['description', 'tags', 'endsAt', 'confidence'],
};

/**
 * One field of a form. `was` and `next` are stored values, `typed` is `next` as the form holds it (the same when left out), `empty` the emptied
 * control and `stored` the name in the record when it is another. A field without `empty` cannot be emptied: the record needs it.
 */
interface Field { was: unknown; next: unknown; typed?: unknown; empty?: unknown; stored?: string }

const LOCAL = '2026-05-02T10:00';
const LATER = { next: new Date(LOCAL).toISOString(), typed: LOCAL };
const TEXT: Field = { was: 'old', next: 'new', empty: '' };
const TAGS: Field = { was: ['a', 'b'], next: ['c'], empty: [] };
/** The tags of an entity or an edge: one more, or none; that one alone cannot go is held back by the drawer (`a-half-typed-field-…`). */
const UNITED_TAGS: Field = { was: ['a', 'b'], next: ['a', 'b', 'c'], empty: [] };
const ENTITIES: Field = { was: ['n1'], next: ['n1', 'n2'], typed: 'n1, n2', empty: '' };
const PROPERTIES: Field = { was: { room: '12' }, next: { room: '14' }, empty: {} };

const FIELDS: Record<Kind, Record<string, Field>> = {
  fact: {
    fact: { was: 'old', next: 'new' }, type: TEXT, tags: TAGS, linkEntities: ENTITIES, description: TEXT, properties: PROPERTIES,
  },
  entity: {
    name: { was: 'old', next: 'new' }, type: { was: 'old', next: 'new' }, tags: UNITED_TAGS,description: TEXT, properties: PROPERTIES,
  },
  edge: {
    label: { was: 'old', next: 'new' }, type: TEXT, weight: { was: 0.5, next: 0.25, empty: null }, tags: UNITED_TAGS, description: TEXT, properties: PROPERTIES,
  },
  chrono: {
    title: { was: 'old', next: 'new' }, kind: { was: 'event', next: 'deadline', stored: 'type' }, status: { was: 'upcoming', next: 'completed' },
    startsAt: { was: '2026-05-01T10:00:00.000Z', ...LATER }, endsAt: { was: '2026-05-01T11:00:00.000Z', ...LATER, empty: '' },
    description: TEXT, tags: TAGS, linkEntities: ENTITIES, linkFacts: { was: ['f1'], next: ['f1', 'f2'], empty: [] },
    confidence: { was: 0.5, next: 0.25, empty: null }, properties: PROPERTIES,
  },
};
const KINDS = Object.keys(FIELDS) as Kind[];
const ROWS = KINDS.flatMap(kind => Object.entries(FIELDS[kind]).map(([name, field]) => ({ kind, name, field })));
const OPTIONAL = ROWS.filter(({ field }) => 'empty' in field);

/** Nothing is stored: the field is absent, or in the empty form of its type. */
const isNothing = (value: unknown): boolean =>
  value === undefined || value === '' || (typeof value === 'object' && value !== null && Object.keys(value).length === 0);

/** One stored record behind the drawer, shown in the list and opened from it. */
function openOn(kind: Kind, over: Record<string, unknown> = {}) {
  const fixture = { fact: aMemory, entity: anEntity, edge: anEdge, chrono: aChrono }[kind]();
  let row = { ...fixture, ...over } as unknown as Row;
  const sent: Body[] = [];
  const update = (_space: string, _id: string, body: Body) => {
    sent.push(structuredClone(body));
    const { deleteFields = [], properties, ...fields } = body;
    const next: Row = { ...row, ...fields, properties: { ...row.properties, ...properties } };
    // The server unites the tags of these two kinds with the stored ones, so a shorter list takes none away.
    if (kind === 'entity' || kind === 'edge') next['tags'] = [...new Set([...(row['tags'] as string[] ?? []), ...(fields['tags'] as string[] ?? [])])];
    for (const path of deleteFields) {
      const [first, key] = path.split('.');
      if (first === 'properties' && key) delete next.properties[key];
      else if (REMOVABLE[kind].includes(path)) delete next[path];
      else throw new Error(`the server refuses the removal of ${path}`);
    }
    row = next;
    // An answer names no links.
    const { linkEntities: _entities, linkFacts: _facts, ...answer } = structuredClone(row);
    return of(answer);
  };
  TestBed.configureTestingModule({
    providers: [RecordDrawerState, BrainStore, EntityRefPicker, {
      provide: BrainApi,
      useValue: {
        getEntitiesByIds: () => of({ entities: [] }), getRecordsByIds: () => of([]),
        withLinks: (_space: string, _kind: string, rows: object[]) =>
          of(rows.map(r => ({ ...r, linkEntities: row['linkEntities'] ?? [], linkFacts: row['linkFacts'] ?? [] }))),
        updateFact: update, updateEntity: update, updateEdge: update, updateChrono: update,
      },
    }],
  });
  const store = TestBed.inject(BrainStore), state = TestBed.inject(RecordDrawerState);
  const list = { fact: store.facts, entity: store.entities, edge: store.edges, chrono: store.chrono }[kind];
  (list.set as (rows: unknown[]) => void)([structuredClone(row)]);
  state.spaceId.set('work');
  // The overloads pair a kind with its record; the table above did that already.
  (state.open as (kind: Kind, record: object) => void)(kind, structuredClone(row));
  const form = () => ({
    fact: state.drawerEditMemory, entity: state.drawerEditEntity, edge: state.drawerEditEdge, chrono: state.drawerEditChrono,
  })[kind] as unknown as Record<string, unknown>;
  return {
    form,
    save: (typed: Record<string, unknown>) => {
      Object.assign(form(), structuredClone(typed));
      state.save();
      expect(state.drawerFailure(), 'the save succeeded').toBeNull();
    },
    stored: (name: string) => row[name],
    listed: (name: string) => (list() as unknown as Row[])[0]![name],
    sent,
  };
}

beforeEach(() => TestBed.resetTestingModule());

it.each(KINDS)('this table names every field of the form of a %s', (kind) => {
  expect(Object.keys(FIELDS[kind]).sort()).toEqual(Object.keys(openOn(kind).form()).sort());
});

it.each(ROWS)('the $name of the $kind is stored as the person changes it', ({ kind, name, field }) => {
  const stored = field.stored ?? name;
  const r = openOn(kind, { [stored]: field.was });
  r.save({ [name]: field.typed ?? field.next });
  expect(r.stored(stored)).toEqual(field.next);
  expect(r.listed(stored)).toEqual(field.next);
});

describe.each(OPTIONAL)('the $name of the $kind', ({ kind, name, field }) => {
  it('is stored when the person fills it for the first time', () => {
    const r = openOn(kind, { [name]: undefined });
    r.save({ [name]: field.typed ?? field.next });
    expect(r.stored(name)).toEqual(field.next);
  });

  it('is gone when the person empties it, and the form and the list show it empty', () => {
    const r = openOn(kind, { [name]: field.was });
    r.save({ [name]: field.empty });
    expect(r.stored(name)).toSatisfy(isNothing);
    expect(r.form()[name]).toEqual(field.empty);
    expect(r.listed(name)).toSatisfy(isNothing);
  });
});

it.each([
  { kind: 'edge', names: ['weight'] }, { kind: 'chrono', names: ['endsAt', 'confidence'] },
] as const)('emptied fields and a removed property of the $kind go in one request', ({ kind, names }) => {
  const over = Object.fromEntries(names.map(name => [name, FIELDS[kind][name]!.was]));
  const r = openOn(kind, { ...over, properties: { room: '12', owner: 'Ada' } });
  r.save({ ...Object.fromEntries(names.map(name => [name, FIELDS[kind][name]!.empty])), properties: { owner: 'Ada' } });
  expect(r.sent).toHaveLength(1);
  expect([...r.sent[0]!.deleteFields ?? []].sort()).toEqual([...names, 'properties.room'].sort());
  expect(r.stored('properties')).toEqual({ owner: 'Ada' });
});
