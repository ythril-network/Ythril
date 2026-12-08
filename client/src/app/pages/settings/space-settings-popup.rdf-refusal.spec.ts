/**
 * Q-942 (verify finding L4.3): the Settings dialog's Save words the refusals of the RDF setting through the RDF family.
 *
 * Switching RDF names on with a base another space of this instance holds (`rdf_base_shared`) or one that nests with another's
 * (`rdf_base_nested`) is refused by the space PATCH. The dialog's Save used to word every refusal under `networks.refusal`, which has no
 * sentence for them, so the reader saw the server's English. Every other code keeps its words.
 *
 * Q-1069: switching RDF off is no refusal any longer, and switching it on answers a warning (`rdf_switched_on`): what was written while
 * off was not checked against RDF's rules. The dialog stays open on it, worded by the client, with a link that opens the Schema tab with
 * the stored-data check focused.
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
import { TranslocoService } from '@jsverse/transloco';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { SpaceSettingsPopupComponent } from './space-settings-popup.component';
import { SpaceSettingsState, emptyTypeSchemaState } from './space-settings-state.service';
import { SpacesStore } from './spaces-store.service';

const EN: Record<string, string> = JSON.parse(readFileSync(resolve(__dirname, '../../../../public/assets/i18n/en.json'), 'utf8'));
const LAYERS_EMPTY = { spaceId: 'notes', own: {}, layers: [], precedence: [], clashes: [] };
const BASE = 'https://rdf.example.org/ld/';

/** The dialog over space `notes`; its Save answers `answer` when one is given, else is refused with `refusal`. */
function mount(refusal: unknown, answer?: unknown, i18n: Parameters<typeof getTranslocoModule>[0] = { translation: { en: EN } }) {
  TestBed.resetTestingModule();
  const api = {
    listSpaces: () => of({ spaces: [] }), getActivity: () => of({ spaces: [] }),
    updateSpace: vi.fn(() => (answer !== undefined ? of(answer) : throwError(() => refusal))),
    listNetworks: () => of({ networks: [] }), getSchema: () => of({ meta: {} }), listSchemaLibrary: () => of({ entries: [] }),
    getSchemaLayers: () => of(LAYERS_EMPTY), typeList: () => of({ supported: false }), getSpaceStats: () => of({ spaceId: 'notes', facts: 0, entities: 0, edges: 0, chrono: 0, files: 0 }),
  };
  TestBed.configureTestingModule({
    imports: [SpaceSettingsPopupComponent, getTranslocoModule(i18n)],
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

  it('a removed type that relations named says so in the footer, in the shipped words, until the dialog opens again', () => {
    const { f, state } = mount({ status: 500 });
    state.schTypeSchemas = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }), Animal: emptyTypeSchemaState() } } as never;
    state.removeType('entity', 'Animal');
    f.detectChanges();
    const note = (f.nativeElement as HTMLElement).querySelector('[data-testid="relations-dropped"]');
    expect(note?.textContent).toContain('Animal was also removed from the relations of Cat');
    state.openSettings({ id: 'notes', label: 'Notes', maxGiB: 10 } as unknown as Space);
    f.detectChanges();
    expect((f.nativeElement as HTMLElement).querySelector('[data-testid="relations-dropped"]')).toBeNull();
  });
});

