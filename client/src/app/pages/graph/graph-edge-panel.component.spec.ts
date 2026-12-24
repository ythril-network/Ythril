/**
 * The edge panel of the Graph tab (bundle-443; Q-1091; design revision 2: D-F1, C-F5): a click on a line opens it in the record panel's slot.
 *
 * Mounted with the Graph specs' harness on a `kinds=all` cloud (hub, alpha, a fact and a chrono entry joined by two edges and one link line),
 * laid out on a cross so each line has a clear midpoint to click. Each case is a clause:
 * - a click on a line opens `app-graph-edge-panel` and no record panel; the click is the line's, since the dots sit at the cross's arms' ends;
 * - the edge is read through its own member (the member of its start record) with the pair, the label, `fromKind`/`toKind` for an end that is
 *   not an entity, and its ordinal among the edges of that (member, from, to, label);
 * - the panel shows the label, both ends as buttons that pick their record, the properties and the dates, and Open in Brain opens the edge
 *   in the record editor (`recordType="edge"`);
 * - a link line shows its class as a translated word, not the frozen label (`chrono.entityIds`);
 * - a relation row of the record panel's Relations tab has a button that opens that edge (WCAG 2.1.1: no pointer needed);
 * - the panel's help sits behind the Help setting.
 *
 * Contract additions these cases rely on (named in the test writer's return): the component `app-graph-edge-panel`
 * (`graph-edge-panel.component.ts`); the i18n keys `graph.record.rel.openEdge` (the open-edge button's name), `graph.edge.link.<frozen label>`
 * (a link class's word) and `graph.cloud.help.edge`.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { By } from '@angular/platform-browser';
import type { HttpRequest } from '@angular/common/http';
import type { TestRequest } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TranslocoService } from '@jsverse/transloco';
import { PROJECTED, projectDots } from '../../core/graph-cloud/pick';
import { EntryPopupComponent } from '../../shared/entry-popup.component';
import { edgeAtOrdinal } from './graph-edge-panel.component';
import { H, W, camera, click, el, mount, openRelations, panelOf, reducedMotion, settle, urlOf, type Page } from './graph-cloud.harness.fixture';
import { kindsAnswer, type KindRow, type KindsBuilt } from './graph-cloud-kinds.fixture';

type Row = KindRow & { member: string };

const HELP_PREFERENCE = 'ythril.help';
const LINK_LABEL = 'chrono.entityIds';
const WORDS = {
  [`graph.edge.link.${LINK_LABEL}`]: 'Chrono entry names an entity',
  'graph.edge.endFrom': 'Line starts at {{name}}',
  'graph.edge.endTo': 'Line ends at {{name}}',
};

const WORK: Row[] = [
  { member: 'work', id: 'hub', name: 'Hub', kind: 'entity', at: [0, 0, 0] },
  { member: 'work', id: 'a', name: 'Alpha', kind: 'entity', at: [300, 0, 0] },
  { member: 'work', id: 'f1', name: 'Fact one', kind: 'fact', at: [0, 300, 0] },
  { member: 'work', id: 'c1', name: 'Chrono one', kind: 'chrono', at: [-300, 0, 0] },
];
/** hub knows alpha, hub cites the fact; the chrono entry names hub by a link. */
const EDGES: ReadonlyArray<[string, string, string]> = [['hub', 'a', 'knows'], ['hub', 'f1', 'cites']];
const LINKS: ReadonlyArray<[string, string, string]> = [['c1', 'hub', LINK_LABEL]];

type Built = KindsBuilt;

/** The kinds answer of `rows` (given member by member, kind by kind), its lines by id, and the layout that puts each record at its row's place. */
function build(space: string, members: string[], rows: Row[]): Built {
  return kindsAnswer({ space, members, rows, edges: EDGES, links: LINKS });
}

const isRead = (space: string) => (r: HttpRequest<unknown>): boolean => r.url === urlOf(space);

async function loadedEdges(space = 'work', members = ['work'], rows: Row[] = WORK): Promise<{ p: Page; built: Built }> {
  reducedMotion();
  const built = build(space, members, rows);
  const p = mount(space, undefined, undefined, built.runner);
  TestBed.inject(TranslocoService).setTranslation(WORDS, 'en');
  p.http.expectOne(isRead(space)).flush(built.body);
  await settle();
  p.frames.run(0);
  p.fixture.detectChanges();
  return { p, built };
}

