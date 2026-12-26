/**
 * The Brain page's read of the open space's meta: its types, their fields and its validation, which the forms and the Data model tab take from
 * `BrainStore.spaceMeta`. The page asks for it when a space is opened, when a view is opened (which has none), and when the open space was saved in
 * its settings.
 *
 * - `BrainStore.spaceMeta` is never another space's than the open one's: what was read of the space that was left goes at once. The same space read
 *   again keeps what it has until the new answer comes.
 * - Only the last read counts: the next one gives up the one before it, whichever space that was for.
 * - `failed` is true only when the last read failed, not while it is still out.
 *
 * What it prevents: forms that offer the types and fields of another space, or of the same space before it was changed, and a details panel that says
 * the schema could not be read when nothing failed (Q-1121).
 */
import { signal } from '@angular/core';
import { Subscription } from 'rxjs';
import type { SpaceMetaResponse } from '../../core/api.types';
import type { SpacesApi } from '../../core/spaces-api.service';
import type { BrainStore } from './brain-store.service';

export class BrainSpaceMeta {
  readonly failed = signal(false);
  private last = Subscription.EMPTY;

  constructor(private readonly spacesApi: SpacesApi, private readonly store: BrainStore) {}

  /** Reads the meta of `spaceId`, the space that is open now; null when a view is. */
  read(spaceId: string | null): void {
    this.last.unsubscribe();
    if (!spaceId || this.store.spaceMeta()?.spaceId !== spaceId) this.store.spaceMeta.set(null);
    this.failed.set(false);
    if (!spaceId) return;
    const ended = (meta: SpaceMetaResponse | null): void => {
      this.store.spaceMeta.set(meta);
      this.failed.set(meta === null);
    };
    this.last = this.spacesApi.getSpaceMeta(spaceId).subscribe({ next: ended, error: () => ended(null) });
  }
}
