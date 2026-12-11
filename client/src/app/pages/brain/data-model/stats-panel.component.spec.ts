/**
 * The Data model tab's left statistics panel (bundle-431, Q-1057; design 2, 9.8, 9.10, 10.4, 10.5, D1).
 *
 * Nothing selected: the five busiest shown types with their count and share "of the records read", the model's `truncated` in words, the types
 * with no records, the undeclared types and the dangling edges. A type: its count and share, each field's fill as filled of scanned with a capped
 * fill said in words, its newest and last changed record by name and calendar date, the facts, chrono and files linking to it, and its edges out
 * and in. A line: the pair's relationships both ways. A kind: the records of that kind linking to each shown type. Every name is a button that
 * picks it. Each stats state has its sentence, and the rest of the panel is drawn beside it. A switched-off category is in no list.
 *
 * The DOM the build follows: numbers are bare text in `.sp-count`, `.sp-share` and `.sp-fill` (never inside a translated sentence); every name
 * is a `button.sp-name`; the lists are `.sp-busiest`, `.sp-empty`, `.sp-undeclared`, `.sp-dangling`, `.sp-fields`, `.sp-linked`, `.sp-edges-out`,
 * `.sp-edges-in`, `.sp-pair` and `.sp-kind`, each row an `li`; `.sp-summary` holds a selected type's count and share; `.sp-newest` and
 * `.sp-last-changed` each hold a name and a `.sp-date`; `.sp-truncated` and `.sp-fill-truncated` say a cap; `.sp-status` says the stats state.
 * The words with numbers in them are given English test words below, so a case reads the number the sentence was given.
 */
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { ErModel, TypeStatsAnswer } from '../../../core/er-model.types';
import { DateFormatService, DATE_FORMAT_STORAGE_KEY } from '../../../core/date-format.service';
import { kindWordKey, type RecordKind } from '../../../core/graph-cloud/record-kinds';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { dictionary } from '../../../testing/i18n-dictionary';
import { shownScene } from './categories';
import { pairKeyOf, sceneModelOf, type SceneModel } from './er-scene-model';
import type { Selection } from './selection';
import { StatsPanelComponent } from './stats-panel.component';
import type { StatsState } from './type-stats-queue';

/** Test words for the sentences that carry a number or a name. */
const WORDS = {
  'brain.dataModel.stats.modelTruncated': 'CUT {{scan}} {{limit}}',
  'brain.dataModel.stats.fillTruncated': 'FILL {{scanned}} OF {{of}}',
  'brain.dataModel.stats.busy': 'BUSY {{seconds}}',
};

/**
 * Six types holding 200 records between them (the records read) while the space holds 250: a share "of the records read" is of 200.
 * A 80 (40 %), B 50 (25 %), C 30 (15 %), D 20 (10 %), E 12 (6 %), F 8 (4 %, undeclared), Empty 0, (untyped) 0.
 */
function modelOf(): ErModel {
  const t = (type: string, count: number, declared = true, linked = { facts: 0, chrono: 0, files: 0 }) =>
    ({ type, count, declared, properties: [], linkedFrom: linked });
  return {
    spaceId: 's',
    entityTypes: [
      t('A', 80, true, { facts: 2, chrono: 3, files: 1 }), t('B', 50, true, { facts: 5, chrono: 0, files: 0 }), t('C', 30), t('D', 20), t('E', 12),
      t('F', 8, false), t('Empty', 0), t('(untyped)', 0, false),
    ],
    relationships: [
      { from: 'A', to: 'B', label: 'owns', count: 7 },
      { from: 'B', to: 'A', label: 'ownedBy', count: 3 },
      { from: 'C', to: 'A', label: 'refers', count: 2 },
      { from: 'A', to: 'A', label: 'parent', count: 1 },
    ],
    danglingEdges: 4, danglingByKind: { entity: 3, file: 1 },
    truncated: { scan: 'entities', limit: 500 },
    totals: { entities: 250, edges: 13 },
  };
}

const READY_A: TypeStatsAnswer = { spaceId: 's', members: [{
  spaceId: 's', type: 'A', count: 80, scanned: 25, fieldsSampled: 25,
  fields: [{ name: 'owner', declared: true, filled: 19 }, { name: 'repo', declared: false, filled: 7 }],
  newest: { id: 'n1', name: 'billing-api', at: '2026-12-01T09:14:02.000Z' },
  lastChanged: { id: 'l1', name: 'search-gateway', at: '2026-12-08T17:40:51.000Z' },
  truncated: { fill: { scanned: 25, of: 80 } } }] };

