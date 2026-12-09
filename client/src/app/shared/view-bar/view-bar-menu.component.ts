import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, inject, input, output, viewChild } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import type { MenuEntry } from '../../core/graph-cloud/filters';
import { PluralPipe } from '../../core/plural.pipe';
import { VIEW_BAR_TOKENS } from './view-bar.styles';

export type { MenuEntry } from '../../core/graph-cloud/filters';

/** The most entries the menu lists; All and None still act on every entry (vet g2 P4: a space with thousands of labels). */
export const MENU_LISTED_CAP = 500;

/**
 * A checkbox menu of the shared view bar (bundle-441, design 4.4; r2's `details.pop`): a pill that opens a list of names, each with its count
 * and a checkbox ticked while it is shown, and All and None. The Graph tab's Entity types and Edge labels menus.
 *
 * It owns no state but whether it is open: it is given the entries and the hidden names, and emits a new set of hidden names on every
 * change, never changing the one it was given.
 *
 * ## What it prevents
 *
 * - An Escape that closes the menu and also clears the host's pick (G4b): inside the open menu Escape closes it, is marked handled (default
 *   prevented) and puts the focus on the summary, so the focus is not lost with the closed list.
 * - A menu left open over the stage: a press outside it, or the focus leaving it, closes it. The press listener is added on open and removed
 *   on close and on destroy, so no closed or destroyed menu keeps listening.
 * - A filter that hides nothing marking the menu: it is marked only while one of its own entries is hidden, so a name the cloud no longer holds
 *   marks nothing. The mark is a thicker border as well as the accent, and a screen reader hears "some hidden" in the summary.
 * - A list of thousands of checkboxes: at most {@link MENU_LISTED_CAP} are listed, with how many are not, while All and None act on all.
 */
@Component({
  selector: 'app-view-bar-menu',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TranslocoPipe, PluralPipe],
  styles: [VIEW_BAR_TOKENS, `
    :host { display: inline-block; position: relative; }
    .vb-menu > summary { list-style: none; }
    .vb-menu > summary::-webkit-details-marker { display: none; }
    .vb-menu[open] > summary:not(.vb-on) { border-color: var(--text-muted); }
    /* forced colours keep one border colour for every resting pill: an open menu says so by its dashed border (review-d 4) */
    @media (forced-colors: active) { .vb-menu[open] > summary:not(.vb-on) { border-color: ButtonText; border-style: dashed; } }
    .vb-pop {
      position: absolute;
      top: calc(100% + 4px);
      right: 0;
      z-index: 1;
      min-width: 200px;
      max-height: 60vh;
      overflow: auto;
      padding: 6px;
      background: var(--bg-overlay);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-md);
      font-size: 12px;
      color: var(--text-primary);
    }
    .vb-allnone { display: flex; gap: 6px; margin-bottom: 4px; }
    .vb-allnone button {
      min-height: 24px;
      padding: 0 8px;
      font: inherit;
      color: var(--text-primary);
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      cursor: pointer;
    }
    .vb-allnone button:focus-visible, .vb-row input:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
    fieldset { margin: 0; padding: 0; border: 0; min-width: 0; }
    .vb-row { display: flex; align-items: center; gap: 6px; min-height: 24px; padding: 0 4px; border-radius: var(--radius-sm); cursor: pointer; }
    .vb-row:hover { background: var(--bg-hover); }
    .vb-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .vb-count { margin-left: auto; color: var(--text-muted); font-variant-numeric: tabular-nums; }
    .vb-more { margin: 4px 4px 0; color: var(--text-muted); }
    @media (max-width: 1099px) {
      .vb-pop { right: auto; left: 50%; transform: translateX(-50%); }
    }
    @media (max-width: 700px) {
      .vb-pop { position: fixed; top: auto; left: 8px; right: 8px; transform: none; min-width: 0; }
    }
  `],
  template: `
    <details #details class="vb-menu" [class.marked]="marked()" (toggle)="onToggle()" (keydown)="onKey($event)" (focusout)="onFocusOut($event)">
      <summary #summary class="vb-pill" tabindex="0" [class.vb-on]="marked()" [attr.title]="hint() || null">{{ label() }}@if (marked()) {<span class="sr-only">, {{ 'viewBar.menu.marked' | transloco }}</span>}</summary>
      <div class="vb-pop">
        <div class="vb-allnone">
          <button type="button" [attr.aria-label]="'viewBar.menu.allLabel' | transloco: { menu: label() }" (click)="showAll()">{{ 'viewBar.menu.all' | transloco }}</button>
          <button type="button" [attr.aria-label]="'viewBar.menu.noneLabel' | transloco: { menu: label() }" (click)="hideAll()">{{ 'viewBar.menu.none' | transloco }}</button>
        </div>
        <fieldset>
          <legend class="sr-only">{{ label() }}</legend>
          @for (e of listed(); track e.key) {
            <label class="vb-row"><input type="checkbox" [checked]="!hidden().has(e.key)" (change)="onCheck(e.key, $event)" /> <span class="vb-name">{{ e.label }}</span>&ngsp;<span class="vb-count">{{ e.count }}</span></label>
          }
        </fieldset>
        @if (unlisted() > 0) { <p class="vb-more">{{ unlisted() | plural:'viewBar.menu.notListed' }}</p> }
      </div>
    </details>
  `,
})
export class ViewBarMenuComponent {
  /** The menu's name, translated ("Entity types"). */
  readonly label = input.required<string>();
  /** Its purpose, translated, shown as the summary's title; '' for none. */
  readonly hint = input<string>('');
  readonly entries = input.required<readonly MenuEntry[]>();
  /** The names hidden now; the menu never changes this set. */
  readonly hidden = input.required<ReadonlySet<string>>();
  /** A new set of hidden names, on every change the reader makes. */
  readonly hiddenChange = output<ReadonlySet<string>>();

