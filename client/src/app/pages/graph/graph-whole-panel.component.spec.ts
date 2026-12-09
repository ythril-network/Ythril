/**
 * The whole-space panel (bundle-441, Q-1082 R4 and R5, Q-1083 R14, guard G7, vet g1's lists and empty state).
 *
 * It takes the slot of the record panel when nothing is picked. Each case is a clause: with a search, the matches in the order given (most
 * connected first, from searchMatches), at most 200 buttons and a line saying how many more, under a heading that counts them; with none, the
 * most connected; "no match" said in the Matches section; every type with its count and an Only button named "Show only <type>"; a row is a
 * button that picks its record and shows its degree.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { parseGraphCloud, type GraphCloud } from '../../core/graph-cloud/cloud';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { GraphWholePanelComponent } from './graph-whole-panel.component';

/** The ticket's cap for a side list. */
const LIST_CAP = 200;
const RECORDS = 260;
const EN = {
  'graph.cloud.panel.onlyLabel': 'Show only {{type}}',
  'graph.cloud.panel.more.one': '{{count}} more not listed', 'graph.cloud.panel.more.other': '{{count}} more not listed',
};

/** `R<i>x` records (the x ends each name, so no name holds another); record 0 joined to 1..9, so degrees differ. */
function cloud(): GraphCloud {
  const ids = Array.from({ length: RECORDS }, (_, i) => `R${i}x`);
  const pairs: number[] = [];
  for (let i = 1; i < 10; i++) pairs.push(0, i);
  return parseGraphCloud({
    space: 's', revision: 'r', members: ['s'], memberRecords: [RECORDS], ids, names: ids, types: ['person', 'thing'], type: ids.map((_, i) => i % 2),
    labels: ['joins'], edges: pairs, edgeLabel: pairs.filter((_, k) => k % 2 === 0).map(() => 0), edgesLeftOut: 0,
  });
}
const TYPES = [{ key: 'person', label: 'person', count: 130 }, { key: 'thing', label: 'thing', count: 130 }];

interface Mounted { fixture: ComponentFixture<GraphWholePanelComponent>; host: HTMLElement; picks: number[]; onlies: string[] }
function mount(inputs: { matches?: Int32Array | null; mostConnected?: Int32Array; search?: string; shownCount?: number }): Mounted {
  TestBed.configureTestingModule({ imports: [GraphWholePanelComponent, getTranslocoModule({ translation: { en: EN } })] });
  const fixture = TestBed.createComponent(GraphWholePanelComponent);
  const ref = fixture.componentRef;
  ref.setInput('cloud', cloud());
  ref.setInput('matches', inputs.matches ?? null);
  ref.setInput('mostConnected', inputs.mostConnected ?? Int32Array.from([0, 1, 2]));
  ref.setInput('types', TYPES);
  ref.setInput('hiddenTypes', new Set<string>());
  ref.setInput('search', inputs.search ?? '');
  ref.setInput('shownCount', inputs.shownCount ?? (inputs.mostConnected ?? Int32Array.from([0, 1, 2])).length);
  const picks: number[] = [], onlies: string[] = [];
  fixture.componentInstance.pick.subscribe((i: number) => picks.push(i));
  fixture.componentInstance.onlyType.subscribe((t: string) => onlies.push(t));
  fixture.detectChanges();
  return { fixture, host: fixture.nativeElement as HTMLElement, picks, onlies };
}
const recordButtons = (m: Mounted): HTMLButtonElement[] =>
  Array.from(m.host.querySelectorAll<HTMLButtonElement>('button')).filter((b) => /R\d+x/.test(b.textContent ?? ''));
const nameOf = (b: HTMLButtonElement): string => /R\d+x/.exec(b.textContent ?? '')?.[0] ?? '';

afterEach(() => TestBed.resetTestingModule());

describe('the whole-space panel', () => {
  it('lists the matches most connected first, at most 200, and says how many more', () => {
    const order = Int32Array.from({ length: 250 }, (_, k) => (k * 7) % RECORDS);
    const m = mount({ matches: order, search: 'r' });
    const listed = recordButtons(m).map(nameOf);
    expect(listed).toHaveLength(LIST_CAP);
    expect(listed, 'in the order the search gave').toEqual(Array.from(order.subarray(0, LIST_CAP), (i) => `R${i}x`));
    expect(m.host.textContent).toContain('50 more not listed');
  });

  it('the Matches heading counts the matches as they change', () => {
    const m = mount({ matches: Int32Array.from([3, 4, 5, 6, 7]), search: 'r' });
    const heading = (): string => Array.from(m.host.querySelectorAll('h2, h3, h4, [role="heading"]')).map((h) => h.textContent ?? '').find((t) => t.includes('graph.cloud.panel.matches')) ?? '';
    expect(heading()).toContain('5');
    m.fixture.componentRef.setInput('matches', Int32Array.from([3, 4]));
    m.fixture.detectChanges();
    expect(heading()).toContain('2');
    expect(heading()).not.toContain('5');
  });

  it('lists the most connected with no search, and says so when a search matches nothing', () => {
    const idle = mount({ mostConnected: Int32Array.from([0, 1, 2]) });
    expect(idle.host.textContent).toContain('graph.cloud.panel.mostConnected');
    expect(recordButtons(idle).map(nameOf)).toEqual(['R0x', 'R1x', 'R2x']);
    TestBed.resetTestingModule();
    const none = mount({ matches: new Int32Array(0), search: 'zzz' });
    expect(none.host.textContent).toContain('graph.cloud.search.none');
    expect(recordButtons(none)).toEqual([]);
  });

  it('holds the most connected list to 200 buttons too', () => {
    const m = mount({ mostConnected: Int32Array.from({ length: RECORDS }, (_, i) => i) });
    expect(recordButtons(m)).toHaveLength(LIST_CAP);
  });

  it('says how many shown records the capped most connected list leaves out (review-c 4)', () => {
    const shown = LIST_CAP + 37;
    const m = mount({ mostConnected: Int32Array.from({ length: LIST_CAP }, (_, i) => i % RECORDS), shownCount: shown });
    expect(m.host.textContent).toContain('37 more not listed');
  });

  it('the no-match line is no live region of its own: the tab\'s region says the count (review-c 6)', () => {
    const none = mount({ matches: new Int32Array(0), search: 'zzz' });
    expect(none.host.querySelector('.whole-none')?.getAttribute('role') ?? null).toBeNull();
    expect(none.host.querySelector('[role="status"], [aria-live]')).toBeNull();
  });

  it('a row picks its record, and shows its degree', () => {
    const m = mount({ mostConnected: Int32Array.from([0, 5]) });
    const [hub] = recordButtons(m);
    expect(hub.textContent, 'record 0 has degree 9').toContain('9');
    hub.click();
    expect(m.picks).toEqual([0]);
  });

  it('lists every type with its count and an Only button that shows only that type', () => {
    const m = mount({});
    for (const t of TYPES) expect(m.host.textContent, t.key).toContain(t.key);
    expect(m.host.textContent).toContain('130');
    const only = m.host.querySelector<HTMLButtonElement>('button[aria-label="Show only thing"]');
    expect(only).not.toBeNull();
    expect(only?.textContent?.trim()).toBe('graph.cloud.panel.only');
    only?.click();
    expect(m.onlies).toEqual(['thing']);
  });
});
