/**
 * Where the Graph tab keeps its laid-out clouds, and the layouts it has running (Q-1075): the one place that owns the layout cache's privacy
 * contract (`graph-cloud/layout-cache.ts`: the page that mounts the cache calls `clear()` on logout and `delete(scope)` when a space or view
 * drops from what the reader may read, and aborts its running layouts first).
 *
 * - `store()` answers the one store every cloud of the session is laid out with: the browser's IndexedDB store unless a test provides another
 *   ({@link GRAPH_CLOUD_LAYOUT_STORE}). It is made on first use, from a lazily loaded chunk, so the sign-out path that injects this service
 *   pulls neither the layout engine nor IndexedDB into the app's first load.
 * - `begin(scope)` registers a layout the tab starts and hands back its controller, whose signal the tab passes to `layoutCloud`; `end` drops it.
 * - `clear()` (called by `AuthService.logout`) aborts every running layout, then empties the store; `forget(scope)` (called by the tab when the
 *   server refuses that scope's cloud) aborts that scope's layouts, then deletes its stored layout.
 *
 * What it prevents: a layout of a space the reader may no longer see staying in a shared browser after sign-out or after losing access, and a
 * layout still running when the store is emptied writing its record digests back afterwards. The abort comes first inside `clear` and `forget`,
 * so no caller can empty the store and leave a layout running; the store's `generation` drops a write that was already past the abort.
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

  /** The store every cloud of the session is laid out with, made once. */
  store(): Promise<LayoutStore> {
    this.made ??= this.makeStore();
    return this.made;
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

  /** Sign-out: abort every running layout, then empty the store. */
  async clear(): Promise<void> {
    this.abortWhere(() => true, 'signed out');
    await (await this.store()).clear();
  }

  /** `scope` is no longer readable: abort its running layouts, then delete its stored layout. */
  async forget(scope: string): Promise<void> {
    this.abortWhere((s) => s === scope, `no longer allowed to read ${scope}`);
    await (await this.store()).delete(scope);
  }

  private abortWhere(match: (scope: string) => boolean, why: string): void {
    for (const [run, scope] of [...this.running]) {
      if (!match(scope)) continue;
      run.abort(abortReason(why));
      this.running.delete(run);
    }
  }
}
