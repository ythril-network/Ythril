/**
 * The Graph tab's kinds, walk direction, labels and cut notice (bundle-443; Q-1090, Q-1092; design revision 2: C-F1 to C-F8, A-F2).
 *
 * Mounted with the Graph specs' harness. The cloud answers `kinds=all`: one member, five records (two entities, a fact, a chrono entry, a file)
 * in member order, kind by kind, joined by two edges and two link lines. Each case is a clause of the contract's "Client UI":
 * - the tab asks for the kinds, and one pill per kind present sits left of the search (D1), pressed, the entity pill saying the Entities word; a pill
 *   pressed off hides that kind's dots and its lines, and Reset view presses every kind (C-F1, C-F2, C-F8);
 * - the Entity types menu counts entities only;
 * - Direction and Labels are pills beside Pull forward; Outbound and Inbound show only with a pick and Direction on, in a labelled group; the last
 *   one pressed is aria-disabled and stays pressed when clicked; Direction off walks both ways (C-F3, C-F4);
 * - a cut answer says "Loaded N of M records" under the counts (role=status, locale numbers); Load all asks with `all=1` and `kinds=all`, is
 *   disabled and aria-busy while it waits, waits longer than the 30 s default, says a failure in words, and above the hard maximum the notice says
 *   Load all cannot show more (C-F6, A-F2);
 * - every new explanation sits behind the app's Help setting (the owner's "help only behind the Help setting").
 *
 * Contract additions these cases rely on (named in the test writer's return): host classes `cloud-kind` (with `data-kind`), `cloud-direction` and
 * `cloud-labels-all` on the pills; the i18n keys `graph.cloud.cut.notice` (plural, `{{shown}}`, `{{count}}`), `graph.cloud.cut.loadAll`,
 * `graph.cloud.cut.failed`, `graph.cloud.cut.max`, `graph.cloud.help.kinds`, `graph.cloud.help.walk`, `graph.cloud.help.cut`; the pill words
 * `graph.cloud.direction`, `graph.cloud.labelsToggle`.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import type { GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import { LINE_ATTRIBUTES } from '../../core/graph-cloud/shaders';
import {
  FADED, IDS, NAMES, SERVER_FAULT, answer, button, dotAlpha, el, labels, mount, pickDotOf, priv, reducedMotion, settle, urlOf, type Page, type Runner,
} from './graph-cloud.harness.fixture';

import { KINDS, kindsAnswer, type Kind, type KindRow, type KindsAnswer, type KindsBuilt } from './graph-cloud-kinds.fixture';

/** Where `ALL_WAIT_MS` ends (contract: 90 s, above the server's 60 s deadline). */
const ALL_WAIT = 90_000;
const HELP_PREFERENCE = 'ythril.help';

/** The records, in member order, kind by kind, and where each sits in the layout. */
const ROWS: readonly KindRow[] = [
  { id: 'hub', name: 'Hub', kind: 'entity', type: 'person', at: [0, 0, 0] },
  { id: 'a', name: 'Alpha', kind: 'entity', type: 'thing', at: [300, 0, 0] },
  { id: 'f1', name: 'Fact one', kind: 'fact', type: '', at: [0, 300, 0] },
  { id: 'c1', name: 'Chrono one', kind: 'chrono', type: '', at: [-300, 0, 0] },
  { id: 'docs/a.md', name: 'a.md', kind: 'file', type: '', at: [0, -300, 0] },
];
const EDGE_ROWS: ReadonlyArray<[string, string, string]> = [['hub', 'a', 'knows'], ['hub', 'f1', 'cites']];
const LINK_ROWS: ReadonlyArray<[string, string, string]> = [['c1', 'hub', 'chrono.entityIds'], ['docs/a.md', 'hub', 'file.entityIds']];

/** The kinds answer of the rows whose kind is not in `without`; lines with an end gone go with it. */
function build(options: { space?: string; without?: Kind[]; cut?: KindsAnswer['cut'] } = {}): KindsBuilt {
  const rows = ROWS.filter((r) => !(options.without ?? []).includes(r.kind));
  return kindsAnswer({ space: options.space ?? 'work', rows, edges: EDGE_ROWS, links: LINK_ROWS, cut: options.cut });
}

const isRead = (space: string) => (r: HttpRequest<unknown>): boolean => r.url === urlOf(space);
const isLoadAll = (space: string) => (r: HttpRequest<unknown>): boolean => r.url === urlOf(space) && r.params.get('all') === '1' && r.params.get('kinds') === 'all';

