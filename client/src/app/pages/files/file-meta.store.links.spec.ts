/**
 * A file's links outlive a save of its details (Q-1065).
 *
 * The server reads a link list it is sent as the whole list, and its answer to a save carries no links. The form is seeded again
 * from that answer, so after one save it looked linked to nothing, and the next save sent three empty lists: every link was gone.
 * The stand-in below answers as the server does, and keeps each file's record as the server would.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { Subject, map, of, throwError, type Observable } from 'rxjs';
import type { FileMeta } from '../../core/api.types';
import { FilesApi } from '../../core/files-api.service';
import { FileMetaStore } from './file-meta.store';

const LINKS = { linkEntities: ['e1', 'e2'], linkFacts: ['f1'], linkChronos: ['c1'] };
type Stored = { description: string; tags: string[] } & typeof LINKS;

function setUp() {
  const files: Record<string, Stored> = {
    'a.md': { description: 'about a', tags: ['t'], ...structuredClone(LINKS) },
    'b.md': { description: 'about b', tags: [], linkEntities: ['b1'], linkFacts: [], linkChronos: [] },
  };
  /** What holds an answer back or replaces it; by default a read and a save are answered at once. */
  const door = { read: (answer: Observable<FileMeta>) => answer, save: (answer: Observable<FileMeta>) => answer };
  const record = (path: string, fields: object) => ({ _id: path, path, spaceId: 'work', sizeBytes: 1, createdAt: '', updatedAt: '', ...structuredClone(fields) }) as unknown as FileMeta;
  const api = {
    getFileMeta: (_space: string, path: string) => door.read(of(record(path, files[path]!))),
    updateFileMeta: (_space: string, path: string, body: Partial<Stored>) => {
      Object.assign(files[path]!, structuredClone(body));
      const { description, tags } = files[path]!;
      return door.save(of(record(path, { description, tags })));
    },
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ providers: [FileMetaStore, { provide: FilesApi, useValue: api }] });
  return { store: TestBed.inject(FileMetaStore), files, door };
}

/** Holds an answer until `go` is called. */
function held() {
  const gate = new Subject<void>();
  return { through: (answer: Observable<FileMeta>) => { let kept!: FileMeta; answer.subscribe(a => { kept = a; }); return gate.pipe(map(() => kept)); }, go: () => gate.next() };
}

