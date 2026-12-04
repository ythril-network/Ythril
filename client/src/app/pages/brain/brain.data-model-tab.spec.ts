/**
 * The data model is a Brain tab of its own (D-96, Q-1052, row C1): `data-model` is one of the Brain's tabs, `?tab=data-model` opens it, the strip
 * names it "Data model" with the stack icon in every client language, and the tab shows no title line, only a bar with its "?" help toggle.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { BehaviorSubject, of } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';
import { By } from '@angular/platform-browser';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { SpacesApi } from '../../core/spaces-api.service';
import { BrainApi } from '../../core/brain-api.service';
import { FilesApi } from '../../core/files-api.service';
import { AdminApi } from '../../core/admin-api.service';
import { NetworksApi } from '../../core/networks-api.service';
import { AuthService } from '../../core/auth.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainComponent } from './brain.component';
import { BRAIN_TABS } from './brain-tabs';
import en from '../../../../public/assets/i18n/en.json';
import de from '../../../../public/assets/i18n/de.json';
import pl from '../../../../public/assets/i18n/pl.json';
import { yflowsErModel } from './data-model/er-model.fixture';

const api = {
  listSpaces: () => of({ spaces: [{ id: 'work', label: 'work' }] }),
  getSpaceStats: () => of({ facts: 0, entities: 0, edges: 0, chrono: 0, files: 0 }),
  getReindexStatus: () => of({ needsReindex: false }),
  getSpaceMeta: () => of({ tagSuggestions: [], typeSchemas: {} }),
  mintEventsTicket: () => of({ ticket: 't', expiresInMs: 60000 }),
  getErModel: () => of(yflowsErModel()),
  getAbout: () => of(null), getEmbeddingQueue: () => of(null), getTokenAccess: () => of({ tokens: [] }), getCompleteness: () => of(null),
  getSpaceActivity: () => of({ spaceId: 'work', hours: 168, spaces: [] }), listVotes: () => of({ rounds: [] }),
} as unknown;

function mount(query: Record<string, string> = {}) {
  const params = new BehaviorSubject(new Map<string, string>(Object.entries(query)));
  const snapshot = { queryParamMap: { get: (k: string) => params.value.get(k) ?? null } };
  TestBed.configureTestingModule({
    imports: [BrainComponent, getTranslocoModule()],
    providers: [
      { provide: SpacesApi, useValue: api }, { provide: BrainApi, useValue: api }, { provide: FilesApi, useValue: api },
      { provide: AdminApi, useValue: api }, { provide: NetworksApi, useValue: api },
      { provide: AuthService, useValue: { token: () => '' } },
      { provide: ActivatedRoute, useValue: { snapshot, queryParamMap: params.asObservable() } },
      { provide: Router, useValue: { navigate: () => Promise.resolve(true) } },
    ],
  });
  const fixture = TestBed.createComponent(BrainComponent);
  fixture.detectChanges();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement };
}

const stripTab = (el: HTMLElement): HTMLButtonElement | undefined =>
  [...el.querySelectorAll<HTMLButtonElement>('.tabs button[role="tab"]')].find((b) => b.textContent?.trim() === 'brain.tab.dataModel');

describe('the Data model tab (C1)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('is one of the Brain tabs', () => {
    expect(BRAIN_TABS as readonly string[]).toContain('data-model');
  });

  it('?tab=data-model opens it', () => {
    const { fixture, el } = mount({ tab: 'data-model' });
    expect((fixture.componentInstance as unknown as { activeTab: () => string }).activeTab()).toBe('data-model');
    expect(el.querySelector('app-data-model-tab'), 'the tab is not drawn').not.toBeNull();
    expect(el.querySelector('app-overview-tab'), 'the Overview is drawn as well').toBeNull();
  });

  it('the strip shows it with the stack icon, selected while it is open, and its label reads right in en, de and pl', () => {
    const { fixture, el } = mount({ tab: 'data-model' });
    const tab = stripTab(el);
    expect(tab, 'no strip tab is labelled brain.tab.dataModel').toBeDefined();
    const icon = fixture.debugElement.queryAll(By.directive(PhIconComponent)).find((d) => tab!.contains(d.nativeElement as Node));
    expect((icon?.componentInstance as PhIconComponent | undefined)?.name).toBe('stack');
    expect(tab!.getAttribute('aria-selected')).toBe('true');
    const words = (d: unknown): string | undefined => (d as Record<string, string>)['brain.tab.dataModel'];
    expect([words(en), words(de), words(pl)]).toEqual(['Data model', 'Datenmodell', 'Model danych']);
  });

  it('shows no title line, and its "?" toggle in the tab\'s bar shows and hides the help', () => {
    const { fixture, el } = mount({ tab: 'data-model' });
    const tab = el.querySelector<HTMLElement>('app-data-model-tab')!;
    expect(tab.querySelector('h1, h2, h3, h4'), 'the tab has a title line').toBeNull();
    const toggle = tab.querySelector<HTMLButtonElement>('.dm-bar button[aria-expanded]');
    expect(toggle, 'no help toggle in the bar').not.toBeNull();
    expect(toggle!.textContent?.trim()).toBe('?');
    const help = (): HTMLElement | null => tab.querySelector<HTMLElement>('#' + toggle!.getAttribute('aria-controls'));
    expect(help()?.hidden ?? true, 'the help is open before the toggle').toBe(true);
    toggle!.click();
    fixture.detectChanges();
    expect(toggle!.getAttribute('aria-expanded')).toBe('true');
    expect(help()!.hidden).toBe(false);
    // what the view is, then how to move in it (row C3)
    expect([...help()!.querySelectorAll('p')].map((p) => p.textContent?.trim())).toEqual(['brain.dataModel.help', 'brain.dataModel.cameraHelp']);
  });
});