const text = (el: Element | null): string => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const rows = (el: HTMLElement, list: string): HTMLElement[] => [...el.querySelectorAll<HTMLElement>(`.${list} li`)];
const namesIn = (el: HTMLElement, list: string): string[] => rows(el, list).map((r) => text(r.querySelector('button.sp-name')));
const countOf = (row: HTMLElement): string => text(row.querySelector('.sp-count'));
const rowNamed = (el: HTMLElement, list: string, name: string): HTMLElement => {
  const r = rows(el, list).find((x) => text(x.querySelector('button.sp-name')) === name);
  expect(r, `no row of ${name} in .${list}`).toBeDefined();
  return r!;
};

describe('the statistics panel (Q-1057)', () => {
  let fixture: ComponentFixture<StatsPanelComponent>;
  let picked: Selection[];

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [StatsPanelComponent, getTranslocoModule({ translation: { en: WORDS } })] });
    TestBed.inject(DateFormatService).setPreference({ style: 'iso', zone: 'local' });
  });
  afterEach(() => localStorage.removeItem(DATE_FORMAT_STORAGE_KEY));

  function mount(selection: Selection | null, stats: StatsState = { status: 'idle' }, shown?: SceneModel, model = modelOf()): HTMLElement {
    fixture = TestBed.createComponent(StatsPanelComponent);
    fixture.componentRef.setInput('model', model);
    fixture.componentRef.setInput('shown', shown ?? sceneModelOf(model));
    fixture.componentRef.setInput('selection', selection);
    fixture.componentRef.setInput('stats', stats);
    picked = [];
    fixture.componentInstance.pick.subscribe((s) => picked.push(s));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }
  const typeA: Selection = { kind: 'type', id: 'A' };

  describe('nothing selected', () => {
    it('lists the five busiest shown types, busiest first, each with its count and its share of the records read', () => {
      const el = mount(null);
      expect(namesIn(el, 'sp-busiest')).toEqual(['A', 'B', 'C', 'D', 'E']);
      expect(rows(el, 'sp-busiest').map(countOf)).toEqual(['80', '50', '30', '20', '12']);
      expect(rows(el, 'sp-busiest').map((r) => text(r.querySelector('.sp-share')).replace(/\s/g, ''))).toEqual(['40%', '25%', '15%', '10%', '6%']);
      expect(text(el.querySelector('.sp-busiest')), 'the share is not labelled as of the records read').toContain('brain.dataModel.stats.ofRecordsRead');
    });

    it('says the model is cut short, in words with its bound', () => {
      const el = mount(null);
      expect(text(el.querySelector('.sp-truncated'))).toContain('CUT entities 500');
      const whole = mount(null, { status: 'idle' }, undefined, { ...modelOf(), truncated: null });
      expect(whole.querySelector('.sp-truncated'), 'a whole model is said to be cut short').toBeNull();
    });

    it('lists the types with no records, the undeclared types and the dangling edges', () => {
      const el = mount(null);
      expect(namesIn(el, 'sp-empty').sort()).toEqual(['(untyped)', 'Empty']);
      expect(namesIn(el, 'sp-undeclared').sort()).toEqual(['(untyped)', 'F']);
      const dangling = el.querySelector<HTMLElement>('.sp-dangling');
      expect(dangling, 'no dangling edges line').not.toBeNull();
      expect([...dangling!.querySelectorAll('.sp-count')].map((c) => text(c))).toContain('4');
    });

    it('every type name is a button that picks the type', () => {
      const el = mount(null);
      const buttons = [...el.querySelectorAll<HTMLButtonElement>('.sp-busiest button.sp-name, .sp-empty button.sp-name, .sp-undeclared button.sp-name')];
      expect(buttons.map((b) => text(b))).toEqual(expect.arrayContaining(['A', 'B', 'C', 'D', 'E', 'F', 'Empty', '(untyped)']));
      for (const b of buttons) b.click();
      expect(picked).toEqual(buttons.map((b) => ({ kind: 'type', id: text(b) })));
    });

    it('with Types switched off no type is in any list', () => {
      const model = modelOf();
      const el = mount(null, { status: 'idle' }, shownScene(sceneModelOf(model), new Set<RecordKind>(['entity'])), model);
      for (const list of ['sp-busiest', 'sp-empty', 'sp-undeclared']) expect(namesIn(el, list), list).toEqual([]);
      for (const name of ['A', 'B', 'F', 'Empty']) {
        expect([...el.querySelectorAll('button.sp-name')].map((b) => text(b)), `the hidden type ${name} is still a button`).not.toContain(name);
      }
      expect(el.querySelector('.sp-dangling'), 'the panel drew nothing at all').not.toBeNull();
    });
  });

  describe('a type selected', () => {
    it('says its count and share of the records read', () => {
      const el = mount(typeA, { status: 'ready', type: 'A', answer: READY_A });
      const summary = el.querySelector<HTMLElement>('.sp-summary');
      expect(text(summary?.querySelector('.sp-count') ?? null)).toBe('80');
      expect(text(summary?.querySelector('.sp-share') ?? null).replace(/\s/g, '')).toBe('40%');
    });

    it('says each field\'s fill as filled of scanned, and a capped fill in words', () => {
      const el = mount(typeA, { status: 'ready', type: 'A', answer: READY_A });
      const fill = (name: string): string => text(rows(el, 'sp-fields').find((r) => text(r).includes(name))?.querySelector('.sp-fill') ?? null);
      expect(fill('owner')).toMatch(/^19\D+25$/);
      expect(fill('repo')).toMatch(/^7\D+25$/);
      expect(text(el.querySelector('.sp-fill-truncated'))).toContain('FILL 25 OF 80');
      const whole: TypeStatsAnswer = { ...READY_A, members: [{ ...READY_A.members[0]!, scanned: 80, truncated: null }] };
      const el2 = mount(typeA, { status: 'ready', type: 'A', answer: whole });
      expect(el2.querySelector('.sp-fill-truncated'), 'a whole fill is said to be capped').toBeNull();
    });

    it('names the newest and the last changed record with their calendar date in the reader\'s format', () => {
      const el = mount(typeA, { status: 'ready', type: 'A', answer: READY_A });
      const newest = el.querySelector<HTMLElement>('.sp-newest'), last = el.querySelector<HTMLElement>('.sp-last-changed');
      expect(text(newest)).toContain('billing-api');
      expect(text(last)).toContain('search-gateway');
      // the reader chose the ISO format: a calendar date, no clock
      expect(text(newest?.querySelector('.sp-date') ?? null)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(text(newest?.querySelector('.sp-date') ?? null)).toBe('2026-12-01');
      expect(text(last?.querySelector('.sp-date') ?? null)).toMatch(/^2026-12-0[89]$/);
    });

    it('keeps a space between a label and its value, in the text a reader and a screen reader get (drive finding 4)', () => {
      const el = mount(typeA, { status: 'ready', type: 'A', answer: READY_A });
      for (const [cls, label, record] of [['sp-newest', 'newest', 'billing-api'], ['sp-last-changed', 'lastChanged', 'search-gateway']]) {
        const line = el.querySelector<HTMLElement>(`.${cls}`)?.textContent ?? '';
        expect(line, `${cls}: the label, the record and its date are glued`).toMatch(new RegExp(`stats\\.${label}\\s+${record}\\s+2026-`));
      }
      const repo = rows(el, 'sp-fields').find((r) => text(r).startsWith('repo'));
      expect(repo?.querySelector('span')?.textContent, 'a field and its "not in the schema" mark are glued').toMatch(/^repo\s+\S/);
    });

    it('lists the facts, chrono and files linking to it; each kind is a button that picks its box', () => {
      const el = mount(typeA, { status: 'ready', type: 'A', answer: READY_A });
      const fact = kindWordKey('fact'), chrono = kindWordKey('chrono'), file = kindWordKey('file');
      expect(namesIn(el, 'sp-linked')).toEqual([fact, chrono, file]);
      expect(rows(el, 'sp-linked').map(countOf)).toEqual(['2', '3', '1']);
      rowNamed(el, 'sp-linked', chrono).querySelector<HTMLButtonElement>('button.sp-name')!.click();
      expect(picked).toEqual([{ kind: 'record-kind', key: 'chrono' }]);
    });

    it('lists its edges out and in per relationship; the other end and the relationship are buttons', () => {
      const el = mount(typeA, { status: 'ready', type: 'A', answer: READY_A });
      const out = rows(el, 'sp-edges-out').map(text), into = rows(el, 'sp-edges-in').map(text);
      expect(out.length).toBe(2);
      expect(out.some((r) => /owns/.test(r) && /\bB\b/.test(r) && /\b7\b/.test(r)), `out: ${out.join(' | ')}`).toBe(true);
      expect(out.some((r) => /parent/.test(r) && /\b1\b/.test(r)), `out: ${out.join(' | ')}`).toBe(true);
      expect(into.length).toBe(3);
      expect(into.some((r) => /ownedBy/.test(r) && /\bB\b/.test(r) && /\b3\b/.test(r)), `in: ${into.join(' | ')}`).toBe(true);
      expect(into.some((r) => /refers/.test(r) && /\bC\b/.test(r) && /\b2\b/.test(r)), `in: ${into.join(' | ')}`).toBe(true);
      const owns = rows(el, 'sp-edges-out').find((r) => text(r).includes('owns'))!;
      const names = [...owns.querySelectorAll<HTMLButtonElement>('button.sp-name')];
      names.find((b) => text(b) === 'B')!.click();
      names.find((b) => text(b) === 'owns')!.click();
      expect(picked).toEqual([{ kind: 'type', id: 'B' }, { kind: 'pair', key: pairKeyOf('A', 'B'), a: 'A', b: 'B' }]);
    });

    it('with Chrono switched off, Chrono is not among the linked records', () => {
      const model = modelOf();
      const el = mount(typeA, { status: 'ready', type: 'A', answer: READY_A }, shownScene(sceneModelOf(model), new Set<RecordKind>(['chrono'])), model);
      expect(namesIn(el, 'sp-linked')).toEqual([kindWordKey('fact'), kindWordKey('file')]);
      expect(text(el), 'Chrono is still named in the panel').not.toContain(kindWordKey('chrono'));
    });
  });

  describe('each stats state says its sentence, and the rest of the panel is drawn beside it', () => {
    const cases: [string, Selection, StatsState, string][] = [
      ['waiting', typeA, { status: 'waiting', type: 'A' }, 'brain.dataModel.stats.loading'],
      ['loading', typeA, { status: 'loading', type: 'A' }, 'brain.dataModel.stats.loading'],
      ['busy', typeA, { status: 'busy', type: 'A', retryIn: 5 }, 'BUSY 5'],
      ['forbidden', typeA, { status: 'failed', type: 'A', reason: 'forbidden' }, 'brain.dataModel.stats.forbidden'],
      ['timeout', typeA, { status: 'failed', type: 'A', reason: 'timeout' }, 'brain.dataModel.stats.timeout'],
      ['unavailable for (untyped)', { kind: 'type', id: '(untyped)' }, { status: 'unavailable', type: '(untyped)', why: 'untyped' }, 'brain.dataModel.stats.unavailable'],
    ];
    it('a failure the server explained keeps a space between the sentence and the server\'s words', () => {
      const el = mount(typeA, { status: 'failed', type: 'A', reason: 'error', message: 'boom' });
      expect(el.querySelector('.sp-status')?.textContent, 'the sentence and the server\'s words are glued').toMatch(/brain\.dataModel\.stats\.failed\s+boom/);
    });
    for (const [name, selection, stats, sentence] of cases) {
      it(name, () => {
        const el = mount(selection, stats);
        expect(text(el.querySelector('.sp-status'))).toContain(sentence);
        expect(el.querySelector('.sp-fields'), 'fields are drawn with no answer').toBeNull();
        expect(el.querySelector('.sp-summary .sp-count'), 'the count, read from the model, is not drawn').not.toBeNull();
      });
    }
  });

  describe('one status element, there from the start, whose text changes (a screen reader says a change, not an element created with its text)', () => {
    const statuses = (el: HTMLElement): HTMLElement[] => [...el.querySelectorAll<HTMLElement>('[role="status"]')];

    it('is in the panel before any statistics are asked, in every view, and holds the same element from loading to ready', () => {
      for (const selection of [null, { kind: 'record-kind', key: 'facts' } as Selection]) {
        const el = mount(selection);
        expect(statuses(el), 'no status in a view with no statistics').toHaveLength(1);
        expect(text(statuses(el)[0]!)).toBe('');
      }
      const el = mount(typeA, { status: 'idle' });
      const status = statuses(el)[0]!;
      expect(statuses(el)).toHaveLength(1);
      for (const [stats, said] of [
        [{ status: 'waiting', type: 'A' }, 'brain.dataModel.stats.loading'],
        [{ status: 'loading', type: 'A' }, 'brain.dataModel.stats.loading'],
        [{ status: 'busy', type: 'A', retryIn: 5 }, 'BUSY 5'],
        [{ status: 'failed', type: 'A', reason: 'timeout' }, 'brain.dataModel.stats.timeout'],
        [{ status: 'ready', type: 'A', answer: READY_A }, 'brain.dataModel.stats.ready'],
        [{ status: 'unavailable', type: 'A', why: 'untyped' }, 'brain.dataModel.stats.unavailable'],
      ] as [StatsState, string][]) {
        fixture.componentRef.setInput('stats', stats);
        fixture.detectChanges();
        expect(statuses(el), `${stats.status}: another status element`).toEqual([status]);
        expect(text(status), stats.status).toContain(said);
      }
    });

    it('says a ready answer to a screen reader without drawing a line for it', () => {
      const el = mount(typeA, { status: 'ready', type: 'A', answer: READY_A });
      const line = el.querySelector<HTMLElement>('[role="status"] .sp-status');
      expect(line?.classList.contains('sr-only'), 'the ready sentence is drawn').toBe(true);
    });
  });

  describe('a failed read offers Retry', () => {
    const retryButton = (el: HTMLElement): HTMLButtonElement | null => el.querySelector<HTMLButtonElement>('button.sp-retry');

    it('on a failure that asking again can cure, and not in any other state; pressing it asks for the selected type again', () => {
      for (const reason of ['timeout', 'error'] as const) {
        const el = mount(typeA, { status: 'failed', type: 'A', reason });
        const retries: number[] = [];
        fixture.componentInstance.retry.subscribe(() => retries.push(1));
        expect(retryButton(el), `${reason}: no Retry`).not.toBeNull();
        expect(text(retryButton(el)), `${reason}: the button's words`).toBe('common.retry');
        retryButton(el)!.click();
        expect(retries, `${reason}: pressing Retry did not reach the output`).toEqual([1]);
      }
      for (const stats of [{ status: 'idle' }, { status: 'loading', type: 'A' }, { status: 'busy', type: 'A', retryIn: 2 }, { status: 'ready', type: 'A', answer: READY_A }] as StatsState[]) {
        expect(retryButton(mount(typeA, stats)), `${stats.status}: Retry offered`).toBeNull();
      }
    });

    it('not after a refusal for the reader\'s rights, which asking again cannot change (drive finding 7)', () => {
      const el = mount(typeA, { status: 'failed', type: 'A', reason: 'forbidden' });
      expect(retryButton(el), 'forbidden: Retry offered').toBeNull();
      expect(text(el.querySelector('.sp-status')), 'the refusal is still said').toContain('stats.forbidden');
    });
  });

  it('a line lists its pair\'s relationships both ways, each with its count', () => {
    const el = mount({ kind: 'pair', key: pairKeyOf('A', 'B'), a: 'A', b: 'B' });
    const pair = rows(el, 'sp-pair').map(text);
    expect(pair.length).toBe(2);
    expect(pair.some((r) => /owns/.test(r) && /\b7\b/.test(r)), `pair: ${pair.join(' | ')}`).toBe(true);
    expect(pair.some((r) => /ownedBy/.test(r) && /\b3\b/.test(r)), `pair: ${pair.join(' | ')}`).toBe(true);
    expect(pair.some((r) => /refers/.test(r)), 'a relationship of another pair is listed').toBe(false);
  });

  it('a kind lists the records of that kind linking to each shown type; each type is a button', () => {
    const el = mount({ kind: 'record-kind', key: 'facts' });
    expect(namesIn(el, 'sp-kind').sort()).toEqual(['A', 'B']);
    expect(countOf(rowNamed(el, 'sp-kind', 'A'))).toBe('2');
    expect(countOf(rowNamed(el, 'sp-kind', 'B'))).toBe('5');
    rowNamed(el, 'sp-kind', 'B').querySelector<HTMLButtonElement>('button.sp-name')!.click();
    expect(picked).toEqual([{ kind: 'type', id: 'B' }]);
  });
});

