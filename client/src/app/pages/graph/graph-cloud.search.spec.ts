/**
 * Search on the Graph tab (bundle-441, Q-1082: R1-R8, with challenge F1 and F2, vet g1's Escape, vet g2 R1 and T5).
 *
 * Mounted with the Graph specs' harness: six records, Hub (degree 2), Alpha (2), Beta, Gamma, Delta and Epsilon (1 each). "a" matches Alpha,
 * Beta, Gamma and Delta; "ta" matches Beta and Delta. Each case is a clause of the doneWhen or an amendment:
 * - typing lights the matches in place at full alpha and labels them, dims the rest, and flies the camera to frame them (R1-R3);
 * - the field counts the matches and the whole-space panel lists them most connected first (R4, R5);
 * - Enter opens the most connected match, at once, on the latest text (R6, vet g2 R1); "/" on the canvas goes to search (R7);
 * - Escape in search clears it and keeps the pick; Escape in an empty search goes back to the canvas (R8, vet g1);
 * - a search with a record open clears the pick, so the matches show (F1); a search runs 120 ms after the last keystroke, and a pending one
 *   is dropped when the tab goes (vet g2 R1); a reload keeps the search (T5); Whole cloud clears it.
 */
import { describe, expect, it } from 'vitest';
import { boundingSphere, fitCamera } from '../../core/graph-cloud/camera';
import { BASE_DOT_ALPHA } from '../../core/graph-cloud/renderer';
import {
  FADED, FINAL, H, IDS, SEARCH_WAIT_MS, TIMER_SLACK_MS, W, answer, camera, canvas, dotAlpha, el, keyOnSearch, labels, loaded, openName, pickDotOf,
  reducedMotion, searchField, settle, startCamera, typeInto, typeSearch, urlOf, wait,
} from './graph-cloud.harness.fixture';

const at = (id: string): number => IDS.indexOf(id);
const MATCH_A = ['a', 'b', 'c', 'd'].map(at);
const MATCH_TA = ['b', 'd'].map(at);
const others = (matches: number[]): number[] => IDS.map((_, i) => i).filter((i) => !matches.includes(i));
const wholePanelNames = (root: HTMLElement): string[] =>
  Array.from(root.querySelectorAll<HTMLButtonElement>('app-graph-whole-panel button'))
    .map((b) => ['Hub', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].find((n) => b.textContent?.includes(n)))
    .filter((n): n is string => n !== undefined);

describe('typing in search (R1-R3)', () => {
  it('typing in search draws the matches at full alpha and labels them as matches', async () => {
    const page = await loaded();
    await typeSearch(page, 'ta');
    const alpha = dotAlpha(page);
    for (const i of MATCH_TA) expect(alpha[i], IDS[i]).toBe(1);
    expect(labels(page)).toEqual(expect.arrayContaining(['Beta', 'Delta']));
  });

  it('typing in search dims every record that does not match', async () => {
    const page = await loaded();
    await typeSearch(page, 'ta');
    const alpha = dotAlpha(page);
    for (const i of others(MATCH_TA)) expect(alpha[i], IDS[i]).toBeCloseTo(FADED, 6);
  });

  it('typing in search flies the camera to frame the matches', async () => {
    reducedMotion();
    const page = await loaded();
    await typeSearch(page, 'ta');
    page.frames.run(2);
    const want = fitCamera(startCamera(), FINAL, MATCH_TA, W, H);
    expect(camera(page).distance).toBeCloseTo(want.distance, 3);
    expect(camera(page).target[0]).toBeCloseTo(boundingSphere(FINAL, MATCH_TA)?.centre[0] ?? Number.NaN, 3);
  });

  it('runs 120 ms after the last keystroke, not on each one', async () => {
    const page = await loaded();
    typeInto(page, 't');
    typeInto(page, 'ta');
    page.frames.run(1);
    expect(dotAlpha(page)[at('hub')], 'nothing dimmed while typing').toBeCloseTo(BASE_DOT_ALPHA, 6);
    await wait(SEARCH_WAIT_MS + TIMER_SLACK_MS);
    page.fixture.detectChanges();
    page.frames.run(2);
    expect(dotAlpha(page)[at('hub')]).toBeCloseTo(FADED, 6);
    expect(dotAlpha(page)[at('b')]).toBe(1);
  });

  it('a search still waiting when the tab is destroyed draws nothing and asks for no frame', async () => {
    const page = await loaded();
    typeInto(page, 'ta');
    const drawn = page.rec.draws.length;
    page.fixture.destroy();
    await wait(SEARCH_WAIT_MS + TIMER_SLACK_MS);
    expect(page.rec.draws.length).toBe(drawn);
    expect(page.frames.pending()).toEqual([]);
  });
});

