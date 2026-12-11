/**
 * The shared bar's search field (bundle-441, design 4.2; R8, guard G4, vet g1's wording fixes, vet g2 T3).
 *
 * Each case is a clause of the design: a search input named by its label (the translated text, T3), capped at 200 characters, with no
 * `role="searchbox"` (type=search carries it) and a count it is described by only when there is one; typing, Enter and the arrows are outputs;
 * Escape with text empties the field and is the field's own (default prevented, so the tab's Escape does not also clear the pick); Escape in an
 * empty field is left to the page. The Graph tab and bundle-431's Data model search both inherit these from this one component.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { getTranslocoModule } from '../../testing/transloco-testing';
import { componentTemplates, formElements } from '../../testing/component-templates';
import { ViewBarSearchComponent } from './view-bar-search.component';

/** The cap the user-quantities-capped check asks every input to carry (design 4.2). */
const SEARCH_CAP = 200;
const LABEL = 'Search records by name';

interface Mounted { fixture: ComponentFixture<ViewBarSearchComponent>; field: HTMLInputElement; values: string[]; enters: number[]; steps: number[] }

function mount(inputs: Record<string, unknown> = {}): Mounted {
  TestBed.configureTestingModule({ imports: [ViewBarSearchComponent, getTranslocoModule()] });
  const fixture = TestBed.createComponent(ViewBarSearchComponent);
  fixture.componentRef.setInput('label', LABEL);
  for (const [k, v] of Object.entries(inputs)) fixture.componentRef.setInput(k, v);
  const values: string[] = [], enters: number[] = [], steps: number[] = [];
  fixture.componentInstance.valueChange.subscribe((v: string) => values.push(v));
  fixture.componentInstance.enter.subscribe(() => enters.push(1));
  fixture.componentInstance.step.subscribe((s: number) => steps.push(s));
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  const field = (fixture.nativeElement as HTMLElement).querySelector('input') as HTMLInputElement;
  return { fixture, field, values, enters, steps };
}
function press(m: Mounted, key: string): KeyboardEvent {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  m.field.dispatchEvent(ev);
  m.fixture.detectChanges();
  return ev;
}
function type(m: Mounted, text: string): void {
  m.field.value = text;
  m.field.dispatchEvent(new Event('input', { bubbles: true }));
  m.fixture.detectChanges();
}

afterEach(() => {
  document.body.querySelectorAll('app-view-bar-search, [ng-version]').forEach((n) => n.remove());
  TestBed.resetTestingModule();
});

