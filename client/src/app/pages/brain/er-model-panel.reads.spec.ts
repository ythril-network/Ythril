/**
 * The Overview's Data model panel never shows a slow answer for a space it has left (D-96, Q-1054 review): its read of the model is cancelled when
 * the space changes, when Reload reads again, and when the panel goes, so an earlier answer cannot land after a later one.
 *
 * The answers are held by the spec, one subject per read, and answered in the order that goes wrong: the later read first, the earlier one after.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { provideRouter, Router } from '@angular/router';
import { Subject, type Observable } from 'rxjs';
import { BrainApi } from '../../core/brain-api.service';
import type { ErModel } from '../../core/api.types';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { ErModelPanelComponent } from './er-model-panel.component';

/**
 * The type's count link comes from the one helper (bundle-431, Q-1058; design 3): the helper is replaced by one that marks its link, so a link
 * the panel writes by hand shows.
 */
vi.mock('../../core/brain-links', () => ({
  typeRecordsLink: (spaceId: string, type: string) => ({ commands: ['/brain'], queryParams: { space: spaceId, tab: 'entities', type, via: 'typeRecordsLink' } }),
}));

/** A model of one type named for the space it answers. */
const modelOf = (spaceId: string, type: string): ErModel => ({
  spaceId, entityTypes: [{ type, count: 1, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } }],
  relationships: [], danglingEdges: 0, truncated: null, totals: { entities: 1, edges: 0 },
});

describe('the Data model panel\'s read of the model (D-96)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  /** The panel on space `a`, each read answered by the spec when it likes. */
  function mountReading(): { fixture: ComponentFixture<ErModelPanelComponent>; reads: { id: string; answer: Subject<ErModel> }[]; show: (id: string) => void; shown: () => string[] } {
    const reads: { id: string; answer: Subject<ErModel> }[] = [];
    TestBed.configureTestingModule({
      imports: [ErModelPanelComponent, getTranslocoModule()],
      providers: [provideRouter([]), { provide: BrainApi, useValue: { getErModel: (id: string): Observable<ErModel> => { const answer = new Subject<ErModel>(); reads.push({ id, answer }); return answer; } } }],
    });
    const fixture = TestBed.createComponent(ErModelPanelComponent);
    fixture.componentRef.setInput('spaceId', 'a');
    const settle = (): void => { fixture.detectChanges(); fixture.detectChanges(); };
    settle();
    return {
      fixture, reads,
      show: (id) => { fixture.componentRef.setInput('spaceId', id); settle(); },
      shown: () => { settle(); return (fixture.componentInstance.model()?.entityTypes ?? []).map((t) => t.type); },
    };
  }

  it('a slow answer for the space left does not land after the answer for the space switched to', () => {
    const { reads, show, shown } = mountReading();
    show('b');
    expect(reads.map((r) => r.id)).toEqual(['a', 'b']);
    reads[1]!.answer.next(modelOf('b', 'OnlyB'));
    reads[0]!.answer.next(modelOf('a', 'OnlyA'));
    expect(shown(), 'the answer for the space left landed after the one for the space shown').toEqual(['OnlyB']);
  });

  it('Reload cancels the read still pending: its slow answer does not land after the new one', () => {
    const { fixture, reads, shown } = mountReading();
    fixture.componentInstance.reload();
    expect(reads.map((r) => r.id)).toEqual(['a', 'a']);
    reads[1]!.answer.next(modelOf('a', 'Fresh'));
    reads[0]!.answer.next(modelOf('a', 'Stale'));
    expect(shown(), 'the read Reload replaced landed after it').toEqual(['Fresh']);
  });

  it('lets the read go when the panel goes', () => {
    const { fixture, reads } = mountReading();
    expect(reads[0]!.answer.observed, 'the read is not pending').toBe(true);
    fixture.destroy();
    expect(reads[0]!.answer.observed, 'the read outlives the panel').toBe(false);
  });

  it('a type\'s count links to its records through typeRecordsLink, not a link of its own', () => {
    const { fixture, reads } = mountReading();
    reads[0]!.answer.next(modelOf('a', 'OnlyA'));
    fixture.detectChanges();
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const link = [...el.querySelectorAll('a.count-link')].find((a) => (a.getAttribute('aria-label') ?? '').endsWith(' OnlyA'));
    expect(link, 'premise: the type OnlyA has a count link').toBeDefined();
    const url = TestBed.inject(Router).parseUrl(link!.getAttribute('href') ?? '');
    expect(url.queryParams, 'the count link is not the one typeRecordsLink gives').toEqual({ space: 'a', tab: 'entities', type: 'OnlyA', via: 'typeRecordsLink' });
  });
});
