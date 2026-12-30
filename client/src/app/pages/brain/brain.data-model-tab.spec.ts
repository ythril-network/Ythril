/**
 * The data model is a Brain tab of its own (D-96, Q-1052, row C1): `data-model` is one of the Brain's tabs, `?tab=data-model` opens it, the strip
 * names it "Data model" with an icon no other tab wears in every client language, and the tab shows no title line, only a bar with its "?" help
 * toggle. A personal view has no such tab (as it has no Review), and `?tab=data-model` on one falls back as an unknown tab does.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { BehaviorSubject, NEVER, Subject, of, throwError, type Observable } from 'rxjs';
import { ActivatedRoute, Router } from '@angular/router';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { By } from '@angular/platform-browser';
import { ViewsStore } from '../../core/views.store';
import { VIEW_LENS, flushViews } from '../../testing/personal-views';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { SpacesApi } from '../../core/spaces-api.service';
import { BrainApi } from '../../core/brain-api.service';
import { FilesApi } from '../../core/files-api.service';
import { AdminApi } from '../../core/admin-api.service';
import { NetworksApi } from '../../core/networks-api.service';
import { AuthService } from '../../core/auth.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { BrainComponent } from './brain.component';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CLIENT_ROOT } from '../../testing/tracked-sources';
import { BRAIN_TABS, VIEW_TAB_FACES } from './brain-tabs';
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

/** `answers` take the place of the stub's own. */
function mount(query: Record<string, string> = {}, http = false, answers: object = {}) {
  const useValue = { ...(api as object), ...answers };
  const params = new BehaviorSubject(new Map<string, string>(Object.entries(query)));
  const snapshot = { queryParamMap: { get: (k: string) => params.value.get(k) ?? null } };
  TestBed.configureTestingModule({
    imports: [BrainComponent, getTranslocoModule()],
    providers: [
      ...(http ? [provideHttpClient(), provideHttpClientTesting()] : []),
      { provide: SpacesApi, useValue }, { provide: BrainApi, useValue }, { provide: FilesApi, useValue },
      { provide: AdminApi, useValue }, { provide: NetworksApi, useValue },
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

/** The page opened on the personal view `@lens` (its list answered by the spec, as the shell does), with `?tab=` as given. */
async function mountOnView(tab?: string) {
  const m = mount({ space: '@lens', ...(tab ? { tab } : {}) }, true);
  TestBed.inject(ViewsStore).load();
  flushViews(TestBed.inject(HttpTestingController), [VIEW_LENS]);
  m.fixture.detectChanges();
  await m.fixture.whenStable();
  m.fixture.detectChanges();
  return m;
}

/** The tab sits in a deferred block, resolved in real time: render until `<app-data-model-tab>` is drawn. */
async function untilTabDrawn(m: ReturnType<typeof mount>): Promise<void> {
  await vi.waitFor(async () => {
    m.fixture.detectChanges();
    await m.fixture.whenStable();
    m.fixture.detectChanges();
    if (!m.el.querySelector('app-data-model-tab')) throw new Error('the tab is not drawn');
  }, { timeout: 5_000, interval: 50 });
}

const stripTab = (el: HTMLElement): HTMLButtonElement | undefined =>
  [...el.querySelectorAll<HTMLButtonElement>('.tabs button[role="tab"]')].find((b) => b.textContent?.trim() === 'brain.tab.dataModel');

describe('the Data model tab (C1)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('is one of the Brain tabs', () => {
    expect(BRAIN_TABS as readonly string[]).toContain('data-model');
  });

  it('?tab=data-model opens it', async () => {
    const m = mount({ tab: 'data-model' });
    await untilTabDrawn(m);
    const { fixture, el } = m;
    expect((fixture.componentInstance as unknown as { activeTab: () => string }).activeTab()).toBe('data-model');
    expect(el.querySelector('app-data-model-tab'), 'the tab is not drawn').not.toBeNull();
    expect(el.querySelector('app-overview-tab'), 'the Overview is drawn as well').toBeNull();
  });

  it('the strip shows it with an icon of its own, selected while it is open, and its label reads right in en, de and pl', () => {
    const { fixture, el } = mount({ tab: 'data-model' });
    const tab = stripTab(el);
    expect(tab, 'no strip tab is labelled brain.tab.dataModel').toBeDefined();
    const iconsIn = (b: HTMLElement): string[] => fixture.debugElement.queryAll(By.directive(PhIconComponent))
      .filter((d) => b.contains(d.nativeElement as Node)).map((d) => (d.componentInstance as PhIconComponent).name);
    expect(iconsIn(tab!).length, 'the strip tab has no icon').toBe(1);
    // one icon for two tabs reads as one tab: every tab of the strip wears an icon no other tab wears
    const worn = [...el.querySelectorAll<HTMLElement>('.tabs button[role="tab"]')].flatMap(iconsIn);
    expect(worn.length, 'a strip tab has no icon').toBe(el.querySelectorAll('.tabs button[role="tab"]').length);
    expect(worn.filter((n, i) => worn.indexOf(n) !== i), 'two tabs of the strip wear the same icon').toEqual([]);
    expect(tab!.getAttribute('aria-selected')).toBe('true');
    const words = (d: unknown): string | undefined => (d as Record<string, string>)['brain.tab.dataModel'];
    expect([words(en), words(de), words(pl)]).toEqual(['Data model', 'Datenmodell', 'Model danych']);
  });

  it('its icon is none the shell\'s navigation or the Brain\'s own empty state wears: one glyph for two places reads as one place', () => {
    /** The icons a source file draws by name, read from its template. */
    const iconsOf = (file: string): string[] => [...readFileSync(resolve(CLIENT_ROOT, file), 'utf8').matchAll(/<ph-icon\s+name="([a-z-]+)"/g)].map((m) => m[1]!);
    const icon = VIEW_TAB_FACES.find((f) => f.key === 'data-model')!.icon;
    const shell = iconsOf('src/app/pages/shell/shell.component.ts'), brain = iconsOf('src/app/pages/brain/brain.component.ts');
    expect(shell.length, 'the shell\'s icons were not read').toBeGreaterThan(0);
    expect(brain.length, 'the Brain\'s icons were not read').toBeGreaterThan(0);
    expect([...shell, ...brain].filter((n) => n === icon), `the Data model tab wears ${icon}, which the shell or the Brain's empty state wears`).toEqual([]);
  });

  it('shows no title line, and its "?" toggle in the tab\'s bar shows and hides the help', async () => {
    const m = mount({ tab: 'data-model' });
    await untilTabDrawn(m);
    const { fixture, el } = m;
    const tab = el.querySelector<HTMLElement>('app-data-model-tab')!;
    // the side panels' own headings (Q-1057, Q-1058) name each panel and its lists, not the tab: a title line is a heading outside them
    const titles = [...tab.querySelectorAll('h1, h2, h3, h4')].filter((h) => !h.closest('app-side-panel'));
    expect(titles, 'the tab has a title line').toEqual([]);
    expect(tab.querySelector('app-side-panel h2'), 'premise: a panel is drawn, so its headings were excluded above, not absent').not.toBeNull();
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

  it('its bar holds the search and the four category switches in one labelled group, and "/" from the scene goes to the search (Q-1056)', async () => {
    const m = mount({ tab: 'data-model' });
    await untilTabDrawn(m);
    const { fixture, el } = m;
    const bar = el.querySelector<HTMLElement>('app-data-model-tab .dm-bar')!;
    const search = bar.querySelector<HTMLInputElement>('app-view-bar-search input[type="search"]');
    expect(search, 'the bar has no search').not.toBeNull();
    const group = bar.querySelector<HTMLElement>('[role="group"]');
    expect(group, 'the switches are in no group').not.toBeNull();
    expect(group!.getAttribute('aria-label') ?? '', 'the group has no name').not.toBe('');
    expect(group!.querySelectorAll('button[role="switch"]'), 'four switches in the group').toHaveLength(4);
    // the scene is one picture (Q-1118): its own element holds the focus a box held
    const box = el.querySelector<HTMLElement>('app-data-model-tab app-scene-3d .scene')!;
    box.focus();
    const e = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    box.dispatchEvent(e);
    fixture.detectChanges();
    expect(document.activeElement, 'the focus did not move to the search').toBe(search);
    expect(e.defaultPrevented).toBe(true);
  });

  // the page reads the space's description, and only a read that failed is a schema that could not be read
  it.each([
    ['could not be read', throwError(() => new Error('down')), 1],
    ['is not read yet', NEVER, 0],
  ])('the details of a type while the space\'s description %s', async (_, read, notices) => {
    const m = mount({ tab: 'data-model' }, false, { getSpaceMeta: () => read });
    await untilTabDrawn(m);
    const item = [...m.el.querySelectorAll<HTMLElement>('app-data-model-sr-list li')].find((li) => /^Phase(?![\w-])/.test((li.textContent ?? '').trim()));
    item!.querySelector('button')!.click();
    m.fixture.detectChanges();
    expect(m.el.querySelector('app-details-panel .dp-count'), 'premise: the details of the type are open').not.toBeNull();
    expect(m.el.querySelectorAll('.dp-schema-unavailable')).toHaveLength(notices);
  });

  /** The page open on `work`, one of two spaces; `read.answer` is what the next read of a space's description gives. */
  const mountOnWork = (first: Observable<unknown>, http = false) => {
    const read = { answer: first }, spaces = ['work', 'home'].map((id) => ({ id, label: id }));
    const page = mount({}, http, { listSpaces: () => of({ spaces }), getSpaceMeta: () => read.answer }).fixture.componentInstance;
    expect(page.activeSpaceId(), 'premise: the page opened on the first space').toBe('work');
    return { page, read };
  };
  const described = (spaceId: string, validationMode = 'off') => ({ spaceId, validationMode, typeSchemas: {} });

  // of two reads only the last one counts, whichever space each was for
  it.each([
    ['answers', 'its space was left', 'home'],
    ['fails', 'its space was left', 'home'],
    ['answers', 'the same space was read again', 'work'],
    ['fails', 'the same space was read again', 'work'],
  ])('a description that %s after %s changes nothing', async (how, _, next) => {
    const late = new Subject<unknown>(), { page, read } = mountOnWork(late), latest = described(next, 'strict');
    read.answer = of(latest);
    await page.selectSpace(next);
    if (how === 'answers') late.next(described('work')); else late.error(new Error('down'));
    expect(page.store.spaceMeta()).toEqual(latest);
    expect(page.spaceMeta.failed()).toBe(false);
  });

  it('a description that answers after the page went to a personal view changes nothing', async () => {
    const late = new Subject<unknown>(), { page } = mountOnWork(late, true);
    TestBed.inject(ViewsStore).load();
    flushViews(TestBed.inject(HttpTestingController), [VIEW_LENS]);
    await page.selectSpace(VIEW_LENS.id);
    late.next(described('work'));
    expect([page.activeSpaceId(), page.store.spaceMeta()]).toEqual([VIEW_LENS.id, null]);
  });

  it('while the open space\'s description is on its way, the page holds none, not that of the space that was left; the same space read again keeps its own', async () => {
    const { page, read } = mountOnWork(of(described('work')));
    expect(page.store.spaceMeta()?.spaceId, 'premise: the first space\'s description is there').toBe('work');
    read.answer = NEVER;
    await page.selectSpace('work');
    expect(page.store.spaceMeta()?.spaceId, 'the open space\'s own description was dropped').toBe('work');
    await page.selectSpace('home');
    expect(page.store.spaceMeta()).toBeNull();
  });

  it('a read that failed is said of its own space only, not of the next one while that is read', async () => {
    const { page, read } = mountOnWork(throwError(() => new Error('down')));
    expect(page.spaceMeta.failed(), 'premise: the first read failed').toBe(true);
    read.answer = NEVER;
    await page.selectSpace('home');
    expect(page.spaceMeta.failed()).toBe(false);
  });

  /** The settings pop-up of the open space: opened, with a save in it, and closed. */
  const settingsOf = (page: BrainComponent) => {
    const work = page.spaces().find((s) => s.space.id === 'work')!.space;
    return {
      savedIn: (): void => { page.openSpaceSettings(); TestBed.tick(); page.onSpaceSaved(work); TestBed.tick(); },
      closed: (): void => { page.spaceSettings.closeSettings(); TestBed.tick(); },
    };
  };

  // a save that converts records leaves the pop-up open while they are converted: a model read before that shows them half done
  it('the description is read again when the settings pop-up closes, and not while it stands', () => {
    const { page, read } = mountOnWork(of(described('work'))), settings = settingsOf(page), mode = (): string | undefined => page.store.spaceMeta()?.validationMode;
    read.answer = of(described('work', 'strict'));
    settings.savedIn();
    expect(page.spaceSettings.settingsSpace()?.id, 'premise: the pop-up stands').toBe('work');
    expect(mode(), 'it was read at the save').toBe('off');
    settings.closed();
    expect(mode()).toBe('strict');
  });

  it('a description that cannot be read again after a save stays, and nothing is said of it; of a space it holds none of, the page says so', async () => {
    const { page, read } = mountOnWork(of(described('work'))), settings = settingsOf(page);
    read.answer = throwError(() => new Error('down'));
    settings.savedIn();
    settings.closed();
    expect([page.store.spaceMeta()?.spaceId, page.spaceMeta.failed()], 'the forms lost the types of the open space').toEqual(['work', false]);
    await page.selectSpace('home');
    expect([page.store.spaceMeta(), page.spaceMeta.failed()]).toEqual([null, true]);
  });

  it('a personal view has no Data model tab, as it has no Review: the tab reads a space, and a view is none', async () => {
    const { el } = await mountOnView();
    expect(el.querySelector('.tabs button[role="tab"]'), 'the strip is not drawn').not.toBeNull();
    expect(stripTab(el), 'the strip offers Data model on a view').toBeUndefined();
  });

  it('?tab=data-model on a personal view falls back to the Overview, as an unknown tab does, not to a blank pane', async () => {
    const { fixture, el } = await mountOnView('data-model');
    expect((fixture.componentInstance as unknown as { activeTab: () => string }).activeTab()).toBe('overview');
    expect(el.querySelector('app-data-model-tab'), 'the tab is drawn on a view').toBeNull();
  });
});
