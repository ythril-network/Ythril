/**
 * What a space's storage figure is made of, and what happens at its limit: one line beneath each bar that shows the figure (Q-982).
 *
 * The figure counts files, records, unfinished uploads and vectors still to be computed. A space that is full is emptied by deleting what fills it, so
 * the line names each part that takes room; a part that takes none is left out. From nine tenths of the limit on it says that saves will be refused, and
 * at the limit that they are. The server warns at the same share (`quota/room-level.ts`).
 *
 * A figure that lacks a part (a folder that cannot be read, a database that did not answer) says so here, with the reasons; whoever shows the figure
 * itself writes it as "at least" ({@link isAtLeast}). Without that a space nobody could measure looks like an empty one.
 *
 * Usage:  <app-space-storage-detail [space]="space"/>
 */
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { Space } from '../core/api.types';
import { PhIconComponent } from './ph-icon.component';

/** Is the space's figure only the least it holds? */
export const isAtLeast = (space: Space): boolean => (space.usageIncomplete?.length ?? 0) > 0;

/** From which share of its limit on a space is called nearly full. */
const NEARLY_FULL = 0.9;
const MIB_PER_GIB = 1024;
/** Below this the two decimals of a GiB would read as nothing. */
const SMALLEST_IN_GIB = 0.01;

/** A size in GiB as text: two decimals, and whole MiB where those would read as nothing. */
function sizeText(gib: number): string {
  if (gib >= SMALLEST_IN_GIB) return `${gib.toFixed(2)} GiB`;
  const mib = gib * MIB_PER_GIB;
  return mib < 1 ? '< 1 MiB' : `${Math.round(mib)} MiB`;
}

@Component({
  selector: 'app-space-storage-detail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, PhIconComponent],
  styles: [`
    .floor { display: inline-flex; align-items: center; gap: 4px; margin-top: 2px; font-size: 11px; color: var(--warning); cursor: help; }
    .parts { display: flex; flex-wrap: wrap; gap: 0 10px; margin-top: 2px; font-size: 11px; color: var(--text-muted); }
    .part { white-space: nowrap; font-variant-numeric: tabular-nums; }
    .notice { margin-top: 4px; font-size: 12px; color: var(--warning); }
    .notice.full { color: var(--error); }
  `],
  template: `
    @if (reasons(); as why) {
      <div class="floor" [title]="why"><ph-icon name="warning" [size]="12"/>{{ 'storageDetail.incomplete' | transloco }}</div>
    }
    @if (parts().length > 0) {
      <div class="parts">
        @for (part of parts(); track part.key) { <span class="part">{{ part.key | transloco }} {{ part.size }}</span> }
      </div>
    }
    @if (notice(); as key) {
      <div class="notice" role="status" [class.full]="key === 'storageDetail.full'">{{ key | transloco }}</div>
    }
  `,
})
export class SpaceStorageDetailComponent {
  readonly space = input.required<Space>();

  /** Why the figure lacks a part, in the server's words; empty when it is whole. */
  protected readonly reasons = computed(() => this.space().usageIncomplete?.join('; ') ?? '');

  protected readonly parts = computed(() => {
    const { usageFilesGiB, usageRecordsGiB, usageUploadsGiB, usagePendingGiB } = this.space();
    return [
      { key: 'storageDetail.files', gib: usageFilesGiB },
      { key: 'storageDetail.records', gib: usageRecordsGiB },
      { key: 'storageDetail.uploads', gib: usageUploadsGiB },
      { key: 'storageDetail.pending', gib: usagePendingGiB },
    ].flatMap(({ key, gib }) => (gib ? [{ key, size: sizeText(gib) }] : []));
  });

  protected readonly notice = computed(() => {
    const { usageGiB, maxGiB } = this.space();
    if (!maxGiB || usageGiB === undefined) return null;
    if (usageGiB >= maxGiB) return 'storageDetail.full';
    return usageGiB >= maxGiB * NEARLY_FULL ? 'storageDetail.nearlyFull' : null;
  });
}
