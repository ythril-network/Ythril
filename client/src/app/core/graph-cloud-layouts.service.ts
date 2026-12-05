/**
 * Where the Graph tab keeps its laid-out clouds, and the layouts it has running (Q-1075): the one place that owns the layout cache's privacy
 * contract (`graph-cloud/layout-cache.ts`: the page that mounts the cache calls `clear()` on logout and `delete(scope)` when a space or view
 * drops from what the reader may read, and aborts its running layouts first).
 *
 * - `store()` answers the one store every cloud of the session is laid out with: the browser's IndexedDB store unless a test provides another
 *   ({@link GRAPH_CLOUD_LAYOUT_STORE}). It is made on first use, from a lazily loaded chunk, so the sign-out path that injects this service
 *   pulls neither the layout engine nor IndexedDB into the app's first load.
 * - `begin(scope)` registers a layout the tab starts and hands back its controller, whose signal the tab passes to `layoutCloud`; `end` drops it.
 * - `clear()` aborts every running layout, then empties the store. `AuthService` calls it on `logout()`, on a sign-out another tab made (its
 *   `storage` event) and on every sign-in but the silent refresh of a held session. `forget(scope)` aborts that scope's layouts, then deletes its stored
 *   layout; `lost(scope)` is its fire-and-forget form. The tab calls it when the server refuses that scope's cloud, `ViewsStore` when a view is
 *   deleted, renamed away or no longer listed, and `spacesRead` (fed by every spaces list the app reads) for a space that left the list.
 *
 * What it prevents: a layout of a space the reader may no longer see staying in a shared browser after sign-out (in any tab) or after losing
 * access, and a layout still running when the store is emptied writing its record digests back afterwards. The abort comes first inside `clear`
 * and `forget`, so no caller can empty the store and leave a layout running; the store's `generation` drops a write that was already past the
 * abort. A store that failed to open is not kept as a failure: the next use asks for it again.
 */
import { Injectable, InjectionToken, inject } from '@angular/core';
import type { LayoutRunner, LayoutStore } from './graph-cloud/layout-cache';

export type LayoutStoreFactory = () => Promise<LayoutStore>;

/** Makes the store the Graph tab lays out with. Default: the browser's IndexedDB store. */
export const GRAPH_CLOUD_LAYOUT_STORE = new InjectionToken<LayoutStoreFactory>('graph cloud layout store', {
  providedIn: 'root',
  factory: () => async () => (await import('./graph-cloud/layout-cache')).indexedDbLayoutStore(),
});

/** Runs the Graph tab's layouts. Default (undefined): `layoutCloud`'s own, a Web Worker with its main-thread fallback. */
export const GRAPH_CLOUD_LAYOUT_RUNNER = new InjectionToken<LayoutRunner | undefined>('graph cloud layout runner', {
  providedIn: 'root',
  factory: () => undefined,
});

/** The reason a running layout is aborted with when the reader signs out or loses the scope. */
const abortReason = (why: string): DOMException => new DOMException(why, 'AbortError');

@Injectable({ providedIn: 'root' })
export class GraphCloudLayouts {
  private readonly makeStore = inject(GRAPH_CLOUD_LAYOUT_STORE);
  private made: Promise<LayoutStore> | null = null;
  private readonly running = new Map<AbortController, string>();

  /** The spaces the reader could read in the last list the app read; null before the first. */
  private readable: ReadonlySet<string> | null = null;

  /** The store every cloud of the session is laid out with, made once; a store that failed to open is asked for again on the next use. */
  store(): Promise<LayoutStore> {
    if (this.made) return this.made;
    const made = new Promise<LayoutStore>((resolve) => { resolve(this.makeStore()); });
    this.made = made;
    made.catch(() => { if (this.made === made) this.made = null; });
    return made;
  }

  /** A layout of `scope` starts: its controller, to abort it with. */
  begin(scope: string): AbortController {
    const run = new AbortController();
    this.running.set(run, scope);
    return run;
  }

  /** The layout ended, whichever way: a later clear has nothing of it to abort. */
  end(run: AbortController): void {
    this.running.delete(run);
  }

  /** Sign-out: abort every running layout, then empty the store. The spaces the last reader could read are forgotten too: the next list is the next reader's, compared with nothing. */
  async clear(): Promise<void> {
    this.abortWhere(() => true, 'signed out');
    this.readable = null;
    await (await this.store()).clear();
  }

  /** `scope` is no longer readable: abort its running layouts, then delete its stored layout. */
  async forget(scope: string): Promise<void> {
    this.abortWhere((s) => s === scope, `no longer allowed to read ${scope}`);
    await (await this.store()).delete(scope);
  }

  /** `scope` is gone or no longer readable, and nobody awaits the deletion: {@link forget}, its failure left to the store's own retry. */
  lost(scope: string): void {
    this.forget(scope).catch(() => undefined);
  }

  /** The spaces the reader can read now (each answer of the spaces list): one that was in the list before and is not now loses its layout. */
  spacesRead(ids: readonly string[]): void {
    const now = new Set(ids), before = this.readable;
    this.readable = now;
    if (!before) return;
    for (const gone of before) if (!now.has(gone)) this.lost(gone);
  }

  private abortWhere(match: (scope: string) => boolean, why: string): void {
    for (const [run, scope] of [...this.running]) {
      if (!match(scope)) continue;
      run.abort(abortReason(why));
      this.running.delete(run);
    }
  }
}
