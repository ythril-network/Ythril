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
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { RecordingLayoutStore as RecordingStore } from './graph-cloud/recording-layout-store.fixture';
import { AuthService } from './auth.service';
import { GRAPH_CLOUD_LAYOUT_STORE, GraphCloudLayouts } from './graph-cloud-layouts.service';

function configure(store: RecordingStore): void {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), { provide: GRAPH_CLOUD_LAYOUT_STORE, useValue: async () => store }],
  });
}

/** Lets the promise chains of a fire-and-forget call settle. */
const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve));

afterEach(() => TestBed.resetTestingModule());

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
