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
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Subject, defer, of, throwError } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import { RetypeConfirmService } from '../../core/retype-confirm.service';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';
import { RetypeCancelled } from './retype-flow';
import { aMemory, aChrono, anEdge, anEntity } from '../../testing/records';

function makeApi() {
  return {
    getEntitiesByIds: () => of({ entities: [] }),
    getMemory: () => of({}),
    withLinks: (_s: string, _k: string, rows: any[]) => of(rows.map(r => ({ ...r, linkEntities: [], linkFacts: [] }))),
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

  // A row read with its links carries every list, an empty `linkFacts` on a fact too, which its form has no field for.
  it.each(['fact', 'chrono'] as const)('a saved %s whose row came with its links has nothing unsaved, so closing asks nothing', (kind) => {
    const state = create();
    const links = { linkEntities: ['e1'], linkFacts: [] };
    if (kind === 'fact') state.open('fact', aMemory({ _id: 'r1', ...links })); else state.open('chrono', aChrono({ _id: 'r1', ...links }));
    (kind === 'fact' ? state.drawerEditMemory : state.drawerEditChrono).description = 'edited';
    expect(state.isDirty()).toBe(true);
    state.save();
    expect(state.isDirty()).toBe(false);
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

  // The names of the two ends are looked up for a list and are not in the answer to a save (Q-1065).
  it('a saved edge keeps the names of its two ends, in the drawer, in the list and in what is announced', () => {
    const state = create();
    const store = TestBed.inject(BrainStore);
    const edge = anEdge({ _id: 'x1', label: 'knows', from: 'e1', to: 'e2', fromName: 'Ada', toName: 'Ben' });
    (TestBed.inject(BrainApi) as any).updateEdge = (_s: string, id: string, body: any) => of({ _id: id, from: 'e1', to: 'e2', ...body });
    store.edges.set([edge]);
    state.open('edge', edge);
    state.drawerEditEdge.description = 'since school';

    state.save();

    const names = { fromName: 'Ada', toName: 'Ben', description: 'since school' };
    expect(state.drawerRecord()?.record).toMatchObject(names);
    expect(store.edges()[0]).toMatchObject(names);
    expect(state.lastSaved()?.record).toMatchObject(names);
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

  // The server reads a list it is sent as the whole list, and a record can be open whose links nobody loaded (Q-1065).
  it('a save sends no link list that was not edited, so links the drawer never saw stay', () => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const sent: Record<string, unknown>[] = [];
    for (const update of ['updateFact', 'updateChrono']) {
      api[update] = (_s: string, id: string, body: any) => { sent.push(body); return of({ _id: id, ...body }); };
    }
    state.open('chrono', aChrono({ _id: 'c1', title: 'before', linkFacts: undefined, linkEntities: undefined }));
    state.drawerEditChrono.title = 'after';
    state.save();
    state.open('fact', aMemory({ _id: 'm1', fact: 'before', linkEntities: undefined }));
    state.drawerEditMemory.fact = 'after';
    state.save();

    expect(sent).toHaveLength(2);
    for (const body of sent) {
      expect(body).not.toHaveProperty('linkFacts');
      expect(body).not.toHaveProperty('linkEntities');
    }
  });

  // "Not read" is not "none": the list sent for one added link must hold the ones the person never saw.
  it.each(['fact', 'chrono'] as const)('a link added to a %s whose links were not read joins the ones it has', (kind) => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const sent: Record<string, unknown>[] = [];
    api[kind === 'fact' ? 'updateFact' : 'updateChrono'] = (_s: string, id: string, body: any) => { sent.push(body); return of({ _id: id, ...body }); };
    api.withLinks = (_s: string, asked: string, rows: any[]) => {
      expect(asked).toBe(kind);
      return of(rows.map(r => ({ ...r, linkEntities: ['e1', 'e2'], linkFacts: ['f1'] })));
    };
    if (kind === 'fact') {
      state.open('fact', aMemory({ _id: 'r1', linkEntities: undefined }));
      state.drawerEditMemory.linkEntities = 'e3';
    } else {
      state.open('chrono', aChrono({ _id: 'r1', linkEntities: undefined, linkFacts: undefined }));
      Object.assign(state.drawerEditChrono, { linkEntities: 'e3', linkFacts: ['f2'] });
    }
    state.save();

    const all = kind === 'fact' ? { linkEntities: ['e1', 'e2', 'e3'] } : { linkEntities: ['e1', 'e2', 'e3'], linkFacts: ['f1', 'f2'] };
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject(all);
    expect(state.drawerRecord()?.record).toMatchObject(all);
    expect(state.isDirty(), 'what the drawer shows is what is stored').toBe(false);
  });

  it('a link added while the links cannot be read is not saved, and the drawer says why', () => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    let sent = 0;
    api.updateFact = () => { sent++; return of({}); };
    api.withLinks = () => throwError(() => ({ error: { error: 'down' } }));
    state.open('fact', aMemory({ _id: 'm1', linkEntities: undefined }));
    state.drawerEditMemory.linkEntities = 'e3';
    state.save();
    expect(sent).toBe(0);
    expect(state.drawerFailure()).toBeTruthy();
    expect(state.drawerSaving()).toBe(false);
    expect(state.drawerEditMemory.linkEntities, 'the edit is kept').toBe('e3');
  });

  it('a list put back after a save whose answer was lost is sent again, because that save may have been stored', () => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const sent: any[] = [];
    let lost = true;
    api.updateFact = api.updateChrono = (_s: string, id: string, body: any) => { sent.push(body); return lost ? throwError(() => ({ status: 502 })) : of({ _id: id, ...body }); };
    const twice = (take: () => void, putBack: () => void): void => {
      lost = true; take(); state.save();
      lost = false; putBack(); state.save();
    };
    state.open('fact', aMemory({ _id: 'm1', linkEntities: ['e1'] }));
    twice(() => { state.drawerEditMemory.linkEntities = ''; }, () => { state.drawerEditMemory.linkEntities = 'e1'; });
    expect(sent.map(b => b.linkEntities)).toEqual([[], ['e1']]);

    sent.length = 0;
    state.open('chrono', aChrono({ _id: 'c1', linkEntities: ['e1'], linkFacts: ['f1'] }));
    twice(() => { state.drawerEditChrono.linkFacts = []; }, () => { state.drawerEditChrono.linkFacts = ['f1']; });
    expect(sent.map(b => b.linkFacts)).toEqual([[], ['f1']]);
    state.save();
    expect(sent[2], 'once a save is answered, an unedited list stays out again').not.toHaveProperty('linkFacts');
  });

  it.each(['fact', 'chrono'] as const)('a link the server took back from a %s, because its entity was deleted meanwhile, leaves the drawer too', (kind) => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const warnings = [{ field: 'linkEntities', value: 'gone', code: 'link_target_removed', params: { entityId: 'gone' }, reason: 'link_target_removed: gone' }];
    api.updateFact = api.updateChrono = (_s: string, id: string, body: any) => of({ _id: id, ...body, warnings });
    api.withLinks = (_s: string, _k: string, rows: any[]) => of(rows.map(r => ({ ...r, linkEntities: ['e1'], linkFacts: [] })));
    if (kind === 'fact') state.open('fact', aMemory({ _id: 'r1', linkEntities: ['e1'] }));
    else state.open('chrono', aChrono({ _id: 'r1', linkEntities: ['e1'] }));
    const form = () => kind === 'fact' ? state.drawerEditMemory : state.drawerEditChrono;
    form().linkEntities = 'e1, gone';
    state.save();
    expect(state.drawerRecord()?.record).toMatchObject({ linkEntities: ['e1'] });
    expect(form().linkEntities).toBe('e1');
    expect(state.isDirty()).toBe(false);
    expect(state.drawerWarnings(), 'the notice still says it').toHaveLength(1);
  });

  // Another record of the same kind opened before the answer came was replaced by it, and the next save wrote its text onto the first (Q-1065).
  it.each(['answered', 'refused'] as const)('a save that is %s after the drawer moved on leaves the open record alone', (outcome) => {
    const state = create();
    const store = TestBed.inject(BrainStore);
    const api = TestBed.inject(BrainApi) as any;
    const records = {
      fact: [aMemory({ _id: 'a', fact: 'A' }), aMemory({ _id: 'b', fact: 'B' })],
      entity: [anEntity({ _id: 'a', name: 'A' }), anEntity({ _id: 'b', name: 'B' })],
      edge: [anEdge({ _id: 'a', label: 'A' }), anEdge({ _id: 'b', label: 'B' })],
      chrono: [aChrono({ _id: 'a', title: 'A' }), aChrono({ _id: 'b', title: 'B' })],
    };
    for (const [kind, update] of [['fact', 'updateFact'], ['entity', 'updateEntity'], ['edge', 'updateEdge'], ['chrono', 'updateChrono']] as const) {
      for (const next of [records[kind][1], null]) {
        const answer = new Subject<any>();
        api[update] = () => answer;
        if (kind === 'fact') store.facts.set(records.fact);
        state.open(kind as 'entity', records[kind][0] as any);
        state.save();
        state.close();
        if (next) state.open(kind as 'entity', next as any);
        if (outcome === 'answered') answer.next({ ...records[kind][0], description: 'saved' });
        else answer.error({ status: 500 });
        expect(state.drawerRecord()?.record._id, `${kind}: what is open`).toBe(next?._id);
        expect(state.drawerFailure(), `${kind}: whose failure`).toBeNull();
        if (kind === 'fact' && outcome === 'answered') expect(store.facts()[0]?.description, 'the list still learns of the save').toBe('saved');
      }
    }
  });

  // The list still shows the row from before the save, so the same record opened again starts with the old text (Q-1065).
  it('a save answered after its record was opened again fills every field not typed in since, for all four kinds', () => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const kinds = [
      ['fact', 'updateFact', aMemory({ _id: 'a', description: 'old', tags: [] }), () => state.drawerEditMemory],
      ['entity', 'updateEntity', anEntity({ _id: 'a', description: 'old', tags: [] }), () => state.drawerEditEntity],
      ['edge', 'updateEdge', anEdge({ _id: 'a', description: 'old', tags: [] }), () => state.drawerEditEdge],
      ['chrono', 'updateChrono', aChrono({ _id: 'a', description: 'old', tags: [] }), () => state.drawerEditChrono],
    ] as const;
    for (const [kind, update, row, form] of kinds) {
      for (const typed of [true, false]) {
        const answer = new Subject<any>();
        api[update] = () => answer;
        state.open(kind as 'entity', row as any);
        form().description = 'saved';
        state.save();
        state.close();
        state.open(kind as 'entity', row as any);
        if (typed) form().tags = ['typed since'];
        answer.next({ ...row, description: 'saved' });
        expect(form(), `${kind}, typed since: ${typed}`).toMatchObject({ description: 'saved', tags: typed ? ['typed since'] : [] });
        expect(state.isDirty(), `${kind}, typed since: ${typed}`).toBe(typed);
      }
    }
  });

  it('a property typed since the record was opened again stays, beside those the late answer brings', () => {
    const state = create();
    const answer = new Subject<any>();
    (TestBed.inject(BrainApi) as any).updateEntity = () => answer;
    const row = anEntity({ _id: 'a', properties: { saved: 'old', typed: 'old', dropped: 'old' } });
    state.open('entity', row);
    state.save();
    state.open('entity', row);
    state.drawerEditEntity.properties['typed'] = 'new';
    delete state.drawerEditEntity.properties['dropped'];
    answer.next({ ...row, properties: { saved: 'new', typed: 'old', dropped: 'old' } });
    expect(state.drawerEditEntity.properties).toEqual({ saved: 'new', typed: 'new' });
  });

  it('answers to two saves of one record that arrive in the wrong order leave the later save standing', () => {
    const state = create();
    const answers = [new Subject<any>(), new Subject<any>()];
    let nth = 0;
    (TestBed.inject(BrainApi) as any).updateEntity = () => answers[nth++];
    const row = anEntity({ _id: 'a', description: 'old' });
    for (const words of ['first', 'second']) {
      state.open('entity', row);
      state.drawerEditEntity.description = words;
      state.save();
    }
    answers[1]!.next({ ...row, description: 'second' });
    expect(state.drawerSaving()).toBe(false);
    answers[0]!.next({ ...row, description: 'first' });
    expect(state.drawerEditEntity.description).toBe('second');
    expect(state.lastSaved()?.record).toMatchObject({ description: 'second' });
  });

  // The page's row is from before that save. Sent again from it, the list would undo what the save stored, and what others linked since.
  it.each(['e1, e2', ''])('links changed to "%s" by a save without an answer are not sent by a later opening that leaves its own alone', (typed) => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const sent: any[] = [];
    let lost = true;
    api.updateFact = (_s: string, id: string, body: any) => { sent.push(body); return lost ? throwError(() => ({ status: 502 })) : of({ _id: id, ...body }); };
    state.open('fact', aMemory({ _id: 'm1', linkEntities: ['e1'] }));
    state.drawerEditMemory.linkEntities = typed;
    state.save();
    state.close();
    lost = false;
    state.open('fact', aMemory({ _id: 'm1', linkEntities: ['e1'] }));
    state.drawerEditMemory.description = 'only this';
    state.save();
    expect(sent.at(-1)).toMatchObject({ description: 'only this' });
    expect(sent.at(-1)).not.toHaveProperty('linkEntities');
  });

  // The question whether to remove properties can stand on screen for as long as the reader likes (Q-1065).
  it.each(['fact', 'chrono'] as const)('a link somebody else adds to a %s while the reader is asked about its type change is kept', async (kind) => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const refusal = { status: 422, error: { error: 'schema_violation', message: 'no', introduced: [{ field: 'properties.old', value: 'x', reason: 'not declared', declared: ['new'], outcome: 'violated' }], preExisting: [], violations: [] } };
    const sent: any[] = [];
    let stored = ['e1'], answerQuestion!: (yes: boolean) => void;
    (TestBed.inject(RetypeConfirmService) as any).confirm = () => new Promise<boolean>(done => { answerQuestion = done; });
    api.withLinks = (_s: string, _k: string, rows: any[]) => defer(() => of(rows.map(r => ({ ...r, linkEntities: [...stored], linkFacts: [] }))));
    api.updateFact = api.updateChrono = (_s: string, id: string, body: any) => { sent.push(body); return sent.length === 1 ? throwError(() => refusal) : of({ _id: id, ...body }); };
    if (kind === 'fact') {
      state.open('fact', aMemory({ _id: 'r1', type: 'note', linkEntities: ['e1'], properties: { old: 'x' } }));
      Object.assign(state.drawerEditMemory, { type: 'decision', linkEntities: 'e1, mine' });
    } else {
      state.open('chrono', aChrono({ _id: 'r1', type: 'event', linkEntities: ['e1'], properties: { old: 'x' } }));
      Object.assign(state.drawerEditChrono, { kind: 'deadline', linkEntities: 'e1, mine' });
    }
    state.save();
    stored = ['e1', 'theirs'];
    answerQuestion(true);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].linkEntities).toEqual(['e1', 'theirs', 'mine']);
    expect(state.drawerRecord()?.record).toMatchObject({ linkEntities: ['e1', 'theirs', 'mine'] });
  });

  it('a save that changes no link takes none out of the list or the form, though the form was opened before the page read them', () => {
    const state = create();
    const store = TestBed.inject(BrainStore);
    const api = TestBed.inject(BrainApi) as any;
    const answer = new Subject<any>();
    api.updateFact = () => answer;
    state.open('fact', aMemory({ _id: 'm1', linkEntities: ['e1'] }));
    state.drawerEditMemory.description = 'mine';
    state.save();
    store.facts.set([aMemory({ _id: 'm1', linkEntities: ['e1', 'e2'] })]);
    state.open('fact', store.facts()[0]!);
    answer.next({ ...aMemory({ _id: 'm1', description: 'mine' }), linkEntities: undefined });
    expect(store.facts()[0]).toMatchObject({ description: 'mine', linkEntities: ['e1', 'e2'] });
    expect(state.drawerEditMemory).toMatchObject({ description: 'mine', linkEntities: 'e1, e2' });
    expect(state.drawerRecord()?.record).toMatchObject({ linkEntities: ['e1', 'e2'] });
  });

  it('a save goes to the space the record was opened in, whatever space the page shows by then', () => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const spaces: string[] = [];
    api.updateFact = (space: string, id: string, body: any) => { spaces.push(space); return of({ _id: id, ...body }); };
    api.withLinks = (space: string, _k: string, rows: any[]) => { spaces.push(`links of ${space}`); return of(rows.map(r => ({ ...r, linkEntities: [] }))); };
    state.open('fact', aMemory({ _id: 'm1', linkEntities: undefined }));
    state.spaceId.set('other');
    state.drawerEditMemory.linkEntities = 'e1';
    state.save();
    expect(spaces).toEqual(['links of work', 'work']);
  });

  it('a saved record keeps its links though the answer to a save carries none, so opening it again shows them', () => {
    const state = create();
    const store = TestBed.inject(BrainStore);
    const api = TestBed.inject(BrainApi) as any;
    api.updateChrono = (_s: string, id: string, { linkFacts: _f, linkEntities: _e, ...body }: any) => of({ _id: id, ...body });
    api.updateFact = (_s: string, id: string, { linkEntities: _e, ...body }: any) => of({ _id: id, ...body });
    api.withLinks = (_s: string, _k: string, rows: any[]) => of(rows.map(r => ({ ...r, linkEntities: ['e1'], linkFacts: ['f1', 'f2'] })));

    store.chrono.set([aChrono({ _id: 'c1', title: 'before', linkFacts: ['f1', 'f2'], linkEntities: ['e1'] })]);
    state.open('chrono', store.chrono()[0]!);
    Object.assign(state.drawerEditChrono, { title: 'after', linkFacts: ['f1'], linkEntities: 'e1, e2' });
    state.save();
    expect(store.chrono()[0]).toMatchObject({ title: 'after', linkFacts: ['f1'], linkEntities: ['e1', 'e2'] });
    expect(state.lastSaved()?.record).toMatchObject({ linkFacts: ['f1'], linkEntities: ['e1', 'e2'] });
    state.open('chrono', store.chrono()[0]!);
    expect(state.drawerEditChrono).toMatchObject({ linkFacts: ['f1'], linkEntities: 'e1, e2' });

    store.facts.set([aMemory({ _id: 'm1', fact: 'before', linkEntities: ['e1'] })]);
    state.open('fact', store.facts()[0]!);
    state.drawerEditMemory.fact = 'after';
    state.save();
    expect(store.facts()[0]).toMatchObject({ fact: 'after', linkEntities: ['e1'] });
  });

  // A list is sent whole, so one older than the record undoes what was linked or detached meanwhile (Q-1065).
  it.each([['fact', 'linkEntities'], ['chrono', 'linkEntities'], ['chrono', 'linkFacts']] as const)('a save of a %s changes only the %s that were added and taken off, however old the row was', (kind, list) => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const sent: any[] = [];
    api.updateFact = api.updateChrono = (_s: string, id: string, { linkEntities, linkFacts, ...body }: any) => { sent.push({ linkEntities, linkFacts }); return of({ _id: id, ...body }); };
    api.withLinks = (_s: string, _k: string, rows: any[]) => of(rows.map(r => ({ ...r, linkEntities: [], linkFacts: [], [list]: ['kept', 'off', 'meanwhile'] })));
    if (kind === 'fact') state.open('fact', aMemory({ _id: 'r1', [list]: ['kept', 'off', 'gone'] }));
    else state.open('chrono', aChrono({ _id: 'r1', linkEntities: [], linkFacts: [], [list]: ['kept', 'off', 'gone'] }));
    const form = (): any => kind === 'fact' ? state.drawerEditMemory : state.drawerEditChrono;
    const typed = ['kept', 'gone', 'added'], stored = ['kept', 'meanwhile', 'added'];
    form()[list] = list === 'linkEntities' ? typed.join(', ') : typed;
    state.save();
    expect(sent).toHaveLength(1);
    expect(sent[0][list]).toEqual(stored);
    expect(form()[list], 'the form shows what is stored').toEqual(list === 'linkEntities' ? stored.join(', ') : stored);
    expect((state.drawerRecord()?.record as any)[list]).toEqual(stored);
    expect(state.isDirty()).toBe(false);
  });

  it('a link typed after the record was opened again joins those a late answer brings, and the next save takes none of them off', () => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const answer = new Subject<any>(), sent: any[] = [];
    let stored = ['e1'], late = true;
    api.withLinks = (_s: string, _k: string, rows: any[]) => of(rows.map(r => ({ ...r, linkEntities: stored })));
    api.updateFact = (_s: string, id: string, { linkEntities, ...body }: any) => { sent.push(linkEntities); stored = linkEntities ?? stored; return late ? answer : of({ _id: id, ...body }); };
    const row = aMemory({ _id: 'm1', linkEntities: ['e1'] });
    state.open('fact', row);
    state.drawerEditMemory.linkEntities = 'e1, first';
    state.save();
    state.open('fact', row);
    state.drawerEditMemory.linkEntities = 'e1, second';
    late = false;
    answer.next({ ...row, linkEntities: undefined });
    expect(state.drawerEditMemory.linkEntities).toBe('e1, first, second');
    expect(state.isDirty()).toBe(true);
    state.save();
    expect(sent.at(-1)).toEqual(['e1', 'first', 'second']);
  });

  it('a record left while its save still reads the links is saved all the same', () => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const read = new Subject<any>(), sent: any[] = [];
    api.withLinks = () => read;
    api.updateFact = (_s: string, id: string, body: any) => { sent.push([id, body.fact, body.linkEntities]); return of({ _id: id, ...body }); };
    state.open('fact', aMemory({ _id: 'm1', fact: 'mine', linkEntities: ['e1'] }));
    state.drawerEditMemory.linkEntities = 'e1, e2';
    state.save();
    state.close();
    state.open('fact', aMemory({ _id: 'm2', fact: 'another' }));
    read.next([{ _id: 'm1', linkEntities: ['e1'] }]);
    expect(sent).toEqual([['m1', 'mine', ['e1', 'e2']]]);
    expect(state.drawerEditMemory.fact).toBe('another');
  });

  it('declining a type change puts back the type of the record as it is now, also when an earlier answer came while it was asked', () => {
    const state = create();
    const api = TestBed.inject(BrainApi) as any;
    const answers = [new Subject<any>(), new Subject<any>()];
    let nth = 0;
    api.updateFact = () => answers[nth++];
    const row = aMemory({ _id: 'm1', type: 'note' });
    state.open('fact', row);
    state.drawerEditMemory.type = 'decision';
    state.save();
    state.open('fact', row);
    state.onMemoryTypeChange('lesson');
    state.save();
    answers[0]!.next({ ...row, type: 'decision' });
    expect(state.drawerEditMemory.type, 'what was typed since stays').toBe('lesson');
    answers[1]!.error(new RetypeCancelled(null));
    expect(state.drawerEditMemory.type).toBe('decision');
  });

  it('a late answer older than the record as it was opened again changes neither the form nor the list', () => {
    const state = create();
    const store = TestBed.inject(BrainStore);
    const answer = new Subject<any>();
    (TestBed.inject(BrainApi) as any).updateFact = () => answer;
    state.open('fact', aMemory({ _id: 'm1', description: 'old', seq: 1 }));
    state.save();
    store.facts.set([aMemory({ _id: 'm1', description: 'newest', seq: 3 })]);
    state.open('fact', store.facts()[0]!);
    answer.next(aMemory({ _id: 'm1', description: 'late', seq: 2 }));
    expect(state.drawerEditMemory.description).toBe('newest');
    expect(state.drawerRecord()?.record.seq).toBe(3);
    expect(store.facts()[0]?.description).toBe('newest');
    expect(state.isDirty()).toBe(false);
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
