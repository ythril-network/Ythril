/**
 * The record panel after the review of the Graph tab (Q-1075, Q-1077): what the first specs of the panel left open.
 *
 * - The header follows the record: it shows the name and type the read answers, and after an edit through the editor (saved, or saved with
 *   warnings) the new ones, in the header, in Copy name and in what the panel tells the cloud (`saved`); the editor is for the record's own space.
 * - The read gives up as the cloud's read does, with Retry; the permission to edit is asked once when the panel is made, tied to its life.
 * - "Copied" is said to a screen reader; the type chip and a long tag shrink and wrap, and close never shrinks; a name that is markup is text.
 * - The relation count says it counts the graph, so a self-edge or an edge the server left out is not a count the record is claimed to have.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { By } from '@angular/platform-browser';
import type { Entity } from '../../core/api.types';
import { parseGraphCloud } from '../../core/graph-cloud/cloud';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { EntryPopupComponent } from '../../shared/entry-popup.component';
import { declared } from './declared-style.fixture';
import { panelRecordOf } from './graph-record-panel.component';
import { BETA, HUB, answer, el, entity, mount, reads, text, type Page } from './graph-record-panel.fixture';

const RENAMED = 'Hub, renamed', RETYPED = 'organisation';
const LONG_TYPE = 'a'.repeat(45), LONG_TAG = `https://example.com/${'x'.repeat(60)}`;
const HOSTILE = '<img src=x onerror=window.__hostile=1>';
/** How many relations the self-edge cloud's first record has in the graph: the edge to the other record; its own self-edge is not among the edges. */
const GRAPH_RELATIONS = 1;
const IN_THE_GRAPH: Record<string, RegExp> = { en: /in the graph/, de: /im Graph/, pl: /w grafie/ };

/** A clipboard on the real `navigator`, whose other members stay: a copy of it would lose the user agent the editor's inputs read. */
function withClipboard(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
}

