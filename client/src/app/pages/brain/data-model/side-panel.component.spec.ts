/**
 * The shell both side panels stand in (bundle-431, Q-1058; design 3, 9.3, 9.5, 9.10): an `aside` labelled by its heading, one chevron button
 * (the APG disclosure: `aria-expanded`, `aria-controls` naming the body, one label while it toggles), the body projected; collapsed, the body is
 * gone and the rail shows the heading written vertically. Collapsing says nothing about a selection: the shell's only output is `collapsed`.
 *
 * The DOM the build follows: the chevron is `button.side-chevron`, the body `.side-body` (holding the projected content), the rail's words
 * `.side-rail-heading`.
 */
import { Component, reflectComponentType, signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getTranslocoModule } from '../../../testing/transloco-testing';
import { SidePanelComponent } from './side-panel.component';
import { PHONE_QUERY } from './phone';

const HEADING = 'Phase';

/** The body of the component's `@media <PHONE_QUERY>` block, bounded by its braces ('' when there is none); spaces in the query are not counted. */
function phoneBlock(): string {
  const css = (SidePanelComponent as unknown as { ɵcmp: { styles: string[] } }).ɵcmp.styles.join('\n').replace(/\/\*[\s\S]*?\*\//g, '');
  const flat = (s: string): string => s.replace(/\s+/g, '');
  const at = [...css.matchAll(/@media([^{]*)\{/g)].find((m) => flat(m[1]!) === flat(PHONE_QUERY));
  if (!at) return '';
  let depth = 1, i = at.index! + at[0].length;
  const from = i;
  for (; i < css.length && depth; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
  return css.slice(from, i - 1);
}

@Component({
  standalone: true,
  imports: [SidePanelComponent],
  template: `<app-side-panel side="right" [heading]="heading" [(collapsed)]="collapsed" (collapsedChange)="changes.push($event)"><p class="probe-body">the panel's own content</p></app-side-panel>`,
})
class HostComponent {
  readonly heading = HEADING;
  readonly collapsed = signal(false);
  readonly changes: boolean[] = [];
}

describe('the side panel shell (Q-1058)', () => {
  let fixture: ComponentFixture<HostComponent>;
  let el: HTMLElement;

  beforeEach(() => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [HostComponent, getTranslocoModule()] });
    fixture = TestBed.createComponent(HostComponent);
    el = fixture.nativeElement as HTMLElement;
    document.body.appendChild(el);
    fixture.detectChanges();
  });
  afterEach(() => el.remove());

  const chevrons = (): HTMLButtonElement[] => [...el.querySelectorAll<HTMLButtonElement>('app-side-panel button.side-chevron')];
  const chevron = (): HTMLButtonElement => {
    expect(chevrons().length, 'the shell has not exactly one chevron').toBe(1);
    return chevrons()[0]!;
  };
  const toggle = (): void => { chevron().click(); fixture.detectChanges(); };
  /** Every button the shell draws itself, the projected content left out. */
  const ownButtons = (): HTMLButtonElement[] => [...el.querySelectorAll<HTMLButtonElement>('app-side-panel button')].filter((b) => !b.closest('.probe-body'));

  it('has one chevron button, with aria-expanded and aria-controls naming the body that holds the content', () => {
    const c = chevron();
    expect(ownButtons().length, 'the shell draws a button other than the chevron').toBe(1);
    expect(c.getAttribute('aria-expanded')).toBe('true');
    const id = c.getAttribute('aria-controls');
    expect(id, 'the chevron names no body').toBeTruthy();
    const body = document.getElementById(id!);
    expect(body, 'aria-controls names no element').not.toBeNull();
    expect(body!.classList.contains('side-body')).toBe(true);
    expect(body!.querySelector('.probe-body'), 'the body does not hold the projected content').not.toBeNull();
  });

  it('names a body in aria-controls only while the body exists: collapsed, the chevron controls nothing', () => {
    toggle();
    expect(el.querySelector('.side-body'), 'premise: the body is gone').toBeNull();
    expect(chevron().hasAttribute('aria-controls'), 'aria-controls names a body that is removed').toBe(false);
    toggle();
    expect(document.getElementById(chevron().getAttribute('aria-controls') ?? ''), 'open again, aria-controls names no body').not.toBeNull();
  });

  it('collapsed, the body is gone and the rail shows the heading written vertically beside the chevron', () => {
    toggle();
    expect(el.querySelector('.side-body'), 'the body stays when collapsed').toBeNull();
    expect(el.querySelector('.probe-body'), 'the content stays when collapsed').toBeNull();
    expect(ownButtons().length, 'the rail holds more than the chevron').toBe(1);
    const rail = el.querySelector<HTMLElement>('.side-rail-heading');
    expect(rail, 'the rail does not show the heading').not.toBeNull();
    expect(rail!.textContent?.trim()).toBe(HEADING);
    expect(getComputedStyle(rail!).writingMode, 'the rail\'s heading is not written vertically').toMatch(/^(vertical|sideways)-/);
    toggle();
    expect(el.querySelector('.probe-body'), 'opening again does not bring the content back').not.toBeNull();
    expect(el.querySelector('.side-rail-heading'), 'the rail heading stays when open').toBeNull();
  });

  it('collapsing says nothing about a selection: the only thing it emits is collapsed, and its only output is that one', () => {
    toggle();
    toggle();
    expect(fixture.componentInstance.changes).toEqual([true, false]);
    expect(fixture.componentInstance.collapsed()).toBe(false);
    expect(reflectComponentType(SidePanelComponent)!.outputs.map((o) => o.propName)).toEqual(['collapsedChange']);
  });

  it('is an aside labelled by its heading, open and collapsed', () => {
    for (const state of ['open', 'collapsed']) {
      const aside = el.querySelector<HTMLElement>('app-side-panel aside');
      expect(aside, `${state}: the panel is no aside`).not.toBeNull();
      const id = aside!.getAttribute('aria-labelledby');
      expect(id, `${state}: the aside names no heading`).toBeTruthy();
      expect(document.getElementById(id!)?.textContent?.trim(), `${state}: the aside's label is not its heading`).toBe(HEADING);
      if (state === 'open') toggle();
    }
  });

  /**
   * Below 600 px (Q-1060, vet C2) the folded panel is a full-width bar under the phone view, not a rail: 44 px high, a 44 px chevron, its
   * heading written across. jsdom applies no media query, so the rules of the phone's block are read from the styles the component carries.
   */
  it('below 600 px the folded panel is a horizontal bar 44 px high, with a 44 px chevron and its heading written across', () => {
    const block = phoneBlock();
    expect(block, `the styles hold no @media ${PHONE_QUERY} block`).not.toBe('');
    expect(block).toMatch(/collapsed[^{]*\{[^}]*height:\s*44px/);
    expect(block).toMatch(/\.side-chevron[^{]*\{[^}]*width:\s*44px[^}]*height:\s*44px/);
    expect(block).toMatch(/\.side-rail-heading[^{]*\{[^}]*writing-mode:\s*horizontal-tb/);
    expect(block, 'the open body keeps a fixed share of a height the page does not give it').toMatch(/\.side-body[^{]*\{[^}]*flex:\s*none/);
  });

  /**
   * Drive finding DR1: with a type picked at 390 px both panels were 0 high at the same y, and the Details bar covered the Statistics bar, so a
   * tap on Statistics hit Details. The panel's host is a column flex box the page gives no height, and its `aside` took `flex: 1 1 0` of it:
   * a zero basis, so the host collapsed to nothing and its heading bar spilled over the next panel. jsdom lays nothing out, so the phone
   * block's rule is read: the aside takes the height its content has.
   */
  it('below 600 px the aside takes its content\'s height, so the two panels stack and neither bar covers the other (DR1)', () => {
    const block = phoneBlock();
    expect(block, `the styles hold no @media ${PHONE_QUERY} block`).not.toBe('');
    expect(block, 'the aside keeps a zero flex basis in a host that has no height: the host collapses and the bars overlap').toMatch(/(^|[\s,}])aside[^{]*\{[^}]*flex:\s*none/);
  });

  it('the chevron keeps one label while it toggles aria-expanded', () => {
    const label = chevron().getAttribute('aria-label');
    expect(label, 'the chevron has no label').toBeTruthy();
    toggle();
    expect(chevron().getAttribute('aria-expanded')).toBe('false');
    expect(chevron().getAttribute('aria-label'), 'the label changed with the state').toBe(label);
    toggle();
    expect(chevron().getAttribute('aria-expanded')).toBe('true');
    expect(chevron().getAttribute('aria-label')).toBe(label);
  });
});
