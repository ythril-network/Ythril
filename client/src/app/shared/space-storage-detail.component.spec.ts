/**
 * What stands beneath a space's storage bar: the parts of its figure, and what happens at its limit (Q-982).
 *
 * The rules it holds:
 *
 *  - A limit refuses saves, so the bar has to say so before and when it does. The bar alone is a colour, and a figure that is mostly records looked like a
 *    figure of files, so nobody could tell what to delete.
 *  - A figure that lacks a part says so, with the reason, beneath every bar. Without it a space whose records could not be measured looks nearly empty.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { getTranslocoModule } from '../testing/transloco-testing';
import type { Space } from '../core/api.types';
import { SpaceStorageDetailComponent } from './space-storage-detail.component';

function shown(over: Partial<Space>): { text: string; notice: string | null; floor: { text: string; reasons: string | null } | null } {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [SpaceStorageDetailComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(SpaceStorageDetailComponent);
  fixture.componentRef.setInput('space', { id: 's', label: 'S', ...over } as Space);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const floor = el.querySelector('.floor');
  return {
    text: (el.textContent ?? '').replace(/\s+/g, ' ').trim(),
    notice: el.querySelector('[role="status"]')?.textContent?.trim() ?? null,
    floor: floor && { text: floor.textContent?.trim() ?? '', reasons: floor.getAttribute('title') },
  };
}

const PARTS = { usageFilesGiB: 1.25, usageRecordsGiB: 2, usageUploadsGiB: 0, usagePendingGiB: 0.5 };

describe('SpaceStorageDetailComponent', () => {
  it('names each part that takes room, with its size, and none that takes nothing', () => {
    const { text } = shown({ usageGiB: 3.75, ...PARTS });
    expect(text).toMatch(/storageDetail\.files 1\.25 GiB/);
    expect(text).toMatch(/storageDetail\.records 2\.00 GiB/);
    expect(text).toMatch(/storageDetail\.pending 0\.50 GiB/);
    expect(text).not.toContain('storageDetail.uploads');
  });

  it('a part below a hundredth of a GiB is shown in MiB, never as nothing', () => {
    expect(shown({ usageGiB: 0.002, usageRecordsGiB: 0.002 }).text).toMatch(/storageDetail\.records 2 MiB/);
  });

  it.each([
    { what: 'without a limit', over: { usageGiB: 500 }, notice: null },
    { what: 'with room', over: { usageGiB: 8.9, maxGiB: 10 }, notice: null },
    { what: 'from nine tenths on', over: { usageGiB: 9, maxGiB: 10 }, notice: 'storageDetail.nearlyFull' },
    { what: 'at the limit', over: { usageGiB: 10, maxGiB: 10 }, notice: 'storageDetail.full' },
    { what: 'above the limit', over: { usageGiB: 12, maxGiB: 10 }, notice: 'storageDetail.full' },
  ])('$what it says $notice', ({ over, notice }) => {
    expect(shown(over).notice).toBe(notice);
  });

  it('a figure that lacks a part says so with every reason, and a whole one does not', () => {
    const { floor } = shown({ usageGiB: 1.25, usageFilesGiB: 1.25, usageIncomplete: ['records: not measured', 'uploads: EACCES'] });
    expect(floor).toEqual({ text: 'storageDetail.incomplete', reasons: 'records: not measured; uploads: EACCES' });
    expect(shown({ usageGiB: 3.75, ...PARTS }).floor).toBeNull();
    expect(shown({ usageGiB: 3.75, usageIncomplete: [] }).floor).toBeNull();
  });

  it('shows nothing at all for a space without a figure', () => {
    expect(shown({}).text).toBe('');
  });
});
