/**
 * The Relations tab of the Graph tab's record panel (Q-1078; row C1 of the f48 decomposition, mockup C, D-97).
 *
 * Each case is a clause of C1: the record's relations to other records of the cloud are grouped by label, outgoing before incoming, six per
 * label with Show all, each a button named by the far record's name and type that asks for that record to be picked; the edges whose far end is
 * a fact, chrono entry or file are read through the relations module, and the facts and chrono that mention the record through the linked
 * fetch, each a group with its count; a paged group whose read fails or never answers is an error with Retry, never an empty group; a second
 * pick cancels the first pick's reads, so a late answer never fills the next record's tab.
 *
 * The server is `HttpTestingController` behind the real `BrainApi` and the real filter door client, so every read is asserted on the wire.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { readFileSync } from 'node:fs';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { parseGraphCloud, type GraphCloud, type GraphCloudAnswer } from '../../core/graph-cloud/cloud';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { GraphRecordRelationsComponent } from './graph-record-relations.component';
import { PHASE, cloudOf, yFlowsCloud } from './graph-record-panel.fixture';
import { kindsAnswer } from './graph-cloud-kinds.fixture';

interface Page { f: ComponentFixture<GraphRecordRelationsComponent>; c: GraphRecordRelationsComponent; http: HttpTestingController; }

const SERVER_FAULT = 500;

afterEach(() => {
  vi.useRealTimers();
  TestBed.resetTestingModule();
});

function mount(cloud: GraphCloud = yFlowsCloud(), name = PHASE, words: Record<string, string> = {}): Page {
  TestBed.configureTestingModule({
    imports: [GraphRecordRelationsComponent, getTranslocoModule({ translation: { en: words } })],
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  const f = TestBed.createComponent(GraphRecordRelationsComponent);
  f.componentRef.setInput('cloud', cloud);
  f.componentRef.setInput('index', cloud.ids.indexOf(name));
  f.componentRef.setInput('space', cloud.space);
  f.detectChanges();
  return { f, c: f.componentInstance, http: TestBed.inject(HttpTestingController) };
}

const el = (p: Page): HTMLElement => p.f.nativeElement as HTMLElement;
const pending = (p: Page): TestRequest[] => p.http.match((r) => r.url === '/api/filter');
type Body = { space: string; collection: string; filter: Record<string, unknown> };
const body = (r: TestRequest): Body => r.request.body as Body;

/** The groups of relations to records of the cloud, as the reader sees them: direction, label, count and the names listed. */
function groups(p: Page): { dir: string; label: string; count: string; names: string[] }[] {
  return Array.from(el(p).querySelectorAll<HTMLElement>('.rel-group')).map((g) => ({
    dir: g.querySelector('.rel-dir')?.textContent?.trim() ?? '',
    label: g.querySelector('.rel-label')?.textContent?.trim() ?? '',
    count: g.querySelector('.rel-n')?.textContent?.trim() ?? '',
    names: Array.from(g.querySelectorAll<HTMLElement>('button.rel-btn .rel-name')).map((n) => n.textContent?.trim() ?? ''),
  }));
}

const paged = (p: Page, part: string): HTMLElement | null => el(p).querySelector(`.rel-paged[data-part="${part}"]`);
const rows = (p: Page, part: string): string[] =>
  Array.from(paged(p, part)?.querySelectorAll<HTMLElement>('.rel-row') ?? []).map((r) => (r.textContent ?? '').replace(/\s+/g, ' ').trim());
const count = (p: Page, part: string): string => paged(p, part)?.querySelector('.rel-n')?.textContent?.trim() ?? '';

/** What the server holds for the record: its edges in each direction, and the facts and chrono linked to it. */
interface Held {
  out?: object[];
  in?: object[];
  factLinks?: string[]; facts?: object[];
  chronoLinks?: string[]; chrono?: object[];
}

/** Which read a request is, from its body on the wire. */
function readOf(b: Body): string {
  if (b.collection === 'edges') return 'from' in b.filter && !('to' in b.filter) ? 'out' : 'in';
  if (b.collection === 'links') return b.filter['fromKind'] === 'fact' ? (b.filter['to'] ? 'factLinks' : 'factHydrate') : (b.filter['to'] ? 'chronoLinks' : 'chronoHydrate');
  return b.collection;
}

/** The records of `all` whose id the read names (`_id: { $in }`), as the filter door answers it; all of them when it names none. */
function byIds(all: object[] | undefined, b: Body): object[] {
  const ids = (b.filter['_id'] as { $in?: string[] } | undefined)?.$in;
  return (all ?? []).filter((r) => !ids || ids.includes((r as { _id: string })._id));
}