let frameAt = 1;
const SIZES_OF = (n: number): Float32Array => new Float32Array(n).fill(2);
/** Where the middle of the line between records `from` and `to` is on the canvas, in the camera the tab is in now. */
function midOf(p: Page, built: Built, from: string, to: string): [number, number] {
  const projected = projectDots(built.positions, SIZES_OF(built.ids.length), camera(p), W, H);
  const a = built.ids.indexOf(from) * PROJECTED, b = built.ids.indexOf(to) * PROJECTED;
  return [(projected[a] + projected[b]) / 2, (projected[a + 1] + projected[b + 1]) / 2];
}
/** Click the middle of a line and draw the next frame. */
function clickLine(p: Page, built: Built, from: string, to: string): void {
  const [x, y] = midOf(p, built, from, to);
  click(p, x, y);
  p.frames.run(frameAt++);
  p.fixture.detectChanges();
}

type Body = { space: string; collection: string; filter: Record<string, unknown>; skip?: number; limit?: number };
const edgeReads = (p: Page): TestRequest[] => p.http.match((r) => r.url === '/api/filter' && (r.body as Body).collection === 'edges');
const bodyOf = (r: TestRequest): Body => r.request.body as Body;
const EDGE_DOC = {
  _id: 'e-1', from: 'hub', fromName: 'Hub', to: 'a', toName: 'Alpha', label: 'knows', properties: { since: '2019', strength: 3 },
  createdAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-02-03T04:05:06.000Z',
};
/** The one read of the picked edge, asserted before a case answers it. */
function theRead(p: Page): TestRequest {
  const reads = edgeReads(p);
  expect(reads, 'the picked edge is read').toHaveLength(1);
  return reads[0];
}
const answerEdge = (r: TestRequest, doc: object = EDGE_DOC): void => r.flush({ ok: true, data: { results: [doc], total: 1, limit: 1, skip: 0, truncated: false } });
const edgePanel = (p: Page): HTMLElement | null => el(p).querySelector('app-graph-edge-panel');
const norm = (n: Element | null): string => n?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const inPanel = (p: Page, text: string): HTMLButtonElement | undefined =>
  Array.from(edgePanel(p)?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) => (b.textContent ?? '').includes(text));

afterEach(() => {
  localStorage.removeItem(HELP_PREFERENCE);
  frameAt = 1;
});

