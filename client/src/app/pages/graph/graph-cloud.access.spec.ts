/**
 * The Graph tab by keyboard, by screen reader, with reduced motion and without WebGL2 (bundle-441, Q-1085: R26-R32; challenge F8, F9, F10 and
 * the unproven list's focus-without-a-renderer; the alternative's pick 4).
 *
 * Mounted with the Graph specs' harness. Each case is a clause of the doneWhen or an amendment:
 * - every control has an accessible name, with a record open and with none (R26);
 * - the canvas keys: arrows orbit, + and - zoom, 0 fits, Escape clears the pick, "/" goes to search (R27);
 * - every record the screen-reader list names is a button in a side list: the whole-space panel with no pick, the record panel's Neighbourhood
 *   list with one, which reads the same array (R28, R29, F9, the alternative's pick 4);
 * - the polite live region says the count once typing stops, and never the same sentence twice in a row (R30, F10);
 * - reduced motion lands a pick, a search fit and Pull forward at once (R31);
 * - without WebGL2 the tab says so, and search, filters, the side lists, the record panel and a focus record work (R32);
 * - a pick from a side list puts the focus on the record panel; a filter that closes the record from there puts it on the canvas (F8).
 */
import { describe, expect, it, vi } from 'vitest';
import { fitCamera } from '../../core/graph-cloud/camera';
import {
  COUNT_SETTLE_MS, FINAL, H, IDS, SEARCH_WAIT_MS, TIMER_SLACK_MS, W, answer, button, camera, canvas, dotPositions, el, key, keyOnSearch, loaded,
  mount, openName, openRelations, panelOf, pickDotOf, priv, reducedMotion, searchField, settle, startCamera, typeInto, typeSearch, urlOf, wait, withoutWebGl,
  type Page,
} from './graph-cloud.harness.fixture';

