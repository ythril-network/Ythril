/**
 * EntitiesTabComponent: a refused delete always says something.
 *
 * A `409` has two meanings on this route. Without a `code` it says that something points at the entity (or that the cascade token is
 * stale), and the next step is the cascade dialog. With a `code` it names another reason, for example that the space is being deleted, and
 * no cascade settles that. Before this rule the tab asked for the list of what goes with the entity on every `409` and offered the cascade;
 * and when that list could not be read, the failure was thrown past the click, and the row stayed on screen with nothing said.
 */
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import type { Entity } from '../../core/api.types';
import type { CascadePreview } from '../../core/cascade-preview.types';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainApi } from '../../core/brain-api.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { BrainStore } from './brain-store.service';
import { EntityRefPicker } from './entity-ref-picker.service';
import { RecordDrawerState } from './record-drawer-state.service';
import { RecordListState } from './record-list-state.service';
import { EntitiesTabComponent } from './entities-tab.component';

const api = {
  listEntities: vi.fn(() => of({ entities: [] as Entity[] })),
  getEntitiesByIds: vi.fn(() => of({ entities: [] })),
  deleteEntity: vi.fn((_s: string, _id: string, _cascadeToken?: string) => of({})),
  cascadePreview: vi.fn((_s: string, id: string) => of(
    { entityId: id, removes: [{ type: 'edge', _id: 'x1', end: 'from' }], token: 'tok-1' } as CascadePreview)),
};
const confirmDialog = { confirm: vi.fn(async (_data: { title: string; message: string }) => true) };

/** What the server answers a write to a space whose deletion is under way. */
const beingDeleted = {
  status: 409,
  error: { error: 'space \'work\' is being deleted', code: 'space_being_deleted' },
};

function tab(): EntitiesTabComponent {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [
      EntitiesTabComponent,
      getTranslocoModule({ translation: { en: { 'networks.refusal.space_being_deleted': 'This space is going away.' } } }),
    ],
    providers: [
      provideRouter([]),
      RecordListState, BrainStore, EntityRefPicker, RecordDrawerState,
      { provide: BrainApi, useValue: api },
      { provide: ConfirmDialogService, useValue: confirmDialog },
    ],
  });
  const fixture = TestBed.createComponent(EntitiesTabComponent);
  fixture.componentRef.setInput('spaceId', 'work');
  fixture.detectChanges();
  fixture.componentInstance.store.entities.set([{ _id: 'e1' } as Entity]);
  return fixture.componentInstance;
}

/** The row is still there and the click ended in words, never in a thrown error. */
async function deleteAndRead(c: EntitiesTabComponent): Promise<string> {
  await expect(c.deleteEntity('e1')).resolves.toBeUndefined();
  expect(c.store.entities().map(e => e._id)).toEqual(['e1']);
  return c.recordList.deleteError();
}

beforeEach(() => {
  api.deleteEntity.mockReset();
  api.deleteEntity.mockReturnValue(of({}));
  api.cascadePreview.mockReset();
  api.cascadePreview.mockReturnValue(of(
    { entityId: 'e1', removes: [{ type: 'edge', _id: 'x1', end: 'from' }], token: 'tok-1' } as CascadePreview));
  confirmDialog.confirm.mockClear();
});

describe('EntitiesTabComponent, a refused delete', () => {
  it('a 409 with a code is worded in the reader\'s language, and no cascade is asked for', async () => {
    const c = tab();
    api.deleteEntity.mockReturnValueOnce(throwError(() => beingDeleted));

    expect(await deleteAndRead(c)).toBe('This space is going away.');
    expect(api.cascadePreview).not.toHaveBeenCalled();
    expect(confirmDialog.confirm).not.toHaveBeenCalled();
  });

  it('a code this client has no words for shows the server\'s own sentence', async () => {
    const c = tab();
    api.deleteEntity.mockReturnValueOnce(throwError(() => ({ status: 409, error: { error: 'Held for another reason.', code: 'a_later_code' } })));

    expect(await deleteAndRead(c)).toBe('Held for another reason.');
    expect(confirmDialog.confirm).not.toHaveBeenCalled();
  });

  it('a preview that fails is said, not swallowed', async () => {
    const c = tab();
    api.deleteEntity.mockReturnValueOnce(throwError(() => ({ status: 409, error: { error: 'has edges' } })));
    api.cascadePreview.mockReturnValueOnce(throwError(() => ({ status: 503, error: { error: 'The database does not answer.' } })));

    expect(await deleteAndRead(c)).toBe('The database does not answer.');
    expect(confirmDialog.confirm).not.toHaveBeenCalled();
  });

  it('a 409 without a code still opens the cascade dialog', async () => {
    const c = tab();
    api.deleteEntity.mockReturnValueOnce(throwError(() => ({ status: 409, error: { error: 'has edges' } })));

    await c.deleteEntity('e1');

    expect(confirmDialog.confirm).toHaveBeenCalledTimes(1);
    expect(api.deleteEntity).toHaveBeenLastCalledWith('work', 'e1', 'tok-1');
    expect(c.recordList.deleteError()).toBe('');
  });

  it('a stale cascade token asks again with the list the refusal carries', async () => {
    const c = tab();
    const fresh = { entityId: 'e1', removes: [{ type: 'edge', _id: 'x2', end: 'to' }], token: 'tok-2' } as CascadePreview;
    api.deleteEntity
      .mockReturnValueOnce(throwError(() => ({ status: 409, error: { error: 'has edges' } })))
      .mockReturnValueOnce(throwError(() => ({ status: 409, error: { error: 'the set changed', preview: fresh } })));

    await c.deleteEntity('e1');

    expect(api.cascadePreview).toHaveBeenCalledTimes(1);
    expect(confirmDialog.confirm).toHaveBeenCalledTimes(2);
    expect(api.deleteEntity).toHaveBeenLastCalledWith('work', 'e1', 'tok-2');
    expect(c.store.entities()).toEqual([]);
  });
});