/** Answer every read in flight, and the reads those answers start, from `held`; a read named in `fail` answers a server fault. */
function serve(p: Page, held: Held, fail: readonly string[] = []): string[] {
  const seen: string[] = [];
  for (let round = 0; round < 10; round++) {
    const reqs = pending(p);
    if (reqs.length === 0) break;
    for (const r of reqs) {
      // a read the component cancelled (a newer read of the same group replaced it) is not answered, as the browser answers none
      if (r.cancelled) continue;
      const b = body(r), read = readOf(b);
      seen.push(read);
      if (fail.includes(read)) { r.flush({ error: 'boom' }, { status: SERVER_FAULT, statusText: 'Server Error' }); continue; }
      const id = PHASE;
      const all =
        read === 'out' ? held.out ?? [] : read === 'in' ? held.in ?? []
          : read === 'factLinks' ? (held.factLinks ?? []).map((f) => ({ from: f, fromKind: 'fact', to: id, toKind: 'entity' }))
            : read === 'chronoLinks' ? (held.chronoLinks ?? []).map((c) => ({ from: c, fromKind: 'chrono', to: id, toKind: 'entity' }))
              : read === 'facts' ? byIds(held.facts, b) : read === 'chrono' ? byIds(held.chrono, b) : [];
      // the edge reads are paged as the filter door pages them: `limit` rows from `skip`, beside the total
      const req = r.request.body as { skip?: number; limit?: number };
      const skip = read === 'out' || read === 'in' ? req.skip ?? 0 : 0;
      const results = all.slice(skip, skip + (req.limit ?? all.length));
      r.flush({ ok: true, data: { results, total: all.length, limit: req.limit ?? 100, skip, truncated: false } });
    }
    p.f.detectChanges();
  }
  p.f.detectChanges();
  return seen;
}

/** The record's edges as the server stores them: every edge the cloud holds, and among them, in `at`'s places, the edges it does not. */
function storedEdges(cloud: GraphCloud, i: number, direction: 'out' | 'in', outside: readonly object[], at: readonly number[]): object[] {
  const held: object[] = [];
  for (let e = 0; e < cloud.src.length; e++) {
    const [from, to] = [cloud.src[e]!, cloud.dst[e]!];
    if ((direction === 'out' ? from : to) !== i) continue;
    held.push({ _id: `cloud-${e}`, from: cloud.ids[from], fromName: cloud.names[from], to: cloud.ids[to], toName: cloud.names[to], label: cloud.labels[cloud.label[e]!] });
  }
  const out = [...held];
  outside.forEach((row, k) => out.splice(at[k] ?? out.length, 0, row));
  return out;
}

/** The edges from the Phase to records the cloud does not hold: a fact, a file, an entity of a space the read does not reach, and itself. */
const OUTSIDE_OUT = [
  { _id: 'e1', from: PHASE, to: 'f-1', toKind: 'fact', toName: 'Tests come first', label: 'cites' },
  { _id: 'e2', from: PHASE, to: 'file-1', toKind: 'file', toName: 'docs/loop.md', label: 'documented-in' },
  { _id: 'e4', from: PHASE, to: 'ghost', toName: 'Ghost of another space', label: 'mirrors' },
  { _id: 'e5', from: PHASE, to: PHASE, fromName: PHASE, toName: PHASE, label: 'refines' },
];
const OUTSIDE_IN = [{ _id: 'e3', from: 'c-1', fromKind: 'chrono', fromName: 'Bundle 439 merged', to: PHASE, label: 'touched' }];
const CLOUD = yFlowsCloud(), AT = CLOUD.ids.indexOf(PHASE);

const HELD: Held = {
  // two outside edges past the first page, so the tab reads on until it has them
  out: storedEdges(CLOUD, AT, 'out', OUTSIDE_OUT, [3, 7, 12, 14]),
  in: storedEdges(CLOUD, AT, 'in', OUTSIDE_IN, [1]),
  factLinks: ['f-2'], facts: [{ _id: 'f-2', fact: 'The phase runs once per ticket' }],
  chronoLinks: ['c-2', 'c-3'], chrono: [
    { _id: 'c-2', title: 'Loop run 12', type: 'event', startsAt: '2026-11-01T00:00:00.000Z', status: 'completed', tags: [], linkEntities: [PHASE], linkFacts: [] },
    { _id: 'c-3', title: 'Loop run 13', type: 'event', startsAt: '2026-11-02T00:00:00.000Z', status: 'completed', tags: [], linkEntities: [PHASE], linkFacts: [] },
  ],
};

