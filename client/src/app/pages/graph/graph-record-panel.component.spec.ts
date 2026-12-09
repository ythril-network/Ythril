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
import { TestBed } from '@angular/core/testing';
import { readFileSync } from 'node:fs';
import { BETA, EN, HUB, answer, el, entity, mount, reads, text, type Page } from './graph-record-panel.fixture';
import { declared, declaredText } from './declared-style.fixture';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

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

  it('Data and Relations are buttons in a tablist, each naming the panel it controls; the active one alone is in the tab order and shown', () => {
    const p = mount();
    const list = el(p).querySelector('[role="tablist"]') as HTMLElement;
    expect(list.getAttribute('aria-label')).toBe('graph.record.tabs');
    const tabs = Array.from(list.querySelectorAll<HTMLElement>('[role="tab"]'));
    expect(tabs.map((t) => t.textContent?.trim())).toEqual(['graph.record.tab.data', 'graph.record.tab.relations']);
    expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    expect(tabs.map((t) => t.getAttribute('tabindex'))).toEqual(['0', '-1']);
    const panels = tabs.map((t) => el(p).querySelector(`#${t.getAttribute('aria-controls')}`) as HTMLElement);
    tabs.forEach((t, k) => {
      expect(t.tagName).toBe('BUTTON');
      expect(panels[k]!.getAttribute('role')).toBe('tabpanel');
      expect(panels[k]!.getAttribute('aria-labelledby')).toBe(t.id);
    });
    expect(panels.map((x) => x.hidden)).toEqual([false, true]);
    expect(el(p).querySelector('app-graph-record-relations')).toBeNull();
  });
});