describe('the shared search field', () => {
  it('is a search input named by its label, capped at 200 characters, with no searchbox role', () => {
    const m = mount();
    expect(m.field.type).toBe('search');
    expect(m.field.getAttribute('aria-label')).toBe(LABEL);
    expect(m.field.getAttribute('placeholder')).toBe(LABEL);
    expect(m.field.maxLength).toBe(SEARCH_CAP);
    expect(m.field.hasAttribute('role'), 'type=search carries the role').toBe(false);
  });

  it('is described by its count when there is one, and by nothing when there is none', () => {
    const m = mount({ count: '4 matches' });
    const id = m.field.getAttribute('aria-describedby') ?? '';
    expect(id).not.toBe('');
    expect(document.getElementById(id)?.textContent?.trim()).toBe('4 matches');
    expect(document.getElementById(id)?.getAttribute('role'), 'the count is not said as a status (design 9.3)').toBe('status');
    m.fixture.componentRef.setInput('count', null);
    m.fixture.detectChanges();
    expect(m.field.hasAttribute('aria-describedby'), 'no description that points at nothing').toBe(false);
    expect((m.fixture.nativeElement as HTMLElement).textContent).not.toContain('4 matches');
  });

  it('holds one status element from the start, whose text changes: a count or a note that arrives is said, not a new element created with its text in it', () => {
    const m = mount(), root = m.fixture.nativeElement as HTMLElement;
    const statuses = (): HTMLElement[] => [...root.querySelectorAll<HTMLElement>('[role="status"]')];
    expect(statuses(), 'no status before the first query').toHaveLength(1);
    const status = statuses()[0]!;
    expect(status.textContent?.trim(), 'it says nothing yet').toBe('');
    m.fixture.componentRef.setInput('count', '4 matches');
    m.fixture.detectChanges();
    expect(statuses(), 'the count is in the one status').toEqual([status]);
    expect(status.textContent?.trim()).toBe('4 matches');
    m.fixture.componentRef.setInput('count', null);
    m.fixture.componentRef.setInput('note', 'refused');
    m.fixture.detectChanges();
    expect(statuses(), 'the note is in the one status').toEqual([status]);
    expect(status.textContent?.trim()).toBe('refused');
    expect(m.field.hasAttribute('aria-describedby'), 'a note is no count: the field is described by none').toBe(false);
  });

  it('shows the value it is given, and emits what is typed', () => {
    const m = mount({ value: 'alp' });
    expect(m.field.value).toBe('alp');
    type(m, 'alpha');
    expect(m.values).toEqual(['alpha']);
  });

  it('Escape in a field with text empties it and is not passed on', () => {
    const m = mount();
    type(m, 'alpha');
    const ev = press(m, 'Escape');
    expect(ev.defaultPrevented, 'the Escape is the field\'s').toBe(true);
    expect(m.field.value).toBe('');
    expect(m.values).toEqual(['alpha', '']);
  });

  it('Escape in an empty field is left to the page', () => {
    const m = mount();
    const ev = press(m, 'Escape');
    expect(ev.defaultPrevented).toBe(false);
    expect(m.values).toEqual([]);
  });

  it('Enter emits enter, and with stepping on the down and up arrows step forward and back', () => {
    const m = mount({ stepping: true });
    type(m, 'a');
    press(m, 'Enter');
    const down = press(m, 'ArrowDown');
    press(m, 'ArrowUp');
    expect(m.enters).toHaveLength(1);
    expect(m.steps).toEqual([1, -1]);
    expect(down.defaultPrevented, 'the arrow is the step\'s').toBe(true);
  });

  it('with stepping off the arrows keep their meaning in the field: nothing steps and nothing is prevented (review-b 9)', () => {
    const m = mount();
    type(m, 'a');
    const down = press(m, 'ArrowDown');
    const up = press(m, 'ArrowUp');
    expect(m.steps).toEqual([]);
    expect(down.defaultPrevented || up.defaultPrevented).toBe(false);
  });

  it('every host that binds (step) also sets [stepping]="true", or its arrows would never step (review-d 7)', () => {
    const uses = componentTemplates().flatMap((t) => formElements(t).filter((e) => e.name === 'app-view-bar-search').map((e) => ({ ...e, file: t.file })));
    expect(uses.length, 'the Graph tab hosts the search').toBeGreaterThan(0);
    const silent = uses.filter((e) => /\(step\)\s*=/.test(e.attrs) && !/\[stepping\]\s*=\s*"true"/.test(e.attrs)).map((e) => `${e.file}:${e.line}`);
    expect(silent, 'binds (step) with stepping off').toEqual([]);
  });

  it('focus() puts the focus in the field', () => {
    const m = mount();
    m.fixture.componentInstance.focus();
    expect(document.activeElement).toBe(m.field);
  });
});

/**
 * Drive of 2026-12-11 (finding 1): beside a refusal note the field shrank to 22-25 px in the 320 px search box and the note ran out of the box
 * (at 390 px it ended 11 px past the bar's edge). jsdom measures no layout, so the rule is read from the declarations: the field keeps a
 * minimum width, the row may wrap, and a note takes a line of its own and wraps its words inside the box.
 */
describe('the search field beside a note (drive finding 1)', () => {
  const src = readFileSync('src/app/shared/view-bar/view-bar-search.component.ts', 'utf8');
  const styles = /styles:\s*\[`([\s\S]*?)`\]/.exec(src)?.[1] ?? '';
  /** The declarations of the first rule whose selector is exactly `selector` (outside any media block). */
  const rule = (selector: string): string => {
    const lines = styles.split('\n');
    const at = lines.findIndex((l) => l.trim().startsWith(selector + ' {'));
    expect(at, `a rule for ${selector}`).toBeGreaterThanOrEqual(0);
    const rest = lines.slice(at).join('\n');
    return rest.slice(rest.indexOf('{') + 1, rest.indexOf('}'));
  };

  it('keeps a minimum width of at least 100 px for the field, whatever stands beside it', () => {
    const min = /min-width:\s*(\d+)px/.exec(rule('.vb-field'));
    expect(min, 'a pixel minimum width on the field').not.toBeNull();
    expect(Number(min![1])).toBeGreaterThanOrEqual(100);
  });

  it('lets the row wrap, so a note goes below the field and does not shrink it', () => {
    expect(rule(':host')).toMatch(/flex-wrap:\s*wrap/);
  });

  it('gives a note a full line that wraps its words inside the search box, its text whole in the status', () => {
    const note = rule('.vb-status-note');
    expect(note).toMatch(/flex:\s*1 1 100%/);
    expect(note).toMatch(/white-space:\s*normal/);
    const m = mount({ note: 'This pattern could take too long; use simpler repetition' });
    const status = (m.fixture.nativeElement as HTMLElement).querySelector('[role="status"]')!;
    expect(status.classList.contains('vb-status-note'), 'the status holding a note takes the note rule').toBe(true);
    expect(status.textContent?.trim()).toBe('This pattern could take too long; use simpler repetition');
    m.fixture.componentRef.setInput('note', null);
    m.fixture.detectChanges();
    expect(status.classList.contains('vb-status-note'), 'a status without a note keeps its own width').toBe(false);
  });
});