/** The English of a counted sentence; the other words of the tab are its keys, which the spec's translation echoes. */
const WORDS = {
  'graph.cloud.cut.notice.one': 'Loaded {{shown}} of {{count}} record',
  'graph.cloud.cut.notice.other': 'Loaded {{shown}} of {{count}} records',
  'graph.cloud.cut.lines.one': 'Loaded {{shown}} of {{count}} line',
  'graph.cloud.cut.lines.other': 'Loaded {{shown}} of {{count}} lines',
  'graph.cloud.cut.linesStopped.one': 'Loaded {{count}} line; the read stopped before it could count the rest',
  'graph.cloud.cut.linesStopped.other': 'Loaded {{count}} lines; the read stopped before it could count the rest',
  'graph.cloud.cut.kind.one': '{{kind}}: {{shown}} of {{count}}',
  'graph.cloud.cut.kind.other': '{{kind}}: {{shown}} of {{count}}',
  'graph.cloud.cut.max': 'Load all shows at most {{limit}} records',
  'graph.edge.link.chrono.entityIds': 'Chrono entry names an entity',
  'graph.edge.link.file.entityIds': 'File names an entity',
};

/** The tab mounted, its words set, the cloud read answered with `body`, laid out and drawn once. */
async function loadedWith(body: GraphCloudAnswer, runner?: Runner, space = 'work'): Promise<Page> {
  reducedMotion();
  const page = mount(space, undefined, undefined, runner);
  TestBed.inject(TranslocoService).setTranslation(WORDS, 'en');
  page.http.expectOne(isRead(space)).flush(body);
  await settle();
  page.frames.run(0);
  page.fixture.detectChanges();
  return page;
}
async function kindsPage(options: Parameters<typeof build>[0] = {}): Promise<Page> {
  const b = build(options);
  return loadedWith(b.body, b.runner, options.space);
}

/** Draw the frame after a change, as the cases of the other Graph specs do. */
let frameAt = 1;
function frame(p: Page): void {
  p.fixture.detectChanges();
  p.frames.run(frameAt++);
  p.fixture.detectChanges();
}
/** Pick record `i` of the harness cloud by a click on its dot, and draw the next frame. */
const pickAt = (p: Page, i: number): void => pickDotOf(p, i, frameAt++);

const hosts = (p: Page, cls: string): HTMLElement[] => Array.from(el(p).querySelectorAll<HTMLElement>(`app-view-bar-pill.${cls}`));
function pillButton(p: Page, cls: string): HTMLButtonElement {
  const host = hosts(p, cls)[0];
  expect(host, `a .${cls} pill in the tools row`).toBeDefined();
  return host.querySelector('button') as HTMLButtonElement;
}
const kindHost = (p: Page, kind: Kind): HTMLElement | undefined => hosts(p, 'cloud-kind').find((h) => h.getAttribute('data-kind') === kind);
function kindButton(p: Page, kind: Kind): HTMLButtonElement {
  const host = kindHost(p, kind);
  expect(host, `a ${kind} kind pill`).toBeDefined();
  return (host as HTMLElement).querySelector('button') as HTMLButtonElement;
}
const kindsPresent = (p: Page): string[] => hosts(p, 'cloud-kind').map((h) => h.getAttribute('data-kind') ?? '');
const pressed = (b: HTMLButtonElement | null | undefined): string | null | undefined => b?.getAttribute('aria-pressed');

/** Press a toggle pill until it reads `want` (so a case does not depend on which way the tab starts). */
function setPill(p: Page, b: HTMLButtonElement, want: boolean): void {
  if ((b.getAttribute('aria-pressed') === 'true') === want) return;
  b.click();
  frame(p);
}
const lineAlpha = (p: Page): number[] => {
  const colour = p.rec.attribute(p.gl.LINES, LINE_ATTRIBUTES.colour);
  return Array.from({ length: colour.length / 8 }, (_, e) => colour[e * 8 + 3]);
};
const statusTexts = (p: Page): string[] => Array.from(el(p).querySelectorAll('[role="status"]')).map((n) => n.textContent?.replace(/\s+/g, ' ').trim() ?? '');
const noticeOf = (p: Page): HTMLElement | undefined => Array.from(el(p).querySelectorAll<HTMLElement>('[role="status"]')).find((n) => /Loaded/.test(n.textContent ?? ''));
const loadAllButton = (p: Page): HTMLButtonElement => button(p, 'button', 'graph.cloud.cut.loadAll');
const everyAlpha = (p: Page, ids: string[], pick: (id: string) => boolean): boolean[] => ids.map((id, i) => pick(id) === (dotAlpha(p)[i] > 0));

afterEach(() => {
  localStorage.removeItem(HELP_PREFERENCE);
  frameAt = 1;
});

describe('the tab asks for the kinds (contract, client UI)', () => {
  it('reads the cloud with kinds=all, and with no all=1 until Load all is pressed', () => {
    reducedMotion();
    const page = mount('work');
    const read = page.http.expectOne(isRead('work'));
    expect(read.request.params.get('kinds'), 'the opt-in that makes the server send facts, chrono entries and files').toBe('all');
    expect(read.request.params.has('all'), 'the first read is never the raised ceiling').toBe(false);
  });
});