describe('the Relations tab (C1)', () => {
  const tabs = (p: Page): HTMLButtonElement[] => Array.from(el(p).querySelectorAll<HTMLButtonElement>('[role="tab"]'));
  const key = (t: HTMLElement, k: string): void => { t.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); };
  const shownPanels = (p: Page): HTMLElement[] => Array.from(el(p).querySelectorAll<HTMLElement>('[role="tabpanel"]')).filter((x) => !x.hidden);

  it('Right and Left switch between Data and Relations, moving the focus, the selection and the tab order; one tab panel shows at a time', () => {
    const p = mount();
    document.body.appendChild(p.f.nativeElement as HTMLElement);
    const [data, relations] = tabs(p);
    data!.focus();
    key(data!, 'ArrowRight');
    p.f.detectChanges();
    expect(document.activeElement).toBe(relations);
    expect(tabs(p).map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    expect(tabs(p).map((t) => t.getAttribute('tabindex'))).toEqual(['-1', '0']);
    expect(shownPanels(p).map((x) => x.id)).toEqual([relations!.getAttribute('aria-controls')]);
    expect(shownPanels(p)[0]!.querySelector('app-graph-record-relations')).not.toBeNull();
    expect(shownPanels(p)[0]!.querySelector('app-graph-record-data, .rec-state')).toBeNull();
    key(relations!, 'ArrowRight');
    p.f.detectChanges();
    expect(document.activeElement).toBe(data);
    expect(tabs(p).map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    key(data!, 'ArrowLeft');
    p.f.detectChanges();
    expect(document.activeElement).toBe(relations);
    key(relations!, 'ArrowLeft');
    p.f.detectChanges();
    expect(document.activeElement).toBe(data);
    expect(shownPanels(p).map((x) => x.id)).toEqual([data!.getAttribute('aria-controls')]);
    expect(el(p).querySelector('app-graph-record-relations')).toBeNull();
    (p.f.nativeElement as HTMLElement).remove();
  });

  it('a click on Relations shows the picked record\'s relations, and an entry there asks the cloud to pick its record', () => {
    const p = mount();
    const picked = vi.fn();
    p.c.pick.subscribe(picked);
    tabs(p)[1]!.click();
    p.f.detectChanges();
    const alpha = Array.from(el(p).querySelectorAll<HTMLButtonElement>('button.rel-btn')).find((b) => b.textContent?.includes('Alpha'));
    expect(alpha).toBeDefined();
    alpha!.click();
    expect(picked).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('Home and End on the tablist select the first and the last tab, moving the focus', () => {
    const p = mount();
    document.body.appendChild(p.f.nativeElement as HTMLElement);
    const [data, relations] = tabs(p);
    data!.focus();
    key(data!, 'End');
    p.f.detectChanges();
    expect(document.activeElement).toBe(relations);
    expect(tabs(p).map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    key(relations!, 'Home');
    p.f.detectChanges();
    expect(document.activeElement).toBe(data);
    expect(tabs(p).map((t) => t.getAttribute('aria-selected'))).toEqual(['true', 'false']);
    (p.f.nativeElement as HTMLElement).remove();
  });

  it('a pick from the Relations tab moves the focus to the record\'s heading, which the pick may have taken the focused button from, and says which record is shown', () => {
    const p = mount(HUB, { ...EN, 'graph.record.rel.picked': 'Showing {{name}}' });
    document.body.appendChild(p.f.nativeElement as HTMLElement);
    tabs(p)[1]!.click();
    p.f.detectChanges();
    const alpha = Array.from(el(p).querySelectorAll<HTMLButtonElement>('button.rel-btn')).find((b) => b.textContent?.includes('Alpha'))!;
    alpha.focus();
    expect(document.activeElement).toBe(alpha);
    alpha.click();
    // the cloud picks Alpha: the panel gets its record, whose relations have no `knows` outgoing, so the focused button goes
    p.f.componentRef.setInput('record', { id: 'a', name: 'Alpha', type: 'thing', relations: 1, space: 'work' });
    p.f.componentRef.setInput('index', 1);
    p.f.detectChanges();
    expect(Array.from(el(p).querySelectorAll('button.rel-btn')).includes(alpha)).toBe(false);
    const heading = el(p).querySelector('.rec-name') as HTMLElement;
    expect(document.activeElement).toBe(heading);
    expect(text(p, '.rec-picked')).toBe('Showing Alpha');
    (p.f.nativeElement as HTMLElement).remove();
  });
});

describe('the bottom sheet on a phone (C3, Q-1080)', () => {
  const PHONE = 'max-width: 700px';
  const grip = (p: Page): HTMLButtonElement => el(p).querySelector('button.rec-grip') as HTMLButtonElement;

  it.each(['en', 'de', 'pl'])('the grip is a button with a name in %s', (lang) => {
    const words = JSON.parse(readFileSync(`public/assets/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
    const p = mount(HUB, words);
    expect(grip(p), 'a grip in the sheet').not.toBeNull();
    const name = grip(p).getAttribute('aria-label') ?? '';
    expect(name, `${lang}: the grip's name`).toMatch(/\p{L}/u);
    expect(name.startsWith('graph.'), `${lang}: ${name}`).toBe(false);
  });

  it('the grip is lowered at first; activating it raises the sheet to full height, and again lowers it, with aria-expanded saying which', () => {
    const p = mount();
    const host = el(p);
    // a native button: Enter and Space activate it as a click does, so the click is its one handler
    expect(grip(p)?.tagName).toBe('BUTTON');
    expect(grip(p).getAttribute('type')).toBe('button');
    expect(grip(p).getAttribute('aria-expanded')).toBe('false');
    expect(host.classList.contains('sheet-full')).toBe(false);
    grip(p).click();
    p.f.detectChanges();
    expect(grip(p).getAttribute('aria-expanded')).toBe('true');
    expect(host.classList.contains('sheet-full')).toBe(true);
    grip(p).click();
    p.f.detectChanges();
    expect(grip(p).getAttribute('aria-expanded')).toBe('false');
    expect(host.classList.contains('sheet-full')).toBe(false);
  });

  it('the grip comes first in the sheet, so the keyboard reaches it, then close, the actions and both tabs', () => {
    const p = mount();
    const order = Array.from(el(p).querySelectorAll<HTMLElement>('button')).filter((b) => b.getAttribute('tabindex') !== '-1');
    expect(order[0]).toBe(grip(p));
    const after = (sel: string): boolean => order.indexOf(el(p).querySelector(sel) as HTMLElement) > 0;
    expect(after('button.rec-close') && after('button.rec-open') && after('[role="tab"][aria-selected="true"]')).toBe(true);
    expect(el(p).querySelectorAll('[role="tab"]')).toHaveLength(2);
  });

  it('the grip shows only on a phone, sticky over the header, which moves down by its height', () => {
    mount();
    expect(declared('.rec-grip')['display']).toBe('none');
    expect(declaredText('.rec-grip', PHONE)).toMatch(/display:\s*flex/);
    expect(declaredText('.rec-grip', PHONE)).toMatch(/position:\s*sticky/);
    expect(declaredText('.rec-head', PHONE)).toMatch(/top:\s*20px/);
  });
});

describe('one rule each, named once (pre-ship fix round 4, items 9 and 11)', () => {
  const code = (file: string): string => readFileSync(`src/app/pages/graph/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  it('item 9: the tablist\'s keys are the shared roving rule, not a second hand-written one', () => {
    const src = code('graph-record-panel.component.ts');
    expect(src).toMatch(/\brovingIndex\(/);
    expect(src, 'no hand-written arrow rule').not.toMatch(/ArrowRight|ArrowLeft|'Home'|'End'/);
  });

  it('item 11: what a screen reader is told after a pick is the panel\'s pickedAnnouncement, and `picked` is the cloud\'s record alone', () => {
    const p = mount(HUB, { ...EN, 'graph.record.rel.picked': 'Showing {{name}}' });
    const panel = p.c as unknown as { pickedAnnouncement?: () => string; picked?: unknown };
    expect(typeof panel.pickedAnnouncement, 'the announcement signal is named for what it holds').toBe('function');
    expect(panel.picked, 'the panel holds no `picked`').toBeUndefined();
    (p.c as unknown as { onRelationPick: (v: number) => void }).onRelationPick(1);
    p.f.detectChanges();
    expect(panel.pickedAnnouncement?.()).toBe('Showing Alpha');
    expect(text(p, '.rec-picked')).toBe('Showing Alpha');
  });
});