describe('a file keeps its links through a save of its details', () => {
  it('two saves in a row leave the links as they were, and the form still shows them', () => {
    const { store, files } = setUp();
    store.load('work', 'a.md');
    for (const words of ['first', 'second']) {
      store.model.description = words;
      store.save('work', 'a.md');
      expect(files['a.md'], `after the ${words} save`).toEqual({ description: words, tags: ['t'], ...LINKS });
      expect(store.model).toMatchObject({ description: words, linkEntities: 'e1, e2', linkFacts: ['f1'], linkChronos: ['c1'] });
    }
  });

  it('a link taken off or added is stored, and so is the last one taken off', () => {
    const { store, files } = setUp();
    store.load('work', 'a.md');
    Object.assign(store.model, { linkEntities: 'e2, e3', linkFacts: [] });
    store.save('work', 'a.md');
    expect(files['a.md']).toMatchObject({ linkEntities: ['e2', 'e3'], linkFacts: [], linkChronos: ['c1'] });
    expect(store.model).toMatchObject({ linkEntities: 'e2, e3', linkFacts: [], linkChronos: ['c1'] });
  });

  it('a file whose details could not be read is not saved over, and the form says why, also when it is opened again', () => {
    const { store, files, door } = setUp();
    const before = structuredClone(files['a.md']);
    door.read = () => throwError(() => ({ status: 500, error: { error: 'down' } }));
    store.load('work', 'a.md');
    store.reseed();
    expect(store.error()).toBeTruthy();
    store.model.linkEntities = 'e9';
    store.save('work', 'a.md');
    expect(files['a.md']).toEqual(before);
    expect(store.error()).toBeTruthy();
    expect(store.saving()).toBe(false);
  });

  it('a save before the details are read sends nothing', () => {
    const { store, files, door } = setUp();
    const before = structuredClone(files['a.md']), read = held();
    door.read = read.through;
    store.load('work', 'a.md');
    store.model.linkEntities = 'e9';
    store.save('work', 'a.md');
    expect(files['a.md']).toEqual(before);
    read.go();
    expect(store.model.linkEntities).toBe('e1, e2');
  });

  it('a list put back after a save whose answer was lost is sent again, because that save may have been stored', () => {
    const { store, files, door } = setUp();
    store.load('work', 'a.md');
    Object.assign(store.model, { linkEntities: '', linkFacts: [] });
    door.save = () => throwError(() => ({ status: 502 }));
    store.save('work', 'a.md');
    expect(files['a.md'], 'the lost save was stored').toMatchObject({ linkEntities: [], linkFacts: [] });
    door.save = a => a;
    Object.assign(store.model, { linkEntities: 'e1, e2', linkFacts: ['f1'] });
    store.save('work', 'a.md');
    expect(files['a.md']).toMatchObject(LINKS);
    expect(store.model).toMatchObject({ linkEntities: 'e1, e2', linkFacts: ['f1'] });
  });

  // The record in hand is from before that save: sent again from it, the lists would undo what the save stored, and what others linked since.
  it('the links of a save whose answer was lost are left alone once the form was cancelled and only the description is edited', () => {
    const { store, files, door } = setUp();
    store.load('work', 'a.md');
    Object.assign(store.model, { linkEntities: 'e1, e2, e3', linkFacts: [] });
    door.save = () => throwError(() => ({ status: 502 }));
    store.save('work', 'a.md');
    door.save = a => a;
    store.reseed();
    store.model.description = 'only this';
    store.save('work', 'a.md');
    expect(files['a.md']).toMatchObject({ description: 'only this', linkEntities: ['e1', 'e2', 'e3'], linkFacts: [] });
  });

  // The server moves a file's records after its bytes: for some seconds the new name answers "no details".
  it('a link added while the details have not followed the file to its new name yet joins those the form shows', () => {
    const { store, files, door } = setUp();
    store.load('work', 'a.md');
    door.read = () => of(null as unknown as FileMeta);
    store.model.linkEntities = 'e1, e2, e3';
    store.save('work', 'a.md');
    expect(files['a.md']).toMatchObject({ ...LINKS, linkEntities: ['e1', 'e2', 'e3'] });
  });

  it('a save sends what was edited, and what an earlier save sent without an answer', () => {
    const { store, files, door } = setUp();
    store.load('work', 'a.md');
    files['a.md']!.description = 'written meanwhile';
    store.model.tags = ['t', 'u'];
    store.save('work', 'a.md');
    expect(files['a.md']).toMatchObject({ description: 'written meanwhile', tags: ['t', 'u'] });
    expect(store.model.description).toBe('written meanwhile');

    door.save = () => throwError(() => ({ status: 502 }));
    store.model.description = 'lost on the way';
    store.save('work', 'a.md');
    door.save = a => a;
    store.model.description = 'written meanwhile';
    store.save('work', 'a.md');
    expect(files['a.md']!.description, 'put back after a save that was stored without an answer').toBe('written meanwhile');
  });

  it('a link the server took back, because its entity was deleted meanwhile, leaves the form too', () => {
    const { store, door } = setUp();
    door.save = answer => answer.pipe(map(fm => ({ ...fm, warnings: [{ field: 'linkEntities', value: 'gone', code: 'link_target_removed', params: { entityId: 'gone' }, reason: 'link_target_removed: gone' }] })));
    store.load('work', 'a.md');
    store.model.linkEntities = 'e1, e2, gone';
    store.save('work', 'a.md');
    expect(store.model.linkEntities).toBe('e1, e2');
    expect(store.selectedMeta()?.linkEntities).toEqual(['e1', 'e2']);
  });

  it('while the details are being read the store says so, so the form can hold its Save back', () => {
    const { store, door } = setUp();
    const read = held();
    door.read = read.through;
    expect(store.reading()).toBe(false);
    store.load('work', 'a.md');
    expect(store.reading()).toBe(true);
    read.go();
    expect(store.reading()).toBe(false);
    door.read = () => throwError(() => ({ status: 500 }));
    store.load('work', 'a.md');
    expect(store.reading(), 'a read that failed is over').toBe(false);
  });

  it('an answer about the file that was left does not fill the form of the one that is open', () => {
    const { store, door } = setUp();
    const read = held();
    door.read = read.through;
    store.load('work', 'a.md');
    door.read = a => a;
    store.load('work', 'b.md');
    read.go();
    expect(store.model.description, 'a late read').toBe('about b');

    const save = held();
    door.save = save.through;
    store.load('work', 'a.md');
    const stillOpen: unknown[] = [];
    store.saved.subscribe(open => stillOpen.push(open));
    store.save('work', 'a.md');
    store.load('work', 'b.md');
    save.go();
    expect(stillOpen, 'the page is told that the saved file is not the open one').toEqual([false]);
    expect(store.model, 'a late save').toMatchObject({ description: 'about b', linkEntities: 'b1' });
    expect(store.saving()).toBe(false);
  });

  // A list is sent whole, so one older than the record undoes what was linked or detached meanwhile (Q-1065).
  it.each(['linkEntities', 'linkFacts', 'linkChronos'] as const)('a save of %s changes only what was added and taken off, whatever happened to the list since the form was opened', (list) => {
    const { store, files } = setUp();
    files['a.md']![list] = ['kept', 'off', 'gone'];
    store.load('work', 'a.md');
    files['a.md']![list] = ['kept', 'off', 'meanwhile'];
    const typed = ['kept', 'gone', 'added'];
    Object.assign(store.model, { [list]: list === 'linkEntities' ? typed.join(', ') : typed });
    store.save('work', 'a.md');
    const stored = ['kept', 'meanwhile', 'added'];
    expect(files['a.md']![list]).toEqual(stored);
    expect(store.model[list], 'the form shows what is stored').toEqual(list === 'linkEntities' ? stored.join(', ') : stored);
    expect(store.selectedMeta()?.[list]).toEqual(stored);
  });

  it('an edited list whose record cannot be read is not saved: the form keeps what was typed and says why', () => {
    const { store, files, door } = setUp();
    store.load('work', 'a.md');
    const before = structuredClone(files['a.md']);
    door.read = () => throwError(() => ({ status: 500, error: { error: 'down' } }));
    const failed: unknown[] = [];
    store.saveFailed.subscribe(f => failed.push(f.path));
    store.model.linkEntities = 'e9';
    store.save('work', 'a.md');
    expect(files['a.md']).toEqual(before);
    expect(store.model.linkEntities).toBe('e9');
    expect(store.error()).toContain('down');
    expect(store.saving()).toBe(false);
    expect(failed).toEqual(['a.md']);
  });

  it('a file left while its save still reads the links is saved all the same', () => {
    const { store, files, door } = setUp();
    store.load('work', 'a.md');
    store.model.linkFacts = ['f1', 'f2'];
    const read = held();
    door.read = read.through;
    store.save('work', 'a.md');
    door.read = a => a;
    store.load('work', 'b.md');
    read.go();
    expect(files['a.md']!.linkFacts).toEqual(['f1', 'f2']);
    expect(files['b.md']!.linkFacts).toEqual([]);
  });

  it('a read asked for before the save was answered does not put the earlier text back', () => {
    const { store, door } = setUp();
    store.load('work', 'a.md');
    const read = held();
    door.read = read.through;
    store.refresh('work', 'a.md');
    store.model.description = 'edited';
    store.save('work', 'a.md');
    read.go();
    expect(store.model.description).toBe('edited');
    expect(store.selectedMeta()?.description).toBe('edited');
  });
});
