/**
 * Both tabs draw the same bar (bundle-441, Q-1083: "the filters, search, Reset view and Zoom to fit use the same controls, wording and placement
 * as the Data model tab's bar; one shared component where both tabs show the same control, and a spec that both tabs render it"; R21, R22).
 *
 * The Graph tab is mounted with the Graph specs' harness; the Data model tab as its own spec mounts it. Each case asserts the shared component
 * in both, not a look-alike: the frame `app-view-bar`, Reset view and Zoom to fit as `app-view-bar-pill` with the same words, placed last in
 * the tools before the help "?", and the Graph tab's search and menus as the shared search and menu.
 */
import { describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { DataModelTabComponent } from '../../pages/brain/data-model-tab.component';
import { yflowsErModel } from '../../pages/brain/data-model/er-model.fixture';
import { el, loaded } from '../../pages/graph/graph-cloud.harness.fixture';
import { kindsAnswer } from '../../pages/graph/graph-cloud-kinds.fixture';

function dataModelTab(): HTMLElement {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [DataModelTabComponent, getTranslocoModule()],
    providers: [{ provide: BrainApi, useValue: { getErModel: () => of(yflowsErModel()) } }],
  });
  const fixture = TestBed.createComponent(DataModelTabComponent);
  fixture.componentRef.setInput('spaceId', 'y-flows');
  fixture.detectChanges();
  fixture.detectChanges();
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

async function graphTab(): Promise<HTMLElement> {
  return el(await loaded());
}

/** The pill hosts of Reset view and Zoom to fit in a tab's bar, and the bar's buttons in document order. */
function bar(tab: HTMLElement): { frame: Element | null; reset: HTMLElement | undefined; fit: HTMLElement | undefined; buttons: HTMLButtonElement[] } {
  const frame = tab.querySelector('app-view-bar');
  const pills = Array.from(frame?.querySelectorAll<HTMLElement>('app-view-bar-pill') ?? []);
  // an icon pill (D1) says its label as its accessible name, a word pill as its text
  const said = (p: HTMLElement): string => p.querySelector('button')?.getAttribute('aria-label') ?? p.querySelector('button')?.textContent?.trim() ?? '';
  return {
    frame,
    reset: pills.find((p) => said(p) === 'viewBar.resetView'),
    fit: pills.find((p) => said(p) === 'viewBar.zoomToFit'),
    buttons: Array.from(frame?.querySelectorAll<HTMLButtonElement>('button') ?? []),
  };
}