describe('a click on a line opens the edge panel (Q-1091)', () => {
  it('opens the edge panel in the record panel\'s slot, and no record panel', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'a');
    expect(edgePanel(p), 'an edge panel').not.toBeNull();
    expect(panelOf(p), 'no record panel beside it').toBeNull();
  });

  it('reads the edge by its pair and label and its ordinal, from the space that holds it', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'a');
    const reads = edgeReads(p);
    expect(reads, 'one read of the edge').toHaveLength(1);
    expect(bodyOf(reads[0])).toMatchObject({ space: 'work', collection: 'edges', filter: { from: 'hub', to: 'a', label: 'knows' } });
    expect(bodyOf(reads[0]).filter, 'an entity end names its kind too: absent or entity (review of 2026-12-09, S1)').toMatchObject({
      fromKind: { $in: [null, 'entity'] }, toKind: { $in: [null, 'entity'] },
    });
  });

  // The filter door answers newest landing first and takes no `_id` sort (`SORTABLE_FIELDS`), while the cloud counts a pair's lines in `_id`
  // order: the panel reads every edge of the pair and label and takes the ordinal among them in `_id` order itself.
  it.each([[0, 'first'], [1, 'second']])('reads every edge of the pair and label, with no skip, and shows line %i of the pair as the edge at that place in id order, whatever order the answer is in (S1)', async (line, since) => {
    reducedMotion();
    const built = kindsAnswer({ space: 'work', members: ['work'], rows: WORK, edges: [['hub', 'a', 'knows'], ['hub', 'a', 'knows']], links: [] });
    const p = mount('work', undefined, undefined, built.runner);
    p.http.expectOne(isRead('work')).flush(built.body);
    await settle();
    p.frames.run(0);
    p.fixture.detectChanges();
    const projected = projectDots(built.positions, SIZES_OF(built.ids.length), camera(p), W, H);
    click(p, projected[0], projected[1]);
    p.frames.run(frameAt++);
    p.fixture.detectChanges();
    const open = Array.from((openRelations(p) as HTMLElement).querySelectorAll<HTMLElement>('.rel-group li'))
      .filter((r) => norm(r.querySelector('.rel-name')) === 'Alpha')
      .map((r) => r.querySelector<HTMLButtonElement>('button.rel-edge') as HTMLButtonElement);
    expect(open, 'two lines of one pair and label, two rows').toHaveLength(2);
    open[line].click();
    p.fixture.detectChanges();
    // the record panel's Relations tab reads edges of its own; the panel's read is the one for the pair and label
    const read = edgeReads(p).find((r) => bodyOf(r).filter['label'] === 'knows' && bodyOf(r).filter['to'] === 'a') as TestRequest;
    expect(read, 'the picked edge is read').toBeDefined();
    expect(bodyOf(read).skip, 'no skip: the order of the store\'s answer is not the cloud\'s').toBeUndefined();
    expect(bodyOf(read).limit, 'every edge of the pair, not one').toBeGreaterThan(1);
    // Newest landing first, as the store answers: the edge of the highest id is first.
    const newestFirst = [{ ...EDGE_DOC, _id: 'e-b', properties: { since: 'second' } }, { ...EDGE_DOC, _id: 'e-a', properties: { since: 'first' } }];
    read.flush({ ok: true, data: { results: newestFirst, total: 2, limit: 1000, skip: 0, truncated: false } });
    p.fixture.detectChanges();
    expect(norm(edgePanel(p)), `line ${line} of the pair is the edge ${line} in id order`).toContain(since);
  });

  it('names the kind of an end that is not an entity in the read, so a fact with an entity\'s id is not that entity (D-F1)', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'f1');
    const reads = edgeReads(p);
    expect(reads).toHaveLength(1);
    expect(bodyOf(reads[0])).toMatchObject({ collection: 'edges', filter: { from: 'hub', to: 'f1', label: 'cites', toKind: 'fact' } });
    expect(bodyOf(reads[0]).filter['fromKind'], 'the entity end is absent or entity').toEqual({ $in: [null, 'entity'] });
  });

  it('on a personal view reads the edge from the member that holds its start record, not from the view', async () => {
    const rows: Row[] = [{ member: 'home', id: 'x', name: 'Xavier', kind: 'entity', at: [0, -300, 0] }, ...WORK];
    const { p, built } = await loadedEdges('view1', ['home', 'work'], rows);
    clickLine(p, built, 'hub', 'a');
    const reads = edgeReads(p);
    expect(reads).toHaveLength(1);
    expect(bodyOf(reads[0]).space, 'the member of the edge\'s start record').toBe('work');
    expect(bodyOf(reads[0]).filter).toMatchObject({ from: 'hub', to: 'a', label: 'knows' });
  });
});

describe('the place of a line among the edges of its pair (S1)', () => {
  it('counts in the store\'s id order, which is code point order, not UTF-16\'s', () => {
    const astral = { _id: '\u{1F600}' }, fullwidth = { _id: '～' };
    expect(edgeAtOrdinal([astral, fullwidth], 0), 'U+FF5E before U+1F600, as the store orders them').toBe(fullwidth);
    expect(edgeAtOrdinal([astral, fullwidth], 1)).toBe(astral);
    expect(edgeAtOrdinal([astral, fullwidth], 2), 'no edge at a place past the last').toBeNull();
  });
});

