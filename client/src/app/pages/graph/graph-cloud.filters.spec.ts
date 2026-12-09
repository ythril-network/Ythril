/**
 * Filters on the Graph tab (bundle-441, Q-1083: R11, R15-R18, R20; guards G1, G3, G-walk; the owner's Relations decision; challenge F3;
 * vet g3 S1; vet g2 R4 and T5; the fold fixes of design section 2).
 *
 * Mounted with the Graph specs' harness on six records: Hub and Delta are people, Alpha, Beta, Gamma and Epsilon things; hub-alpha knows,
 * hub-beta cites, alpha-gamma knows, delta-epsilon knows. Each case is a clause:
 * - the bar's two menus list the cloud's types and labels with counts (R11);
 * - a hidden type's dots and lines are drawn at no alpha, its records are not searched, a hidden label is not walked, the counts read shown of
 *   total (R15-R18);
 * - a filter that hides the open record closes it (R20, G1); a hidden dot is not picked (G3);
 * - Relations still lists a related record a filter hides, marked "hidden by a filter", and opens it drawn; the next filter change closes it
 *   (owner, 2026-12-09; F3); a save does not close it (S1);
 * - Only (the whole-space panel) and Reset view change the filter; a reload keeps it; another space clears it (T5, R4);
 * - All or None in a menu, and an Escape the menu took, leave the phone fold open (design section 2).
 */