describe('relations to records of the cloud, by label (C1)', () => {
  it('groups a y-flows Phase\'s relations by label, outgoing before incoming, each group with its count', () => {
    const p = mount();
    expect(groups(p).map(({ dir, label, count: n }) => [dir, label, n])).toEqual([
      ['graph.record.rel.outgoing', 'contains', '8'],
      ['graph.record.rel.outgoing', 'checks', '2'],
      ['graph.record.rel.outgoing', 'follows', '1'],
      ['graph.record.rel.incoming', 'checks', '1'],
      ['graph.record.rel.incoming', 'contains', '1'],
      ['graph.record.rel.incoming', 'follows', '1'],
    ]);
    const g = groups(p);
    expect(g[1]!.names).toEqual(['convention-find-every-instance', 'convention-decisions-batched']);
    expect(g[2]!.names).toEqual(['phase-write-tests-first']);
    expect(g[3]!.names).toEqual(['phase-review']);
    expect(g[4]!.names).toEqual(['flow-dev-loop']);
    expect(g[5]!.names).toEqual(['phase-verify-change']);
  });

  it('lists six of a label at first, and Show all lists the rest; Show fewer lists six again', () => {
    const p = mount();
    const contains = (): HTMLElement => el(p).querySelector('.rel-group') as HTMLElement;
    expect(groups(p)[0]!.names).toEqual(['gate-implementation-complete', ...Array.from({ length: 5 }, (_, k) => `assignment-${k + 1}`)]);
    const more = contains().querySelector('button.rel-more') as HTMLButtonElement;
    expect(more.textContent?.trim()).toBe('graph.record.rel.showAll');
    expect(Array.from(el(p).querySelectorAll('.rel-group')).slice(1).some((g) => g.querySelector('button.rel-more'))).toBe(false);
    more.click();
    p.f.detectChanges();
    expect(groups(p)[0]!.names).toEqual(['gate-implementation-complete', ...Array.from({ length: 7 }, (_, k) => `assignment-${k + 1}`)]);
    expect(more.textContent?.trim()).toBe('graph.record.rel.showFewer');
    more.click();
    p.f.detectChanges();
    expect(groups(p)[0]!.names).toHaveLength(6);
  });

  it('makes each entry a button named by the far record\'s name and type, which asks for that record to be picked', () => {
    const cloud = yFlowsCloud();
    const words = JSON.parse(readFileSync('public/assets/i18n/en.json', 'utf8')) as Record<string, string>;
    const p = mount(cloud, PHASE, words);
    const picked = vi.fn();
    p.c.pick.subscribe(picked);
    const button = Array.from(el(p).querySelectorAll<HTMLButtonElement>('button.rel-btn')).find((b) => b.textContent?.includes('phase-review'))!;
    expect(button.getAttribute('aria-label')).toMatch(/phase-review/);
    expect(button.getAttribute('aria-label')).toMatch(/Phase/);
    button.click();
    expect(picked).toHaveBeenCalledExactlyOnceWith(cloud.ids.indexOf('phase-review'));
  });

  it('says a record with no relation in the cloud has none, never a blank tab', () => {
    const lone = cloudOf('work', [['lone', 'thing'], ['x', 'thing'], ['y', 'thing']], [['x', 'knows', 'y']]);
    const p = mount(lone, 'lone');
    expect(groups(p)).toEqual([]);
    expect(el(p).querySelector('.rel-none')?.textContent?.trim()).toBe('graph.record.rel.none');
  });
});

describe('relations the cloud does not hold (C1)', () => {
  it('reads the record\'s edges through the relations module, one read per direction, in the record\'s space', () => {
    const p = mount();
    const edges = pending(p).map(body).filter((b) => b.collection === 'edges');
    expect(edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ space: 'y-flows', filter: { from: PHASE, fromKind: { $nin: ['fact', 'chrono', 'file'] } } }),
      expect.objectContaining({ space: 'y-flows', filter: { to: PHASE, toKind: { $nin: ['fact', 'chrono', 'file'] }, $nor: [{ from: PHASE, fromKind: { $nin: ['fact', 'chrono', 'file'] } }] } }),
    ]));
    expect(edges).toHaveLength(2);
  });

  it('reads a picked fact\'s edges by the fact\'s kind at that end, never an entity\'s that shares its id (D-F2)', () => {
    const cloud = parseGraphCloud(kindsAnswer({
      space: 'work', rows: [{ id: 'same', name: 'An entity', kind: 'entity', at: [0, 0, 0] }, { id: 'same', name: 'A fact', kind: 'fact', at: [1, 0, 0] }], edges: [], links: [],
    }).body);
    const p = mount(cloud, 'same');
    p.f.componentRef.setInput('index', 1);
    p.f.detectChanges();
    // the entity's reads, started by the first pick, were cancelled by this one
    const edges = pending(p).filter((r) => !r.cancelled).map(body).filter((b) => b.collection === 'edges').map((b) => b.filter);
    expect(edges).toHaveLength(2);
    expect(edges).toContainEqual({ from: 'same', fromKind: 'fact' });
    expect(edges).toContainEqual({ to: 'same', toKind: 'fact', $nor: [{ from: 'same', fromKind: 'fact' }] });
  });

  it('lists every edge the cloud does not hold by label and far name with its kind, reading past a page of edges the cloud holds', () => {
    const p = mount();
    const seen = serve(p, HELD);
    expect(seen.filter((r) => r === 'out')).toHaveLength(2);
    expect(count(p, 'out')).toBe(String(OUTSIDE_OUT.length));
    expect(rows(p, 'out')).toEqual([
      expect.stringMatching(/cites.*Tests come first.*graph\.record\.rel\.kind\.fact/),
      expect.stringMatching(/documented-in.*docs\/loop\.md.*graph\.record\.rel\.kind\.file/),
      expect.stringMatching(/mirrors.*Ghost of another space.*graph\.record\.rel\.kind\.entity/),
      expect.stringMatching(new RegExp(`refines.*${PHASE}`)),
    ]);
    expect(paged(p, 'out')?.textContent).not.toMatch(/gate-implementation-complete|assignment-/);
  });

  it('lists an entity far end the cloud does not hold, which no button can pick', () => {
    const p = mount();
    serve(p, { out: storedEdges(CLOUD, AT, 'out', [OUTSIDE_OUT[2]!], [4]), in: storedEdges(CLOUD, AT, 'in', [], []) });
    expect(count(p, 'out')).toBe('1');
    expect(rows(p, 'out')).toEqual([expect.stringMatching(/mirrors.*Ghost of another space/)]);
    expect(paged(p, 'out')?.querySelector('button.rel-btn')).toBeNull();
  });

  it('lists a relation from the record to itself once, among the outgoing, though the cloud leaves it out', () => {
    const self = OUTSIDE_OUT[3]!;
    const p = mount();
    serve(p, { out: storedEdges(CLOUD, AT, 'out', [self], [0]), in: storedEdges(CLOUD, AT, 'in', [], []) });
    expect(rows(p, 'out')).toEqual([expect.stringMatching(new RegExp(`refines.*${PHASE}`))]);
    expect(count(p, 'out')).toBe('1');
    expect(paged(p, 'in')?.querySelectorAll('.rel-row') ?? []).toHaveLength(0);
  });

  it('counts over all groups add up to the record\'s edges in both directions', () => {
    const p = mount();
    serve(p, HELD);
    const inCloud = groups(p).reduce((n, g) => n + Number(g.count), 0);
    expect(inCloud + Number(count(p, 'out')) + Number(count(p, 'in'))).toBe(HELD.out!.length + HELD.in!.length);
  });

  it('lists the facts and chrono that mention the record, each group with its count', () => {
    const p = mount();
    serve(p, HELD);
    expect(count(p, 'in')).toBe('1');
    expect(rows(p, 'in')).toEqual([expect.stringMatching(/touched.*Bundle 439 merged.*graph\.record\.rel\.kind\.chrono/)]);
    expect(count(p, 'facts')).toBe('1');
    expect(rows(p, 'facts')).toEqual(['The phase runs once per ticket']);
    expect(count(p, 'chrono')).toBe('2');
    expect(rows(p, 'chrono')).toEqual([expect.stringContaining('Loop run 12'), expect.stringContaining('Loop run 13')]);
  });

  it('a paged group whose read fails shows an error with Retry, not an empty group, and Retry reads it again', () => {
    const p = mount();
    serve(p, HELD, ['in']);
    const failed = paged(p, 'in')!;
    expect(failed.querySelector('app-error-state')).not.toBeNull();
    expect(failed.querySelectorAll('.rel-row')).toHaveLength(0);
    expect(count(p, 'in')).toBe('');
    expect(paged(p, 'out')?.querySelector('app-error-state')).toBeNull();
    expect(rows(p, 'out')).toHaveLength(OUTSIDE_OUT.length);
    (failed.querySelector('app-error-state button') as HTMLButtonElement).click();
    p.f.detectChanges();
    expect(serve(p, HELD)).toEqual(['in']);
    expect(paged(p, 'in')?.querySelector('app-error-state')).toBeNull();
    expect(rows(p, 'in')).toHaveLength(1);
    expect(rows(p, 'out')).toHaveLength(OUTSIDE_OUT.length);
  });

  it('a paged read that never answers gives up after the panel\'s give-up time into the error with Retry', () => {
    vi.useFakeTimers();
    const p = mount();
    const reqs = pending(p);
    expect(paged(p, 'out')?.querySelector('[role="status"]')).toBeInstanceOf(HTMLElement);
    vi.advanceTimersByTime(WAIT_GIVE_UP_MS + 1);
    p.f.detectChanges();
    const edges = reqs.filter((r) => body(r).collection === 'edges');
    expect(edges).toHaveLength(2);
    expect(edges.every((r) => r.cancelled)).toBe(true);
    for (const part of ['out', 'in', 'facts', 'chrono']) {
      expect(paged(p, part)?.querySelector('app-error-state'), part).toBeInstanceOf(HTMLElement);
      expect(paged(p, part)?.textContent, part).toContain('graph.waiting.gaveUp');
    }
  });
});