describe('what the edge panel shows (Q-1091)', () => {
  it('shows the label, both ends as buttons that pick their record, the properties and the dates', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'a');
    answerEdge(theRead(p));
    p.fixture.detectChanges();
    const text = norm(edgePanel(p));
    expect(text, 'the label').toContain('knows');
    expect(text, 'a property\'s name and value').toContain('since');
    expect(text).toContain('2019');
    expect(edgePanel(p)?.querySelectorAll('app-instant').length, 'created and updated').toBeGreaterThanOrEqual(2);
    expect(inPanel(p, 'Hub'), 'the start end is a button').toBeDefined();
    expect(inPanel(p, 'Alpha'), 'the far end is a button').toBeDefined();
  });

  it('a button for an end picks that record: its record panel opens and the edge panel goes', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'a');
    answerEdge(theRead(p));
    p.fixture.detectChanges();
    expect(inPanel(p, 'Alpha'), 'an end button').toBeDefined();
    inPanel(p, 'Alpha')?.click();
    p.fixture.detectChanges();
    p.frames.run(frameAt++);
    expect(panelOf(p)?.querySelector('.rec-name')?.textContent?.trim()).toBe('Alpha');
    expect(edgePanel(p), 'picking a record clears the edge').toBeNull();
  });

  it('an end that is a fact picks the fact: its panel opens with the fact\'s name', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'f1');
    answerEdge(theRead(p), { ...EDGE_DOC, _id: 'e-2', to: 'f1', toName: 'Fact one', toKind: 'fact', label: 'cites' });
    p.fixture.detectChanges();
    expect(inPanel(p, 'Fact one'), 'the fact end is a button').toBeDefined();
    inPanel(p, 'Fact one')?.click();
    p.fixture.detectChanges();
    expect(panelOf(p)?.querySelector('.rec-name')?.textContent?.trim()).toBe('Fact one');
  });

  it('Open in Brain is off until the edge is read, then opens the edge in the record editor as an edge', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'a');
    expect(edgePanel(p), 'an edge panel').not.toBeNull();
    expect(inPanel(p, 'graph.record.openInBrain'), 'Open in Brain').toBeDefined();
    expect(inPanel(p, 'graph.record.openInBrain')?.disabled, 'nothing to open before the read').toBe(true);
    answerEdge(theRead(p));
    p.fixture.detectChanges();
    expect(inPanel(p, 'graph.record.openInBrain')?.disabled).toBe(false);
    inPanel(p, 'graph.record.openInBrain')?.click();
    p.fixture.detectChanges();
    const popup = p.fixture.debugElement.query(By.directive(EntryPopupComponent));
    expect(popup, 'the record editor').not.toBeNull();
    expect((popup.componentInstance as EntryPopupComponent).recordType).toBe('edge');
  });

  // A new label or start gives an edge a new id: opened again from the record read first, the next save went to an id that is gone (Q-1195).
  it.each(['saved', 'savedWithWarnings'] as const)('holds the record of the last save (`%s`), not the one it read first', async (told) => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'a');
    answerEdge(theRead(p));
    p.fixture.detectChanges();
    const popup = () => p.fixture.debugElement.query(By.directive(EntryPopupComponent))?.componentInstance as EntryPopupComponent | undefined;
    inPanel(p, 'graph.record.openInBrain')?.click();
    p.fixture.detectChanges();
    const stored = { ...EDGE_DOC, _id: 'e-2', label: 'likes', properties: { since: '2024' } };
    popup()![told].emit(structuredClone(stored));
    p.fixture.detectChanges();
    expect(!!popup(), 'warnings are read in the popup, so it stays for them').toBe(told === 'savedWithWarnings');
    popup()?.closed.emit();
    p.fixture.detectChanges();
    expect(norm(edgePanel(p)), 'the panel shows the stored value').toContain('2024');
    inPanel(p, 'graph.record.openInBrain')?.click();
    p.fixture.detectChanges();
    expect(popup()?.record).toMatchObject({ _id: 'e-2', label: 'likes' });
  });

  // Pre-ship lens sweep, I3: the two end buttons were named by the record alone, with the direction mark hidden, so a reader could not tell the start from the end.
  it('names each end button by its direction as well as its record', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'a');
    const ends = Array.from(edgePanel(p)?.querySelectorAll<HTMLButtonElement>('.edge-end') ?? []);
    expect(ends.map((b) => b.getAttribute('aria-label'))).toEqual(['Line starts at Hub', 'Line ends at Alpha']);
  });

  // Pre-ship lens sweep, I4: a pair joined by more edges than the panel reads said so in English whatever the page's language.
  it('says in the page\'s words, not an English sentence, that too many edges join the pair to tell which one the line is', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'hub', 'a');
    theRead(p).flush({ ok: true, data: { results: [EDGE_DOC], total: 1500, limit: 1000, skip: 0, truncated: true } });
    p.fixture.detectChanges();
    const text = norm(edgePanel(p));
    expect(text, 'the translated reason').toContain('graph.edge.tooMany');
    expect(text, 'no English sentence of the code\'s own').not.toContain('edges join this pair');
  });

  // Pre-ship lens sweep, U3: a link is not an edge record, so Open in Brain has nothing to open: it is not drawn, rather than disabled for good.
  it('a link line has no Open in Brain button, and an edge line keeps its own', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'c1', 'hub');
    expect(inPanel(p, 'graph.record.openInBrain'), 'a button that can never open').toBeUndefined();
    TestBed.resetTestingModule();
    const edge = await loadedEdges();
    clickLine(edge.p, edge.built, 'hub', 'a');
    expect(inPanel(edge.p, 'graph.record.openInBrain'), 'an edge opens').toBeDefined();
  });

  it('a link line shows its class as a translated word and never the frozen label', async () => {
    const { p, built } = await loadedEdges();
    clickLine(p, built, 'c1', 'hub');
    expect(edgePanel(p), 'a link line opens the edge panel too').not.toBeNull();
    const text = norm(edgePanel(p));
    expect(text).toContain('Chrono entry names an entity');
    expect(text, 'the frozen token is an identity, not a word for the reader').not.toContain(LINK_LABEL);
    expect(inPanel(p, 'Chrono one'), 'the link\'s start end').toBeDefined();
    expect(inPanel(p, 'Hub'), 'the link\'s far end').toBeDefined();
  });
});

