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
import type { GraphCloud } from '../../core/graph-cloud/cloud';
import { WAIT_GIVE_UP_MS } from '../../core/wait-give-up';
import { GraphRecordRelationsComponent } from './graph-record-relations.component';
import { PHASE, cloudOf, yFlowsCloud } from './graph-record-panel.fixture';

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

/** Answer every read in flight, and the reads those answers start, from `held`; a read named in `fail` answers a server fault. */
function serve(p: Page, held: Held, fail: readonly string[] = []): string[] {
  const seen: string[] = [];
  for (let round = 0; round < 10; round++) {
    const reqs = pending(p);
    if (reqs.length === 0) break;
    for (const r of reqs) {
      const b = body(r), read = readOf(b);
      seen.push(read);
      if (fail.includes(read)) { r.flush({ error: 'boom' }, { status: SERVER_FAULT, statusText: 'Server Error' }); continue; }
      const id = PHASE;
      const all =
        read === 'out' ? held.out ?? [] : read === 'in' ? held.in ?? []
          : read === 'factLinks' ? (held.factLinks ?? []).map((f) => ({ from: f, fromKind: 'fact', to: id, toKind: 'entity' }))
            : read === 'chronoLinks' ? (held.chronoLinks ?? []).map((c) => ({ from: c, fromKind: 'chrono', to: id, toKind: 'entity' }))
              : read === 'facts' ? held.facts ?? [] : read === 'chrono' ? held.chrono ?? [] : [];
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
      expect.objectContaining({ space: 'y-flows', filter: { from: PHASE } }),
      expect.objectContaining({ space: 'y-flows', filter: { to: PHASE, from: { $ne: PHASE } } }),
    ]));
    expect(edges).toHaveLength(2);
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
    expect(second).toEqual(expect.arrayContaining([expect.objectContaining({ filter: { from: 'phase-review' } })]));
  });
});