describe('a second pick (C1)', () => {
  it('cancels the first pick\'s relation reads, so a late answer never fills the next record\'s tab', () => {
    const cloud = yFlowsCloud();
    const p = mount(cloud);
    const first = pending(p);
    expect(first.length).toBeGreaterThan(0);
    p.f.componentRef.setInput('index', cloud.ids.indexOf('phase-review'));
    p.f.detectChanges();
    expect(first.every((r) => r.cancelled)).toBe(true);
    expect(groups(p).map((g) => g.label)).toEqual(['checks']);
    const second = pending(p).map(body).filter((b) => b.collection === 'edges');
    expect(second).toEqual(expect.arrayContaining([expect.objectContaining({ filter: { from: 'phase-review', fromKind: { $nin: ['fact', 'chrono', 'file'] } } })]));
  });
});

describe('the paged groups after the review of C1 (Q-1078)', () => {
  /** A record joined to no record of the cloud: every edge it has is one the tab lists. */
  const alone = (): GraphCloud => cloudOf('y-flows', [[PHASE, 'Phase'], ['x', 'Phase'], ['y', 'Phase']], [['x', 'knows', 'y']]);
  const edgeRows = (direction: 'out' | 'in', n: number, first = 1): object[] => Array.from({ length: n }, (_, k) => {
    const at = first + k;
    return direction === 'out'
      ? { _id: `o${at}`, from: PHASE, to: `far-o${at}`, toName: `Far out ${at}`, label: 'near' }
      : { _id: `i${at}`, from: `far-i${at}`, fromName: `Far in ${at}`, to: PHASE, label: 'near' };
  });
  const showMore = (p: Page, part: string): HTMLButtonElement | null => paged(p, part)?.querySelector<HTMLButtonElement>('button.rel-more') ?? null;
  const retry = (p: Page, part: string): HTMLButtonElement | null => paged(p, part)?.querySelector<HTMLButtonElement>('app-error-state button') ?? null;
  const manyFacts = (n: number): { factLinks: string[]; facts: object[] } => {
    const ids = Array.from({ length: n }, (_, k) => `f-${k + 1}`);
    return { factLinks: ids, facts: ids.map((id) => ({ _id: id, fact: `Fact ${id}` })) };
  };

  it('Show more on one group and then on another, before the first answers, keeps both groups\' rows and their Show more', () => {
    const p = mount(alone());
    const held = { out: edgeRows('out', 25), in: edgeRows('in', 25) };
    serve(p, held);
    expect(rows(p, 'out')).toHaveLength(10);
    expect(rows(p, 'in')).toHaveLength(10);
    showMore(p, 'out')!.click();
    showMore(p, 'in')!.click();
    p.f.detectChanges();
    serve(p, held);
    expect(rows(p, 'out')).toHaveLength(20);
    expect(rows(p, 'in')).toHaveLength(20);
    expect(count(p, 'out')).toBe('25');
    expect(count(p, 'in')).toBe('25');
    expect(showMore(p, 'out')).not.toBeNull();
    expect(showMore(p, 'in')).not.toBeNull();
  });

  it('Retry of a failed group while another group\'s Show more is in flight does not drop that read', () => {
    const p = mount(alone());
    const held = { out: edgeRows('out', 25), in: edgeRows('in', 3) };
    serve(p, held, ['in']);
    expect(retry(p, 'in')).not.toBeNull();
    showMore(p, 'out')!.click();
    retry(p, 'in')!.click();
    p.f.detectChanges();
    serve(p, held);
    expect(rows(p, 'out')).toHaveLength(20);
    expect(rows(p, 'in')).toHaveLength(3);
  });

  it('a facts read that fails is an error with Retry, not a hidden section, and Retry reads the facts again', () => {
    const p = mount();
    serve(p, HELD, ['factLinks']);
    expect(paged(p, 'facts')?.querySelector('app-error-state')).toBeInstanceOf(HTMLElement);
    expect(count(p, 'facts')).toBe('');
    expect(rows(p, 'chrono')).toHaveLength(2);
    retry(p, 'facts')!.click();
    p.f.detectChanges();
    serve(p, HELD);
    expect(paged(p, 'facts')?.querySelector('app-error-state')).toBeNull();
    expect(rows(p, 'facts')).toEqual(['The phase runs once per ticket']);
  });

  it('a chrono read that fails is an error with Retry, not a hidden section, and Retry reads the chrono again', () => {
    const p = mount();
    serve(p, HELD, ['chrono']);
    expect(paged(p, 'chrono')?.querySelector('app-error-state')).toBeInstanceOf(HTMLElement);
    expect(rows(p, 'facts')).toHaveLength(1);
    retry(p, 'chrono')!.click();
    p.f.detectChanges();
    expect(serve(p, HELD)).toEqual(['chronoLinks', 'chrono']);
    expect(paged(p, 'chrono')?.querySelector('app-error-state')).toBeNull();
    expect(rows(p, 'chrono')).toHaveLength(2);
  });

  it('counts the facts the server holds for the record, lists ten, and Show more lists the next page', () => {
    const p = mount(alone());
    const held = manyFacts(120);
    serve(p, held);
    expect(count(p, 'facts')).toBe('120');
    expect(rows(p, 'facts')).toHaveLength(10);
    showMore(p, 'facts')!.click();
    p.f.detectChanges();
    serve(p, held);
    expect(rows(p, 'facts')).toHaveLength(20);
    expect(rows(p, 'facts')[10]).toBe('Fact f-11');
    expect(count(p, 'facts')).toBe('120');
  });

  it('lists the chrono past the first page with Show more, which goes when the last is listed', () => {
    const ids = Array.from({ length: 12 }, (_, k) => `c-${k + 1}`);
    const held = { chronoLinks: ids, chrono: ids.map((id) => ({ _id: id, title: `Entry ${id}` })) };
    const p = mount(alone());
    serve(p, held);
    expect(count(p, 'chrono')).toBe('12');
    expect(rows(p, 'chrono')).toHaveLength(10);
    showMore(p, 'chrono')!.click();
    p.f.detectChanges();
    serve(p, held);
    expect(rows(p, 'chrono')).toHaveLength(12);
    expect(showMore(p, 'chrono')).toBeNull();
  });

  it('lists a relation a later page repeats once: one written between two reads shifts the order, and the row is not listed twice', () => {
    const p = mount(alone());
    const first = pending(p).find((r) => readOf(body(r)) === 'out')!;
    const all = edgeRows('out', 12);
    first.flush({ ok: true, data: { results: all.slice(0, 10), total: 12, limit: 10, skip: 0, truncated: false } });
    p.f.detectChanges();
    showMore(p, 'out')!.click();
    p.f.detectChanges();
    const next = pending(p).find((r) => readOf(body(r)) === 'out')!;
    // a new edge was written at the head: the tenth row comes again, then the last two
    next.flush({ ok: true, data: { results: [all[9], all[10], all[11]], total: 13, limit: 10, skip: 10, truncated: false } });
    p.f.detectChanges();
    const names = rows(p, 'out');
    expect(names).toHaveLength(12);
    expect(new Set(names).size).toBe(names.length);
  });

  it('a record whose every edge the cloud holds reads one page of edges in a direction, not five', () => {
    const p = mount();
    const seen = serve(p, { out: storedEdges(CLOUD, AT, 'out', [], []), in: storedEdges(CLOUD, AT, 'in', [], []) });
    expect(seen.filter((r) => r === 'out')).toHaveLength(1);
    expect(seen.filter((r) => r === 'in')).toHaveLength(1);
    expect(paged(p, 'out')).toBeNull();
  });

  it('reads at most five pages of edges in one read, then Show more reads on from where it stopped', () => {
    const wide = cloudOf('y-flows', [[PHASE, 'Phase'], ...Array.from({ length: 60 }, (_, k) => [`n${k}`, 'Phase'] as const)],
      Array.from({ length: 60 }, (_, k) => [PHASE, 'contains', `n${k}`] as const));
    const p = mount(wide);
    const held = { out: storedEdges(wide, 0, 'out', edgeRows('out', 5), [60, 61, 62, 63, 64]) };
    expect(serve(p, held).filter((r) => r === 'out')).toHaveLength(5);
    expect(rows(p, 'out')).toHaveLength(0);
    expect(count(p, 'out')).toBe('5');
    showMore(p, 'out')!.click();
    p.f.detectChanges();
    expect(serve(p, held).filter((r) => r === 'out')).toHaveLength(2);
    expect(rows(p, 'out')).toHaveLength(5);
    expect(showMore(p, 'out')).toBeNull();
  });

  it('keeps Show more while the server says edges are left unread, though the cloud holds more of the record\'s edges than the server does now', () => {
    // 3 of the 11 edges the cloud holds were deleted since it loaded, and 12 edges to records outside it are there: 20 edges, 9 by the cloud's count
    const held = { out: [...edgeRows('out', 12), ...storedEdges(CLOUD, AT, 'out', [], []).slice(0, 8)], in: storedEdges(CLOUD, AT, 'in', [], []) };
    const p = mount();
    serve(p, held);
    expect(rows(p, 'out')).toHaveLength(10);
    expect(showMore(p, 'out')).not.toBeNull();
    showMore(p, 'out')!.click();
    p.f.detectChanges();
    serve(p, held);
    expect(rows(p, 'out')).toHaveLength(12);
    expect(count(p, 'out')).toBe('12');
    expect(showMore(p, 'out')).toBeNull();
  });
});