const at = (id: string): number => IDS.indexOf(id);
const NAMES = ['Hub', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'];
const nameIn = (text: string | null | undefined): string | undefined => NAMES.find((n) => text?.includes(n));

/** The accessible name a screen reader gives `e`: aria-label, aria-labelledby, a wrapping or linked label, its text, else its title. */
function accessibleName(e: HTMLElement): string {
  const label = e.getAttribute('aria-label')?.trim();
  if (label) return label;
  const by = e.getAttribute('aria-labelledby');
  if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
  if (e instanceof HTMLInputElement) {
    const linked = e.closest('label') ?? (e.id ? document.querySelector(`label[for="${e.id}"]`) : null);
    if (linked?.textContent?.trim()) return linked.textContent.trim();
  }
  return e.textContent?.trim() || (e.getAttribute('title') ?? '').trim();
}
function unnamed(p: Page): string[] {
  return Array.from(el(p).querySelectorAll<HTMLElement>('button, input, summary, select, textarea, [role="button"], [role="tab"]'))
    .filter((e) => accessibleName(e) === '')
    .map((e) => e.outerHTML.slice(0, 120));
}
const srNames = (p: Page): string[] => Array.from(el(p).querySelectorAll('app-graph-cloud-sr-list li')).map((li) => li.textContent?.trim() ?? '');
const liveText = (p: Page): string => el(p).querySelector('p.sr-only[aria-live="polite"]')?.textContent?.trim() ?? '';
const wholeButtons = (p: Page): string[] =>
  Array.from(el(p).querySelectorAll<HTMLButtonElement>('app-graph-whole-panel button')).map((b) => nameIn(b.textContent)).filter((n): n is string => !!n);

async function attached(): Promise<Page> {
  const p = await loaded();
  document.body.appendChild(el(p));
  return p;
}

describe('names (R26)', () => {
  it('every button, field, summary and checkbox of the tab has an accessible name, with a record open and with none', async () => {
    const p = await attached();
    for (const m of Array.from(el(p).querySelectorAll('details'))) m.open = true;
    p.fixture.detectChanges();
    expect(unnamed(p), 'with no record open').toEqual([]);
    pickDotOf(p, at('hub'));
    for (const m of Array.from(el(p).querySelectorAll('details'))) m.open = true;
    p.fixture.detectChanges();
    expect(unnamed(p), 'with a record open').toEqual([]);
    el(p).remove();
  });
});

describe('the canvas keys (R27)', () => {
  it('on the focused canvas the arrows orbit, + and - zoom, 0 fits, Escape clears the pick and "/" goes to search', async () => {
    reducedMotion();
    const p = await attached();
    pickDotOf(p, at('hub'));
    canvas(p).focus();
    const before = camera(p);
    key(p, 'ArrowLeft');
    p.frames.run(2);
    expect(camera(p).theta, 'the arrow orbits').not.toBeCloseTo(before.theta, 6);
    const far = camera(p).distance;
    key(p, '+');
    p.frames.run(3);
    expect(camera(p).distance, '+ zooms in').toBeLessThan(far);
    key(p, '-');
    key(p, '-');
    p.frames.run(4);
    expect(camera(p).distance, '- zooms out').toBeGreaterThan(far);
    key(p, '0');
    p.frames.run(5);
    expect(camera(p).distance, '0 fits the neighbourhood').toBeCloseTo(fitCamera(camera(p), FINAL, [0, 1, 2], W, H).distance, 3);
    canvas(p).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    p.fixture.detectChanges();
    expect(openName(p), 'Escape clears the pick').toBe('');
    canvas(p).focus();
    key(p, '/');
    p.fixture.detectChanges();
    expect(document.activeElement, '"/" goes to search').toBe(searchField(p));
    el(p).remove();
  });
});

describe('every record in view is reachable by Tab (R28, R29)', () => {
  it('with no pick, every record the SR list names is a button in the whole-space panel', async () => {
    const p = await attached();
    const named = srNames(p);
    expect(named.length, 'the list names the most connected').toBe(IDS.length);
    expect(named.slice(0, 2)).toEqual(['Hub', 'Alpha']);
    const reachable = wholeButtons(p);
    for (const n of named) expect(reachable, n).toContain(n);
    el(p).remove();
  });

  it('with matches, the SR list names the matches and each is a button in the whole-space panel', async () => {
    const p = await attached();
    await typeSearch(p, 'ta');
    expect(srNames(p)).toEqual(['Beta', 'Delta']);
    for (const n of srNames(p)) expect(wholeButtons(p), n).toContain(n);
    el(p).remove();
  });

  it('a search that matches nothing leaves the SR list empty, never the most connected that no button lists (review-c 1)', async () => {
    const p = await attached();
    await typeSearch(p, 'zzz');
    expect(srNames(p)).toEqual([]);
    expect(wholeButtons(p)).toEqual([]);
    el(p).remove();
  });

  it('pressing the open record\'s own Neighbourhood row announces nothing and keeps the record (review-c 8)', async () => {
    const p = await attached();
    pickDotOf(p, at('hub'));
    const own = Array.from(panelOf(p)?.querySelectorAll<HTMLButtonElement>('details.rec-hood button') ?? []).find((b) => b.getAttribute('aria-current') === 'true');
    expect(own, 'the open record\'s row').toBeDefined();
    own?.click();
    p.fixture.detectChanges();
    expect(openName(p)).toBe('Hub');
    expect(panelOf(p)?.querySelector('.rec-picked')?.textContent?.trim(), 'no "picked" announcement').toBe('');
    el(p).remove();
  });

  it('with a pick at depth 3, every neighbourhood member is a button in the record panel\'s Relations tab or its Neighbourhood list', async () => {
    reducedMotion();
    const p = await attached();
    pickDotOf(p, at('hub'));
    button(p, '.cloud-depth button', '3').click();
    p.fixture.detectChanges();
    p.frames.run(2);
    p.fixture.detectChanges();
    const named = srNames(p);
    expect([...named].sort(), 'hub, and alpha, beta, gamma within 3').toEqual(['Alpha', 'Beta', 'Gamma', 'Hub']);
    const hood = panelOf(p)?.querySelector('details.rec-hood') as HTMLDetailsElement | null;
    expect(hood, 'the Neighbourhood list').not.toBeNull();
    const listed = Array.from(hood?.querySelectorAll<HTMLButtonElement>('button') ?? []).map((b) => nameIn(b.textContent)).filter((n): n is string => !!n);
    expect([...listed].sort(), 'the Neighbourhood list reads the same array as the SR list').toEqual([...named].sort());
    const gamma = Array.from(hood?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) => b.textContent?.includes('Gamma'));
    gamma?.click();
    p.fixture.detectChanges();
    expect(openName(p), 'a depth-3 member opens from the list').toBe('Gamma');
    el(p).remove();
  });
});

