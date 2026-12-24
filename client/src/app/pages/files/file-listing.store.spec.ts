/**
 * A listing answer counts only for the place the page shows (Q-1065).
 *
 * Every answer used to fill the table, whichever folder had been asked for last. A slow answer about the folder that was left then put
 * its rows under the name of the open one, and the acts of a row (open, rename, delete) name their file by the folder on screen: a
 * delete could reach another file of the same name.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { Subject } from 'rxjs';
import { FilesApi } from '../../core/files-api.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import type { FileEntry } from '../../core/api.types';
import { FileListingStore } from './file-listing.store';

const rows = (...names: string[]) => ({ entries: names.map(name => ({ name, isDirectory: false, isFile: true, size: 1 }) as unknown as FileEntry) });

function setUp() {
  const asked: { place: string; answer: Subject<any> }[] = [];
  const write = new Subject<any>();
  const api = {
    listFiles: (space: string, path: string) => { const answer = new Subject<any>(); asked.push({ place: `${space}:${path}`, answer }); return answer; },
    createDir: () => write, moveFile: () => write, deleteFile: () => write,
  };
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [getTranslocoModule()], providers: [FileListingStore, { provide: FilesApi, useValue: api }] });
  const store = TestBed.inject(FileListingStore);
  return { store, asked, write, names: () => store.entries().map(e => e.name), show: (space: string, path: string, ...names: string[]) => { store.load(space, path); asked.at(-1)!.answer.next(rows(...names)); } };
}

describe('the folder listing, when answers come late', () => {
  it.each([['folder', 'work', '/b'], ['space', 'other', '/a']])('an answer about the %s that was left changes nothing on screen', (_what, space, path) => {
    for (const late of ['rows', 'failure']) {
      const { store, asked, names } = setUp();
      store.load('work', '/a');
      store.load(space, path);
      asked[1]!.answer.next(rows('here'));
      if (late === 'rows') asked[0]!.answer.next(rows('there')); else asked[0]!.answer.error({ status: 500 });
      expect(names(), late).toEqual(['here']);
      expect(store.loadError(), late).toBeNull();
      expect(store.refreshFailed(), late).toBe(false);
    }
  });

  it('an answer about the folder that was left does not end the wait for the open one', () => {
    const { store, asked, names } = setUp();
    store.load('work', '/a');
    store.load('work', '/b');
    asked[0]!.answer.next(rows('there'));
    expect(store.loading()).toBe(true);
    expect(names()).toEqual([]);
  });

  it('going back to the folder whose rows are still shown ends the wait for the one that was left again', () => {
    const { store, asked, show, names } = setUp();
    show('work', '/a', 'here');
    store.load('work', '/b');
    store.load('work', '/a');
    expect(store.loading()).toBe(false);
    asked[1]!.answer.next(rows('there'));
    expect(names()).toEqual(['here']);
    asked[2]!.answer.next(rows('here', 'new'));
    expect(store.refreshing()).toBe(false);
    expect(names()).toEqual(['here', 'new']);
  });

  it('a refresh that was under way when the folder was left leaves no sign on the next one', () => {
    const { store, show, asked } = setUp();
    show('work', '/a', 'here');
    store.load('work', '/a');
    store.load('work', '/b');
    asked.at(-1)!.answer.next(rows('there'));
    expect(store.refreshing()).toBe(false);
  });

  it('of two answers about the open folder, the one asked for last stands', () => {
    const { store, asked, names } = setUp();
    store.load('work', '/a');
    store.load('work', '/a');
    asked[1]!.answer.next(rows('new'));
    asked[0]!.answer.next(rows('old'));
    expect(names()).toEqual(['new']);
  });

  it('a slow refresh still lands when the next one was already asked for', () => {
    const { store, asked, names } = setUp();
    store.load('work', '/a');
    store.load('work', '/a');
    asked[0]!.answer.next(rows('first'));
    expect(names()).toEqual(['first']);
  });

  it('the tree still learns of a late listing of its own space, and of no other space\'s', () => {
    const { store, asked } = setUp();
    const told: string[] = [];
    store.listed.subscribe(({ path }) => told.push(path));
    store.listingFailed.subscribe(({ path }) => told.push(`failed ${path}`));
    for (const path of ['/a', '/b', '/c']) store.load('work', path);
    asked[0]!.answer.next(rows());
    asked[1]!.answer.error({ status: 500 });
    store.load('other', '/');
    asked[2]!.answer.next(rows());
    expect(told).toEqual(['/a', 'failed /b']);
  });

  it.each<[string, (s: FileListingStore) => void]>([
    ['a new folder', s => s.createDir('work', '/a/new', '/a')],
    ['a move', s => s.move('work', '/a/x', '/a/y', '/a')],
    ['a delete', s => s.remove('work', '/a/x', '/a')],
  ])('%s stored after its folder was left does not list that folder again', (_what, act) => {
    const { store, asked, write } = setUp();
    store.load('work', '/a');
    act(store);
    store.load('work', '/b');
    write.next({});
    expect(asked.map(a => a.place)).toEqual(['work:/a', 'work:/b']);
  });
});
