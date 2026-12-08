/**
 * What the record panel's specs share: the picked records, a record's read as the filter door answers it, and a mounted panel behind the real
 * `BrainApi` on `HttpTestingController`, so a read is asserted on the wire.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import type { Entity } from '../../core/api.types';
import { parseGraphCloud, type GraphCloud } from '../../core/graph-cloud/cloud';
import { GraphRecordPanelComponent, type PanelRecord } from './graph-record-panel.component';

export const HUB: PanelRecord = { id: 'hub', name: 'Hub', type: 'person', relations: 3, space: 'work' };
/** A record of a personal view's member space, `home`. */
export const BETA: PanelRecord = { id: 'b', name: 'Beta', type: 'thing', relations: 1, space: 'home' };

/** The cloud HUB and BETA come from: Hub knows Alpha and Beta, and Gamma knows Hub. */
export function smallCloud(): GraphCloud {
  return parseGraphCloud({
    space: 'work', revision: 'r1', members: ['work'], memberRecords: [4], ids: ['hub', 'a', 'b', 'c'], names: ['Hub', 'Alpha', 'Beta', 'Gamma'],
    types: ['person', 'thing'], type: [0, 1, 1, 0], labels: ['knows'], edges: [0, 1, 0, 2, 3, 0], edgeLabel: [0, 0, 0], edgesLeftOut: 0,
  });
}

/** One edge of a cloud built by {@link cloudOf}: from, label, to, each by record name. */
export type Link = readonly [string, string, string];

/** A cloud of `records` (name and type each; the id is the name) joined by `links`: the shape the graph-cloud read answers. */
export function cloudOf(space: string, records: readonly (readonly [string, string])[], links: readonly Link[]): GraphCloud {
  const names = records.map(([n]) => n);
  const types = [...new Set(records.map(([, t]) => t))];
  const labels = [...new Set(links.map(([, l]) => l))];
  const at = (n: string): number => { const i = names.indexOf(n); if (i < 0) throw new Error(`no record ${n}`); return i; };
  return parseGraphCloud({
    space, revision: 'r1', members: [space], memberRecords: [names.length], ids: names, names, types,
    type: records.map(([, t]) => types.indexOf(t)), labels, edges: links.flatMap(([f, , t]) => [at(f), at(t)]),
    edgeLabel: links.map(([, l]) => labels.indexOf(l)), edgesLeftOut: 0,
  });
}

/**
 * A Phase of y-flows as its cloud holds it: it contains a gate and seven assignments, checks two conventions and follows the phase before it;
 * the phase after it follows it, its flow contains it and a review phase checks it. One edge between two other records touches it not at all.
 */
export const PHASE = 'phase-implement-change';
export function yFlowsCloud(): GraphCloud {
  const assignments = Array.from({ length: 7 }, (_, k) => `assignment-${k + 1}`);
  return cloudOf('y-flows', [
    [PHASE, 'Phase'], ['gate-implementation-complete', 'Gate'], ...assignments.map((a) => [a, 'Assignment'] as const),
    ['convention-find-every-instance', 'Convention'], ['convention-decisions-batched', 'Convention'],
    ['phase-write-tests-first', 'Phase'], ['phase-verify-change', 'Phase'], ['flow-dev-loop', 'Flow'], ['phase-review', 'Phase'],
  ], [
    [PHASE, 'contains', 'gate-implementation-complete'], ...assignments.map((a) => [PHASE, 'contains', a] as const),
    [PHASE, 'checks', 'convention-find-every-instance'], [PHASE, 'checks', 'convention-decisions-batched'],
    [PHASE, 'follows', 'phase-write-tests-first'],
    ['phase-verify-change', 'follows', PHASE], ['flow-dev-loop', 'contains', PHASE], ['phase-review', 'checks', PHASE],
    ['gate-implementation-complete', 'checks', 'convention-find-every-instance'],
  ]);
}

export const EN = {
  'graph.record.relations.one': '{{count}} relation', 'graph.record.relations.other': '{{count}} relations',
};

export function entity(id: string, name: string, description: string): Entity {
  return { _id: id, name, type: 'person', description, tags: ['core'], createdAt: '2026-01-02T03:04:05.000Z', updatedAt: '2026-01-02T03:04:05.000Z' } as Entity;
}

export interface Page { f: ComponentFixture<GraphRecordPanelComponent>; c: GraphRecordPanelComponent; http: HttpTestingController; }

export function mount(record: PanelRecord = HUB, words: Record<string, string> = EN): Page {
  TestBed.configureTestingModule({
    imports: [GraphRecordPanelComponent, getTranslocoModule({ translation: { en: words } })],
    providers: [provideHttpClient(), provideHttpClientTesting()],
  });
  const f = TestBed.createComponent(GraphRecordPanelComponent);
  f.componentRef.setInput('record', record);
  f.componentRef.setInput('cloud', smallCloud());
  f.componentRef.setInput('index', record.id === BETA.id ? 2 : 0);
  f.detectChanges();
  return { f, c: f.componentInstance, http: TestBed.inject(HttpTestingController) };
}

/** The record reads in flight: each is the filter door asked for one entity by id. */
export const reads = (p: Page): TestRequest[] => p.http.match((r) => r.url === '/api/filter');
export const el = (p: Page): HTMLElement => p.f.nativeElement as HTMLElement;
export const text = (p: Page, sel: string): string => el(p).querySelector(sel)?.textContent?.trim() ?? '';
export const answer = (r: TestRequest, results: Entity[]): void => r.flush({ ok: true, data: { results } });
