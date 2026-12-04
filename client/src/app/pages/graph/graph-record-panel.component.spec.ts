/**
 * The record panel a pick in the Graph tab's cloud opens (Q-1077; row B4 of the f48 decomposition, mockup C).
 *
 * Each case is a clause of B4: the header (type chip, relation count, name, Open in Brain, Copy name, close) renders from the cloud before the
 * record's read answers; the Data tab fills from that read; a second pick cancels the first read (`LatestWins`), so its answer can never fill
 * the panel; a record gone since the cloud loaded is a state message, not an error and not a blank panel; close asks the cloud to deselect;
 * every glyph-only button has a name in en, de and pl; the tabs are buttons in a tablist, reachable from the keyboard.
 *
 * The server is `HttpTestingController` behind the real `BrainApi`, so the read is asserted on the wire: the filter door, the record's own
 * space (a personal view's member), its id.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { readFileSync } from 'node:fs';
import { getTranslocoModule } from '../../testing/transloco-testing';
import type { Entity } from '../../core/api.types';
import { GraphRecordPanelComponent, type PanelRecord } from './graph-record-panel.component';

const HUB: PanelRecord = { id: 'hub', name: 'Hub', type: 'person', relations: 3, space: 'work' };
const BETA: PanelRecord = { id: 'b', name: 'Beta', type: 'thing', relations: 1, space: 'home' };

const EN = {
  'graph.record.relations.one': '{{count}} relation', 'graph.record.relations.other': '{{count}} relations',
};

function entity(id: string, name: string, description: string): Entity {
  return { _id: id, name, type: 'person', description, tags: ['core'], createdAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-01-02T03:04:05.000Z' } as Entity;
}

interface Page { f: ComponentFixture<GraphRecordPanelComponent>; c: GraphRecordPanelComponent; http: HttpTestingController; }

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

function mount(record: PanelRecord = HUB, words: Record<string, string> = EN): Page {
  TestBed.configureTestingModule({
    imports: [GraphRecordPanelComponent, getTranslocoModule({ translation: { en: words } })],
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  const f = TestBed.createComponent(GraphRecordPanelComponent);
  f.componentRef.setInput('record', record);
  f.detectChanges();
  return { f, c: f.componentInstance, http: TestBed.inject(HttpTestingController) };
}

/** The record reads in flight: each is the filter door asked for one entity by id. */
const reads = (p: Page): TestRequest[] => p.http.match((r) => r.url === '/api/filter');
const el = (p: Page): HTMLElement => p.f.nativeElement as HTMLElement;
const text = (p: Page, sel: string): string => el(p).querySelector(sel)?.textContent?.trim() ?? '';
const answer = (r: TestRequest, results: Entity[]): void => r.flush({ ok: true, data: { results } });

describe('the header renders from the cloud at once (B4)', () => {
  it('shows type chip, relation count, name, Open in Brain, Copy name and close before the read answers', () => {
    const p = mount();
    const pending = reads(p);
    expect(pending).toHaveLength(1);
    expect(pending[0]!.request.method).toBe('POST');
    expect(pending[0]!.request.body).toMatchObject({ space: 'work', collection: 'entities', filter: { _id: { $in: ['hub'] } } });
    expect(text(p, '.rec-type')).toBe('person');
    expect(text(p, '.rec-relations')).toBe('3 relations');
    expect(text(p, '.rec-name')).toBe('Hub');
    expect(text(p, 'button.rec-open')).toBe('graph.record.openInBrain');
    expect(text(p, 'button.rec-copy')).toBe('graph.record.copyName');
    expect(el(p).querySelector('button.rec-close')?.getAttribute('aria-label')).toBe('graph.record.close');
    expect(el(p).querySelector('[role="tabpanel"] [role="status"]')?.textContent?.trim()).toBe('graph.record.loading');
    expect(el(p).querySelector('app-graph-record-data')).toBeNull();
  });
});