describe('the edge panel from the Relations tab (C-F5)', () => {
  it('every relation row of a record has a button that opens that edge, and pressing it opens the edge panel for that row', async () => {
    const { p, built } = await loadedEdges();
    const projected = projectDots(built.positions, SIZES_OF(built.ids.length), camera(p), W, H);
    click(p, projected[0], projected[1]);
    p.frames.run(frameAt++);
    p.fixture.detectChanges();
    expect(panelOf(p)?.querySelector('.rec-name')?.textContent?.trim(), 'hub picked by its dot').toBe('Hub');
    const panel = openRelations(p) as HTMLElement;
    const rows = Array.from(panel.querySelectorAll<HTMLElement>('.rel-group li'));
    expect(rows.map((r) => norm(r.querySelector('.rel-name'))), 'hub is related to alpha and the fact by edges, to the chrono entry by a link').toEqual(expect.arrayContaining(['Alpha', 'Fact one']));
    const open = (row: HTMLElement): HTMLButtonElement | undefined =>
      Array.from(row.querySelectorAll<HTMLButtonElement>('button')).find((b) => (b.getAttribute('aria-label') ?? '').includes('graph.record.rel.openEdge'));
    for (const row of rows) expect(open(row), `an open-edge button on ${norm(row.querySelector('.rel-name'))}`).toBeDefined();
    const alpha = rows.find((r) => norm(r.querySelector('.rel-name')) === 'Alpha') as HTMLElement;
    open(alpha)?.click();
    p.fixture.detectChanges();
    expect(edgePanel(p), 'the edge panel').not.toBeNull();
    const read = edgeReads(p).find((r) => bodyOf(r).filter['label'] === 'knows');
    expect(read, 'the edge of that row is read').toBeDefined();
    expect(bodyOf(read as TestRequest).filter).toMatchObject({ from: 'hub', to: 'a' });
  });
});

describe('the edge panel\'s help sits behind the Help setting', () => {
  it('is not on the page with Help off, and is there once with Help on', async () => {
    const off = await loadedEdges();
    clickLine(off.p, off.built, 'hub', 'a');
    expect(edgePanel(off.p)).not.toBeNull();
    expect(norm(el(off.p)).match(/graph\.[\w.]*\.help\.[\w.]+/g) ?? [], 'a help line of the tab').toEqual([]);
    localStorage.setItem(HELP_PREFERENCE, 'shown');
    const on = await loadedEdges();
    clickLine(on.p, on.built, 'hub', 'a');
    const found = Array.from(edgePanel(on.p)?.querySelectorAll<HTMLElement>('*') ?? []).filter((n) => Array.from(n.childNodes).some((c) => c.nodeType === Node.TEXT_NODE && c.textContent?.includes('graph.cloud.help.edge')));
    expect(found, 'the edge help').toHaveLength(1);
  });
});
