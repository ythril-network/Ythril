/**
 * The start, the end and the last repetition of a chrono entry are shown as what is stored: a whole day, a moment, or a text nobody can read (Q-631).
 *
 * Every one of them went through the formatter of moments. A whole day was read as midnight UTC, so it was shown with a clock time, and to a reader
 * west of Greenwich as the day before. A text with two readings was shown as one of them, with nothing to say that it was a guess.
 *
 * The rule: a whole day is that day in every time zone and has no clock time. A moment is shown in the reader's zone. Any other text is shown as it
 * was written, with a sentence that says why. The list can be narrowed to the entries that hold such a text.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChronoEntry } from '../../core/api.types';
import { BrainApi } from '../../core/brain-api.service';
import type { DateFormatOptions } from '../../core/date-format';
import { DateFormatService } from '../../core/date-format.service';
import { TAB_EDITORS, mountTab, settle } from '../../testing/brain-editors-harness';
import { locale } from '../../testing/files-page-harness';
import { aChrono } from '../../testing/records';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { GraphRecordDataComponent } from '../graph/graph-record-data.component';
import { BrainStore } from './brain-store.service';

const en = locale('en');
const CHRONO = TAB_EDITORS.find(e => e.kind === 'chrono')!;
type Row = Partial<ChronoEntry> & { unclearDates?: string[] };

/** The reader's place, eight hours or more behind Greenwich: a day read as midnight UTC is the day before there. */
function readerInCalifornia(zone: 'local' | 'utc'): DateFormatService {
  const dates = TestBed.inject(DateFormatService);
  Object.defineProperty(dates, 'options', { value: (): DateFormatOptions => ({ style: 'dmy24', zone, locale: 'en', timeZone: 'America/Los_Angeles' }) });
  return dates;
}

/** The cells of one row of the chrono list, by the field in their column's header. */
async function inTheList(row: Row, zone: 'local' | 'utc'): Promise<Record<'startsAt' | 'endsAt', HTMLElement>> {
  const t = mountTab(CHRONO, en);
  readerInCalifornia(zone);
  TestBed.inject(BrainStore).chrono.set([aChrono(row as Partial<ChronoEntry>)]);
  await settle(t.fixture);
  const headers = [...t.host.querySelectorAll('thead th')], cells = [...t.host.querySelectorAll<HTMLElement>('tbody tr td')];
  const cellOf = (field: string): HTMLElement => cells[headers.findIndex(th => th.getAttribute('field') === field)]!;
  return { startsAt: cellOf('startsAt'), endsAt: cellOf('endsAt') };
}

