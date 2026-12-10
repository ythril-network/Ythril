/**
 * The Graph tab's bar is one row at a 996 px bar width (bundle-443, drive 2's finding D1; the owner's answer "One row, icon tools").
 *
 * Drive 2 measured the bar at two rows because the controls needed about 1150 px of a 996 px bar. The answer: the kind pills sit left of the
 * search as in mockup r2, the search then the tools at the right; Reset view and Zoom to fit are icon buttons on both tabs (the shared pill's
 * `icon` input), each named by its label, so the two words that cost the most width cost none.
 *
 * Each case is a clause of that answer. The measured one-row claim itself is a drive's (it needs a browser's layout); here the order, the
 * icon form and the accessible names are pinned.
 */
import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { el, mount, reducedMotion, settle, urlOf, type Page } from './graph-cloud.harness.fixture';
import { kindsAnswer, type KindRow } from './graph-cloud-kinds.fixture';
import { declaredText } from './declared-style.fixture';

const ROWS: readonly KindRow[] = [
  { id: 'hub', name: 'Hub', kind: 'entity', type: 'person', at: [0, 0, 0] },
  { id: 'a', name: 'Alpha', kind: 'entity', type: 'thing', at: [300, 0, 0] },
  { id: 'f1', name: 'Fact one', kind: 'fact', type: '', at: [0, 300, 0] },
  { id: 'c1', name: 'Chrono one', kind: 'chrono', type: '', at: [-300, 0, 0] },
];

async function kindsPage(): Promise<Page> {
  reducedMotion();
  const built = kindsAnswer({ space: 'work', rows: ROWS, edges: [['hub', 'a', 'knows']], links: [] });
  const page = mount('work', undefined, undefined, built.runner);
  TestBed.inject(TranslocoService).setTranslation({}, 'en');
  page.http.expectOne((r) => r.url === urlOf('work')).flush(built.body);
  await settle();
  page.frames.run(0);
  page.fixture.detectChanges();
  return page;
}

describe('the Graph tab\'s bar order and icon tools (D1)', () => {
  // Pre-ship lens sweep, I2: the pills are drawn left of the search in the one row (CSS order, not the document's), and follow the search in the
  // document, so Tab reaches the search first where it is the bar's first row; the tools stay last.
  it('draws the search, then the kind pills, then the tools, in the bar\'s document order, the pills left of the search by CSS order', async () => {
    const bar = el(await kindsPage()).querySelector('app-view-bar') as HTMLElement;
    const kinds = bar.querySelector('app-graph-kind-pills');
    const search = bar.querySelector('app-view-bar-search');
    const tools = bar.querySelector('[vbTools]');
    expect([kinds, search, tools].map((x) => x !== null), 'the kind pills, the search and the tools are all in the bar').toEqual([true, true, true]);
    const before = (a: Node | null, b: Node | null): boolean => !!a && !!b && !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(search, kinds), 'the search comes before the kind pills').toBe(true);
    expect(before(kinds, tools), 'the kind pills come before the tools').toBe(true);
    expect(declaredText('.cloud-kinds', 'min-width: 1100px'), 'drawn left of the search in the one row').toMatch(/order:\s*-1/);
    expect(tools?.contains(kinds), 'the kind pills are no longer among the tools').toBe(false);
  });

  it('draws Reset view and Zoom to fit as icon buttons named by their label, with an svg hidden from a screen reader and no text of their own', async () => {
    const p = await kindsPage();
    for (const [cls, label] of [['cloud-reset', 'viewBar.resetView'], ['cloud-fit', 'viewBar.zoomToFit']] as const) {
      const button = el(p).querySelector(`app-view-bar-pill.${cls} button`) as HTMLButtonElement | null;
      expect(button, `${cls} is drawn`).not.toBeNull();
      expect(button?.getAttribute('aria-label'), `${cls}: its label is its accessible name`).toBe(label);
      expect(button?.getAttribute('title') ?? '', `${cls}: its title says its label`).toContain(label);
      expect(button?.querySelector('ph-icon .ph-icon-wrap')?.getAttribute('aria-hidden'), `${cls}: the icon is hidden from a screen reader`).toBe('true');
      expect(button?.textContent?.trim(), `${cls}: no visible word`).toBe('');
    }
  });

  it('folds the kind pills behind the tools button on a phone with the other controls, and a press in them closes the fold', async () => {
    const p = await kindsPage();
    const kinds = el(p).querySelector('.cloud-kinds') as HTMLElement;
    const toggle = el(p).querySelector('button.cloud-tools-toggle') as HTMLButtonElement;
    expect(kinds.classList.contains('open'), 'closed with the fold').toBe(false);
    expect(declaredText('.cloud-kinds', 'max-width: 700px'), 'hidden on a phone').toMatch(/display:\s*none/);
    expect(declaredText('.cloud-kinds.open', 'max-width: 700px'), 'shown there when the fold is open').toMatch(/display:\s*flex/);
    toggle.click();
    p.fixture.detectChanges();
    expect(kinds.classList.contains('open'), 'opens with the fold').toBe(true);
    (kinds.querySelector('button') as HTMLButtonElement).click();
    p.fixture.detectChanges();
    expect(kinds.classList.contains('open'), 'a kind pressed closes the fold, as any control of it does').toBe(false);
  });

  it('keeps the other pills as words', async () => {
    const p = await kindsPage();
    for (const cls of ['cloud-pull', 'cloud-direction', 'cloud-labels-all']) {
      const button = el(p).querySelector(`app-view-bar-pill.${cls} button`) as HTMLButtonElement;
      expect(button.querySelector('svg'), `${cls} has no icon`).toBeNull();
      expect(button.textContent?.trim().length, `${cls} shows its word`).toBeGreaterThan(0);
    }
  });
});
