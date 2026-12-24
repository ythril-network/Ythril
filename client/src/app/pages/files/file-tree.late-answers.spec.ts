/**
 * The folder tree shows the folders of the space it was last asked for, and no folder waits for ever (Q-1157, Q-1160).
 *
 * ## What went wrong
 *
 * - The listing of a space's top folders was put on screen whenever it came. An answer for a space that was left replaced the tree of the
 *   one on screen, a late failure put its reason there, and until the new answer came the old space's folders stood there (Q-1157).
 * - The tree remembered one waiting folder. A second folder clicked before the first was answered left the first with its loading sign for
 *   good (Q-1160).
 *
 * ## The rule
 *
 * Only the newest listing of the top folders counts, and a change of space empties the tree at once and says that it loads. Every folder
 * that was clicked waits until its own listing is answered or fails, in whatever order the answers come.
 */
import { TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Subject } from 'rxjs';
import type { FileEntry } from '../../core/api.types';
import { FilesApi } from '../../core/files-api.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { FileTreeComponent } from './file-tree.component';
import { FileTreeStore } from './file-tree.store';

const folders = (...names: string[]): FileEntry[] =>
  names.map(name => ({ name, isDirectory: true, isFile: false, size: 0, modified: '' }));

/** The store over a server whose listings are answered by hand, late and in any order. */
function mount() {
  const asked: { space: string; path: string; answer: Subject<{ entries: FileEntry[] }> }[] = [];
  const listFiles = (space: string, path: string) => {
    const answer = new Subject<{ entries: FileEntry[] }>();
    asked.push({ space, path, answer });
    return answer;
  };
  TestBed.configureTestingModule({ imports: [getTranslocoModule()], providers: [FileTreeStore, { provide: FilesApi, useValue: { listFiles } }] });
  const store = TestBed.inject(FileTreeStore);
  const request = (n: number) => {
    const { answer } = asked[n] ?? (() => { throw new Error(`only ${asked.length} listings were asked for`); })();
    return {
      answers: (...names: string[]): void => { answer.next({ entries: folders(...names) }); answer.complete(); },
      fails: (): void => answer.error({ status: 503, error: { error: 'the store is down' } }),
    };
  };
  return { store, asked, request, names: () => store.treeRoot().map(n => n.name) };
}

beforeEach(() => TestBed.resetTestingModule());

describe('the top folders after a change of space', () => {
  it('are those of the new space, also when the answer for the one that was left comes last', () => {
    const { store, request, names } = mount();
    store.loadRoot('a');
    store.loadRoot('b');
    request(1).answers('of-b');
    request(0).answers('of-a');
    expect(names()).toEqual(['of-b']);
  });

  it('are those of the newest request when the person goes from a space to another and back', () => {
    const { store, request, names } = mount();
    store.loadRoot('a');
    store.loadRoot('b');
    store.loadRoot('a');
    request(2).answers('new');
    request(0).answers('old');
    request(1).answers('of-b');
    expect(names()).toEqual(['new']);
  });

  it('stand without a reason when the listing of the space that was left fails late', () => {
    const { store, request, names } = mount();
    store.loadRoot('a');
    store.loadRoot('b');
    request(1).answers('of-b');
    request(0).fails();
    expect(store.rootError()).toBeNull();
    expect(names()).toEqual(['of-b']);
  });

  it('are gone from the screen at once, before the new space is answered, and when it fails', () => {
    const { store, request, names } = mount();
    store.loadRoot('a');
    request(0).answers('of-a');
    store.loadRoot('b');
    expect(names()).toEqual([]);
    request(1).fails();
    expect(names()).toEqual([]);
    expect(store.rootError()).toBeTruthy();
  });

  it('stay while the same space is listed again', () => {
    const { store, request, names } = mount();
    store.loadRoot('a');
    request(0).answers('one');
    store.loadRoot('a');
    expect(names()).toEqual(['one']);
    request(1).answers('one', 'two');
    expect(names()).toEqual(['one', 'two']);
  });
});

it('a folder made while the top folders are still being listed stays in the tree when the older listing comes late', () => {
  const { store, asked, request, names } = mount();
  store.loadRoot('a');
  store.reloadParent('a', '/');
  request(1).answers('old', 'made');
  if (asked[0]!.answer.observed) request(0).answers('old');
  expect(names()).toEqual(['old', 'made']);
});

describe('the tree says that it loads', () => {
  /** `rootLoading`: the signal of the store, and the input of the view that shows it. */
  const loading = (store: FileTreeStore): unknown => (store as unknown as { rootLoading?: () => boolean }).rootLoading?.();

  it('from the first listing of a space until it is answered or fails', () => {
    const { store, request } = mount();
    store.loadRoot('a');
    expect(loading(store)).toBe(true);
    request(0).answers('of-a');
    expect(loading(store)).toBe(false);
    store.loadRoot('b');
    expect(loading(store)).toBe(true);
    request(1).fails();
    expect(loading(store)).toBe(false);
  });

  it('in words, where an empty tree would read as a space without folders', () => {
    mount();
    const fixture = TestBed.createComponent(FileTreeComponent);
    fixture.componentRef.setInput('nodes', []);
    fixture.componentRef.setInput('rootLoading', true);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).toContain('files.tree.loading');
    fixture.componentRef.setInput('rootLoading', false);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('files.tree.loading');
  });
});

describe('two folders clicked one after the other', () => {
  /** Both wait for a listing that the file list beside the tree has asked for. */
  function clicked() {
    const { store, request } = mount();
    store.loadRoot('a');
    request(0).answers('first', 'second');
    const [first, second] = store.treeRoot();
    store.awaitFrom(first!);
    store.awaitFrom(second!);
    return { store, first: first!, second: second! };
  }

  it.each([{ order: ['/first', '/second'] }, { order: ['/second', '/first'] }])('both open, answered in the order $order', ({ order }) => {
    const { store, first, second } = clicked();
    for (const path of order) store.fillFrom(path, folders(`in${path.slice(1)}`));
    for (const node of [first, second]) {
      expect(node).toMatchObject({ loading: false, expanded: true, error: null });
      expect(node.children?.map(n => n.name)).toEqual([`in${node.name}`]);
    }
  });

  it('the one whose listing fails says why, and the other one opens', () => {
    const { store, first, second } = clicked();
    store.failFrom('/first', 'the store is down');
    store.fillFrom('/second', []);
    expect(first).toMatchObject({ loading: false, expanded: false, error: 'the store is down' });
    expect(second).toMatchObject({ loading: false, expanded: true, error: null });
  });

  it('a listing of a folder that no longer waits changes nothing: it stays closed when it was closed', () => {
    const { store, first } = clicked();
    store.fillFrom('/first', folders('kid'));
    store.toggle(first, 'a');
    store.fillFrom('/first', folders('kid', 'other'));
    expect(first.expanded).toBe(false);
    expect(first.children?.map(n => n.name)).toEqual(['kid']);
  });

  it('nothing waits any more after a change of space: the new space\'s folder of the same name stays closed', () => {
    const { store } = mount();
    store.loadRoot('a');
    const waiting = { name: 'docs', path: '/docs', expanded: false, loading: false, children: null, error: null };
    store.awaitFrom(waiting);
    store.loadRoot('b');
    store.fillFrom('/docs', folders('of-b'));
    expect(waiting.children).toBeNull();
  });
});