import { describe, expect, it } from 'vitest';
import { By } from '@angular/platform-browser';
import type { GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import { LINE_ATTRIBUTES } from '../../core/graph-cloud/shaders';
import { GraphRecordPanelComponent } from './graph-record-panel.component';
import {
  FADED, IDS, answer, camera, click, dotAlpha, el, keyOnSearch, loaded, openName, openRelations, panelOf, pickDotOf, priv, reducedMotion, screenOf, settle,
  typeSearch, urlOf, type Page,
} from './graph-cloud.harness.fixture';

/** The harness cloud with two labels: hub-beta cites, the other three knows. */
function labelled(space = 'work'): GraphCloudAnswer {
  return { ...answer(space), labels: ['knows', 'cites'], edgeLabel: [0, 1, 0, 0] };
}
const at = (id: string): number => IDS.indexOf(id);
const PEOPLE = ['hub', 'd'].map(at);

async function page(): Promise<Page> {
  reducedMotion();
  const p = await loaded('work', undefined, undefined, undefined, labelled());
  document.body.appendChild(el(p));
  return p;
}
function menu(p: Page, key: 'types' | 'labels'): HTMLElement {
  const found = Array.from(el(p).querySelectorAll<HTMLElement>('app-view-bar-menu'))
    .find((m) => m.querySelector('summary')?.textContent?.trim().startsWith(`graph.cloud.filter.${key}`));
  expect(found, `the ${key} menu`).toBeDefined();
  return found as HTMLElement;
}
function openMenu(p: Page, key: 'types' | 'labels'): HTMLElement {
  const m = menu(p, key);
  const details = m.querySelector('details') as HTMLDetailsElement;
  details.open = true;
  details.dispatchEvent(new Event('toggle'));
  p.fixture.detectChanges();
  return m;
}
const rows = (m: HTMLElement): string[] => Array.from(m.querySelectorAll('label')).map((l) => l.textContent?.replace(/\s+/g, ' ').trim() ?? '');
/** Untick (or tick) the entry named `name` in a menu, and draw a frame. */
function toggle(p: Page, key: 'types' | 'labels', name: string, frameAt = 5): void {
  const m = openMenu(p, key);
  const box = Array.from(m.querySelectorAll('label')).find((l) => l.textContent?.includes(name))?.querySelector('input') as HTMLInputElement;
  box.click();
  p.fixture.detectChanges();
  p.frames.run(frameAt);
  p.fixture.detectChanges();
}
const lineAlpha = (p: Page): number[] => {
  const colour = p.rec.attribute(p.gl.LINES, LINE_ATTRIBUTES.colour);
  return Array.from({ length: colour.length / 8 }, (_, e) => colour[e * 8 + 3]);
};
const counts = (p: Page): string => el(p).querySelector('.cloud-counts')?.textContent?.trim() ?? '';

describe('the menus (R11)', () => {
  it('the bar has an Entity types menu and an Edge labels menu with the cloud\'s types and labels and their counts', async () => {
    const p = await page();
    expect(rows(openMenu(p, 'types'))).toEqual(['thing 4', 'person 2']);
    expect(rows(openMenu(p, 'labels'))).toEqual(['knows 3', 'cites 1']);
    el(p).remove();
  });
});

describe('what a filter hides (R15-R18)', () => {
  it('a hidden type\'s dots and their lines are drawn at alpha 0', async () => {
    const p = await page();
    toggle(p, 'types', 'person');
    const dots = dotAlpha(p);
    for (const i of PEOPLE) expect(dots[i], IDS[i]).toBe(0);
    for (const i of ['a', 'b', 'c', 'e'].map(at)) expect(dots[i], IDS[i]).toBeGreaterThan(0);
    expect(lineAlpha(p).map((a) => a > 0), 'only alpha-gamma has both ends shown').toEqual([false, false, true, false]);
    el(p).remove();
  });

  it('a record of a hidden type is not found by search', async () => {
    const p = await page();
    toggle(p, 'types', 'thing');
    await typeSearch(p, 'a', 6);
    expect(el(p).querySelector('app-view-bar-search')?.textContent).toContain('1 match');
    keyOnSearch(p, 'Enter');
    p.frames.run(7);
    p.fixture.detectChanges();
    expect(openName(p), 'Delta, the one shown record holding "a"').toBe('Delta');
    el(p).remove();
  });

  it('a pick\'s neighbourhood does not walk a hidden label\'s edges', async () => {
    const p = await page();
    toggle(p, 'labels', 'cites');
    pickDotOf(p, at('hub'), 6);
    p.frames.run(7);
    const dots = dotAlpha(p);
    expect(dots[at('a')], 'hub-alpha knows: walked').toBe(1);
    expect(dots[at('b')], 'hub-beta cites: not walked').toBeCloseTo(FADED, 6);
    el(p).remove();
  });

  it('the counts read "4 of 6 records · 1 of 4 edges" with a type hidden', async () => {
    const p = await page();
    expect(counts(p)).toBe('6 of 6 records · 4 of 4 edges');
    toggle(p, 'types', 'person');
    expect(counts(p)).toBe('4 of 6 records · 1 of 4 edges');
    el(p).remove();
  });
});

describe('a filter and the open record (R20, G1, G3)', () => {
  it('hiding the picked record\'s type closes its panel, and the focus stays in the menu', async () => {
    const p = await page();
    pickDotOf(p, at('a'));
    expect(openName(p)).toBe('Alpha');
    toggle(p, 'types', 'thing');
    expect(openName(p)).toBe('');
    expect(panelOf(p)).toBeNull();
    expect(menu(p, 'types').contains(document.activeElement), 'the focus is not taken out of the open menu').toBe(true);
    el(p).remove();
  });

  it('hiding another type keeps the panel', async () => {
    const p = await page();
    pickDotOf(p, at('a'));
    toggle(p, 'types', 'person');
    expect(openName(p)).toBe('Alpha');
    el(p).remove();
  });

  it('a hidden dot is not picked by a click on it', async () => {
    const p = await page();
    toggle(p, 'types', 'thing');
    const [x, y] = screenOf(at('a'));
    click(p, x, y);
    p.frames.run(6);
    expect(panelOf(p)).toBeNull();
    el(p).remove();
  });

  it('a related record a filter hides is listed in Relations, marked, and opens drawn; the next filter change closes it', async () => {
    const p = await page();
    toggle(p, 'types', 'thing');
    pickDotOf(p, at('hub'), 6);
    const panel = openRelations(p) as HTMLElement;
    const alpha = Array.from(panel.querySelectorAll<HTMLButtonElement>('button.rel-btn')).find((b) => b.textContent?.includes('Alpha'));
    expect(alpha, 'Relations lists every relation, whatever the filters hide').toBeDefined();
    const row = alpha?.closest('li') ?? alpha;
    expect(row?.textContent, 'marked as hidden by a filter').toContain('graph.record.rel.hiddenByFilter');
    const delta = Array.from(panel.querySelectorAll<HTMLButtonElement>('button.rel-btn')).find((b) => b.textContent?.includes('Delta'));
    expect(delta, 'hub and delta are not related').toBeUndefined();
    alpha?.click();
    p.fixture.detectChanges();
    p.frames.run(7);
    expect(openName(p)).toBe('Alpha');
    expect(dotAlpha(p)[at('a')], 'the open record is drawn though its type is hidden').toBe(1);
    toggle(p, 'labels', 'cites', 8);
    expect(openName(p), 'a filter change closes a record the filters hide').toBe('');
    el(p).remove();
  });

  it('a save does not close an open record a filter hides', async () => {
    const p = await page();
    toggle(p, 'types', 'thing');
    pickDotOf(p, at('hub'), 6);
    const panel = openRelations(p) as HTMLElement;
    Array.from(panel.querySelectorAll<HTMLButtonElement>('button.rel-btn')).find((b) => b.textContent?.includes('Alpha'))?.click();
    p.fixture.detectChanges();
    p.frames.run(7);
    const editor = p.fixture.debugElement.query(By.directive(GraphRecordPanelComponent)).componentInstance as GraphRecordPanelComponent;
    const before = camera(p);
    editor.saved.emit({ id: 'a', name: 'Alpha', type: 'thing' });
    p.frames.run(8);
    p.fixture.detectChanges();
    expect(openName(p), 'a save restyles; it does not dispatch the filter\'s hide').toBe('Alpha');
    expect(camera(p), 'a save does not fly the camera (vet g2 P2)').toEqual(before);
    el(p).remove();
  });
});

describe('Only, Reset view, a reload and another space (R14, T5, R4)', () => {
  it('Only in the whole-space panel shows only that type and marks the types menu', async () => {
    const p = await page();
    const only = el(p).querySelector<HTMLButtonElement>('app-graph-whole-panel button[aria-label="Show only person"]');
    expect(only, 'an Only button per type').not.toBeNull();
    only?.click();
    p.fixture.detectChanges();
    p.frames.run(5);
    p.fixture.detectChanges();
    const dots = dotAlpha(p);
    for (const i of ['a', 'b', 'c', 'e'].map(at)) expect(dots[i], IDS[i]).toBe(0);
    for (const i of PEOPLE) expect(dots[i], IDS[i]).toBeGreaterThan(0);
    expect(menu(p, 'types').querySelector('details')?.classList.contains('marked')).toBe(true);
    el(p).remove();
  });

  it('Reset view shows every type and label again and clears the search', async () => {
    const p = await page();
    toggle(p, 'types', 'person');
    toggle(p, 'labels', 'cites', 6);
    await typeSearch(p, 'ta', 7);
    el(p).querySelector<HTMLButtonElement>('.cloud-reset button')?.click();
    p.fixture.detectChanges();
    p.frames.run(8);
    p.fixture.detectChanges();
    expect(dotAlpha(p).every((a) => a > 0), 'every record drawn').toBe(true);
    expect(counts(p)).toBe('6 of 6 records · 4 of 4 edges');
    expect(menu(p, 'types').querySelector('details')?.classList.contains('marked')).toBe(false);
    expect(menu(p, 'labels').querySelector('details')?.classList.contains('marked')).toBe(false);
    expect((el(p).querySelector('app-view-bar-search input') as HTMLInputElement).value).toBe('');
    el(p).remove();
  });

  it('a reload keeps the filter', async () => {
    const p = await page();
    toggle(p, 'types', 'person');
    p.c.load();
    p.http.expectOne(urlOf('work')).flush(labelled());
    await settle();
    p.frames.run(9);
    p.fixture.detectChanges();
    for (const i of PEOPLE) expect(dotAlpha(p)[i], IDS[i]).toBe(0);
    expect(counts(p)).toBe('4 of 6 records · 1 of 4 edges');
    el(p).remove();
  });

  it('another space starts with no filter', async () => {
    const p = await page();
    toggle(p, 'types', 'person');
    p.fixture.componentRef.setInput('embeddedSpaceId', 'other');
    p.fixture.detectChanges();
    p.http.expectOne(urlOf('other')).flush(labelled('other'));
    await settle();
    p.frames.run(9);
    p.fixture.detectChanges();
    expect(counts(p)).toBe('6 of 6 records · 4 of 4 edges');
    expect(menu(p, 'types').querySelector('details')?.classList.contains('marked')).toBe(false);
    el(p).remove();
  });
});

describe('Pull forward and a filter change (review-b 3, vet g2 P2)', () => {
  it('a filter change that leaves every line as shown keeps the pull\'s layout: it is not laid out again', async () => {
    const p = await page();
    pickDotOf(p, at('hub'), 6);
    el(p).querySelector<HTMLButtonElement>('.cloud-pull button')?.click();
    p.fixture.detectChanges();
    p.frames.run(7);
    const laid = priv<unknown>(p, 'pull');
    expect(laid, 'Pull forward laid the neighbourhood out').not.toBeNull();
    // "All" on a menu with nothing hidden: a fresh filter and a fresh visibility, the same lines shown
    priv<(types: ReadonlySet<string>) => void>(p, 'setHiddenTypes').call(p.c, new Set());
    p.fixture.detectChanges();
    p.frames.run(8);
    expect(priv<unknown>(p, 'pull'), 'the same layout object').toBe(laid);
    el(p).remove();
  });
});

describe('the phone fold and the menus (design section 2)', () => {
  const fold = (p: Page): HTMLButtonElement => el(p).querySelector('button.cloud-tools-toggle') as HTMLButtonElement;

  it('All or None inside a menu leaves the open fold open', async () => {
    const p = await page();
    fold(p).click();
    p.fixture.detectChanges();
    const m = openMenu(p, 'types');
    Array.from(m.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent?.trim() === 'viewBar.menu.none')?.click();
    p.fixture.detectChanges();
    expect(fold(p).getAttribute('aria-expanded'), 'a choice in a menu is not the fold\'s choice').toBe('true');
    el(p).remove();
  });

  it('an Escape the menu took closes the menu and leaves the fold open', async () => {
    const p = await page();
    fold(p).click();
    p.fixture.detectChanges();
    const m = openMenu(p, 'types');
    const box = m.querySelector('input[type="checkbox"]') as HTMLInputElement;
    box.focus();
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    p.fixture.detectChanges();
    expect((m.querySelector('details') as HTMLDetailsElement).open).toBe(false);
    expect(fold(p).getAttribute('aria-expanded')).toBe('true');
    el(p).remove();
  });
});
