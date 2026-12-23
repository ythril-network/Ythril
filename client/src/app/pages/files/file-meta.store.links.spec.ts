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
    store.save('work', 'a.md');
    store.load('work', 'b.md');
    save.go();
    expect(store.model, 'a late save').toMatchObject({ description: 'about b', linkEntities: 'b1' });
    expect(store.saving()).toBe(false);
  });
});
