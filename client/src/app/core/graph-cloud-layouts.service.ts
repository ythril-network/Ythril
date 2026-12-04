/**
 * The Graph tab's layout store and its running layouts (Q-1075): stub, built in the next commit.
 */
import { Injectable, InjectionToken } from '@angular/core';
import type { LayoutRunner, LayoutStore } from './graph-cloud/layout-cache';

export type LayoutStoreFactory = () => Promise<LayoutStore>;

export const GRAPH_CLOUD_LAYOUT_RUNNER = new InjectionToken<LayoutRunner | undefined>('graph cloud layout runner', {
  providedIn: 'root',
  factory: () => undefined,
});

export const GRAPH_CLOUD_LAYOUT_STORE = new InjectionToken<LayoutStoreFactory>('graph cloud layout store', {
  providedIn: 'root',
  factory: () => async () => (await import('./graph-cloud/layout-cache')).indexedDbLayoutStore(),
});

@Injectable({ providedIn: 'root' })
export class GraphCloudLayouts {
  store(): Promise<LayoutStore> {
    return Promise.reject(new Error('not built'));
  }

  begin(_scope: string): AbortController {
    return new AbortController();
  }

  end(_run: AbortController): void {
    // stub
  }

  clear(): Promise<void> {
    return Promise.resolve();
  }

  forget(_scope: string): Promise<void> {
    return Promise.resolve();
  }
}
