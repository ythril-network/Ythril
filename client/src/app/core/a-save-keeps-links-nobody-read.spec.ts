/**
 * A save never detaches a link its form has not read (Q-1140).
 *
 * ## The rule
 *
 * The server reads a list of links in an update as the WHOLE list: an empty one detaches everything. Since 5.0 a record's links are
 * records of their own, so a record read alone has none on it, and neither has the answer to a save. A form filled from such a record
 * shows no links, and its next save told the server that there are none. A form that has not read the links must not send them.
 *
 * ## What is driven
 *
 * The real `BrainApi`, `FilesApi`, `RecordDrawerState` and `FileMetaStore` over HTTP, against a small server that keeps the links the
 * way the real one does: apart from the records, replaced by a list in an update, left alone by an update without one. What is
 * asserted is what that server holds after the save.
 */
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronoEntry, Fact } from './api.types';
import { BrainApi } from './brain-api.service';
import { BrainStore } from '../pages/brain/brain-store.service';
import { EntityRefPicker } from '../pages/brain/entity-ref-picker.service';
import { RecordDrawerState } from '../pages/brain/record-drawer-state.service';
import { FileMetaStore } from '../pages/files/file-meta.store';
import { aChrono, aMemory } from '../testing/records';

type LinkField = 'linkEntities' | 'linkFacts' | 'linkChronos';
const KIND_OF: Record<LinkField, string> = { linkEntities: 'entity', linkFacts: 'fact', linkChronos: 'chrono' };
const FIELDS = Object.keys(KIND_OF) as LinkField[];

class LinkServer {
  readonly records = new Map<string, Record<string, unknown>>();
  readonly links = new Map<string, Partial<Record<LinkField, string[]>>>();
  /** Requests nobody answers until `serve` is asked to, by a word in their body or address. */
  hold = '';
  /** A read whose body holds this word is answered 503. */
  down = '';
  /** What the next saves answer as `warnings`. */
  warnings: object[] = [];

  constructor(private readonly http: HttpTestingController) {}

  put(id: string, record: object, links: Partial<Record<LinkField, string[]>>): void {
    this.records.set(id, { ...record, _id: id });
    this.links.set(id, links);
  }

  /** Answer everything asked so far and whatever those answers lead to. */
  serve(): void {
    for (let round = 0; round < 20; round += 1) {
      const asked = this.http.match(r => !this.hold || !`${r.urlWithParams}${JSON.stringify(r.body)}`.includes(this.hold));
      if (asked.length === 0) return;
      for (const request of asked) if (!request.cancelled) this.answer(request);
    }
    throw new Error('requests never end');
  }

  private answer(request: TestRequest): void {
    const { method, body } = request.request, text = JSON.stringify(body);
    if (this.down && text.includes(this.down)) { request.flush({ error: 'down for the test' }, { status: 503, statusText: 'down' }); return; }
    if (method === 'PATCH') { request.flush(this.save(this.idOf(request), body as Record<string, unknown>)); return; }
    const results = this.rowsFor(body as { collection: string; path?: string; filter?: Record<string, unknown> });
    request.flush({ ok: true, data: { results, total: results.length, limit: results.length, skip: 0, truncated: false } });
  }

  private idOf(request: TestRequest): string {
    return request.request.params.get('path') ?? request.request.url.split('/').at(-1)!;
  }

  private save(id: string, body: Record<string, unknown>): object {
    const own = Object.fromEntries(Object.entries(body).filter(([key]) => !FIELDS.includes(key as LinkField)));
    for (const field of FIELDS) if (body[field]) this.links.set(id, { ...this.links.get(id), [field]: body[field] as string[] });
    this.records.set(id, { ...this.records.get(id), ...own });
    return { ...this.records.get(id), ...(this.warnings.length ? { warnings: this.warnings } : {}) };
  }