/** The same dates in the panel the Graph tab shows for a record. */
async function inTheGraph(row: Row, zone: 'local' | 'utc'): Promise<Record<'startsAt' | 'endsAt', HTMLElement>> {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({ imports: [GraphRecordDataComponent, getTranslocoModule({ translation: { en } })] });
  readerInCalifornia(zone);
  const fixture: ComponentFixture<GraphRecordDataComponent> = TestBed.createComponent(GraphRecordDataComponent);
  fixture.componentRef.setInput('kind', 'chrono');
  fixture.componentRef.setInput('record', aChrono(row as Partial<ChronoEntry>));
  await settle(fixture);
  const under = (label: string): HTMLElement =>
    [...(fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('.data-date')].find(d => d.querySelector('.data-k')?.textContent?.trim() === label)!;
  return { startsAt: under(en['graph.data.starts']!), endsAt: under(en['graph.data.ends']!) };
}

const PLACES: [name: string, show: typeof inTheList][] = [['the chrono list', inTheList], ['the record panel of the graph', inTheGraph]];
const FIELDS = ['startsAt', 'endsAt'] as const;
const textOf = (el: HTMLElement): string => el.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const both = (date: string): Row => ({ startsAt: date, endsAt: date });

beforeEach(() => TestBed.resetTestingModule());
afterEach(() => { document.body.innerHTML = ''; });

describe.each(PLACES)('%s', (_name, show) => {
  it.each(['local', 'utc'] as const)('shows a whole day as that day, without a clock time, to a reader whose times are %s', async zone => {
    const shown = await show(both('2026-12-24'), zone);
    for (const field of FIELDS) {
      expect(textOf(shown[field]), field).toContain('24.12.2026');
      expect(textOf(shown[field]), `${field} has no clock time and no zone`).not.toMatch(/\d:\d|UTC/);
      expect(shown[field].querySelector('time')?.getAttribute('datetime'), field).toBe('2026-12-24');
    }
  });

  it('shows a moment in the zone of the reader', async () => {
    const shown = await show(both('2026-12-24T03:00:00.000Z'), 'local');
    for (const field of FIELDS) {
      expect(textOf(shown[field]), field).toMatch(/23\.12\.2026 ?19:00/);
      expect(shown[field].querySelector('time')?.getAttribute('datetime'), field).toBe('2026-12-24T03:00:00.000Z');
    }
  });

  it.each(['03/04/2026', '2026-12-24T10:00', '2026-02-30', 'tomorrow'])('shows "%s" as it was written, and says that it is not clear', async written => {
    const shown = await show({ ...both(written), unclearDates: ['startsAt', 'endsAt'] }, 'local');
    for (const field of FIELDS) {
      expect(textOf(shown[field]), field).toContain(written);
      expect(textOf(shown[field]).replace(written, ''), `${field}: the reason, for a screen reader too`).toMatch(/not clear/);
      expect(shown[field].querySelector('time'), `${field}: no moment is claimed`).toBeNull();
    }
  });
});

it('the list shows a last repetition nobody can read, so the entry says why it was found', async () => {
  const row: Row = { ...both('2026-12-24'), recurrence: { freq: 'weekly', until: '03/04/2026' }, unclearDates: ['recurrence.until'] };
  const { startsAt, endsAt } = await inTheList(row, 'local');
  expect(textOf(endsAt)).toContain('03/04/2026');
  expect(textOf(endsAt)).toMatch(/not clear/);
  expect(textOf(startsAt)).not.toMatch(/not clear/);
});

describe('the filter for unclear dates', () => {
  const asked = (api: Record<string, { mock: { calls: unknown[][] } }>): { skip: unknown; unclearDates: unknown } => {
    const call = api['listChrono']!.mock.calls.at(-1)!;
    return { skip: call[2], unclearDates: (call[3] as Record<string, unknown>)['unclearDates'] };
  };

  it('stands in the header of the start, narrows the list from its first page, and goes with the space', async () => {
    const t = mountTab(CHRONO, en);
    t.c.skip.set(20);
    await settle(t.fixture);
    const filter = t.host.querySelector<HTMLSelectElement>('th[field="startsAt"] select');
    expect(filter, 'the header of the start holds a filter').not.toBeNull();
    expect(filter!.getAttribute('aria-label')).toBeTruthy();
    const choose = async (index: number): Promise<void> => {
      filter!.selectedIndex = index;
      filter!.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(t.fixture);
    };
    expect([...filter!.options].map(o => o.textContent?.trim())).toEqual([en['brain.filter.anyDate'], en['brain.filter.unclearDate']]);
    await choose(1);
    expect(asked(t.api)).toEqual({ skip: 0, unclearDates: true });
    await choose(0);
    expect(asked(t.api).unclearDates).toBeUndefined();
    await choose(1);
    t.fixture.componentRef.setInput('spaceId', 'home');
    await settle(t.fixture);
    expect(asked(t.api).unclearDates).toBeUndefined();
    expect(filter!.selectedIndex).toBe(0);
  });

  it('reaches the request, and an unset one sends nothing', () => {
    TestBed.configureTestingModule({ providers: [BrainApi, provideHttpClient(), provideHttpClientTesting()] });
    const api = TestBed.inject(BrainApi), http = TestBed.inject(HttpTestingController);
    const bodyFor = (filters: object): Record<string, unknown> => {
      api.listChrono('work', 50, 0, filters as Parameters<BrainApi['listChrono']>[3]).subscribe();
      const request = http.expectOne(r => r.url === '/api/filter');
      request.flush({ ok: true, data: { results: [], total: 0, limit: 50, skip: 0, truncated: false } });
      return request.request.body as Record<string, unknown>;
    };
    expect(bodyFor({ unclearDates: true })).toMatchObject({ collection: 'chrono', unclearDates: true });
    expect(Object.keys(bodyFor({}))).not.toContain('unclearDates');
  });
});
