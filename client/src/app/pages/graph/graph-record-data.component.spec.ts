/**
 * The Data tab of the Graph tab's record panel (Q-1077; row B4 of the f48 decomposition, mockup C).
 *
 * Each case is a clause of B4's Data tab: the description, the created and updated times through the shared date formatter (`<app-instant>`),
 * the properties through the shared properties view and the tags; long prose clamps with Show all; JSON properties are laid out.
 *
 * Times are asserted against what `DateFormatService` itself answers for the same value, never a typed rendering, so the case holds in any
 * time zone the runner is in.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import type { Entity } from '../../core/api.types';
import { DateFormatService } from '../../core/date-format.service';
import { GraphRecordDataComponent } from './graph-record-data.component';

const CREATED = '2026-01-02T03:04:05.000Z';
const UPDATED = '2026-03-04T05:06:07.000Z';
const PROPS = { role: 'lead', limits: '{"daily":3,"weekly":[1,2]}' };
/** Prose far past four lines of the panel. */
const LONG = Array.from({ length: 40 }, (_, k) => `Sentence ${k} of a long description.`).join(' ');

function entity(over: Partial<Entity> = {}): Entity {
  return {
    _id: 'hub', name: 'Hub', type: 'person', description: 'Leads the team.', properties: PROPS, tags: ['core', 'team'],
    createdAt: CREATED, updatedAt: UPDATED, ...over,
  } as Entity;
}

afterEach(() => TestBed.resetTestingModule());

function mount(e: Entity): ComponentFixture<GraphRecordDataComponent> {
  TestBed.configureTestingModule({ imports: [GraphRecordDataComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(GraphRecordDataComponent);
  fixture.componentRef.setInput('entity', e);
  fixture.detectChanges();
  return fixture;
}

const el = (f: ComponentFixture<GraphRecordDataComponent>): HTMLElement => f.nativeElement as HTMLElement;
const texts = (f: ComponentFixture<GraphRecordDataComponent>, sel: string): string[] =>
  Array.from(el(f).querySelectorAll(sel)).map((n) => n.textContent?.trim() ?? '');

describe('the Data tab (B4)', () => {
  it('shows the description, created and updated through the shared date formatter, the properties through the properties view, and the tags', () => {
    const f = mount(entity());
    const dates = TestBed.inject(DateFormatService);
    expect(texts(f, '.data-desc')).toEqual(['Leads the team.']);
    const times = Array.from(el(f).querySelectorAll('app-instant time'));
    expect(times.map((t) => t.getAttribute('datetime'))).toEqual([dates.iso(CREATED), dates.iso(UPDATED)]);
    expect(times.map((t) => t.textContent?.trim())).toEqual([dates.format(CREATED, 'datetime'), dates.format(UPDATED, 'datetime')]);
    expect(texts(f, '.data-created .data-k')).toEqual(['graph.data.created']);
    expect(texts(f, '.data-updated .data-k')).toEqual(['graph.data.updated']);
    expect(el(f).querySelector('app-properties-view')).not.toBeNull();
    expect(texts(f, 'app-properties-view .props-key')).toEqual(Object.keys(PROPS));
    expect(texts(f, '.data-tag')).toEqual(['core', 'team']);
  });

  it('leaves out a section the record has nothing for, and never a blank heading', () => {
    const f = mount(entity({ description: undefined, properties: {}, tags: [] }));
    expect(el(f).querySelector('.data-desc')).toBeNull();
    expect(el(f).querySelector('app-properties-view')).toBeNull();
    expect(el(f).querySelector('.data-tag')).toBeNull();
    expect(texts(f, '.data-sec h3')).toEqual([]);
    expect(el(f).querySelectorAll('app-instant time')).toHaveLength(2);
  });

  it('clamps long prose to four lines with Show all, and Show less puts it back; short prose has no button', () => {
    const f = mount(entity({ description: LONG }));
    const desc = el(f).querySelector('.data-desc') as HTMLElement;
    const more = el(f).querySelector('button.data-more') as HTMLButtonElement;
    expect(desc.classList.contains('clamp')).toBe(true);
    expect(more.textContent?.trim()).toBe('graph.data.showAll');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    more.click();
    f.detectChanges();
    expect(desc.classList.contains('clamp')).toBe(false);
    expect(more.textContent?.trim()).toBe('graph.data.showLess');
    expect(more.getAttribute('aria-expanded')).toBe('true');

    TestBed.resetTestingModule();
    const short = mount(entity());
    expect(el(short).querySelector('button.data-more')).toBeNull();
    expect((el(short).querySelector('.data-desc') as HTMLElement).classList.contains('clamp')).toBe(false);
  });

  it('lays the properties out as JSON on the properties view\'s JSON switch: indented, one key per line, and the table back on Table', () => {
    const f = mount(entity());
    const toggle = (label: string): void => {
      Array.from(el(f).querySelectorAll<HTMLButtonElement>('app-properties-view button')).find((b) => b.textContent?.trim() === label)?.click();
      f.detectChanges();
    };
    expect(texts(f, 'app-properties-view .props-val')).toEqual(['lead', PROPS.limits]);
    toggle('propertiesView.jsonButton');
    const pre = el(f).querySelector('app-properties-view pre')?.textContent ?? '';
    expect(pre).toBe(JSON.stringify(PROPS, null, 2));
    expect(pre.split('\n')).toHaveLength(Object.keys(PROPS).length + 2);
    toggle('propertiesView.tableButton');
    expect(el(f).querySelector('app-properties-view pre')).toBeNull();
  });
});