describe('the live region (R30, F10)', () => {
  it('the polite live region says the shown counts once typing stops', async () => {
    const p = await attached();
    const region = el(p).querySelector('p.sr-only[aria-live="polite"]');
    expect(region?.getAttribute('role')).toBe('status');
    const heard: string[] = [];
    typeInto(p, 'a');
    await wait(SEARCH_WAIT_MS + TIMER_SLACK_MS);
    p.fixture.detectChanges();
    heard.push(liveText(p));
    typeInto(p, 'ta');
    await wait(SEARCH_WAIT_MS + TIMER_SLACK_MS);
    p.fixture.detectChanges();
    heard.push(liveText(p));
    await wait(COUNT_SETTLE_MS + TIMER_SLACK_MS);
    p.fixture.detectChanges();
    heard.push(liveText(p));
    expect(heard.slice(0, 2).some((t) => t.includes('4 matches')), `heard: ${heard.join(' | ')}`).toBe(false);
    expect(heard[2]).toContain('2 matches');
    el(p).remove();
  });

  it('says the shown counts when no search is set', async () => {
    const p = await attached();
    pickDotOf(p, at('hub'));
    await wait(COUNT_SETTLE_MS + TIMER_SLACK_MS);
    p.fixture.detectChanges();
    expect(liveText(p)).toBe('6 of 6 records · 4 of 4 edges');
    el(p).remove();
  });

  it('an empty space announces no count beside its empty notice (review-d 3)', async () => {
    const p = mount();
    const say = vi.spyOn(priv<{ say: (s: string) => void }>(p, 'live'), 'say');
    p.http.expectOne(urlOf('work')).flush({ ...answer('work'), memberRecords: [0], ids: [], names: [], type: [], edges: [], edgeLabel: [] });
    await settle();
    p.fixture.detectChanges();
    expect(el(p).querySelector('.cloud-empty'), 'the empty notice').not.toBeNull();
    expect(say).not.toHaveBeenCalled();
  });

  it('a reload says the counts again, even when they read as the last ones did (review-c 7)', async () => {
    const p = await attached();
    const live = priv<{ say: (s: string) => void }>(p, 'live');
    const say = vi.spyOn(live, 'say');
    p.c.load();
    p.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    p.frames.run(5);
    p.fixture.detectChanges();
    expect(say).toHaveBeenCalledWith('6 of 6 records · 4 of 4 edges');
    el(p).remove();
  });

  it('a change that leaves the same sentence does not empty and refill the region', async () => {
    const p = await attached();
    await typeSearch(p, 'ta');
    await wait(COUNT_SETTLE_MS + TIMER_SLACK_MS);
    p.fixture.detectChanges();
    expect(liveText(p)).toContain('2 matches');
    await typeSearch(p, 'TA', 2);
    expect(liveText(p), 'the same two matches: nothing new to say').toContain('2 matches');
    await wait(COUNT_SETTLE_MS + TIMER_SLACK_MS);
    p.fixture.detectChanges();
    expect(liveText(p)).toContain('2 matches');
    el(p).remove();
  });
});