  protected readonly marked = computed(() => { const hidden = this.hidden(); return hidden.size > 0 && this.entries().some((e) => hidden.has(e.key)); });
  protected readonly listed = computed(() => this.entries().slice(0, MENU_LISTED_CAP));
  protected readonly unlisted = computed(() => Math.max(0, this.entries().length - MENU_LISTED_CAP));

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly details = viewChild.required<ElementRef<HTMLDetailsElement>>('details');
  private readonly summary = viewChild.required<ElementRef<HTMLElement>>('summary');
  private listening = false;
  private readonly pressedOutside = (e: Event): void => {
    if (e.target instanceof Node && this.host.nativeElement.contains(e.target)) return;
    this.close();
  };

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopListening());
  }

  protected onToggle(): void {
    const details = this.details().nativeElement;
    if (!details.open) { this.stopListening(); return; }
    this.startListening();
    // the reader lands in the list, so a checkbox's change keeps the focus inside the menu (R20)
    details.querySelector<HTMLInputElement>('.vb-row input')?.focus();
  }

  protected onKey(e: KeyboardEvent): void {
    if (e.key !== 'Escape' || !this.details().nativeElement.open) return;
    // the menu's Escape, not the page's: the pick under it stays (G4b)
    e.preventDefault();
    this.close();
    this.summary().nativeElement.focus();
  }

  /** The focus went to something outside the menu: it closes. A focus lost to nothing (a press on the list's own ground) keeps it open. */
  protected onFocusOut(e: FocusEvent): void {
    const to = e.relatedTarget;
    if (to instanceof Node && !this.host.nativeElement.contains(to)) this.close();
  }

  protected onCheck(key: string, e: Event): void {
    const next = new Set(this.hidden());
    if ((e.target as HTMLInputElement).checked) next.delete(key);
    else next.add(key);
    this.hiddenChange.emit(next);
  }

  /** Every entry shown; a hidden name the entries do not hold stays as it was. */
  protected showAll(): void {
    const next = new Set(this.hidden());
    for (const e of this.entries()) next.delete(e.key);
    this.hiddenChange.emit(next);
  }

  /** Every entry hidden, the unlisted ones too. */
  protected hideAll(): void {
    const next = new Set(this.hidden());
    for (const e of this.entries()) next.add(e.key);
    this.hiddenChange.emit(next);
  }

  private close(): void {
    this.details().nativeElement.open = false;
    this.stopListening();
  }

  private startListening(): void {
    if (this.listening) return;
    this.listening = true;
    document.addEventListener('pointerdown', this.pressedOutside);
  }

  private stopListening(): void {
    if (!this.listening) return;
    this.listening = false;
    document.removeEventListener('pointerdown', this.pressedOutside);
  }
}