describe('switching RDF names on warns after the save, with a way to the stored-data check (Q-1069)', () => {
  const english = 'Records and edges written while RDF was off were not checked (server English)';
  const row = {
    code: 'rdf_switched_on', declarations: ['entity:Cat.subTypeOf'], storedEdges: { sameAs: 2, differentFrom: 0 }, counted: true,
    dryRun: { method: 'POST', path: '/api/spaces/notes/validate-schema', tool: 'schema_validate', body: { against: 'current' } }, message: english,
  };
  const answer = { space: { id: 'notes', label: 'Notes', maxGiB: 10, meta: { rdf: { enabled: true, base: BASE } } }, warnings: [row] };

  function saveOn() {
    const { f, state } = mount(null, answer);
    document.body.appendChild(f.nativeElement as HTMLElement);
    state.schTypeSchemas = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }), Animal: emptyTypeSchemaState() } } as never;
    state.rdfStored = { enabled: false, base: BASE } as never;
    state.rdfForm = { enabled: true, base: BASE, vocab: '' };
    f.componentInstance.saveSettings();
    f.detectChanges();
    return { f, state, el: f.nativeElement as HTMLElement };
  }

  it('the dialog stays open on the warning, worded by the client, as a status and not as an error', () => {
    const { state, el } = saveOn();
    const warning = el.querySelector('[data-testid="rdf-switch-on-warning"]');
    expect(warning, 'no switch-on warning after the save').not.toBeNull();
    expect(warning!.getAttribute('role')).toBe('status');
    expect(warning!.textContent).toContain(EN['rdf.switchWarning.on.headline']);
    expect(warning!.textContent).not.toContain('server English');
    expect(state.settingsError()).toBe('');
    expect(state.settingsSpace()?.id, 'the dialog closed on the warning').toBe('notes');
    el.remove();
  });

  it('its link opens the Schema tab with the stored-data check focused', async () => {
    const { f, state, el } = saveOn();
    const link = el.querySelector('[data-testid="rdf-switch-on-check"]') as HTMLElement | null;
    expect(link, 'the warning has no link to the check').not.toBeNull();
    expect(link!.textContent).toContain(EN['rdf.switchWarning.on.check']);
    link!.click();
    f.detectChanges();
    expect(state.settingsTab()).toBe('schema');
    // The Schema tab is a deferred block with a minimum loading time: waited for by the state it reaches, never by a fixed sleep.
    await vi.waitFor(async () => {
      f.detectChanges();
      await f.whenStable();
      expect(document.activeElement?.getAttribute('data-testid'), 'the stored-data check is not focused').toBe('validate-schema');
    }, { timeout: 5000, interval: 50 });
    expect((el.querySelector('[data-testid="validate-mode-stored"]') as HTMLInputElement | null)?.checked, 'the check is not on the stored data').toBe(true);
    el.remove();
  });

  it('nothing is put back any longer: a switch the server took stays as the user set it', () => {
    const { state } = saveOn();
    expect((state as unknown as Record<string, unknown>)['restoreRdfForm'], 'the refused switch-off\'s restore is still there').toBeUndefined();
  });

  it('its way to the check is a button, not a click-only link (lens L4.4)', () => {
    const { el } = saveOn();
    const check = el.querySelector('[data-testid="rdf-switch-on-check"]');
    expect(check?.tagName).toBe('BUTTON');
    expect(check?.getAttribute('type')).toBe('button');
    el.remove();
  });

  it('its words follow a language switch made while the dialog is open (final review, the frozen string)', async () => {
    const DE: Record<string, string> = JSON.parse(readFileSync(resolve(__dirname, '../../../../public/assets/i18n/de.json'), 'utf8'));
    const { f, state } = mount(null, answer, { langs: { en: EN, de: DE }, translocoConfig: { availableLangs: ['en', 'de'], defaultLang: 'en', reRenderOnLangChange: true } });
    state.schTypeSchemas = { entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Animal'] }), Animal: emptyTypeSchemaState() } } as never;
    state.rdfStored = { enabled: false, base: BASE } as never;
    state.rdfForm = { enabled: true, base: BASE, vocab: '' };
    f.componentInstance.saveSettings();
    f.detectChanges();
    TestBed.inject(TranslocoService).setActiveLang('de');
    f.detectChanges();
    await f.whenStable();
    f.detectChanges();
    const warning = (f.nativeElement as HTMLElement).querySelector('[data-testid="rdf-switch-on-warning"]');
    expect(warning?.textContent).toContain(DE['rdf.switchWarning.on.headline']);
    expect(warning?.textContent).not.toContain(EN['rdf.switchWarning.on.headline']);
  });
});

describe('an accepted save refreshes the stored RDF setting on every path that keeps the dialog open (final review F5)', () => {
  it('a switch-off applied in one network and held in another: the stored setting is the answer\'s, so the card warns no more', () => {
    const answer = { space: { id: 'notes', label: 'Notes', maxGiB: 10, meta: { rdf: { enabled: false, base: BASE } } },
      layers: [{ networkLabel: 'A', outcome: 'applied' }, { networkLabel: 'B', outcome: 'vote_pending' }] };
    const { f, state } = mount(null, answer);
    state.rdfStored = { enabled: true, base: BASE } as never;
    state.rdfForm = { enabled: false, base: BASE, vocab: '' };
    f.componentInstance.saveSettings();
    f.detectChanges();
    expect(state.settingsSpace()?.id, 'the dialog closed: this path does not keep it open').toBe('notes');
    expect((state.rdfStored as { enabled?: boolean } | undefined)?.enabled).toBe(false);
  });
});

describe('a refused declaration opens the type its cause names and marks the field (Q-775)', () => {
  function refuse(error: Record<string, unknown>) {
    const { f, state } = mount({ status: 422, error });
    state.schTypeSchemas = {
      entity: { Cat: emptyTypeSchemaState({ subTypeOf: ['Kitten'] }), Kitten: emptyTypeSchemaState({ subTypeOf: ['Cat'] }) },
      edge: { owns: emptyTypeSchemaState(), knows: emptyTypeSchemaState({ inverseOf: 'knownBy', symmetric: true }) },
    } as never;
    state.stForm.purpose = 'a changed purpose';
    f.componentInstance.saveSettings();
    f.detectChanges();
    return state;
  }

  it('type_relation_refused: the Schema tab opens on Cat, and its subTypeOf field is marked', () => {
    const state = refuse({ error: 'entity "Cat" is on a subTypeOf cycle (server English)', code: 'type_relation_refused',
      causes: { relations: [{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'cycle', other: 'Kitten' }] } });
    expect(state.settingsTab()).toBe('schema');
    expect(state.schemaCollTab()).toBe('entity');
    expect(state.schSelectedType).toEqual({ kt: 'entity', name: 'Cat' });
    expect(state.declarationRefusal()).toEqual([{ kind: 'entity', type: 'Cat', field: 'subTypeOf', reason: 'cycle', other: 'Kitten' }]);
  });

  it('label_declaration_refused: the edge tab opens on knows, its symmetric field is marked, and the footer is the client\'s words', () => {
    const state = refuse({ error: 'edge "knows" declares both inverseOf and symmetric (server English)', code: 'label_declaration_refused',
      causes: { labels: [{ label: 'knows', field: 'symmetric', reason: 'inverse-and-symmetric' }] } });
    expect(state.schemaCollTab()).toBe('edge');
    expect(state.schSelectedType).toEqual({ kt: 'edge', name: 'knows' });
    expect(state.declarationRefusal()).toEqual([{ kind: 'edge', type: 'knows', field: 'symmetric', reason: 'inverse-and-symmetric' }]);
    expect(state.settingsError()).toContain(EN['spaces.schema.refusal.label.headline']);
    expect(state.settingsError()).not.toContain('server English');
  });
});