describe('reduced motion (R31)', () => {
  it('with reduced motion a pick, a search fit and Pull forward land at once', async () => {
    reducedMotion();
    const searched = await attached();
    await typeSearch(searched, 'ta');
    expect(camera(searched).distance, 'the search fit landed at the next frame').toBeCloseTo(fitCamera(startCamera(), FINAL, ['b', 'd'].map(at), W, H).distance, 3);
    el(searched).remove();
    const p = await attached();
    pickDotOf(p, at('hub'));
    expect(camera(p).distance, 'the pick fit landed at the next frame').toBeCloseTo(fitCamera(startCamera(), FINAL, [0, 1, 2], W, H).distance, 3);
    button(p, '.cloud-pull button').click();
    p.fixture.detectChanges();
    p.frames.run(3);
    const landed = dotPositions(p);
    p.frames.run(3 + 10_000);
    expect(dotPositions(p), 'Pull forward was already where it ends').toEqual(landed);
    expect(landed).not.toEqual(Array.from(FINAL));
    el(p).remove();
  });
});

describe('without WebGL2 (R32)', () => {
  async function noGl(focus?: string): Promise<Page> {
    withoutWebGl();
    const p = mount('work', focus);
    p.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    p.fixture.detectChanges();
    document.body.appendChild(el(p));
    return p;
  }

  it('without WebGL2 the tab says so, and search, filters, the side lists and the record panel work', async () => {
    const p = await noGl();
    expect(el(p).querySelector('.cloud-nowebgl')?.textContent).toContain('graph.cloud.noWebGl');
    expect(el(p).querySelector('.cloud-counts')?.textContent?.trim()).toBe('6 of 6 records · 4 of 4 edges');
    expect(wholeButtons(p).slice(0, 2), 'the most connected are listed').toEqual(['Hub', 'Alpha']);
    typeInto(p, 'a');
    await wait(SEARCH_WAIT_MS + TIMER_SLACK_MS);
    p.fixture.detectChanges();
    expect(el(p).querySelector('app-view-bar-search')?.textContent).toContain('4 matches');
    expect(wholeButtons(p).slice(0, 4)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
    keyOnSearch(p, 'Enter');
    p.fixture.detectChanges();
    expect(openName(p), 'the record panel opens without a renderer').toBe('Alpha');
    expect(srNames(p).sort(), 'the neighbourhood is walked without a renderer').toEqual(['Alpha', 'Gamma', 'Hub']);
    keyOnSearch(p, 'Escape');
    const types = Array.from(el(p).querySelectorAll<HTMLElement>('app-view-bar-menu'))[0];
    const details = types.querySelector('details') as HTMLDetailsElement;
    details.open = true;
    p.fixture.detectChanges();
    const person = Array.from(types.querySelectorAll('label')).find((l) => l.textContent?.includes('person'))?.querySelector('input') as HTMLInputElement;
    person.click();
    p.fixture.detectChanges();
    expect(el(p).querySelector('.cloud-counts')?.textContent?.trim(), 'the filter applies without a renderer').toBe('4 of 6 records · 1 of 4 edges');
    expect(el(p).querySelector('.cloud-reset'), 'Reset view is offered while a filter is set, without WebGL').not.toBeNull();
    el(p).remove();
  });

  it('without WebGL2 the panel\'s close puts the focus on the whole-space panel\'s title, never on the hidden canvas (review-c 2)', async () => {
    const p = await noGl('a');
    expect(openName(p)).toBe('Alpha');
    button(p, '.rec-close').click();
    p.fixture.detectChanges();
    await p.fixture.whenStable();
    p.fixture.detectChanges();
    expect(document.activeElement, 'not the hidden canvas').not.toBe(canvas(p));
    expect(document.activeElement?.classList.contains('whole-title'), 'the whole-space panel\'s title').toBe(true);
    el(p).remove();
  });

  it('a focus record opens its panel without a renderer', async () => {
    const p = await noGl('a');
    expect(openName(p)).toBe('Alpha');
    el(p).remove();
  });
});

describe('placement and order (vet g1, challenge F6)', () => {
  it('Whole cloud sits in the stage after the canvas, so Tab reaches the canvas first', async () => {
    const p = await loaded();
    const whole = el(p).querySelector('.cloud-whole') as HTMLElement;
    expect(whole?.closest('.cloud-stage'), 'in the stage corner').not.toBeNull();
    expect(canvas(p).compareDocumentPosition(whole) & Node.DOCUMENT_POSITION_FOLLOWING, 'after the canvas in document order').toBeTruthy();
  });

  it('the focus note sits in the bar\'s tools slot, not dropped', async () => {
    const p = await loaded('work', 'not-a-record');
    const note = el(p).querySelector('.cloud-note');
    expect(note?.textContent).toContain('graph.cloud.focusMissing');
    expect(note?.closest('app-view-bar [vbTools]'), 'in the tools slot').not.toBeNull();
  });

  it('the phone fold button is not offered before the cloud is parsed', () => {
    const p = mount();
    expect(el(p).querySelector('button.cloud-tools-toggle'), 'nothing to fold yet').toBeNull();
    p.http.expectOne(urlOf('work')).flush(answer('work'));
  });
});

describe('the focus after a pick and after a filter closes the record (F8)', () => {
  it('a pick from a side list moves the focus to the record panel', async () => {
    const p = await attached();
    const alpha = Array.from(el(p).querySelectorAll<HTMLButtonElement>('app-graph-whole-panel button')).find((b) => b.textContent?.includes('Alpha'));
    alpha?.focus();
    alpha?.click();
    p.fixture.detectChanges();
    p.frames.run(2);
    p.fixture.detectChanges();
    expect(openName(p)).toBe('Alpha');
    expect(document.activeElement?.closest('app-graph-record-panel'), 'the focus is on the record panel, not lost to the page').not.toBeNull();
    el(p).remove();
  });

  // Pre-ship lens sweep, I1: the open-edge button of a relation row unmounted the record panel and the edge panel took no focus, so a keyboard
  // user (Enter on that button) was dropped to the page; and an end button of the edge panel picked a record the same way.
  it('Enter on a relation row\'s open-edge button moves the focus to the edge panel\'s label, and an end button of that panel moves it to the record panel\'s heading', async () => {
    const p = await attached();
    pickDotOf(p, at('hub'));
    const rows = openRelations(p)?.querySelectorAll<HTMLButtonElement>('button.rel-edge') ?? [];
    expect(rows.length, 'hub has relation rows with an open-edge button').toBeGreaterThan(0);
    rows[0].focus();
    rows[0].click();
    p.fixture.detectChanges();
    p.frames.run(2);
    p.fixture.detectChanges();
    const edgePanel = el(p).querySelector('app-graph-edge-panel');
    expect(edgePanel, 'the edge panel opened').not.toBeNull();
    expect(document.activeElement, 'the focus is on the edge panel\'s label, not lost to the page').toBe(edgePanel?.querySelector('.edge-label'));
    edgePanel?.querySelectorAll<HTMLButtonElement>('.edge-end')[1].click();
    p.fixture.detectChanges();
    p.frames.run(3);
    p.fixture.detectChanges();
    expect(openName(p), 'the end record opened').not.toBe('');
    expect(document.activeElement, 'the focus is on the record panel\'s heading').toBe(panelOf(p)?.querySelector('.rec-name'));
    el(p).remove();
  });

  it('a filter that closes the record while the focus is in its panel puts the focus on the canvas', async () => {
    const p = await attached();
    pickDotOf(p, at('a'));
    const inPanel = panelOf(p)?.querySelector<HTMLElement>('button, [tabindex]');
    inPanel?.focus();
    expect(document.activeElement?.closest('app-graph-record-panel')).not.toBeNull();
    priv<(types: ReadonlySet<string>) => void>(p, 'setHiddenTypes').call(p.c, new Set(['thing']));
    p.fixture.detectChanges();
    p.frames.run(3);
    expect(openName(p)).toBe('');
    expect(document.activeElement).toBe(canvas(p));
    el(p).remove();
  });
});
