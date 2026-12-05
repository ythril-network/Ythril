/**
 * What the record panel's specs share: the picked records, a record's read as the filter door answers it, and a mounted panel behind the real
 * `BrainApi` on `HttpTestingController`, so a read is asserted on the wire.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting, type TestRequest } from '@angular/common/http/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import type { Entity } from '../../core/api.types';
import { GraphRecordPanelComponent, type PanelRecord } from './graph-record-panel.component';

export const HUB: PanelRecord = { id: 'hub', name: 'Hub', type: 'person', relations: 3, space: 'work' };
/** A record of a personal view's member space, `home`. */
export const BETA: PanelRecord = { id: 'b', name: 'Beta', type: 'thing', relations: 1, space: 'home' };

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
  f.detectChanges();
  return { f, c: f.componentInstance, http: TestBed.inject(HttpTestingController) };
}

/** The record reads in flight: each is the filter door asked for one entity by id. */
export const reads = (p: Page): TestRequest[] => p.http.match((r) => r.url === '/api/filter');
export const el = (p: Page): HTMLElement => p.f.nativeElement as HTMLElement;
export const text = (p: Page, sel: string): string => el(p).querySelector(sel)?.textContent?.trim() ?? '';
export const answer = (r: TestRequest, results: Entity[]): void => r.flush({ ok: true, data: { results } });
