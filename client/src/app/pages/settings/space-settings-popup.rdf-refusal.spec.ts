/**
 * Q-942 (verify finding L4.3): the Settings dialog's Save words the refusals of the RDF setting through the RDF family.
 *
 * Switching RDF names on with a base another space of this instance holds (`rdf_base_shared`) or one that nests with another's
 * (`rdf_base_nested`) is refused by the space PATCH. The dialog's Save used to word every refusal under `networks.refusal`, which has no
 * sentence for them, so the reader saw the server's English. Every other code keeps its words.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { of, throwError } from 'rxjs';
import { SpacesApi } from '../../core/spaces-api.service';
import { NetworksApi } from '../../core/networks-api.service';
import { SchemaApi } from '../../core/schema-api.service';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import type { Space } from '../../core/api.types';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { SpaceSettingsPopupComponent } from './space-settings-popup.component';
import { SpaceSettingsState, emptyTypeSchemaState } from './space-settings-state.service';
import { SpacesStore } from './spaces-store.service';

const EN: Record<string, string> = JSON.parse(readFileSync(resolve(__dirname, '../../../../public/assets/i18n/en.json'), 'utf8'));
const LAYERS_EMPTY = { spaceId: 'notes', own: {}, layers: [], precedence: [], clashes: [] };

function mount(refusal: unknown) {
  TestBed.resetTestingModule();
  const api = {
    listSpaces: () => of({ spaces: [] }), getActivity: () => of({ spaces: [] }), updateSpace: vi.fn(() => throwError(() => refusal)),
    listNetworks: () => of({ networks: [] }), getSchema: () => of({ meta: {} }), listSchemaLibrary: () => of({ entries: [] }),
    getSchemaLayers: () => of(LAYERS_EMPTY), getSpaceStats: () => of({ spaceId: 'notes', facts: 0, entities: 0, edges: 0, chrono: 0, files: 0 }),
  };
  TestBed.configureTestingModule({
    imports: [SpaceSettingsPopupComponent, getTranslocoModule({ translation: { en: EN } })],
    providers: [
      SpaceSettingsState, SpacesStore,
      { provide: SpacesApi, useValue: api }, { provide: NetworksApi, useValue: api }, { provide: SchemaApi, useValue: api },
      { provide: ToastService, useValue: { show: () => {}, error: () => {}, success: () => {}, info: () => {} } },
      { provide: ConfirmDialogService, useValue: { confirm: () => Promise.resolve(true) } },
    ],
  });
  const f = TestBed.createComponent(SpaceSettingsPopupComponent);
  f.detectChanges();
  const opened = { id: 'notes', label: 'Notes', maxGiB: 10 } as unknown as Space;
  TestBed.inject(SpacesStore).spaces.set([opened]);
  const state = f.componentInstance.state;
  state.openSettings(opened);
  f.detectChanges();
  return { f, state };
}

function save(refusal: unknown) {
  const { f, state } = mount(refusal);
  state.stForm.purpose = 'a changed purpose';
  state.rdfForm = { enabled: true, base: 'https://rdf.example.org/ld/other/', vocab: '' };
  f.componentInstance.saveSettings();
  f.detectChanges();
  return state.settingsError();
}

describe('the Settings dialog\'s Save words the RDF refusals in the RDF family', () => {
  it.each(['rdf_base_shared', 'rdf_base_nested'])('%s is the shipped sentence, never the server\'s English', (code) => {
    const english = 'Another space holds this base (server prose, English)';
    const shown = save({ status: 409, error: { error: english, code } });
    expect(shown).toBe(EN[`rdf.refusal.${code}`]);
    expect(shown).not.toContain('server prose');
  });

  it('a refusal that is not an RDF code keeps its own words', () => {
    expect(save({ status: 409, error: { error: 'x', code: 'space_being_wiped' } })).toBe(EN['networks.refusal.space_being_wiped']);
  });
});

describe('the switch-off refusal is an expected answer: worded from its causes, shown as advice and not as an error (final check V1)', () => {
  const english = 'RDF cannot be switched off while the space uses it: the type relations entity:Cat.subTypeOf are declared (remove them first)';
  const refusal = { status: 422, error: { error: english, code: 'rdf_switch_off_refused', causes: { declarations: ['entity:Cat.subTypeOf'], storedEdges: { sameAs: 2, differentFrom: 0 } } } };

  function switchOffSave() {
    const { f, state } = mount(refusal);
    state.schTypeSchemas = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }), Animal: emptyTypeSchemaState() } } as never;
    state.rdfForm = { enabled: false, base: 'https://rdf.example.org/ld/', vocab: '' };
    state.stForm.purpose = 'a changed purpose';
    f.componentInstance.saveSettings();
    f.detectChanges();
    return { f, state };
  }

  it('says each cause in the shipped words, with the other side of the relation from the draft, in the footer\'s info alert', () => {
    const { f, state } = switchOffSave();
    const advice = (f.nativeElement as HTMLElement).querySelector('[data-testid="rdf-switch-off-refusal"]');
    expect(advice, 'no advice shown').not.toBeNull();
    expect(advice!.classList.contains('alert-info')).toBe(true);
    const text = advice!.textContent ?? '';
    expect(text).toContain('Cat is a kind of Animal');
    expect(text).toContain('sameAs');
    expect(text).not.toContain('entity:Cat.subTypeOf');
    expect(text).not.toContain('RDF cannot be switched off while the space uses it:');
    expect(state.settingsError(), 'an expected answer is no error').toBe('');
    expect((f.nativeElement as HTMLElement).querySelector('.alert-error')).toBeNull();
  });

  it('a removed type that relations named says so in the footer, in the shipped words, until the dialog opens again', () => {
    const { f, state } = mount(refusal);
    state.schTypeSchemas = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }), Animal: emptyTypeSchemaState() } } as never;
    state.removeType('entity', 'Animal');
    f.detectChanges();
    const note = (f.nativeElement as HTMLElement).querySelector('[data-testid="relations-dropped"]');
    expect(note?.textContent).toContain('Animal was also removed from the relations of Cat');
    state.openSettings({ id: 'notes', label: 'Notes', maxGiB: 10 } as unknown as Space);
    f.detectChanges();
    expect((f.nativeElement as HTMLElement).querySelector('[data-testid="relations-dropped"]')).toBeNull();
  });

  it('puts the RDF switch back to the stored state, since the server kept RDF on (drive DR1)', () => {
    const { f, state } = mount(refusal);
    state.schTypeSchemas = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }), Animal: emptyTypeSchemaState() } } as never;
    state.rdfStored = { enabled: true, base: 'https://rdf.example.org/ld/' } as never;
    state.rdfForm = { enabled: false, base: 'https://rdf.example.org/ld/', vocab: '' };
    f.componentInstance.saveSettings();
    f.detectChanges();
    expect(state.rdfForm.enabled, 'the switch reads the stored state after the refusal').toBe(true);
  });

  it('is gone on the next Save, and a refusal that is an error still shows as one', () => {
    const { f, state } = switchOffSave();
    state.settingsAdvice.set('');
    f.detectChanges();
    expect((f.nativeElement as HTMLElement).querySelector('[data-testid="rdf-switch-off-refusal"]')).toBeNull();
    expect(save({ status: 409, error: { error: 'x', code: 'rdf_base_shared' } })).toBe(EN['rdf.refusal.rdf_base_shared']);
  });
});