afterEach(() => {
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

const edited = (id: string, name: string, type: string): Entity => ({ ...entity(id, name, 'Leads the team.'), type });
const popup = (p: Page): EntryPopupComponent => p.f.debugElement.query(By.directive(EntryPopupComponent)).componentInstance as EntryPopupComponent;
const rights = (p: Page, body: object): void => { p.http.expectOne('/api/tokens/me').flush(body); };

/** The panel with its read answered and the editor opened. */
function opened(record = HUB): Page {
  const p = mount(record);
  answer(reads(p)[0]!, [entity(record.id, record.name, 'Leads the team.')]);
  p.f.detectChanges();
  (el(p).querySelector('button.rec-open') as HTMLButtonElement).click();
  p.f.detectChanges();
  return p;
}

describe('the header follows the record (finding 2)', () => {
  it('shows the name and type the read answers once it does', () => {
    const p = mount();
    expect(text(p, '.rec-name')).toBe('Hub');
    answer(reads(p)[0]!, [edited('hub', RENAMED, RETYPED)]);
    p.f.detectChanges();
    expect(text(p, '.rec-name')).toBe(RENAMED);
    expect(text(p, '.rec-type')).toBe(RETYPED);
  });

  it('after a save through the editor the header, Copy name and the cloud take the new name and type', async () => {
    const writeText = vi.fn(async () => undefined);
    withClipboard(writeText);
    const p = opened();
    const saved = vi.fn();
    p.c.saved.subscribe(saved);
    popup(p).saved.emit({});
    p.f.detectChanges();
    expect(el(p).querySelector('app-entry-popup'), 'the editor closes after a save').toBeNull();
    answer(reads(p)[0]!, [edited('hub', RENAMED, RETYPED)]);
    p.f.detectChanges();
    expect(text(p, '.rec-name')).toBe(RENAMED);
    expect(text(p, '.rec-type')).toBe(RETYPED);
    expect(saved).toHaveBeenCalledWith({ id: 'hub', name: RENAMED, type: RETYPED });
    (el(p).querySelector('button.rec-copy') as HTMLButtonElement).click();
    expect(writeText).toHaveBeenCalledWith(RENAMED);
  });

  it('after a save with warnings the editor stays open, the record is read again and the cloud is told', () => {
    const p = opened();
    const saved = vi.fn();
    p.c.saved.subscribe(saved);
    popup(p).savedWithWarnings.emit({});
    p.f.detectChanges();
    expect(el(p).querySelector('app-entry-popup')).not.toBeNull();
    answer(reads(p)[0]!, [edited('hub', RENAMED, RETYPED)]);
    p.f.detectChanges();
    expect(saved).toHaveBeenCalledWith({ id: 'hub', name: RENAMED, type: RETYPED });
  });

  it('a read that is not after a save tells the cloud nothing', () => {
    const p = mount();
    const saved = vi.fn();
    p.c.saved.subscribe(saved);
    answer(reads(p)[0]!, [edited('hub', RENAMED, RETYPED)]);
    expect(saved).not.toHaveBeenCalled();
  });

  it('the editor of a record of a personal view is for the member space that holds it', () => {
    const p = opened(BETA);
    expect(popup(p).spaceId).toBe('home');
  });
});

describe('the read gives up (finding 4)', () => {
  it('after the cloud read\'s give-up time shows the failed state with Retry, and Retry reads again', () => {
    vi.useFakeTimers();
    const p = mount();
    const [first] = reads(p);
    vi.advanceTimersByTime(WAIT_GIVE_UP_MS + 1);
    p.f.detectChanges();
    expect(first!.cancelled).toBe(true);
    expect(el(p).querySelector('[role="tabpanel"] app-error-state')).not.toBeNull();
    expect(text(p, 'app-error-state')).toContain('graph.waiting.gaveUp');
    (el(p).querySelector('app-error-state button') as HTMLButtonElement).click();
    p.f.detectChanges();
    expect(reads(p)).toHaveLength(1);
    expect(el(p).querySelector('[role="tabpanel"] [role="status"]')?.textContent?.trim()).toBe('graph.record.loading');
  });
});

describe('the permission to edit (finding 7)', () => {
  it('is read once when the panel is made, so the editor opens as the reader may use it', () => {
    const p = mount();
    rights(p, { rights: { instanceAdmin: true } });
    answer(reads(p)[0]!, [entity('hub', 'Hub', 'Leads the team.')]);
    p.f.detectChanges();
    (el(p).querySelector('button.rec-open') as HTMLButtonElement).click();
    p.f.detectChanges();
    expect(popup(p).canEdit).toBe(true);
    expect(p.http.match('/api/tokens/me'), 'opening the editor asks nothing').toHaveLength(0);
  });

  it('is not waited for after the panel is gone', () => {
    const p = mount();
    const me = p.http.expectOne('/api/tokens/me');
    p.f.destroy();
    expect(me.cancelled).toBe(true);
  });
});

describe('Copy name is announced (finding 5)', () => {
  it('says Copied in a polite live region, and nothing before', async () => {
    withClipboard(async () => undefined);
    const p = mount();
    const region = (): HTMLElement => el(p).querySelector('.rec-acts [aria-live="polite"]') as HTMLElement;
    expect(region().textContent?.trim()).toBe('');
    (el(p).querySelector('button.rec-copy') as HTMLButtonElement).click();
    await Promise.resolve(); await Promise.resolve();
    p.f.detectChanges();
    expect(region().textContent?.trim()).toBe('graph.record.copied');
  });
});

describe('long words do not break the panel (finding 6)', () => {
  it('lets a type of 45 characters shrink and wrap, and never lets close shrink', () => {
    const p = mount({ ...HUB, type: LONG_TYPE });
    expect(text(p, '.rec-type')).toBe(LONG_TYPE);
    expect(declared('.rec-close')['flex-shrink']).toBe('0');
    expect(declared('.rec-type')['min-width']).toMatch(/^0(px)?$/);
    expect(declared('.rec-type')['overflow-wrap']).toBe('anywhere');
  });

  it('lets a tag of 80 characters wrap inside the panel instead of widening it', () => {
    const p = mount();
    answer(reads(p)[0]!, [{ ...entity('hub', 'Hub', 'Leads the team.'), tags: [LONG_TAG] }]);
    p.f.detectChanges();
    expect(text(p, '.data-tag')).toBe(LONG_TAG);
    expect(declared('.data-tag')['overflow-wrap']).toBe('anywhere');
    expect(declared('.data-tag')['max-width']).toBe('100%');
  });
});

describe('a name that is markup is text (finding 10)', () => {
  it('creates no element in the header or the Data tab', () => {
    const p = mount({ ...HUB, name: HOSTILE, type: HOSTILE });
    answer(reads(p)[0]!, [{ ...edited('hub', HOSTILE, HOSTILE), description: HOSTILE, tags: [HOSTILE] }]);
    p.f.detectChanges();
    expect(el(p).querySelectorAll('img')).toHaveLength(0);
    expect(text(p, '.rec-name')).toBe(HOSTILE);
    expect(text(p, '.data-desc')).toBe(HOSTILE);
  });
});

describe('the relation count says what it counts (finding 8)', () => {
  const selfEdge = parseGraphCloud({
    space: 'work', revision: 'r', members: ['work'], memberRecords: [2], ids: ['hub', 'a'], names: ['Hub', 'Alpha'], types: ['person'], type: [0, 0],
    labels: ['knows'], edges: [0, 0, 0, 1], edgeLabel: [0, 0], edgesLeftOut: 0,
  });

  it.each(Object.keys(IN_THE_GRAPH))('is worded as relations in the graph in %s', (lang) => {
    const words = JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
    for (const form of ['one', 'few', 'many', 'other']) expect(words[`graph.record.relations.${form}`], `${lang} ${form}`).toMatch(IN_THE_GRAPH[lang]!);
  });

  it('a record with an edge to itself shows the relations the graph holds for it, said to be the graph\'s', () => {
    const words = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Record<string, string>;
    const record = panelRecordOf(selfEdge, 0);
    expect(record.relations).toBe(GRAPH_RELATIONS);
    const p = mount(record, words);
    expect(text(p, '.rec-relations')).toBe('1 relation in the graph');
  });
});