describe('the count and the list of matches (R4, R5)', () => {
  it('the search field\'s count reads the number of matches', async () => {
    const page = await loaded();
    await typeSearch(page, 'a');
    expect(el(page).querySelector('app-view-bar-search')?.textContent).toContain('4 matches');
    await typeSearch(page, 'ta', 2);
    expect(el(page).querySelector('app-view-bar-search')?.textContent).toContain('2 matches');
  });

  it('the whole-space panel lists the matches most connected first', async () => {
    const page = await loaded();
    await typeSearch(page, 'a');
    expect(wholePanelNames(el(page)).slice(0, MATCH_A.length)).toEqual(['Alpha', 'Beta', 'Gamma', 'Delta']);
  });
});

describe('Enter, "/" and Escape (R6-R8)', () => {
  it('Enter in search opens the most connected match in the record panel', async () => {
    const page = await loaded();
    await typeSearch(page, 'a');
    keyOnSearch(page, 'Enter');
    page.frames.run(2);
    page.fixture.detectChanges();
    expect(openName(page)).toBe('Alpha');
  });

  it('Enter acts at once on the text just typed, without waiting', async () => {
    const page = await loaded();
    typeInto(page, 'ta');
    keyOnSearch(page, 'Enter');
    page.frames.run(1);
    page.fixture.detectChanges();
    expect(openName(page), 'Beta is the first of "ta" by degree, then index').toBe('Beta');
  });

  it('"/" on the focused canvas puts the focus in the search field', async () => {
    const page = await loaded();
    document.body.appendChild(el(page));
    canvas(page).focus();
    const ev = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
    canvas(page).dispatchEvent(ev);
    page.fixture.detectChanges();
    expect(document.activeElement).toBe(searchField(page));
    expect(ev.defaultPrevented, 'the "/" is not typed into the field').toBe(true);
    el(page).remove();
  });

  it('"/" typed in the search field is the field\'s character, not a jump', async () => {
    const page = await loaded();
    document.body.appendChild(el(page));
    searchField(page).focus();
    const ev = keyOnSearch(page, '/');
    expect(ev.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(searchField(page));
    el(page).remove();
  });

  it('Escape in search clears the search and keeps the pick', async () => {
    const page = await loaded();
    await typeSearch(page, 'a');
    keyOnSearch(page, 'Enter');
    page.frames.run(2);
    page.fixture.detectChanges();
    expect(openName(page)).toBe('Alpha');
    const ev = keyOnSearch(page, 'Escape');
    page.frames.run(3);
    page.fixture.detectChanges();
    expect(ev.defaultPrevented).toBe(true);
    expect(searchField(page).value).toBe('');
    expect(openName(page), 'the pick stays').toBe('Alpha');
    expect(el(page).querySelector('app-view-bar-search')?.textContent).not.toContain('matches');
  });

  it('Escape in an empty search puts the focus back on the canvas', async () => {
    const page = await loaded();
    document.body.appendChild(el(page));
    searchField(page).focus();
    keyOnSearch(page, 'Escape');
    expect(document.activeElement).toBe(canvas(page));
    el(page).remove();
  });
});

describe('search and the pick (challenge F1), a reload and Whole cloud', () => {
  it('typing in search with a record open closes it and lights the matches', async () => {
    const page = await loaded();
    pickDotOf(page, at('hub'));
    expect(openName(page)).toBe('Hub');
    await typeSearch(page, 'ta', 2);
    expect(openName(page), 'the pick is cleared').toBe('');
    const alpha = dotAlpha(page);
    for (const i of MATCH_TA) expect(alpha[i], IDS[i]).toBe(1);
    expect(alpha[at('hub')]).toBeCloseTo(FADED, 6);
  });

  it('a reload keeps the search, the focus in it, and lights its matches in the new cloud', async () => {
    const page = await loaded();
    document.body.appendChild(el(page));
    await typeSearch(page, 'ta');
    searchField(page).focus();
    page.c.load();
    page.http.expectOne(urlOf('work')).flush(answer('work'));
    await settle();
    page.frames.run(5);
    page.fixture.detectChanges();
    expect(searchField(page).value).toBe('ta');
    expect(document.activeElement, 'the field stayed mounted through the reload (vet g2 R3)').toBe(searchField(page));
    for (const i of MATCH_TA) expect(dotAlpha(page)[i], IDS[i]).toBe(1);
    expect(dotAlpha(page)[at('hub')]).toBeCloseTo(FADED, 6);
    el(page).remove();
  });

  it('a reload counts the kept search\'s matches as soon as the cloud is read, before any layout step (review-b 2)', async () => {
    const page = await loaded();
    await typeSearch(page, 'ta');
    page.c.load();
    page.http.expectOne(urlOf('work')).flush(answer('work'));
    page.fixture.detectChanges();
    expect(el(page).querySelector('app-view-bar-search')?.textContent, 'not "0 matches" while the layout runs').toContain('2 matches');
    await settle();
    el(page).remove();
  });

  it('Whole cloud clears the search with the pick', async () => {
    const page = await loaded();
    await typeSearch(page, 'ta');
    el(page).querySelector<HTMLButtonElement>('.cloud-whole')?.click();
    page.fixture.detectChanges();
    page.frames.run(2);
    expect(searchField(page).value).toBe('');
    expect(dotAlpha(page)[at('hub')]).toBeCloseTo(BASE_DOT_ALPHA, 6);
  });
});
