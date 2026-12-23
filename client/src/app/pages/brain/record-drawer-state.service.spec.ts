/**
 * RecordDrawerState — the `lastSaved` announcement.
 *
 * `save()` patches the `BrainStore` lists, which is everything the Brain page needs. The Graph page
 * embeds the same drawer but renders its OWN per-node arrays, which the store never sees, so it
 * reads `lastSaved` to patch them. That makes the announcement load-bearing for a consumer in a
 * different folder — exactly the kind of cross-page contract that rots silently: delete the
 * `lastSaved.set` line and the Brain page is entirely unaffected, while the Graph page starts
 * leaving the pre-save row on screen after a successful save, with no error anywhere.
 *
 * Mutation-checked: removing either `lastSaved.set` call below fails this spec.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { of } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';
import { aMemory, aChrono, anEdge, anEntity } from '../../testing/records';

function makeApi() {
  return {
    getEntitiesByIds: () => of({ entities: [] }),
    getMemory: () => of({}),
    updateFact: (_s: string, id: string, body: any) => of({ _id: id, ...body, updatedAt: 'saved' }),
    updateChrono: (_s: string, id: string, body: any) => of({ _id: id, ...body, updatedAt: 'saved' }),
  } as any;
}

describe('RecordDrawerState — lastSaved', () => {
  function create(): RecordDrawerState {
    TestBed.configureTestingModule({
      providers: [RecordDrawerState, BrainStore, EntityRefPicker, { provide: BrainApi, useValue: makeApi() }],
    });
    const state = TestBed.inject(RecordDrawerState);
    state.spaceId.set('work');
    return state;
  }

  beforeEach(() => TestBed.resetTestingModule());

  it('starts with nothing announced', () => {
    expect(create().lastSaved()).toBeNull();
  });

  it('announces the SERVER copy of a saved memory, not the local edit model', () => {
    const state = create();
    state.open('fact', aMemory({ _id: 'm1', fact: 'before' }));
    state.drawerEditMemory.fact = 'after';

    state.save();

    const saved = state.lastSaved();
    expect(saved?.kind).toBe('fact');
    // `DrawerRecord` is discriminated on `kind`, but `expect(...)` is a runtime assertion TypeScript cannot
    // follow — so the narrowing is explicit. A cast would compile and would also accept the wrong member.
    if (saved?.kind !== 'fact') throw new Error('lastSaved did not announce a memory');
    expect(saved.record._id).toBe('m1');
    expect(saved.record.fact).toBe('after');
    // The announced record is what the API returned — a consumer patching its own list with the edit
    // model instead would drop every server-assigned field.
    expect(saved?.record.updatedAt, 'the announced record must be the response, not the edit model').toBe('saved');
  });

  it('announces a saved chrono under its own kind', () => {
    const state = create();
    state.open('chrono', aChrono({ _id: 'c1', title: 'before' }));
    state.drawerEditChrono.title = 'after';

    state.save();

    const saved = state.lastSaved();
    expect(saved?.kind).toBe('chrono');
    // Explicit, for the reason above: `expect` is a runtime assertion the compiler cannot follow.
    if (saved?.kind !== 'chrono') throw new Error('lastSaved did not announce a chrono');
    expect(saved.record.title).toBe('after');
  });

  // The drawer is the one place a stored record is edited (Q-1065), so what it sends and what the list shows after is held here.
  it('a save sends every field trimmed under the space\'s own type, and the list shows the answer', () => {
    const state = create();
    const store = TestBed.inject(BrainStore);
    const api = TestBed.inject(BrainApi) as any;
    for (const update of ['updateFact', 'updateEntity', 'updateEdge', 'updateChrono']) {
      api[update] = (_s: string, id: string, body: any) => of({ _id: id, ...body, updatedAt: 'saved' });
    }
    store.spaceMeta.set({ typeSchemas: { entity: { Person: { propertySchemas: { note: { required: false } } } } } } as any);
    const saved = (): any => state.lastSaved()?.record;

    store.facts.set([aMemory({ _id: 'm1', fact: 'before' })]);
    state.open('fact', store.facts()[0]!);
    Object.assign(state.drawerEditMemory, { fact: ' new ', type: ' decision ', tags: ['t'], linkEntities: ' e1 , e2 ', description: ' d ' });
    state.save();
    expect(saved()).toMatchObject({ fact: 'new', type: 'decision', tags: ['t'], linkEntities: ['e1', 'e2'], description: 'd' });
    expect(store.facts().map(f => f.fact)).toEqual(['new']);

    store.entities.set([anEntity({ _id: 'e1', name: 'old', type: 'Person' })]);
    state.open('entity', store.entities()[0]!);
    Object.assign(state.drawerEditEntity, { name: ' Ann ', properties: { note: '' } });
    state.save();
    expect(saved()).toMatchObject({ name: 'Ann', type: 'Person' });
    expect(saved(), 'an optional property left empty is not sent').not.toHaveProperty('properties');
    expect(store.entities().map(e => e.name)).toEqual(['Ann']);

    store.edges.set([anEdge({ _id: 'x1', label: 'old' })]);
    state.open('edge', store.edges()[0]!);
    Object.assign(state.drawerEditEdge, { label: ' knows ', weight: 0.5 });
    state.save();
    expect(saved()).toMatchObject({ label: 'knows', weight: 0.5 });
    expect(store.edges().map(e => e.label)).toEqual(['knows']);

    store.chrono.set([aChrono({ _id: 'c1', title: 'old' })]);
    state.open('chrono', store.chrono()[0]!);
    Object.assign(state.drawerEditChrono, { title: ' T ', kind: 'launch', properties: { owner: 'ada' } });
    state.save();
    expect(saved(), 'a type the space declares goes out verbatim').toMatchObject({ title: 'T', type: 'launch', properties: { owner: 'ada' } });
    expect(store.chrono().map(c => c.title)).toEqual(['T']);
  });

  // An update reads an absent field as "leave it alone", so a list left out when it is empty never empties (Q-1065).
  it('taking the last linked fact and the last linked entity off a chrono entry stores both lists empty', () => {
    const state = create();
    state.open('chrono', aChrono({ _id: 'c1', linkFacts: ['f1'], linkEntities: ['e1'] }));
    state.drawerEditChrono.linkFacts = [];
    state.drawerEditChrono.linkEntities = '';

    state.save();

    const saved = state.lastSaved();
    if (saved?.kind !== 'chrono') throw new Error('lastSaved did not announce a chrono');
    expect(saved.record.linkFacts).toEqual([]);
    expect(saved.record.linkEntities).toEqual([]);
  });

  it('announces nothing when the save fails', () => {
    const state = create();
    state.open('fact', aMemory({ _id: 'm1', fact: 'before' }));
    // A failing save must not announce: a consumer would otherwise patch its list with a record the
    // server rejected, showing the edit as persisted.
    (TestBed.inject(BrainApi) as any).updateFact = () => ({
      subscribe: (h: any) => h.error({ error: { error: 'nope' } }),
    });

    state.save();

    expect(state.lastSaved()).toBeNull();
    expect(state.drawerFailure()).toBeTruthy();
  });
});
