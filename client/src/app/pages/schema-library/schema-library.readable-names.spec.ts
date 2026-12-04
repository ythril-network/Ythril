/**
 * The library page names a shipped entry so a person can read it (Q-950).
 *
 * The list answer says which entries the product ships (`shipped`, beside `entries`). A shipped entry's card is titled with its translated
 * name and keeps the stored name as a secondary line, so a person who reads an API answer can match the two; a user's entry is titled with
 * the name the user gave it and has no second line. The search finds an entry by the name the person reads.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { of } from 'rxjs';
import { type ForeignCatalogEntry, type SchemaLibraryEntry } from '../../core/api.types';
import { AuthApi } from '../../core/auth-api.service';
import { SchemaApi } from '../../core/schema-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { ToastService } from '../../core/toast.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { SchemaLibraryComponent } from './schema-library.component';

const AT = '2026-12-01T00:00:00.000Z';
const entry = (name: string, schemaGroup: string, typeName: string): SchemaLibraryEntry => ({
  name, schemaGroup, typeName, knowledgeType: 'entity', schema: { propertySchemas: {} } as SchemaLibraryEntry['schema'], createdAt: AT, updatedAt: AT,
});
const SHIPPED_ENTRY = entry('conversation.person', 'conversation', 'person');
const USER_ENTRY = entry('mine.thing', 'mine', 'thing');
/** A remote catalog's index rows carry no schemaGroup; one holds a name the local library ships. Importing it replaces the local built-in. */
const CATALOG_ROWS: ForeignCatalogEntry[] = [
  { name: 'conversation.person', typeName: 'person', knowledgeType: 'entity', updatedAt: AT },
  { name: 'theirs.thing', typeName: 'thing', knowledgeType: 'entity', updatedAt: AT },
];

function mount() {
  TestBed.configureTestingModule({
    imports: [SchemaLibraryComponent, getTranslocoModule({ translation: { en: { 'schemaLib.shipped.conversation.person': 'Readable Person' } } })],
    providers: [
      { provide: SchemaApi, useValue: {
        listSchemaLibrary: vi.fn(() => of({ entries: [SHIPPED_ENTRY, USER_ENTRY], usageCounts: {}, shipped: [SHIPPED_ENTRY.name] })),
        getSchemaLibraryUsages: vi.fn(() => of({ usages: [] })),
        getSchemaLibraryGroups: vi.fn(() => of({ groups: [] })),
        browseCatalog: vi.fn(() => of({ catalog: 'remote', entries: CATALOG_ROWS })),
      } },
      { provide: SpacesApi, useValue: { listSpaces: () => of({ spaces: [] }) } },
      { provide: AuthApi, useValue: {} },
      { provide: ToastService, useValue: { show: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() } },
    ],
  });
  const fixture = TestBed.createComponent(SchemaLibraryComponent);
  fixture.detectChanges();
  return fixture;
}

/** Each card's title and its stored-name line ('' when it has none), in list order. */
const cards = (el: HTMLElement) => [...el.querySelectorAll('.entry-card')].map(card => ({
  title: card.querySelector('.entry-name')?.textContent?.trim() ?? null,
  stored: card.querySelector('.entry-stored-name')?.textContent?.trim() ?? '',
}));

describe('the library page names a shipped entry so a person can read it (Q-950)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('a shipped entry is titled with its translated name and keeps its stored name as a second line; a user entry keeps its own name', () => {
    expect(cards(mount().nativeElement)).toEqual([
      { title: 'Readable Person', stored: 'conversation.person' },
      { title: 'mine.thing', stored: '' },
    ]);
  });

  it('a remote catalog row shows its stored name, also when the local library ships that name, because importing it replaces that entry', () => {
    const fixture = mount();
    fixture.componentInstance.openBrowse('remote');
    fixture.detectChanges();
    const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('.catalog-entry-row')]
      .map(row => row.querySelector('span')?.textContent?.trim());
    expect(rows).toEqual(['conversation.person', 'theirs.thing']);
  });

  it('the search finds a shipped entry by the name the person reads', () => {
    const fixture = mount();
    fixture.componentInstance.searchQuery.set('readable');
    fixture.detectChanges();
    expect(cards(fixture.nativeElement).map(x => x.title)).toEqual(['Readable Person']);
  });
});