describe('the Graph tab and the Data model tab share one bar (R21, R22)', () => {
  it('the Graph tab and the Data model tab each render app-view-bar', async () => {
    expect(bar(await graphTab()).frame, 'Graph').not.toBeNull();
    expect(bar(dataModelTab()).frame, 'Data model').not.toBeNull();
  });

  it('both tabs draw Reset view and Zoom to fit as the shared pill, with the same words, last in the tools (a "?" only after them)', async () => {
    // the Graph tab's help follows the app's Help explanations switch and has no "?" in the bar (mockup C r2); the Data model tab keeps its own
    for (const [name, tab, hasHelp] of [['Graph', await graphTab(), false], ['Data model', dataModelTab(), true]] as const) {
      const b = bar(tab);
      expect(b.reset, `${name}: Reset view is the shared pill, worded viewBar.resetView`).toBeDefined();
      expect(b.fit, `${name}: Zoom to fit is the shared pill, worded viewBar.zoomToFit`).toBeDefined();
      const resetAt = b.buttons.indexOf(b.reset?.querySelector('button') as HTMLButtonElement);
      const fitAt = b.buttons.indexOf(b.fit?.querySelector('button') as HTMLButtonElement);
      const helpAt = b.buttons.findIndex((x) => x.classList.contains('area-info'));
      expect(fitAt - resetAt, `${name}: Reset view, then Zoom to fit`).toBe(1);
      if (hasHelp) expect(helpAt - fitAt, `${name}: then "?"`).toBe(1);
      else expect([helpAt, b.buttons.length - 1 - fitAt], `${name}: no "?", and Zoom to fit is the last button`).toEqual([-1, 0]);
      expect(b.reset?.closest('[vbTools]'), `${name}: in the tools slot`).not.toBeNull();
      // D1: both tabs draw the two as icons, so the controls fit each other across Ythril and the Graph bar keeps one row
      for (const [what, pill] of [['Reset view', b.reset], ['Zoom to fit', b.fit]] as const) {
        const button = pill?.querySelector('button');
        expect(button?.querySelector('ph-icon svg path'), `${name}: ${what} is an icon`).not.toBeNull();
        expect(button?.textContent?.trim(), `${name}: ${what} shows no word`).toBe('');
      }
    }
  });

  /**
   * bundle-431 (design 9.1): Tab follows the page order search, the kind switches (the Graph tab's kind pills), Reset view, Zoom to fit, then the
   * "?" where the tab has one, on both tabs and whatever the width draws first: the slot of the switches follows the search in the document.
   */
  it('Tab reaches the search, then the switches, then Reset view, Zoom to fit and the "?", on both tabs', async () => {
    // the Graph tab draws its kind pills only for a cloud of more than one kind: one record of each
    const kinds = kindsAnswer({
      space: 'work', edges: [], links: [],
      rows: [
        { id: 'e1', name: 'Entity one', kind: 'entity', at: [0, 0, 0] }, { id: 'f1', name: 'Fact one', kind: 'fact', at: [300, 0, 0] },
        { id: 'c1', name: 'Chrono one', kind: 'chrono', at: [0, 300, 0] }, { id: 'd1', name: 'a.md', kind: 'file', at: [-300, 0, 0] },
      ],
    });
    const graph = el(await loaded('work', undefined, undefined, kinds.runner, kinds.body));
    for (const [name, tab, hasHelp] of [['Graph', graph, false], ['Data model', dataModelTab(), true]] as const) {
      const frame = tab.querySelector('app-view-bar');
      const focusable = Array.from(frame?.querySelectorAll<HTMLElement>('input, button, summary, select, [tabindex]') ?? [])
        .filter((e) => e.getAttribute('tabindex') !== '-1' && !(e as HTMLButtonElement).disabled);
      expect(focusable.filter((e) => Number(e.getAttribute('tabindex')) > 0), `${name}: a positive tabindex reorders the bar`).toEqual([]);
      const at = (e: Element | null | undefined): number => (e ? focusable.indexOf(e as HTMLElement) : -1);
      const search = at(frame?.querySelector('app-view-bar-search input[type="search"]'));
      const toggles = Array.from(frame?.querySelectorAll<HTMLElement>(name === 'Graph' ? '[vbKinds] button' : 'app-view-bar-switch button[role="switch"]') ?? []).map(at);
      const b = bar(tab);
      const reset = at(b.reset?.querySelector('button')), fit = at(b.fit?.querySelector('button')), help = focusable.findIndex((x) => x.classList.contains('area-info'));
      expect(search, `${name}: no search in the bar`).toBeGreaterThanOrEqual(0);
      expect(toggles.length, `${name}: no switches in the bar`).toBeGreaterThan(0);
      expect(Math.min(...toggles), `${name}: a switch before the search`).toBeGreaterThan(search);
      expect(reset, `${name}: Reset view before a switch`).toBeGreaterThan(Math.max(...toggles));
      expect(fit, `${name}: Zoom to fit before Reset view`).toBeGreaterThan(reset);
      if (hasHelp) expect(help, `${name}: the "?" before Zoom to fit`).toBeGreaterThan(fit);
    }
  });

  it('the Graph tab\'s search and menus are the shared search and menu components', async () => {
    const tab = await graphTab();
    const frame = tab.querySelector('app-view-bar');
    expect(frame?.querySelector('app-view-bar-search'), 'the shared search').not.toBeNull();
    expect(frame?.querySelector('app-view-bar-search input[type="search"]')).not.toBeNull();
    const menus = Array.from(frame?.querySelectorAll('app-view-bar-menu summary') ?? []).map((s) => s.textContent?.trim() ?? '');
    expect(menus.some((t) => t.startsWith('graph.cloud.filter.types')), `menus: ${menus.join(' | ')}`).toBe(true);
    expect(menus.some((t) => t.startsWith('graph.cloud.filter.labels')), `menus: ${menus.join(' | ')}`).toBe(true);
    expect(frame?.querySelectorAll('app-view-bar-menu')).toHaveLength(2);
  });
});