  private rowsFor({ collection, path, filter }: { collection: string; path?: string; filter?: Record<string, unknown> }): object[] {
    if (collection === 'links') {
      const ids = (filter!['from'] as { $in: string[] }).$in;
      return ids.flatMap(from => FIELDS.flatMap(field => (this.links.get(from)?.[field] ?? []).map(to => ({ from, to, toKind: KIND_OF[field] }))));
    }
    const wanted = path ?? filter?.['_id'], ids = typeof wanted === 'string' ? [wanted] : (wanted as { $in: string[] }).$in;
    return ids.flatMap((id): object[] => { const record = this.records.get(id); return record ? [record] : []; });
  }
}

const ALL = { linkEntities: ['e1', 'e2'], linkFacts: ['f1'], linkChronos: ['c9'] };

describe('a save keeps the links its form has not read', () => {
  let server: LinkServer;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), RecordDrawerState, BrainStore, EntityRefPicker, FileMetaStore] });
    server = new LinkServer(TestBed.inject(HttpTestingController));
  });
  afterEach(() => TestBed.resetTestingModule());

  describe.each(['fact', 'chrono'] as const)('the record drawer on a %s', (kind) => {
    const linked = kind === 'fact' ? { linkEntities: ['e1', 'e2'] } : { linkEntities: ['e1', 'e2'], linkFacts: ['f1'] };
    const drawer = (): RecordDrawerState => { const state = TestBed.inject(RecordDrawerState); state.spaceId.set('work'); return state; };
    const describeIt = (state: RecordDrawerState, words: string): void => {
      if (kind === 'fact') state.drawerEditMemory.description = words; else state.drawerEditChrono.description = words;
    };
    const entityIds = (state: RecordDrawerState): string => (kind === 'fact' ? state.drawerEditMemory : state.drawerEditChrono).linkEntities;
    const seed = (): void => server.put('r1', kind === 'fact' ? aMemory({ _id: 'r1', linkEntities: undefined }) : { ...aChrono({ _id: 'r1' }), linkEntities: undefined, linkFacts: undefined }, linked);

    /** As the Graph page opens it: one record read by its id. */
    const openFromTheGraph = (state: RecordDrawerState): void => {
      const api = TestBed.inject(BrainApi);
      if (kind === 'fact') api.getMemory('work', 'r1').subscribe((r: Fact) => state.open('fact', r));
      else api.getChrono('work', 'r1').subscribe((r: ChronoEntry) => state.open('chrono', r));
      server.serve();
    };
    /** As the list opens it: the row, which the list read with its links and a save replaces. */
    const listed = (): void => {
      const store = TestBed.inject(BrainStore);
      if (kind === 'fact') store.facts.set([aMemory({ _id: 'r1', ...linked })]); else store.chrono.set([aChrono({ _id: 'r1', ...linked })]);
    };
    const openFromTheList = (state: RecordDrawerState): void => {
      const store = TestBed.inject(BrainStore);
      if (kind === 'fact') state.open('fact', store.facts()[0]!); else state.open('chrono', store.chrono()[0]!);
      server.serve();
    };

    it('the first save of a record opened from the Graph page, and the form shows its links', () => {
      seed();
      const state = drawer();
      openFromTheGraph(state);
      describeIt(state, 'only this was typed');
      state.save(); server.serve();
      expect(server.records.get('r1')).toMatchObject({ description: 'only this was typed' });
      expect(server.links.get('r1')).toEqual(linked);
      expect(entityIds(state)).toBe('e1, e2');
    });

    it('saved, closed, opened again from its row and saved', () => {
      seed(); listed();
      const state = drawer();
      for (const words of ['once', 'twice']) {
        openFromTheList(state);
        describeIt(state, words);
        state.save(); server.serve();
        state.close();
      }
      expect(server.records.get('r1')).toMatchObject({ description: 'twice' });
      expect(server.links.get('r1')).toEqual(linked);
    });

    it('a link taken off is detached, and the row opened again shows what is left', () => {
      seed(); listed();
      const state = drawer();
      openFromTheList(state);
      if (kind === 'fact') state.drawerEditMemory.linkEntities = 'e2'; else state.drawerEditChrono.linkEntities = 'e2';
      state.save(); server.serve();
      state.close();
      expect(server.links.get('r1')).toEqual({ ...linked, linkEntities: ['e2'] });
      openFromTheList(state);
      expect(entityIds(state)).toBe('e2');
    });

    it('a link the server did not keep, because its entity was deleted meanwhile, is not sent again', () => {
      seed(); listed();
      const state = drawer();
      // The row as the server writes it (`linkTargetRemovedWarnings`): the reason starts with the code.
      server.warnings = [{ field: 'linkEntities', value: 'e1', reason: "link_target_removed: the entity 'e1' was deleted while this record was written" }];
      openFromTheList(state);
      state.save(); server.serve();
      expect(entityIds(state), 'in the form that stays open').toBe('e2');
      expect(state.isDirty()).toBe(false);
      state.close();
      openFromTheList(state);
      expect(entityIds(state)).toBe('e2');
    });

    it('a record that reached the drawer without its links is saved without a word about them', () => {
      seed();
      const state = drawer();
      if (kind === 'fact') state.open('fact', aMemory({ _id: 'r1', linkEntities: undefined }));
      else state.open('chrono', { ...aChrono({ _id: 'r1' }), linkEntities: undefined, linkFacts: undefined } as unknown as ChronoEntry);
      describeIt(state, 'typed');
      state.save(); server.serve();
      expect(server.records.get('r1')).toMatchObject({ description: 'typed' });
      expect(server.links.get('r1')).toEqual(linked);
    });
  });

  it('a chrono entry gets one more fact right after a save, and keeps the one it had', () => {
    server.put('r1', { ...aChrono({ _id: 'r1' }), linkEntities: undefined, linkFacts: undefined }, { linkEntities: ['e1'], linkFacts: ['f1'] });
    const state = TestBed.inject(RecordDrawerState), store = TestBed.inject(BrainStore);
    state.spaceId.set('work');
    store.chrono.set([aChrono({ _id: 'r1', linkEntities: ['e1'], linkFacts: ['f1'] })]);
    state.open('chrono', store.chrono()[0]!);
    state.save(); server.serve(); state.close();
    state.open('chrono', store.chrono()[0]!);
    state.drawerEditChrono.linkFacts.push('f2');
    state.save(); server.serve();
    expect(server.links.get('r1')).toEqual({ linkEntities: ['e1'], linkFacts: ['f1', 'f2'] });
    // Added in the form that is still open, and thrown away by closing it.
    state.drawerEditChrono.linkFacts.push('f3');
    state.close();
    state.open('chrono', store.chrono()[0]!);
    state.save(); server.serve();
    expect(server.links.get('r1')).toMatchObject({ linkFacts: ['f1', 'f2'] });
  });

  it('a record opened while the one before is still being saved keeps its place, and its save writes nothing onto the first', () => {
    server.put('m1', aMemory({ _id: 'm1', fact: 'first', linkEntities: undefined }), { linkEntities: ['e1'] });
    server.put('m2', aMemory({ _id: 'm2', fact: 'second', linkEntities: undefined }), { linkEntities: ['e2'] });
    const state = TestBed.inject(RecordDrawerState);
    state.spaceId.set('work');
    state.open('fact', aMemory({ _id: 'm1', fact: 'first', linkEntities: ['e1'] }));
    state.save();
    state.open('fact', aMemory({ _id: 'm2', fact: 'second', linkEntities: ['e2'] }));
    server.serve();
    expect(state.drawerRecord()?.record._id).toBe('m2');
    state.save(); server.serve();
    expect(server.records.get('m1')).toMatchObject({ fact: 'first' });
    expect([server.links.get('m1'), server.links.get('m2')]).toEqual([{ linkEntities: ['e1'] }, { linkEntities: ['e2'] }]);
  });

  describe('the details of a file', () => {
    const file = (path: string, description: string, links: Partial<Record<LinkField, string[]>> = ALL): void => server.put(path, { path, description, tags: [] }, links);

    it('saved twice while the file stays open', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      for (const words of ['once', 'twice']) { store.model.description = words; store.save('work', 'a.md'); server.serve(); }
      expect(server.records.get('a.md')).toMatchObject({ description: 'twice' });
      expect(server.links.get('a.md')).toEqual(ALL);
      expect(store.model).toMatchObject({ linkEntities: 'e1, e2', linkFacts: ['f1'], linkChronos: ['c9'] });
    });

    it('saved after its details could not be read: nothing is stored, and the form says why', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      server.down = 'a.md';
      store.load('work', 'a.md'); server.serve();
      server.down = '';
      store.model.description = 'typed into an empty form';
      store.save('work', 'a.md'); server.serve();
      expect(server.records.get('a.md')).toMatchObject({ description: 'before' });
      expect(server.links.get('a.md')).toEqual(ALL);
      expect(store.error()).toBe('down for the test');
      expect(store.saving()).toBe(false);
    });

    it('saved while its details are still being read: nothing is stored', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      server.hold = '"collection":"files"';
      store.load('work', 'a.md');
      store.save('work', 'a.md'); server.serve();
      expect(server.links.get('a.md')).toEqual(ALL);
      server.hold = ''; server.serve();
      expect(store.model.description).toBe('before');
    });

    it('saved after the list went to a folder with a file of the same name: the file that was opened is written', () => {
      file('one/a.md', 'of one'); file('two/a.md', 'of two', { linkEntities: ['e7'] });
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'one/a.md'); server.serve();
      store.model.description = 'edited';
      // The page works the path out from the folder on screen.
      store.save('work', 'two/a.md'); server.serve();
      expect(server.records.get('one/a.md')).toMatchObject({ description: 'edited' });
      expect(server.records.get('two/a.md')).toMatchObject({ description: 'of two' });
      expect(server.links.get('two/a.md')).toEqual({ linkEntities: ['e7'] });
    });

    it('opened while the one before is still being saved: the answer does not fill this form', () => {
      file('a.md', 'of a'); file('b.md', 'of b', { linkEntities: ['e7'] });
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      server.hold = 'path=a.md';
      store.save('work', 'a.md');
      store.load('work', 'b.md'); server.serve();
      server.hold = ''; server.serve();
      expect(store.model).toMatchObject({ description: 'of b', linkEntities: 'e7' });
    });

    it('opened again while it is being saved: the form ends with what the save stored, so the next save detaches nothing', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      server.hold = 'path=a.md';
      store.model.linkFacts = ['f1', 'f2'];
      store.save('work', 'a.md');
      store.load('work', 'a.md'); server.serve();
      expect(store.model.linkFacts).toEqual(['f1']);
      const locked: boolean[] = [];
      const seen = store.saved.subscribe(() => locked.push(store.reading()));
      server.hold = ''; server.serve();
      seen.unsubscribe();
      // Between the save's answer and the new read, the old list is on no form that can be saved.
      expect(locked).toEqual([true]);
      expect(store.model.linkFacts).toEqual(['f1', 'f2']);
      store.save('work', 'a.md'); server.serve();
      expect(server.links.get('a.md')).toEqual({ ...ALL, linkFacts: ['f1', 'f2'] });
    });

    it('opened again while it is being saved, and the save is stored but its answer is lost: the form ends with what is stored, and says why', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      store.model.linkFacts = ['f1', 'f2'];
      store.save('work', 'a.md');
      const saving = TestBed.inject(HttpTestingController).expectOne(r => r.method === 'PATCH');
      store.load('work', 'a.md'); server.serve();
      expect(store.model.linkFacts).toEqual(['f1']);
      file('a.md', 'before', { ...ALL, linkFacts: ['f1', 'f2'] });
      saving.flush({ error: 'the way back was cut' }, { status: 504, statusText: 'timeout' });
      expect(store.reading()).toBe(true);
      server.serve();
      expect(store.model.linkFacts).toEqual(['f1', 'f2']);
      expect(store.error()).toBeTruthy();
      store.save('work', 'a.md'); server.serve();
      expect(server.links.get('a.md')).toEqual({ ...ALL, linkFacts: ['f1', 'f2'] });
    });

    it('saved while the page reads it again: what a job wrote after the save is read once more', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      const http = TestBed.inject(HttpTestingController);
      store.model.description = 'typed';
      store.save('work', 'a.md');
      const saving = http.expectOne(r => r.method === 'PATCH');
      store.refresh();
      const [asked] = http.match(r => JSON.stringify(r.body).includes('"collection":"files"'));
      // The server took the save, then a job linked one more record; the save's answer was made between the two.
      file('a.md', 'typed', { ...ALL, linkEntities: ['e1', 'e2', 'e3'] });
      saving.flush({ _id: 'a.md', path: 'a.md', description: 'typed', tags: [] });
      // The read from before the answer may hold what stood there before the save.
      expect(asked!.cancelled).toBe(true);
      server.serve();
      expect(store.model).toMatchObject({ description: 'typed', linkEntities: 'e1, e2, e3' });
    });

    it('closed, and another file put under its name: when that one cannot be read, a save writes nothing onto it', () => {
      file('a.md', 'of the first');
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      file('a.md', 'of the second', { linkEntities: ['e7'] });
      server.down = 'a.md';
      store.load('work', 'a.md'); server.serve();
      server.down = '';
      store.save('work', 'a.md'); server.serve();
      expect(server.records.get('a.md')).toMatchObject({ description: 'of the second' });
      expect(server.links.get('a.md')).toEqual({ linkEntities: ['e7'] });
    });

    it('read again while it is edited, as the page does for a file in work: a read that fails empties nothing', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      server.down = 'a.md';
      store.refresh(); server.serve();
      server.down = '';
      store.save('work', 'a.md'); server.serve();
      expect(server.records.get('a.md')).toMatchObject({ description: 'before' });
      expect(server.links.get('a.md')).toEqual(ALL);
    });

    it('a link added while the save runs is not shown as saved', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      server.hold = 'path=a.md';
      store.save('work', 'a.md');
      store.model.linkFacts.push('f2');
      server.hold = ''; server.serve();
      expect(store.selectedMeta()).toMatchObject({ linkFacts: ['f1'] });
      expect(server.links.get('a.md')).toEqual(ALL);
    });

    it('read again before the first read answered: that read still fills the form', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      server.hold = '"collection":"files"';
      store.load('work', 'a.md');
      store.refresh();
      expect(store.reading()).toBe(true);
      server.hold = ''; server.serve();
      expect(store.reading()).toBe(false);
      expect(store.model.description).toBe('before');
    });

    it('read again by every tick of the page: a read slower than the ticks is not ended, and one more follows it', () => {
      file('a.md', 'before');
      const store = TestBed.inject(FileMetaStore);
      store.load('work', 'a.md'); server.serve();
      const asked = (): TestRequest[] => TestBed.inject(HttpTestingController).match(r => JSON.stringify(r.body).includes('"collection":"files"'));
      store.refresh();
      const [first] = asked();
      store.refresh();
      expect(first!.cancelled).toBe(false);
      first!.flush({ ok: true, data: { results: [{ _id: 'a.md', path: 'a.md', description: 'before', tags: [] }], total: 1, limit: 1, skip: 0, truncated: false } });
      // The job wrote after that answer was made, and the page stopped its ticks: the one that found the read under way is made up for.
      file('a.md', 'written by the job');
      server.serve();
      expect(store.model.description).toBe('written by the job');
      // Nothing goes on asking by itself, and the next tick asks again.
      expect(asked()).toEqual([]);
      store.refresh();
      expect(asked().length).toBe(1);
    });

    it('opened while the one before is still being read: the late answer does not fill this form', () => {
      file('a.md', 'of a'); file('b.md', 'of b', { linkEntities: ['e7'] });
      const store = TestBed.inject(FileMetaStore);
      server.hold = 'a.md';
      store.load('work', 'a.md');
      store.load('work', 'b.md'); server.serve();
      server.hold = ''; server.serve();
      expect(store.model).toMatchObject({ description: 'of b', linkEntities: 'e7' });
      store.save('work', 'b.md'); server.serve();
      expect(server.records.get('b.md')).toMatchObject({ description: 'of b' });
      expect(server.links.get('b.md')).toMatchObject({ linkEntities: ['e7'] });
    });
  });
});