describe('the pre-ship fix round 4 (items 1, 2, 6, 7)', () => {
  const alone = (): GraphCloud => cloudOf('y-flows', [[PHASE, 'Phase'], ['x', 'Phase'], ['y', 'Phase']], [['x', 'knows', 'y']]);
  const manyFacts = (n: number): { factLinks: string[]; facts: object[] } => {
    const ids = Array.from({ length: n }, (_, k) => `f-${k + 1}`);
    return { factLinks: ids, facts: ids.map((id) => ({ _id: id, fact: `Fact ${id}` })) };
  };
  const showMore = (p: Page, part: string): HTMLButtonElement | null => paged(p, part)?.querySelector<HTMLButtonElement>('button.rel-more') ?? null;

  it('item 1: Show more keeps the focus and says Reading while its read is in flight, and the read lands in the same button', () => {
    const p = mount(alone());
    const held = manyFacts(120);
    serve(p, held);
    const button = showMore(p, 'facts')!;
    const start = vi.spyOn(p.c as unknown as { start: (part: string, from: unknown) => void }, 'start');
    button.focus();
    expect(document.activeElement).toBe(button);
    button.click();
    p.f.detectChanges();
    expect(showMore(p, 'facts'), 'the button stays while the read is in flight').toBe(button);
    expect(document.activeElement, 'the focus stays on the button during the read').toBe(button);
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.textContent?.trim()).toBe('graph.record.rel.reading');
    expect(start).toHaveBeenCalledTimes(1);
    button.click();
    p.f.detectChanges();
    expect(start, 'a press while reading starts no second read').toHaveBeenCalledTimes(1);
    serve(p, held);
    expect(rows(p, 'facts')).toHaveLength(20);
    expect(showMore(p, 'facts')?.getAttribute('aria-disabled') ?? null).toBeNull();
    expect(showMore(p, 'facts')?.textContent?.trim()).toBe('graph.record.rel.showMore');
  });

  it('item 2: Retry of a failed group puts the focus on the group\'s heading, not on the page body', () => {
    const p = mount(alone());
    serve(p, HELD, ['in']);
    const retry = paged(p, 'in')!.querySelector<HTMLButtonElement>('app-error-state button')!;
    retry.focus();
    expect(document.activeElement).toBe(retry);
    retry.click();
    p.f.detectChanges();
    expect(paged(p, 'in')!.querySelector('app-error-state'), 'the error state is gone while the group reads again').toBeNull();
    expect(document.activeElement).toBe(paged(p, 'in')!.querySelector('h3'));
  });

  describe('item 6: a hub\'s relations under one label are shown in steps of 100, never all at once', () => {
    const HUB_SIZE = 1000;
    const hub = (): GraphCloud => cloudOf('y-flows', [[PHASE, 'Phase'], ...Array.from({ length: HUB_SIZE }, (_, k) => [`n${k}`, 'Phase'] as const)],
      Array.from({ length: HUB_SIZE }, (_, k) => [PHASE, 'contains', `n${k}`] as const));
    const listed = (p: Page): number => el(p).querySelectorAll('.rel-group button.rel-btn').length;
    const more = (p: Page): HTMLButtonElement => el(p).querySelector('.rel-group button.rel-more') as HTMLButtonElement;

    it('the first press lists 100 more, the button names the step, and the last press says Show fewer', () => {
      const p = mount(hub());
      expect(listed(p)).toBe(6);
      more(p).click();
      p.f.detectChanges();
      expect(listed(p), 'one step of 100 past the six').toBe(106);
      expect(more(p).textContent).toContain('graph.record.rel.showNext');
      for (let step = 0; step < 20 && more(p).getAttribute('aria-expanded') !== 'true'; step++) { more(p).click(); p.f.detectChanges(); }
      expect(listed(p)).toBe(HUB_SIZE);
      expect(more(p).textContent?.trim()).toBe('graph.record.rel.showFewer');
      more(p).click();
      p.f.detectChanges();
      expect(listed(p)).toBe(6);
    });
  });

  it('item 7: Show more of the facts reads the next page of records and not the link list again', () => {
    const p = mount(alone());
    const held = manyFacts(120);
    expect(serve(p, held).filter((r) => r === 'factLinks')).toHaveLength(1);
    showMore(p, 'facts')!.click();
    p.f.detectChanges();
    expect(serve(p, held)).toEqual(['facts']);
    expect(rows(p, 'facts')[10]).toBe('Fact f-11');
  });
});