describe('the statistics panel in German: a share is written as German writes it, as its counts are', () => {
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [StatsPanelComponent, getTranslocoModule({ langs: { de: {} }, translocoConfig: { availableLangs: ['de'], defaultLang: 'de' } })],
    });
  });

  it('writes 40 % with the space German puts before the sign, and a share under one percent as under it', () => {
    const model = modelOf();
    // one more type holding a single record: 1 of 201 records is under 1 %
    model.entityTypes.push({ type: 'Tiny', count: 1, declared: true, properties: [], linkedFrom: { facts: 0, chrono: 0, files: 0 } });
    const fixture = TestBed.createComponent(StatsPanelComponent);
    fixture.componentRef.setInput('model', model);
    fixture.componentRef.setInput('shown', sceneModelOf(model));
    fixture.componentRef.setInput('selection', null);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    const shares = [...el.querySelectorAll('.sp-busiest .sp-share')].map((s) => s.textContent ?? '');
    expect(shares[0], 'A holds 80 of 201 records').toBe('40\xa0%');
    fixture.componentRef.setInput('selection', { kind: 'type', id: 'Tiny' });
    fixture.detectChanges();
    expect(el.querySelector('.sp-summary .sp-share')?.textContent, 'a share under 1 %').toBe('<1\xa0%');
  });
});