describe('the Data tab fills from the read (B4)', () => {
  it('shows the record the read answered', () => {
    const p = mount();
    answer(reads(p)[0]!, [entity('hub', 'Hub', 'Leads the team.')]);
    p.f.detectChanges();
    expect(el(p).querySelector('[role="tabpanel"] app-graph-record-data')).not.toBeNull();
    expect(text(p, '.data-desc')).toBe('Leads the team.');
    expect(el(p).querySelector('[role="tabpanel"] [role="status"]')).toBeNull();
  });

  it('a second pick cancels the first read, so the first answer never fills the panel', () => {
    const p = mount();
    const [first] = reads(p);
    p.f.componentRef.setInput('record', BETA);
    p.f.detectChanges();
    expect(first!.cancelled).toBe(true);
    expect(text(p, '.rec-name')).toBe('Beta');
    expect(text(p, '.rec-relations')).toBe('1 relation');
    const [second] = reads(p);
    expect(second!.request.body).toMatchObject({ space: 'home', filter: { _id: { $in: ['b'] } } });
    expect(el(p).querySelector('[role="tabpanel"] [role="status"]')?.textContent?.trim()).toBe('graph.record.loading');
    answer(second!, [entity('b', 'Beta', 'Second record.')]);
    p.f.detectChanges();
    expect(text(p, '.data-desc')).toBe('Second record.');
  });

  it('a record deleted since the cloud loaded shows a state message, not an error and not a blank panel', () => {
    const p = mount();
    answer(reads(p)[0]!, []);
    p.f.detectChanges();
    expect(text(p, '[role="tabpanel"] .rec-gone')).toBe('graph.record.gone');
    expect(el(p).querySelector('app-error-state')).toBeNull();
    expect(el(p).querySelector('app-graph-record-data')).toBeNull();
    expect(text(p, '.rec-name')).toBe('Hub');
  });

  it('a read that fails is an error with Retry, and Retry reads again', () => {
    const p = mount();
    reads(p)[0]!.flush({ error: 'boom' }, { status: 500, statusText: 'Server Error' });
    p.f.detectChanges();
    expect(el(p).querySelector('[role="tabpanel"] app-error-state')).not.toBeNull();
    expect(el(p).querySelector('.rec-gone')).toBeNull();
    (el(p).querySelector('app-error-state button') as HTMLButtonElement).click();
    p.f.detectChanges();
    expect(reads(p)).toHaveLength(1);
  });
});

describe('the header actions (B4)', () => {
  it('close asks the cloud to deselect', () => {
    const p = mount();
    const closed = vi.fn();
    p.c.closed.subscribe(closed);
    (el(p).querySelector('button.rec-close') as HTMLButtonElement).click();
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('Copy name writes the record name to the clipboard and says it did', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const p = mount();
    (el(p).querySelector('button.rec-copy') as HTMLButtonElement).click();
    await Promise.resolve(); await Promise.resolve();
    p.f.detectChanges();
    expect(writeText).toHaveBeenCalledWith('Hub');
    expect(text(p, 'button.rec-copy')).toBe('graph.record.copied');
  });

  it('Open in Brain opens the record in Brain\'s record editor once the read answered, and is disabled before', () => {
    const p = mount();
    const open = el(p).querySelector('button.rec-open') as HTMLButtonElement;
    expect(open.disabled).toBe(true);
    answer(reads(p)[0]!, [entity('hub', 'Hub', 'Leads the team.')]);
    p.f.detectChanges();
    expect(open.disabled).toBe(false);
    open.click();
    p.f.detectChanges();
    expect(el(p).querySelector('app-entry-popup')).not.toBeNull();
  });
});

describe('access (B4)', () => {
  it.each(['en', 'de', 'pl'])('every glyph-only button has an accessible name in %s', (lang) => {
    const words = JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
    const p = mount(HUB, words);
    const buttons = Array.from(el(p).querySelectorAll<HTMLButtonElement>('button'));
    const glyphOnly = buttons.filter((b) => !/[\p{L}\p{N}]/u.test(b.textContent ?? ''));
    expect(glyphOnly.length).toBeGreaterThan(0);
    for (const b of glyphOnly) {
      const name = b.getAttribute('aria-label') ?? '';
      expect(name, b.outerHTML).toMatch(/\p{L}/u);
      expect(name.startsWith('graph.'), `${lang}: ${name}`).toBe(false);
    }
    for (const b of buttons) expect((b.textContent ?? '').trim().startsWith('graph.'), `${lang}: ${b.textContent}`).toBe(false);
  });

  it('the tabs are buttons in a tablist, reachable from the keyboard, each naming the panel it controls; Relations is not shown until it is built', () => {
    const p = mount();
    const list = el(p).querySelector('[role="tablist"]') as HTMLElement;
    expect(list.getAttribute('aria-label')).toBe('graph.record.tabs');
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(['graph.record.tab.data']);
    for (const t of tabs) {
      expect(t.tagName).toBe('BUTTON');
      expect(t.getAttribute('tabindex')).not.toBe('-1');
      expect(t.getAttribute('aria-selected')).toBe('true');
      const panel = el(p).querySelector(`#${t.getAttribute('aria-controls')}`) as HTMLElement;
      expect(panel.getAttribute('role')).toBe('tabpanel');
      expect(panel.getAttribute('aria-labelledby')).toBe(t.id);
    }
  });
});