describe('the kind pills (C-F1, C-F2, C-F8)', () => {
  it('shows one pressed pill per kind the cloud holds, left of the search, the entity pill saying the Entities word', async () => {
    const p = await kindsPage();
    expect(kindsPresent(p)).toEqual(['entity', 'fact', 'chrono', 'file']);
    for (const k of KINDS) expect(pressed(kindButton(p, k)), `${k} starts shown`).toBe('true');
    expect(kindButton(p, 'entity').textContent?.trim(), 'the entity pill says the Entities word, not "Types"').toBe('brain.tab.entities');
    expect(kindHost(p, 'entity')?.closest('[vbKinds]'), 'in the bar\'s kinds slot left of the search, not its centring switch slot').not.toBeNull();
    expect(kindHost(p, 'entity')?.closest('.cloud-tools'), 'no longer among the tools').toBeNull();
    // the other three say the kind's one word, a key of the shared kind module that the three languages hold
    const en = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Record<string, string>;
    const keys = KINDS.map((k) => kindButton(p, k).textContent?.trim() ?? '');
    expect(new Set(keys).size, 'one word per kind').toBe(4);
    for (const key of keys) expect(/\p{L}/u.test(en[key] ?? ''), `${key} is a word of en.json`).toBe(true);
  });

  // Pre-ship lens sweep, I2: below 1100 px the search is the bar's first row and the kinds its second, and on a phone the kinds fold behind the
  // View controls button, but the kinds came first in the document: Tab reached them before the search, and the button's aria-controls named only the tools.
  it('comes after the search in the document, so Tab reaches the search first where it is the bar\'s first row', async () => {
    const p = await kindsPage();
    const search = el(p).querySelector('app-view-bar-search') as HTMLElement;
    const kinds = el(p).querySelector('.cloud-kinds') as HTMLElement;
    expect(search, 'the search').not.toBeNull();
    expect(kinds, 'the kind pills').not.toBeNull();
    expect(search.compareDocumentPosition(kinds) & Node.DOCUMENT_POSITION_FOLLOWING, 'the kinds follow the search').toBeTruthy();
  });

  it('is named by the View controls button, with the tools, since the button reveals both', async () => {
    const p = await kindsPage();
    const toggle = el(p).querySelector('button.cloud-tools-toggle') as HTMLElement;
    const ids = (toggle.getAttribute('aria-controls') ?? '').split(/\s+/).filter(Boolean);
    expect(ids.length, 'the tools and the kinds').toBe(2);
    for (const id of ids) expect(el(p).querySelector(`[id="${id}"]`), `${id} is on the page`).not.toBeNull();
    expect(ids.some((id) => el(p).querySelector(`[id="${id}"]`)?.classList.contains('cloud-kinds')), 'one of them is the kind pills').toBe(true);
    expect(ids.some((id) => el(p).querySelector(`[id="${id}"]`)?.classList.contains('cloud-tools')), 'one of them is the tools').toBe(true);
  });

  it('each kind pill carries a colour swatch of its own colour, so a kind is told by colour and word', async () => {
    const p = await kindsPage();
    const colours = KINDS.map((k) => kindHost(p, k)?.querySelector<HTMLElement>('.vb-swatch')?.style.backgroundColor ?? '');
    for (const [i, c] of colours.entries()) expect(c, `${KINDS[i]} has a swatch colour`).not.toBe('');
    expect(new Set(colours).size, 'four kinds, four colours').toBe(4);
  });

  it('shows a pill only for a kind the cloud holds', async () => {
    const p = await kindsPage({ without: ['chrono'] });
    expect(kindsPresent(p)).toEqual(['entity', 'fact', 'file']);
  });

  it('a pill pressed off hides that kind\'s dots and the lines at them; pressed again they come back', async () => {
    const p = await kindsPage();
    const b = kindButton(p, 'fact');
    expect(b, 'a fact pill').toBeDefined();
    b.click();
    frame(p);
    expect(pressed(b)).toBe('false');
    const ids = build().ids;
    expect(everyAlpha(p, ids, (id) => id !== 'f1'), 'only the fact is drawn at no alpha').toEqual(ids.map(() => true));
    expect(lineAlpha(p).map((a) => a > 0), 'hub-alpha, hub-fact, chrono-hub, file-hub: only the line at the fact goes').toEqual([true, false, true, true]);
    b.click();
    frame(p);
    expect(pressed(b)).toBe('true');
    expect(dotAlpha(p).every((a) => a > 0)).toBe(true);
    expect(lineAlpha(p).every((a) => a > 0)).toBe(true);
  });

  it('Reset view presses every kind again and shows every dot', async () => {
    const p = await kindsPage();
    kindButton(p, 'fact').click();
    frame(p);
    kindButton(p, 'chrono').click();
    frame(p);
    expect(pressed(kindButton(p, 'chrono'))).toBe('false');
    el(p).querySelector<HTMLButtonElement>('.cloud-reset button')?.click();
    frame(p);
    for (const k of KINDS) expect(pressed(kindButton(p, k)), k).toBe('true');
    expect(dotAlpha(p).every((a) => a > 0), 'every record drawn').toBe(true);
  });

  it('the Entity types menu counts entities only, so a fact or a file is not a type', async () => {
    const p = await kindsPage();
    const menu = Array.from(el(p).querySelectorAll<HTMLElement>('app-view-bar-menu'))
      .find((m) => m.querySelector('summary')?.textContent?.trim().startsWith('graph.cloud.filter.types')) as HTMLElement;
    const details = menu.querySelector('details') as HTMLDetailsElement;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    p.fixture.detectChanges();
    const rows = Array.from(menu.querySelectorAll('label')).map((l) => l.textContent?.replace(/\s+/g, ' ').trim() ?? '');
    expect(rows.slice().sort()).toEqual(['person 1', 'thing 1']);
  });

  it('the Edge labels menu names a link line by its class word, never by the frozen token, and still hides and shows those lines by the label', async () => {
    const p = await kindsPage();
    const menu = Array.from(el(p).querySelectorAll<HTMLElement>('app-view-bar-menu'))
      .find((m) => m.querySelector('summary')?.textContent?.trim().startsWith('graph.cloud.filter.labels')) as HTMLElement;
    const details = menu.querySelector('details') as HTMLDetailsElement;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    p.fixture.detectChanges();
    const names = (): string[] => Array.from(menu.querySelectorAll('label')).map((l) => l.querySelector('.vb-name')?.textContent?.trim() ?? '').sort();
    expect(names()).toEqual(['Chrono entry names an entity', 'File names an entity', 'cites', 'knows']);
    const tick = (name: string): void => {
      (Array.from(menu.querySelectorAll('label')).find((l) => l.querySelector('.vb-name')?.textContent?.trim() === name)?.querySelector('input') as HTMLInputElement).click();
      frame(p);
    };
    tick('Chrono entry names an entity');
    expect(lineAlpha(p).map((a) => a > 0), 'hub-alpha, hub-fact, chrono-hub, file-hub: only the chrono link goes').toEqual([true, true, false, true]);
    tick('Chrono entry names an entity');
    expect(lineAlpha(p).every((a) => a > 0), 'ticked again, every line is back').toBe(true);
  });
});

