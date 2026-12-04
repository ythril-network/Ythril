/**
 * An in-memory layout store for the client unit tests: it keeps layouts like the IndexedDB one, and notes each `clear` and `delete` with which
 * of the `watched` running layouts were already aborted when the call arrived, so a spec reads the order the privacy contract asks for.
 */
import type { LayoutStore, StoredLayout } from './layout-cache';

export class RecordingLayoutStore implements LayoutStore {
  generation = 0;
  readonly calls: Array<{ call: string; abortedAtCall: boolean[] }> = [];
  readonly kept = new Map<string, StoredLayout>();
  watched: AbortController[] = [];
  private note(call: string): void { this.calls.push({ call, abortedAtCall: this.watched.map((c) => c.signal.aborted) }); }
  async get(scope: string): Promise<StoredLayout | undefined> { return this.kept.get(scope); }
  async put(scope: string, layout: StoredLayout): Promise<void> { this.kept.set(scope, layout); }
  async delete(scope: string): Promise<void> { this.generation++; this.kept.delete(scope); this.note(`delete:${scope}`); }
  async clear(): Promise<void> { this.generation++; this.kept.clear(); this.note('clear'); }
}
