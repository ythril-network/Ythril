/**
 * What the Settings popup does with the answer of a save that changed a usual unit (Q-1005, rest; bundle-392, A8).
 *
 * ## The rule
 *
 * - A save that is accepted and leaves records out of the new bounds (`convert.unitStamps[i].outOfBounds`, or the `unit_stamp_leaves_bounds`
 *   warning) does NOT close the dialog: the person would never read the number. It stays on the Schema tab with the type selected, keeps the rows
 *   in `state.unitStamps` (the editor shows them under the field), and swaps Save for Done like every other save that has something left to read.
 * - A stamp that leaves nothing out of bounds closes the dialog as before.
 * - A save refused as `usual_unit_not_comparable` says it in the client's words for that code, not in the server's sentence.
 *
 * ## Seen red
 *
 * Red on a4ebd61bc: the popup closes on every accepted plain save, keeps no `unitStamps`, and shows the server's own sentence for the refusal.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect } from 'vitest';
import { of, throwError } from 'rxjs';
import { SpacesApi } from '../../core/spaces-api.service';
import { NetworksApi } from '../../core/networks-api.service';
import { SchemaApi } from '../../core/schema-api.service';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import type { Space } from '../../core/api.types';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { SpaceSettingsPopupComponent } from './space-settings-popup.component';
import { SpaceSettingsState } from './space-settings-state.service';
import { SpacesStore } from './spaces-store.service';

const EN: Record<string, string> = JSON.parse(readFileSync(resolve(__dirname, '../../../../public/assets/i18n/en.json'), 'utf8'));
const space = (): Space => ({ id: 'work', label: 'Work', maxGiB: 10, networks: [] }) as Space;
const LAYERS_EMPTY = { spaceId: 'work', own: {}, layers: [], precedence: [], clashes: [] };

function mountPopup(updateSpace: () => unknown) {
  TestBed.resetTestingModule();
  const api = {
    listSpaces: () => of({ spaces: [space()] }), getActivity: () => of({ spaces: [] }), updateSpace,
    getSchema: () => of({ meta: {} }), listSchemaLibrary: () => of({ entries: [] }),
    getSchemaLayers: () => of(LAYERS_EMPTY), getSpaceStats: () => of({ spaceId: 'work', facts: 0, entities: 0, edges: 0, chrono: 0, files: 0 }),
  };
  TestBed.configureTestingModule({
    imports: [SpaceSettingsPopupComponent, getTranslocoModule({ translation: { en: EN } })],
    providers: [
      SpaceSettingsState, SpacesStore,
      { provide: SpacesApi, useValue: api }, { provide: NetworksApi, useValue: api }, { provide: SchemaApi, useValue: api },
      { provide: ToastService, useValue: { show: () => {}, error: () => {}, success: () => {} } },
      { provide: ConfirmDialogService, useValue: { confirm: () => Promise.resolve(true) } },
    ],
  });
  const f = TestBed.createComponent(SpaceSettingsPopupComponent);
  f.detectChanges();
  f.componentInstance.state.openSettings(space());
  f.componentInstance.state.stForm.purpose = 'a changed purpose';   // something to save
  f.detectChanges();
  return f;
}

const stamp = { kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', records: 412, counted: 'all' };
const answer = (outOfBounds?: { records: number; counted: string }) => ({
  space: space(), convert: { state: 'started', types: [{ kind: 'entity', type: 'Product' }], unitStamps: [{ ...stamp, ...(outOfBounds ? { outOfBounds } : {}) }] },
  ...(outOfBounds && outOfBounds.records > 0 ? { warnings: [{ code: 'unit_stamp_leaves_bounds', kind: 'entity', type: 'Product', property: 'weight', ...outOfBounds }] } : {}),
});

describe('a save that changed a usual unit', () => {
  it('stays open when it leaves records out of the new bounds, with the rows kept and the type selected', () => {
    const f = mountPopup(() => of(answer({ records: 3, counted: 'all' })));
    f.componentInstance.saveSettings();
    f.detectChanges();
    const state = f.componentInstance.state;
    expect(state.settingsSpace(), 'the dialog closed before the 3 records were read').not.toBeNull();
    expect(state.unitStamps()).toEqual([{ ...stamp, outOfBounds: { records: 3, counted: 'all' } }]);
    expect(state.settingsTab()).toBe('schema');
    expect(state.settingsSubmitted()).toBe(true);
  });

  it('stays open on a count that could not be made, and says so (bundle-392 E1f: the server answers counted unknown, no number)', () => {
    const f = mountPopup(() => of({
      space: space(),
      convert: { state: 'started', types: [], unitStamps: [{ kind: 'entity', type: 'Product', property: 'weight', from: 'kg', to: 'g', counted: 'unknown', outOfBounds: { counted: 'unknown' } }] },
    }));
    f.componentInstance.saveSettings();
    f.detectChanges();
    const state = f.componentInstance.state;
    expect(state.settingsSpace(), 'the dialog closed on a count it could not make').not.toBeNull();
    expect(state.unitStamps()).toHaveLength(1);
    expect(state.settingsTab()).toBe('schema');
  });

  it('says the number where it is when the type is not on the tab: a notice, not a silent open tab (lens sweep A, S-A2)', () => {
    // `getSchema` of this mount answers no types, so the type of the stamp is not loaded after the save.
    const f = mountPopup(() => of(answer({ records: 3, counted: 'all' })));
    f.componentInstance.saveSettings();
    f.detectChanges();
    const state = f.componentInstance.state;
    expect(state.schTypeSchemas['entity']?.['Product']).toBeUndefined();
    expect(state.settingsNotice()).toBe('3 Product records now lie outside the bounds of weight, read in g; they are kept as they are.');
  });

  it('closes as before when no record leaves its bounds', () => {
    const f = mountPopup(() => of(answer({ records: 0, counted: 'all' })));
    f.componentInstance.saveSettings();
    f.detectChanges();
    expect(f.componentInstance.state.settingsSpace()).toBeNull();
  });

  it('says a unit of another kind in the client\'s words, not the server\'s sentence', () => {
    const raw = 'kg is a mass and cannot be compared with m. Use a length unit such as m, km or [ft_i].';
    const f = mountPopup(() => throwError(() => ({ status: 400, error: { error: raw, code: 'usual_unit_not_comparable' } })));
    f.componentInstance.saveSettings();
    f.detectChanges();
    const said = f.componentInstance.state.settingsError();
    expect(said).toBe('The new usual unit does not compare with the one the values are stored in.');
    expect(said).not.toContain('cannot be compared');
  });
});