describe('Direction and Labels (C-F3, C-F4)', () => {
  /** The harness cloud: hub-alpha, hub-beta, alpha-gamma, and the pair delta-epsilon. Alpha is reached from Hub and reaches Gamma. */
  const A = IDS.indexOf('a'), HUB = IDS.indexOf('hub'), C = IDS.indexOf('c');
  const walk = (p: Page, which: 'outbound' | 'inbound'): HTMLButtonElement => button(p, 'button', `brain.query.direction.${which}`);

  async function onAlpha(): Promise<Page> {
    reducedMotion();
    const page = mount('work');
    page.http.expectOne(isRead('work')).flush(answer('work'));
    await settle();
    page.frames.run(0);
    page.fixture.detectChanges();
    return page;
  }
  /** Alpha picked, Direction on, and both walk pills pressed: the state each case starts from. */
  async function directedOnAlpha(): Promise<Page> {
    const p = await onAlpha();
    pickAt(p, A);
    setPill(p, pillButton(p, 'cloud-direction'), true);
    setPill(p, walk(p, 'outbound'), true);
    setPill(p, walk(p, 'inbound'), true);
    return p;
  }

  it('Direction and Labels are toggle pills beside Pull forward, announcing their state', async () => {
    const p = await onAlpha();
    for (const cls of ['cloud-direction', 'cloud-labels-all']) {
      const b = pillButton(p, cls);
      expect(b, cls).toBeDefined();
      expect(['true', 'false'], `${cls} says whether it is on`).toContain(pressed(b));
      expect(hosts(p, cls)[0].parentElement, `${cls} sits in Pull forward's row`).toBe(hosts(p, 'cloud-pull')[0].parentElement);
    }
    expect(pillButton(p, 'cloud-direction').textContent?.trim()).toBe('graph.cloud.direction');
    expect(pillButton(p, 'cloud-labels-all').textContent?.trim()).toBe('graph.cloud.labelsToggle');
  });

  // Pre-ship lens sweep, T3: the tab hands the renderer the directed alphas only while Direction is on.
  it('draws each line fainter at its start than at its end while Direction is on, and at one alpha along its length while it is off', async () => {
    const p = await onAlpha();
    const ends = (): Array<[number, number]> => {
      const colour = p.rec.attribute(p.gl.LINES, LINE_ATTRIBUTES.colour);
      return Array.from({ length: colour.length / 8 }, (_, e): [number, number] => [colour[e * 8 + 3], colour[e * 8 + 7]]);
    };
    setPill(p, pillButton(p, 'cloud-direction'), false);
    for (const [start, end] of ends()) expect(start, 'off: one alpha along the line').toBeCloseTo(end, 5);
    setPill(p, pillButton(p, 'cloud-direction'), true);
    for (const [start, end] of ends()) expect(start, 'on: the start is fainter than the end').toBeLessThan(end);
  });

  it('Outbound and Inbound show only with a pick and Direction on, in a labelled group', async () => {
    const p = await onAlpha();
    setPill(p, pillButton(p, 'cloud-direction'), true);
    expect(walk(p, 'outbound'), 'with nothing picked there is no walk to qualify').toBeUndefined();
    pickAt(p, A);
    setPill(p, pillButton(p, 'cloud-direction'), false);
    expect(walk(p, 'outbound'), 'Direction off: no Outbound').toBeUndefined();
    expect(walk(p, 'inbound'), 'Direction off: no Inbound').toBeUndefined();
    setPill(p, pillButton(p, 'cloud-direction'), true);
    for (const which of ['outbound', 'inbound'] as const) {
      expect(walk(p, which), which).toBeDefined();
      const group = walk(p, which).closest('[role="group"]');
      expect(group, `${which} is inside a role="group"`).not.toBeNull();
      expect(group?.getAttribute('aria-label') ?? group?.getAttribute('aria-labelledby'), 'the group is labelled').toBeTruthy();
      expect(group?.getAttribute('aria-label'), 'and not the Depth group\'s label').not.toBe('graph.cloud.depth');
      expect(['true', 'false']).toContain(pressed(walk(p, which)));
    }
  });

  it('Outbound alone lights what the pick points at, Inbound alone what points at it, both ways with both', async () => {
    const p = await directedOnAlpha();
    const lit = (): number[] => [dotAlpha(p)[HUB], dotAlpha(p)[C]];
    expect(lit(), 'both pressed: Hub and Gamma are both lit').toEqual([1, 1]);
    walk(p, 'inbound').click();
    frame(p);
    expect(pressed(walk(p, 'inbound'))).toBe('false');
    expect(dotAlpha(p)[C], 'Alpha knows Gamma: reached outbound').toBe(1);
    expect(dotAlpha(p)[HUB], 'Hub knows Alpha: not reached outbound').toBeCloseTo(FADED, 6);
    walk(p, 'inbound').click();
    frame(p);
    walk(p, 'outbound').click();
    frame(p);
    expect(pressed(walk(p, 'outbound'))).toBe('false');
    expect(dotAlpha(p)[HUB], 'reached inbound').toBe(1);
    expect(dotAlpha(p)[C], 'not reached inbound').toBeCloseTo(FADED, 6);
  });

  it('the last pressed one is aria-disabled with a tooltip, focusable, and stays pressed when clicked', async () => {
    const p = await directedOnAlpha();
    document.body.appendChild(el(p));
    walk(p, 'inbound').click();
    frame(p);
    const last = walk(p, 'outbound');
    expect(last.getAttribute('aria-disabled'), 'the last one on cannot be switched off').toBe('true');
    expect(last.disabled, 'aria-disabled, not disabled: it keeps the focus').toBe(false);
    expect(last.getAttribute('title'), 'a tooltip saying why').toBeTruthy();
    last.focus();
    expect(document.activeElement === last || last.matches(':focus'), 'it can take the focus').toBe(true);
    last.click();
    frame(p);
    expect(pressed(walk(p, 'outbound')), 'a click leaves it pressed').toBe('true');
    expect(pressed(walk(p, 'inbound'))).toBe('false');
    expect(walk(p, 'inbound').getAttribute('aria-disabled'), 'the other one is free to press').not.toBe('true');
    el(p).remove();
  });

  it('Direction off walks both ways whatever the walk pills last said', async () => {
    const p = await directedOnAlpha();
    walk(p, 'inbound').click();
    frame(p);
    expect(dotAlpha(p)[HUB]).toBeCloseTo(FADED, 6);
    setPill(p, pillButton(p, 'cloud-direction'), false);
    expect(dotAlpha(p)[HUB], 'Hub is reached again').toBe(1);
    expect(dotAlpha(p)[C], 'and Gamma').toBe(1);
  });

  it('Labels names the dots of the picture, and off takes the names away', async () => {
    const p = await onAlpha();
    expect(labels(p), 'no label before the pill is pressed').toEqual([]);
    setPill(p, pillButton(p, 'cloud-labels-all'), true);
    expect(labels(p).slice().sort(), 'every record is named, whatever the dots\' size').toEqual(NAMES.slice().sort());
    setPill(p, pillButton(p, 'cloud-labels-all'), false);
    expect(labels(p)).toEqual([]);
  });
});