/**
 * The dangling-edge rules the old Data model panel held (Q-186, er-model-panel.dangling.spec.ts), moved here when that panel was deleted
 * (Q-1110): the server splits the dangling count by the kind of the missing end (`danglingByKind`), and the panel lists one row per kind in
 * that kind's words, none when nothing dangles, and a kind it has no words for named as it is stored. Rendered over the shipped English
 * dictionary, so a raw key showing is a failure and not the test's own words.
 */
describe('the statistics panel names the kind each dangling edge points at (Q-186, Q-1110)', () => {
  const EN = dictionary('en');
  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [StatsPanelComponent, getTranslocoModule({ translation: { en: EN } })] });
  });

  /** The dangling section's per-kind rows as [word, count], the "In all" row left out; null when there is no section. */
  function danglingRows(danglingByKind: Record<string, number>): [string, string][] | null {
    const model: ErModel = {
      ...modelOf(), danglingByKind,
      danglingEdges: Object.values(danglingByKind).reduce((a, b) => a + b, 0),
    };
    const fixture = TestBed.createComponent(StatsPanelComponent);
    fixture.componentRef.setInput('model', model);
    fixture.componentRef.setInput('shown', sceneModelOf(model));
    fixture.componentRef.setInput('selection', null);
    fixture.componentRef.setInput('stats', { status: 'idle' });
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;
    if (!el.querySelector('.sp-dangling')) return null;
    const all = rows(el, 'sp-dangling');
    expect(text(all[0]!.querySelector('span')), 'the first row is not the total').toBe(EN['brain.dataModel.stats.danglingAll']);
    return all.slice(1).map((r): [string, string] => [text(r.querySelector('span')), countOf(r)]);
  }
  const word = (kind: RecordKind): string => EN[kindWordKey(kind)]!;

  it('shows no dangling section when no edge dangles', () => {
    expect(danglingRows({})).toBeNull();
  });

  it('shows one row per kind, each in that kind\'s words, and no raw key', () => {
    const got = danglingRows({ fact: 2, file: 1, entity: 1, chrono: 3 });
    expect(got).toEqual(expect.arrayContaining([[word('fact'), '2'], [word('file'), '1'], [word('entity'), '1'], [word('chrono'), '3']]));
    expect(got).toHaveLength(4);
    expect(got!.flat().join(' ')).not.toContain('brain.');
  });

  it('lists a missing fact as a fact, not as an entity', () => {
    const got = danglingRows({ fact: 1 });
    expect(got).toEqual([[word('fact'), '1']]);
    expect(got![0]![0]).not.toBe(word('entity'));
  });

  it('names a kind it has no words for as it is stored, even one spelled like a key', () => {
    expect(danglingRows({ toString: 1 })).toEqual([['toString', '1']]);
    expect(danglingRows({ 'brain.tab.files': 2 }), 'a stored kind spelled like a key was translated').toEqual([['brain.tab.files', '2']]);
  });
});
