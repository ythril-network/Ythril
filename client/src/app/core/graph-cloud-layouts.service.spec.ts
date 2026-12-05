/**
 * The layout cache's privacy contract, wired (Q-1075, row B2 of the f48 decomposition; `layout-cache.ts` docblock): signing out calls the store's
 * `clear()`, and a space or view the reader can no longer read calls its `delete(scope)`, each after the layouts still running for it are
 * aborted, so a layout does not outlive the right to see its records on a shared machine.
 *
 * The store is an in-memory one that records, at the moment each of its calls arrives, which running layouts were already aborted.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { RecordingLayoutStore as RecordingStore } from './graph-cloud/recording-layout-store.fixture';
import { AuthService } from './auth.service';
import { removeStored } from './guarded-storage';
import { SpacesApi } from './spaces-api.service';
import { ViewsStore } from './views.store';
import { GRAPH_CLOUD_LAYOUT_STORE, GraphCloudLayouts, type LayoutStoreFactory } from './graph-cloud-layouts.service';
import type { LayoutStore } from './graph-cloud/layout-cache';
import { VIEW_LENS } from '../testing/personal-views';

function configure(store: RecordingStore): void {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), { provide: GRAPH_CLOUD_LAYOUT_STORE, useValue: async () => store }],
  });
}

/** Lets the promise chains of a fire-and-forget call settle. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

afterEach(() => { TestBed.resetTestingModule(); removeStored('local', 'ythril_token'); });

describe('the Graph tab layout store', () => {
  it('hands out the one store the factory makes', async () => {
    const store = new RecordingStore();
    configure(store);
    const layouts = TestBed.inject(GraphCloudLayouts);
    expect(await layouts.store()).toBe(store);
    expect(await layouts.store()).toBe(store);
  });

  it('clear() aborts every running layout first, then clears the store', async () => {
    const store = new RecordingStore();
    configure(store);
    const layouts = TestBed.inject(GraphCloudLayouts);
    const a = layouts.begin('work'), b = layouts.begin('@reading');
    store.watched = [a, b];
    await layouts.clear();
    expect(store.calls).toEqual([{ call: 'clear', abortedAtCall: [true, true] }]);
  });

  it('forget(scope) aborts the layouts of that scope first, then deletes it, and leaves the others running', async () => {
    const store = new RecordingStore();
    configure(store);
    const layouts = TestBed.inject(GraphCloudLayouts);
    const work = layouts.begin('work'), other = layouts.begin('home');
    store.watched = [work, other];
    await layouts.forget('work');
    expect(store.calls).toEqual([{ call: 'delete:work', abortedAtCall: [true, false] }]);
    expect(other.signal.aborted).toBe(false);
  });

  it('a layout that ended is not aborted by a later clear', async () => {
    const store = new RecordingStore();
    configure(store);
    const layouts = TestBed.inject(GraphCloudLayouts);
    const done = layouts.begin('work');
    layouts.end(done);
    store.watched = [done];
    await layouts.clear();
    expect(store.calls).toEqual([{ call: 'clear', abortedAtCall: [false] }]);
  });
});

describe('signing out', () => {
  it('logout() clears the layout store, after aborting a running layout', async () => {
    const store = new RecordingStore();
    configure(store);
    const layouts = TestBed.inject(GraphCloudLayouts);
    const running = layouts.begin('work');
    store.watched = [running];
    TestBed.inject(AuthService).logout();
    await settled();
    expect(store.calls).toEqual([{ call: 'clear', abortedAtCall: [true] }]);
  });
});

describe('a sign-out in another tab (Q-1075)', () => {
  const TOKEN_KEY = 'ythril_token';
  const removed = (key: string | null = TOKEN_KEY): StorageEvent => new StorageEvent('storage', { key, oldValue: key === null ? null : 'ythril_old', newValue: null });

  it('aborts a layout running here and empties the store when another tab removes the token', async () => {
    const store = new RecordingStore();
    configure(store);
    TestBed.inject(AuthService);
    const running = TestBed.inject(GraphCloudLayouts).begin('work');
    store.watched = [running];
    window.dispatchEvent(removed());
    await settled();
    expect(store.calls).toEqual([{ call: 'clear', abortedAtCall: [true] }]);
  });

  it('does the same when another tab clears the whole storage, and nothing for another key or for a token that was only replaced', async () => {
    const store = new RecordingStore();
    configure(store);
    TestBed.inject(AuthService);
    window.dispatchEvent(new StorageEvent('storage', { key: 'sidebar', oldValue: 'a', newValue: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: TOKEN_KEY, oldValue: 'ythril_a', newValue: 'ythril_b' }));
    await settled();
    expect(store.calls).toEqual([]);
    window.dispatchEvent(removed(null));
    await settled();
    expect(store.calls.map((c) => c.call)).toEqual(['clear']);
  });
});

describe('a sign-in after a session that ended without a sign-out (Q-1075)', () => {
  it('empties the layouts a person left, so the next person who signs in on this browser starts with none', async () => {
    const store = new RecordingStore();
    configure(store);
    store.kept.set('work', { revision: 'r', salt: 's', digests: ['d'], positions: new Float32Array(3) });
    TestBed.inject(AuthService).login('ythril_second');
    await settled();
    expect(store.calls.map((c) => c.call)).toEqual(['clear']);
    expect(store.kept.size).toBe(0);
  });

  it('empties them when a person signs in over a held session, by token or by OIDC: the layouts are the first person\'s', async () => {
    const store = new RecordingStore();
    configure(store);
    const auth = TestBed.inject(AuthService);
    auth.login('ythril_first');
    await settled();
    store.calls.length = 0;
    auth.login('ythril_second');
    await settled();
    expect(store.calls.map((c) => c.call)).toEqual(['clear']);
    store.calls.length = 0;
    auth.loginOidc('opaque-third', 'https://idp.example', 'cid', ['openid']);
    await settled();
    expect(store.calls.map((c) => c.call)).toEqual(['clear']);
  });

  it('leaves them for the silent refresh alone, which renews the same person\'s token', async () => {
    const store = new RecordingStore();
    configure(store);
    const auth = TestBed.inject(AuthService);
    auth.login('ythril_first');
    await settled();
    store.calls.length = 0;
    auth.loginOidc('opaque-refreshed', 'https://idp.example', 'cid', ['openid'], undefined, { silentRefresh: true });
    await settled();
    expect(store.calls).toEqual([]);
  });
});

describe('the readable spaces after a sign-out (Q-1075)', () => {
  const deleted = (store: RecordingStore): string[] => store.calls.map((c) => c.call).filter((c) => c.startsWith('delete:'));

  it('the next person\'s first spaces list is compared with nothing, so it deletes no layout of its own', async () => {
    const store = new RecordingStore();
    configure(store);
    const layouts = TestBed.inject(GraphCloudLayouts);
    layouts.spacesRead(['work', 'home']);
    await layouts.clear();
    layouts.spacesRead(['work']);
    await settled();
    expect(deleted(store)).toEqual([]);
  });
});

describe('a store that failed to open (Q-1075)', () => {
  it('is asked for again on the next use, and a store that opened is kept', async () => {
    const store = new RecordingStore();
    let asked = 0;
    const factory: LayoutStoreFactory = async (): Promise<LayoutStore> => { if (++asked === 1) throw new Error('IndexedDB is blocked'); return store; };
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting(), { provide: GRAPH_CLOUD_LAYOUT_STORE, useValue: factory }] });
    const layouts = TestBed.inject(GraphCloudLayouts);
    await expect(layouts.store()).rejects.toThrow('blocked');
    expect(await layouts.store()).toBe(store);
    expect(await layouts.store()).toBe(store);
    expect(asked).toBe(2);
  });
});

describe('a scope the reader lost, noticed where it is lost (Q-1075)', () => {
  function setup(): { store: RecordingStore; http: HttpTestingController } {
    const store = new RecordingStore();
    configure(store);
    return { store, http: TestBed.inject(HttpTestingController) };
  }
  const deleted = (store: RecordingStore): string[] => store.calls.map((c) => c.call).filter((c) => c.startsWith('delete:'));
  const spaceList = (...ids: string[]): { spaces: Array<{ id: string }> } => ({ spaces: ids.map((id) => ({ id })) });

  it("deletes a view's layout when the view is deleted, and its old name's when it is renamed", async () => {
    const { store, http } = setup();
    const views = TestBed.inject(ViewsStore);
    views.views.set([VIEW_LENS, { ...VIEW_LENS, id: '@other', name: 'other' }]);
    views.remove('@lens').subscribe();
    http.expectOne((r) => r.method === 'DELETE').flush(null);
    views.rename('@other', 'renamed').subscribe();
    http.expectOne((r) => r.method === 'PATCH').flush({ view: { ...VIEW_LENS, id: '@renamed', name: 'renamed' } });
    await settled();
    expect(deleted(store)).toEqual(['delete:@lens', 'delete:@other']);
  });

  it('keeps the layout of a view renamed to the same id, and of one a later list still holds', async () => {
    const { store, http } = setup();
    const views = TestBed.inject(ViewsStore);
    views.views.set([VIEW_LENS]);
    views.rename('@lens', 'Lens').subscribe();
    http.expectOne((r) => r.method === 'PATCH').flush({ view: { ...VIEW_LENS, name: 'Lens' } });
    await settled();
    expect(deleted(store)).toEqual([]);
  });

  it('deletes the layout of a view a later list no longer holds', async () => {
    const { store, http } = setup();
    const views = TestBed.inject(ViewsStore);
    views.load();
    http.expectOne('/api/views').flush({ views: [VIEW_LENS, { ...VIEW_LENS, id: '@other', name: 'other' }] });
    views.load();
    http.expectOne('/api/views').flush({ views: [VIEW_LENS] });
    await settled();
    expect(deleted(store)).toEqual(['delete:@other']);
  });

  it('deletes the layout of a space that drops from the readable spaces list, and of no space that stays', async () => {
    const { store, http } = setup();
    const spaces = TestBed.inject(SpacesApi);
    spaces.listSpaces().subscribe();
    http.expectOne('/api/spaces').flush(spaceList('work', 'home'));
    await settled();
    expect(deleted(store)).toEqual([]);
    spaces.listSpaces().subscribe();
    http.expectOne('/api/spaces').flush(spaceList('work'));
    await settled();
    expect(deleted(store)).toEqual(['delete:home']);
  });
});