describe('a cut cloud and Load all (C-F6, A-F2)', () => {
  const CUT = { records: { shown: 5, total: 12 }, edges: { shown: 4, total: 9 } };
  const cutPage = (cut: KindsAnswer['cut'] = CUT): Promise<Page> => kindsPage({ cut });

  it('says "Loaded 5 of 12 records" in a status region under the counts, with Load all beside it', async () => {
    const p = await cutPage();
    const notice = noticeOf(p);
    expect(notice, 'a notice').toBeDefined();
    expect(notice?.textContent?.replace(/\s+/g, ' ').trim()).toContain('Loaded 5 of 12 records');
    const counts = el(p).querySelector('.cloud-counts') as HTMLElement;
    expect(counts, 'the counts').not.toBeNull();
    expect(counts.compareDocumentPosition(notice as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING, 'under the counts').toBeTruthy();
    expect(loadAllButton(p), 'a Load all button').toBeDefined();
    expect(loadAllButton(p).disabled).toBe(false);
    // and the same tab with nothing cut says nothing of it
    const whole = await kindsPage();
    expect(statusTexts(whole).filter((t) => /Loaded/.test(t)), 'no notice without a cut').toEqual([]);
    expect(loadAllButton(whole), 'no Load all without a cut').toBeUndefined();
  });

  // Drive 3 of bundle-443, V1: a cut cloud's counts chip read "250,000 of 250,000 records", the loaded records of the loaded records, so a laptop user
  // saw nothing of the cut. The chip counts against the answer's totals, records and lines alike.
  it('counts the shown records and lines of the cut\'s totals, not of the ones loaded', async () => {
    const p = await cutPage();
    const chip = (): string => el(p).querySelector('.cloud-counts')?.textContent?.trim() ?? '';
    expect(chip(), 'the five loaded of the twelve records, the four loaded of the nine lines').toBe('5 of 12 records · 4 of 9 edges');
    // a hidden kind is still counted against the total, not against what was loaded
    setPill(p, kindButton(p, 'fact'), false);
    expect(chip(), 'with the facts hidden: four of twelve, and their one line gone').toBe('4 of 12 records · 3 of 9 edges');
    // and an uncut answer still counts of what it holds
    const whole = await kindsPage();
    expect(el(whole).querySelector('.cloud-counts')?.textContent?.trim()).toBe('5 of 5 records · 4 of 4 edges');
  });

  // Review of 2026-12-09, M5 (Q-1101 doneWhen): where a kind was cut, the notice says that kind's shown and total, in the counts' wording.
  it('names each kind that was cut with how many of it were loaded, and leaves out a kind nothing of which was cut', async () => {
    const byKind = [{ shown: 2, total: 3 }, { shown: 1, total: 5 }, { shown: 1, total: 1 }, { shown: 1, total: 3 }];
    const p = await cutPage({ records: { shown: 5, total: 12, byKind }, edges: { shown: 4, total: 9 } });
    const text = noticeOf(p)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    expect(text).toContain('Loaded 5 of 12 records');
    expect(text, 'entities: 2 of 3').toContain('brain.tab.entities: 2 of 3');
    expect(text, 'facts: 1 of 5').toContain('brain.dataModel.kind.facts: 1 of 5');
    expect(text, 'files: 1 of 3').toContain('brain.tab.files: 1 of 3');
    expect(text, 'the chrono entries were all loaded: nothing to say of them').not.toContain('brain.tab.chrono');
  });

  // Fix round 9, N4: a cut of the lines alone read "Loaded 5 of 5 records" beside Load all, and named no cut.
  it('says the lines\' shown of total when every record was loaded and only lines were cut', async () => {
    const p = await cutPage({ records: { shown: 5, total: 5 }, edges: { shown: 4, total: 9 } });
    const text = noticeOf(p)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    expect(text, 'the cut lines, said').toContain('Loaded 4 of 9 lines');
    expect(text, 'not the whole records as if they were the cut').not.toContain('5 of 5 records');
    expect(loadAllButton(p), 'Load all is still offered').toBeDefined();
  });

  // Fix round 10: a read its deadline stopped before it could count the lines it did not reach answers a total no larger than what it shows;
  // "Loaded 3 of 3 lines" beside Load all read as whole.
  it('says the read stopped, not "3 of 3 lines", when every record was loaded and the unread lines could not be counted', async () => {
    const p = await cutPage({ records: { shown: 5, total: 5 }, edges: { shown: 3, total: 3 } });
    const text = noticeOf(p)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
    expect(text, 'the stop, said').toContain('Loaded 3 lines; the read stopped before it could count the rest');
    expect(text, 'never a whole count').not.toContain('3 of 3');
    expect(loadAllButton(p), 'Load all is still offered').toBeDefined();
  });

  it('writes the numbers for the language: 50,000 of 1,200,345', async () => {
    const p = await cutPage({ records: { shown: 50_000, total: 1_200_345 }, edges: { shown: 1, total: 2 } });
    expect(noticeOf(p), 'a notice').toBeDefined();
    expect(noticeOf(p)?.textContent?.replace(/\s+/g, ' ').trim()).toContain('Loaded 50,000 of 1,200,345 records');
  });

  it('above the hard maximum the notice says Load all cannot show more; below it, it does not', async () => {
    const over = await cutPage({ records: { shown: 50_000, total: 1_200_345 }, edges: { shown: 1, total: 2 } });
    expect(el(over).textContent, 'over a million records').toContain('Load all shows at most');
    const under = await cutPage();
    expect(el(under).textContent, 'Load all can show 12').not.toContain('Load all shows at most');
  });

  // Pre-ship lens sweep, I5: the maximum is a number said to the reader in the page's number format, as the counts are.
  it('says the hard maximum in the page\'s number format, not as a bare 1000000', async () => {
    const p = await cutPage({ records: { shown: 50_000, total: 1_200_345 }, edges: { shown: 1, total: 2 } });
    expect(el(p).textContent).toContain('Load all shows at most 1,000,000 records');
  });

  it('Load all asks again with all=1 and kinds=all, and is disabled and aria-busy while it waits', async () => {
    const p = await cutPage();
    expect(loadAllButton(p), 'Load all').toBeDefined();
    loadAllButton(p).click();
    p.fixture.detectChanges();
    p.http.expectOne(isLoadAll('work'));
    expect(loadAllButton(p).disabled, 'a second press asks nothing').toBe(true);
    expect(loadAllButton(p).getAttribute('aria-busy')).toBe('true');
  });

  // Pre-ship lens sweep, T1: Load all on one space, then another space before the answer: the old space's answer must never be laid out under the new one.
  it('a space switch while Load all waits drops its read, and the new space draws its own cloud with Load all free', async () => {
    const p = await cutPage();
    loadAllButton(p).click();
    p.fixture.detectChanges();
    const old = p.http.expectOne(isLoadAll('work'));
    p.fixture.componentRef.setInput('embeddedSpaceId', 'other');
    p.fixture.detectChanges();
    expect(old.cancelled, 'the old space\'s Load all read is dropped').toBe(true);
    const next = build({ space: 'other', cut: CUT });
    p.http.expectOne(isRead('other')).flush(next.body);
    await settle();
    p.frames.run(frameAt++);
    p.fixture.detectChanges();
    expect(noticeOf(p), 'the other space is cut too, and says so').toBeDefined();
    expect(loadAllButton(p).disabled, 'its Load all is not left waiting for the old read').toBe(false);
    expect(loadAllButton(p).getAttribute('aria-busy'), 'nor busy').toBeNull();
    expect(el(p).textContent, 'no failure left over from the old read').not.toContain('graph.cloud.cut.failed');
  });

  // Pre-ship lens sweep, U2: an all=1 answer that is still cut (over the hard maximum) is the most Load all can show; the button would repeat the 60 s read.
  it('an all=1 answer that is still cut drops the Load all button and keeps the notice and its maximum line', async () => {
    const p = await cutPage();
    loadAllButton(p).click();
    p.fixture.detectChanges();
    const over = build({ cut: { records: { shown: 5, total: 1_200_345 }, edges: { shown: 4, total: 9 } } });
    p.http.expectOne(isLoadAll('work')).flush(over.body);
    await settle();
    p.frames.run(frameAt++);
    p.fixture.detectChanges();
    expect(noticeOf(p), 'the cut is still said').toBeDefined();
    expect(loadAllButton(p), 'a Load all that would repeat the read').toBeUndefined();
    expect(el(p).textContent, 'the maximum line stays').toContain('Load all shows at most');
  });

  it('the answer to Load all, with no cut, takes the notice away and draws every record', async () => {
    const p = await cutPage();
    expect(loadAllButton(p), 'Load all').toBeDefined();
    loadAllButton(p).click();
    p.fixture.detectChanges();
    p.http.expectOne(isLoadAll('work')).flush(build().body);
    await settle();
    p.frames.run(9);
    p.fixture.detectChanges();
    expect(noticeOf(p)).toBeUndefined();
    expect(loadAllButton(p)).toBeUndefined();
  });

  it('waits longer than the 30 s every other read gives up at, and gives up with a failure text at its own bound', async () => {
    const p = await cutPage();
    expect(loadAllButton(p), 'Load all').toBeDefined();
    vi.useFakeTimers();
    loadAllButton(p).click();
    p.fixture.detectChanges();
    const read = p.http.expectOne(isLoadAll('work'));
    vi.advanceTimersByTime(WAIT_GIVE_UP_MS + 1_000);
    p.fixture.detectChanges();
    expect(read.cancelled, 'the default wait did not end it').toBe(false);
    expect(loadAllButton(p).disabled, 'still waiting').toBe(true);
    expect(el(p).textContent).not.toContain('graph.cloud.cut.failed');
    vi.advanceTimersByTime(ALL_WAIT);
    p.fixture.detectChanges();
    expect(read.cancelled, 'its own wait ended it').toBe(true);
    expect(el(p).textContent, 'a failure text, in words').toContain('graph.cloud.cut.failed');
    expect(loadAllButton(p).disabled, 'Load all can be pressed again').toBe(false);
  });

  it('a refused Load all says so and keeps the cloud that is drawn', async () => {
    const p = await cutPage();
    expect(loadAllButton(p), 'Load all').toBeDefined();
    loadAllButton(p).click();
    p.fixture.detectChanges();
    p.http.expectOne(isLoadAll('work')).flush({ error: 'busy' }, { status: SERVER_FAULT, statusText: 'Server Error' });
    await settle();
    p.fixture.detectChanges();
    expect(el(p).textContent).toContain('graph.cloud.cut.failed');
    expect(loadAllButton(p).disabled).toBe(false);
    expect(el(p).querySelector('.cloud-state app-error-state'), 'the cloud on the stage is not replaced by an error').toBeNull();
    expect(noticeOf(p), 'the cut is still said').toBeDefined();
  });

  // Review of 2026-12-09, M1: an answer of the wrong shape is a failed Load all like a refused one: the drawn cloud stays.
  it('a Load all answer of the wrong shape says so in the notice and keeps the cloud that is drawn', async () => {
    const p = await cutPage();
    loadAllButton(p).click();
    p.fixture.detectChanges();
    p.http.expectOne(isLoadAll('work')).flush({ space: 'work', ids: 'not a list' });
    await settle();
    p.fixture.detectChanges();
    expect(el(p).textContent, 'the failure in the notice\'s words').toContain('graph.cloud.cut.failed');
    expect(el(p).querySelector('.cloud-state app-error-state'), 'the drawn cloud is not replaced by an error').toBeNull();
    expect(noticeOf(p), 'the cut is still said').toBeDefined();
    expect(loadAllButton(p).disabled, 'Load all can be pressed again').toBe(false);
    expect(el(p).querySelector<HTMLElement>('.cloud-canvas')?.style.visibility, 'the cloud is still drawn').toBe('visible');
  });
});

// Review of 2026-12-09, M4: a table's "view in graph" names an entity; a fact or chrono entry that has the same id is not it.
describe('a focus record from a table is an entity (M4)', () => {
  const TWIN: KindRow[] = [
    { id: 'twin', name: 'The entity', kind: 'entity', at: [0, 0, 0] },
    { id: 'e2', name: 'Other entity', kind: 'entity', at: [300, 0, 0] },
    { id: 'twin', name: 'The fact', kind: 'fact', type: '', at: [0, 300, 0] },
    { id: 'only-fact', name: 'Only a fact', kind: 'fact', type: '', at: [0, -300, 0] },
  ];
  const picked = (p: Page): number => priv<() => { picked: number }>(p, 'selection')().picked;
  const focusNote = (p: Page): string | null => priv<() => string | null>(p, 'focusNote')();
  async function focused(id: string): Promise<Page> {
    reducedMotion();
    const b = kindsAnswer({ space: 'work', rows: TWIN, edges: [], links: [] });
    const page = mount('work', id, undefined, b.runner);
    page.http.expectOne(isRead('work')).flush(b.body);
    await settle();
    page.frames.run(0);
    page.fixture.detectChanges();
    return page;
  }

  it('picks the entity when a fact has the same id, and says nothing of ambiguity', async () => {
    const p = await focused('twin');
    expect(picked(p), 'the entity, record 0').toBe(0);
    expect(focusNote(p)).toBeNull();
  });

  it('picks nothing and says the record is missing when only a fact has the id', async () => {
    const p = await focused('only-fact');
    expect(picked(p)).toBe(-1);
    expect(focusNote(p)).toBe('graph.cloud.focusMissing');
  });
});

describe('the new explanations sit behind the Help setting', () => {
  /** Every element whose own text is the line. */
  const holders = (p: Page, line: string): HTMLElement[] =>
    Array.from(el(p).querySelectorAll<HTMLElement>('*')).filter((n) => Array.from(n.childNodes).some((c) => c.nodeType === Node.TEXT_NODE && c.textContent?.includes(line)));
  const CUT = { records: { shown: 5, total: 12 }, edges: { shown: 4, total: 9 } };

  it('with the Help setting off, no help line is on the page, with a cut cloud and Direction on', async () => {
    const p = await kindsPage({ cut: CUT });
    setPill(p, pillButton(p, 'cloud-direction'), true);
    expect(pillButton(p, 'cloud-direction'), 'the pill is there to explain').toBeDefined();
    const text = el(p).textContent ?? '';
    expect(text, 'the cut notice is there to explain').toMatch(/Loaded/);
    expect(text.match(/graph\.[\w.]*\.help\.[\w.]+/g) ?? [], 'a help line of the tab').toEqual([]);
  });

  it('with it on, the kinds and the walk are explained once in the whole-space panel and the cut once beside its notice', async () => {
    localStorage.setItem(HELP_PREFERENCE, 'shown');
    const p = await kindsPage({ cut: CUT });
    for (const line of ['graph.cloud.help.kinds', 'graph.cloud.help.walk']) {
      const found = holders(p, line);
      expect(found, line).toHaveLength(1);
      expect(found[0].closest('app-graph-whole-panel'), `${line} in the whole-space panel`).not.toBeNull();
    }
    expect(holders(p, 'graph.cloud.help.cut'), 'the cut help').toHaveLength(1);
    expect(el(p).querySelector('app-view-bar')?.textContent, 'the bar holds no help text').not.toContain('graph.cloud.help');
  });
});
