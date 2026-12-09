/**
 * The visually hidden list of the records in view (bundle-441, Q-1085 R29; design 5.3).
 *
 * It renders a `ul.sr-only` named "Records in view" with one item per record `recordsInView` gives, in that order, and nothing a Tab stops on:
 * the side lists carry the buttons (R28), this list only tells a screen reader what is in view. A name that is markup is text.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed } from '@angular/core/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { GraphCloudSrListComponent } from './graph-cloud-sr-list.component';

const NAMES = ['Hub', 'Alpha', 'Beta', '<img src=x onerror=window.__srHostile=1>'];

function mount(records: Int32Array): HTMLElement {
  TestBed.configureTestingModule({ imports: [GraphCloudSrListComponent, getTranslocoModule({ translation: { en: { 'graph.cloud.srList': 'Records in view' } } })] });
  const fixture = TestBed.createComponent(GraphCloudSrListComponent);
  fixture.componentRef.setInput('names', NAMES);
  fixture.componentRef.setInput('records', records);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

afterEach(() => TestBed.resetTestingModule());

describe('the screen-reader list', () => {
  it('renders a visually hidden list of the names with nothing focusable', () => {
    const host = mount(Int32Array.from([2, 0]));
    const list = host.querySelector('ul');
    expect(list?.classList.contains('sr-only')).toBe(true);
    expect(list?.getAttribute('aria-label')).toBe('Records in view');
    expect(Array.from(host.querySelectorAll('li'), (li) => li.textContent?.trim())).toEqual(['Beta', 'Hub']);
    expect(host.querySelectorAll('a, button, input, [tabindex]')).toHaveLength(0);
  });

  it('names a record whose name is markup as text, creating no element', () => {
    const host = mount(Int32Array.from([3]));
    expect(host.querySelector('li')?.textContent?.trim()).toBe(NAMES[3]);
    expect(host.querySelector('li img')).toBeNull();
  });
});