describe('the focus of a paged group when its Show more goes or fails, and when a Retry empties it (fix round 5, items 1 and 2)', () => {
  const alone = (): GraphCloud => cloudOf('y-flows', [[PHASE, 'Phase'], ['x', 'Phase'], ['y', 'Phase']], [['x', 'knows', 'y']]);
  const manyFacts = (n: number): { factLinks: string[]; facts: object[] } => {
    const ids = Array.from({ length: n }, (_, k) => `f-${k + 1}`);
    return { factLinks: ids, facts: ids.map((id) => ({ _id: id, fact: `Fact ${id}` })) };
  };
  const showMore = (p: Page, part: string): HTMLButtonElement | null => paged(p, part)?.querySelector<HTMLButtonElement>('button.rel-more') ?? null;
  const factRows = (p: Page): HTMLElement[] => Array.from(paged(p, 'facts')!.querySelectorAll<HTMLElement>('.rel-row'));
  const heading = (p: Page, part: string): HTMLElement => paged(p, part)!.querySelector<HTMLElement>('h3')!;

  it('item 1: Show more that reads the last page moves the focus to the first row it read, not to the page body', () => {
    const p = mount(alone());
    const held = manyFacts(15);
    serve(p, held);
    const button = showMore(p, 'facts')!;
    button.focus();
    button.click();
    p.f.detectChanges();
    serve(p, held);
    expect(showMore(p, 'facts'), 'the last page is read, so Show more is gone').toBeNull();
    expect(factRows(p)).toHaveLength(15);
    expect(document.activeElement, 'the first row of the page just read holds the focus').toBe(factRows(p)[10]);
  });

  it('item 1: Show more whose read fails moves the focus to the group\'s heading, which is a focus target', () => {
    const p = mount(alone());
    const held = manyFacts(120);
    serve(p, held);
    const button = showMore(p, 'facts')!;
    button.focus();
    button.click();
    p.f.detectChanges();
    serve(p, held, ['facts']);
    expect(paged(p, 'facts')!.querySelector('app-error-state'), 'the failure is shown with Retry').not.toBeNull();
    expect(heading(p, 'facts').getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(heading(p, 'facts'));
  });

  it('item 1: a Show more that failed keeps the rows already read, and its Retry reads on from where it stopped', () => {
    const p = mount(alone());
    const held = manyFacts(120);
    serve(p, held);
    showMore(p, 'facts')!.click();
    p.f.detectChanges();
    serve(p, held, ['facts']);
    expect(factRows(p), 'the ten rows read before the failure stay').toHaveLength(10);
    expect(paged(p, 'facts')!.querySelector('app-error-state')).not.toBeNull();
    (paged(p, 'facts')!.querySelector('app-error-state button') as HTMLButtonElement).click();
    p.f.detectChanges();
    expect(factRows(p), 'the rows stay while Retry reads').toHaveLength(10);
    expect(serve(p, held), 'Retry reads the next page of records only').toEqual(['facts']);
    expect(factRows(p)).toHaveLength(20);
    expect(factRows(p)[10]!.textContent).toContain('Fact f-11');
    expect(paged(p, 'facts')!.querySelector('app-error-state')).toBeNull();
  });

  it('item 2: a Retry that answers a group with no row left puts the focus on the next section\'s heading, not on the page body', () => {
    const p = mount();
    // every edge the server holds outwards is one the cloud already lists, so the group has nothing to add once it is read
    const held: Held = { ...HELD, out: storedEdges(CLOUD, AT, 'out', [], []) };
    serve(p, held, ['out']);
    const retry = paged(p, 'out')!.querySelector<HTMLButtonElement>('app-error-state button')!;
    retry.focus();
    retry.click();
    p.f.detectChanges();
    serve(p, held);
    expect(paged(p, 'out'), 'a group of none is not drawn').toBeNull();
    expect(document.activeElement).toBe(heading(p, 'in'));
  });
});

/**
 * bundle-443 (Q-1090, Q-1091; design revision 2: D-F2, C-F5). The cloud now holds facts, chrono entries and files as records, so a relation to one
 * the cloud draws is listed once, among the cloud's relations, and never again among the edges outside it; every cloud-membership test keys by
 * kind and id, so a fact with an entity's id is not that entity. Each relation row of an edge has a button that opens that edge.
 *
 * Contract addition these cases rely on: the output `pickEdge` of the Relations component, the cloud's line index of the row's edge; the button's
 * accessible name holds the key `graph.record.rel.openEdge`.
 */
describe('relations to records of other kinds the cloud holds (bundle-443)', () => {
  /** A single member's kinds answer: `rows` as [id, name, kind] in kind order, `edges` as [from, label, to] by id. */
  function kindsCloud(rows: ReadonlyArray<readonly [string, string, 'entity' | 'fact' | 'chrono' | 'file']>, edges: ReadonlyArray<readonly [string, string, string]>): GraphCloud {
    const kinds = ['entity', 'fact', 'chrono', 'file'];
    const ids = rows.map(([id]) => id), labels = [...new Set(edges.map(([, l]) => l))];
    const body: GraphCloudAnswer & { kinds: string[]; memberKindRecords: number[] } = {
      space: 'work', revision: 'r1', members: ['work'], memberRecords: [rows.length], ids, names: rows.map(([, n]) => n), types: ['thing', ''],
      type: rows.map(([, , k]) => (k === 'entity' ? 0 : 1)), labels, edges: edges.flatMap(([f, , t]) => [ids.indexOf(f), ids.indexOf(t)]),
      edgeLabel: edges.map(([, l]) => labels.indexOf(l)), edgesLeftOut: 0, kinds, memberKindRecords: kinds.map((k) => rows.filter(([, , rk]) => rk === k).length),
    };
    return parseGraphCloud(body);
  }
  const outsideNames = (p: Page): string[] => Array.from(paged(p, 'out')?.querySelectorAll<HTMLElement>('.rel-name') ?? []).map((n) => n.textContent?.trim() ?? '');
  const cloudNames = (p: Page): string[] => groups(p).flatMap((g) => g.names);

  it('an entity-to-fact edge the cloud draws is listed once, among the cloud\'s relations, and not again outside them', () => {
    const cloud = kindsCloud([['x', 'Xavier', 'entity'], ['f-1', 'Tests come first', 'fact']], [['x', 'cites', 'f-1']]);
    const p = mount(cloud, 'x');
    serve(p, { out: [{ _id: 'e1', from: 'x', fromName: 'Xavier', to: 'f-1', toKind: 'fact', toName: 'Tests come first', label: 'cites' }] });
    expect(cloudNames(p), 'the cloud lists the fact it draws').toEqual(['Tests come first']);
    expect(outsideNames(p), 'and the edges outside the cloud do not list it a second time').toEqual([]);
    expect(paged(p, 'out'), 'a group of none is not drawn').toBeNull();
  });

  it('a fact with an entity\'s id is not that entity: an edge to the entity the cloud does not draw is still listed outside', () => {
    // the cloud draws x -> fact "same"; the server also holds x -> the ENTITY "same", which the cloud's ceiling cut away
    const cloud = kindsCloud([['x', 'Xavier', 'entity'], ['same', 'A fact with the id same', 'fact']], [['x', 'cites', 'same']]);
    const p = mount(cloud, 'x');
    serve(p, {
      out: [
        { _id: 'e1', from: 'x', fromName: 'Xavier', to: 'same', toKind: 'fact', toName: 'A fact with the id same', label: 'cites' },
        { _id: 'e2', from: 'x', fromName: 'Xavier', to: 'same', toName: 'The entity same', label: 'knows' },
      ],
    });
    expect(cloudNames(p)).toEqual(['A fact with the id same']);
    expect(outsideNames(p), 'only the entity edge is outside the cloud').toEqual(['The entity same']);
  });

  it('every relation row of an edge has a button that opens that edge, and it hands the cloud\'s line index of that row', () => {
    const cloud = kindsCloud([['x', 'Xavier', 'entity'], ['y', 'Yara', 'entity'], ['f-1', 'Tests come first', 'fact']], [['x', 'knows', 'y'], ['x', 'cites', 'f-1']]);
    const p = mount(cloud, 'x');
    const opened: number[] = [];
    (p.c as unknown as { pickEdge: { subscribe: (f: (e: number) => void) => void } }).pickEdge?.subscribe((e) => opened.push(e));
    const open = (row: HTMLElement): HTMLButtonElement | undefined =>
      Array.from(row.querySelectorAll<HTMLButtonElement>('button')).find((b) => (b.getAttribute('aria-label') ?? '').includes('graph.record.rel.openEdge'));
    const rowsOf = Array.from(el(p).querySelectorAll<HTMLElement>('.rel-group li'));
    expect(rowsOf.map((r) => r.querySelector('.rel-name')?.textContent?.trim()).sort(), 'two relations of the cloud').toEqual(['Tests come first', 'Yara']);
    for (const row of rowsOf) expect(open(row), `an open-edge button on ${row.querySelector('.rel-name')?.textContent?.trim()}`).toBeDefined();
    open(rowsOf.find((r) => r.textContent?.includes('Tests come first')) as HTMLElement)?.click();
    open(rowsOf.find((r) => r.textContent?.includes('Yara')) as HTMLElement)?.click();
    expect(opened, 'the fact\'s edge is line 1, Yara\'s line 0').toEqual([1, 0]);
  });
});
