/**
 * The space schema tab's apply-from-library picker names a shipped entry so a person can read it (Q-950).
 *
 * The picker listed every library entry under its stored name, so the 25 shipped entries read `conversation.event` and the like. A shipped
 * entry (one the list answer's `shipped` names) is offered under its translated name, under its group's heading as before; a user's entry
 * keeps the name the user gave it. Both ways the picker opens (from the toolbar, and from one kind's type) show it.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { of } from 'rxjs';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { NO_TYPE_READS } from '../../testing/schema-type-reads';
import { SpaceSchemaTabComponent } from './space-schema-tab.component';
import { SpaceSettingsState, emptyTypeSchemaState } from './space-settings-state.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { SchemaApi } from '../../core/schema-api.service';
import { ToastService } from '../../core/toast.service';
import type { SchemaLibraryEntry } from '../../core/api.types';

const AT = '2026-12-01T00:00:00.000Z';
const entry = (name: string, schemaGroup: string, typeName: string): SchemaLibraryEntry => ({
  name, schemaGroup, typeName, knowledgeType: 'entity', schema: { propertySchemas: {} } as SchemaLibraryEntry['schema'], createdAt: AT, updatedAt: AT,
});
const SHIPPED_ENTRY = entry('conversation.person', 'conversation', 'person');
const USER_ENTRY = entry('mine.thing', 'mine', 'thing');

function mount(prepare: (state: SpaceSettingsState) => void = () => {}) {
  TestBed.configureTestingModule({
    imports: [SpaceSchemaTabComponent, getTranslocoModule({ translation: { en: {
      'schemaLib.shipped.conversation.person': 'Readable Person',
      'spaces.schema.libRef.linkedHint': 'Linked to {{name}}',
    } } })],
    providers: [
      SpaceSettingsState,
      { provide: SpacesApi, useValue: {} },
      { provide: ToastService, useValue: { show: () => {}, error: () => {}, success: () => {}, info: () => {} } },
      { provide: SchemaApi, useValue: {
        listSchemaLibrary: () => of({ entries: [SHIPPED_ENTRY, USER_ENTRY], usageCounts: {}, shipped: [SHIPPED_ENTRY.name] }),
        upsertSchemaLibraryEntry: () => of({ entry: {} }),
        ...NO_TYPE_READS,
      } },
    ],
  });
  const fixture = TestBed.createComponent(SpaceSchemaTabComponent);
  prepare(TestBed.inject(SpaceSettingsState));
  fixture.detectChanges();
  return fixture;
}

/** The name line of each entry the picker offers, in order: the first line of the row that holds its import button. */
function offeredNames(el: HTMLElement): string[] {
  return [...el.querySelectorAll('button')]
    .filter(b => b.textContent?.trim() === 'spaces.schema.libPicker.importRef')
    .map(b => b.parentElement?.parentElement?.firstElementChild?.firstElementChild?.textContent?.trim() ?? '');
}

describe('the apply-from-library picker names a shipped entry so a person can read it (Q-950)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('opened from the toolbar, it offers a shipped entry under its translated name and a user entry under its own', () => {
    const fixture = mount();
    fixture.componentInstance.triggerImportFromLibraryAny();
    fixture.detectChanges();
    expect(offeredNames(fixture.nativeElement)).toEqual(['Readable Person', 'mine.thing']);
  });

  it('a type linked to a shipped entry reads the entry\'s readable name in its linked hint, one linked to a user entry its own', () => {
    const hintOf = (ref: string) => {
      const fixture = mount(state => {
        state.schTypeSchemas = { ...state.schTypeSchemas, entity: { Linked: emptyTypeSchemaState({ _libRef: ref }) } };
        state.selectType('entity', 'Linked');
      });
      return [...(fixture.nativeElement as HTMLElement).querySelectorAll('span')]
        .map(s => s.textContent?.trim() ?? '').find(t => t.startsWith('Linked to '));
    };
    expect(hintOf(SHIPPED_ENTRY.name)).toBe('Linked to Readable Person');
    TestBed.resetTestingModule();
    expect(hintOf(USER_ENTRY.name)).toBe('Linked to mine.thing');
  });

  it('opened from one kind, it offers the shipped entry under its translated name', () => {
    const fixture = mount();
    fixture.componentInstance.triggerImportFromLibrary('entity', '');
    fixture.detectChanges();
    expect(offeredNames(fixture.nativeElement)).toEqual(['Readable Person', 'mine.thing']);
  });
});
