/**
 * The Data model panel says what kind of record a dangling edge points at (Q-186).
 *
 * The panel said "1 edges point at an entity that no longer exists." for an edge between a present fact and a present file:
 * the server counted every non-entity end as gone, and the one sentence the panel had named an entity whatever was gone. The
 * server now checks each end against its own kind and splits the count (`danglingByKind`); this spec holds the page's half:
 * one warning per kind present, in that kind's words, none when nothing dangles, and a kind with no words named as stored.
 *
 * Rendered over the shipped English dictionary; every case reads the text out of the DOM.
 */
import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach } from 'vitest';
import { provideRouter } from '@angular/router';
import { of } from 'rxjs';
import { TranslocoService } from '@jsverse/transloco';
import { BrainApi } from '../../core/brain-api.service';
import { ErModelPanelComponent } from './er-model-panel.component';
import { dictionary } from '../../testing/i18n-dictionary';
import { LanguageLoads, settle, switchTo } from '../../testing/language-loads';
import type { ErModel } from '../../core/api.types';

const EN = dictionary('en');

const model = (danglingByKind: Record<string, number>): ErModel => ({
  spaceId: 's',
  entityTypes: [{ type: 'service', count: 1, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } }],
  relationships: [],
  danglingEdges: Object.values(danglingByKind).reduce((a, b) => a + b, 0),
  danglingByKind,
  truncated: null,
  totals: { entities: 1, edges: 0 },
});

async function warnings(m: ErModel): Promise<string[]> {
  const loads = new LanguageLoads().now('en', EN);
  TestBed.configureTestingModule({
    imports: [ErModelPanelComponent],
    providers: [...loads.providers(), provideRouter([]), { provide: BrainApi, useValue: { getErModel: () => of(m) } }],
  });
  const fixture = TestBed.createComponent(ErModelPanelComponent);
  fixture.componentRef.setInput('spaceId', 's');
  switchTo(TestBed.inject(TranslocoService), 'en');
  await settle();
  fixture.detectChanges();
  await settle();
  fixture.detectChanges();
  return [...(fixture.nativeElement as HTMLElement).querySelectorAll('.note.warn')].map(n => (n.textContent ?? '').trim());
}

const plural = (base: string, n: number, kind = ''): string =>
  EN[`${base}.${n === 1 ? 'one' : 'other'}`]!.replace('{{count}}', String(n)).replace('{{kind}}', kind);

describe('the Data model panel names the kind each dangling edge points at (Q-186)', () => {
  beforeEach(() => TestBed.resetTestingModule());

  it('shows no dangling warning when no edge dangles', async () => {
    expect(await warnings(model({}))).toEqual([]);
  });

  it('shows one warning per kind, each in that kind\'s words', async () => {
    const lines = await warnings(model({ fact: 2, file: 1, entity: 1, chrono: 3 }));
    expect(lines).toEqual(expect.arrayContaining([
      plural('brain.overview.er.danglingFact', 2),
      plural('brain.overview.er.danglingFile', 1),
      plural('brain.overview.er.danglingEntity', 1),
      plural('brain.overview.er.danglingChrono', 3),
    ]));
    expect(lines).toHaveLength(4);
    expect(lines.join(' ')).not.toContain('brain.overview');
  });

  it('a missing fact is not reported as a missing entity', async () => {
    const lines = await warnings(model({ fact: 1 }));
    expect(lines).toEqual([plural('brain.overview.er.danglingFact', 1)]);
    expect(lines[0]).not.toContain('entity');
  });

  it('names a kind it has no words for as it is stored', async () => {
    expect(await warnings(model({ toString: 1 }))).toEqual([plural('brain.overview.er.danglingUnknown', 1, 'toString')]);
  });
});
