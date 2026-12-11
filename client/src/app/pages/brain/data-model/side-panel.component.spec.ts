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

const HEADING = 'Phase';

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
