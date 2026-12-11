import { ChangeDetectionStrategy, Component, ElementRef, input, output, viewChild } from '@angular/core';

/** The most characters the search field takes (the user-quantities-capped check: every input is capped). */
export const SEARCH_MAX_CHARS = 200;

let searchSeq = 0;

/**
 * The shared view bar's search field (bundle-441, design 4.2; guard G4): the Graph tab's record search, and bundle-431's Data model search.
 *
 * It is a `type="search"` input (which carries the searchbox role, so none is written), named and placeholdered by its label, capped at
 * `maxLength`, and described by its count only while there is one. Typing emits `valueChange`; Enter emits `enter`; the down and up arrows
 * emit `step` (1 and -1), for a host that moves through its hits.
 *
 * ## What it prevents
 *
 * - An Escape that clears the search and also the host's pick (G4): with text in the field Escape is the field's own: it empties the field,
 *   emits '' and is marked handled (default prevented), so a document listener that checks `defaultPrevented` leaves it alone. With an empty
 *   field Escape is left to the page, which may move the focus on.
 * - A description pointing at nothing: `aria-describedby` is set only while a count is shown.
 * - A count or a note a screen reader never hears change: both are said by one status element that is there from the start, so a first count
 *   or note is said as a change of its text and not lost as an element created with its text in it (bundle-431, design 9.3), on both tabs.
 */
@Component({
  selector: 'app-view-bar-search',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    /* the row wraps: a note takes a line below the field and never narrows it (drive of 2026-12-11) */
    :host { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; width: 100%; position: relative; }
    .vb-field {
      flex: 1 1 100px;
      min-width: 100px;
      min-height: 24px;
      box-sizing: border-box;
      font: inherit;
      font-size: 12.5px;
      color: var(--text-primary);
      background: var(--bg-elevated);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 6px 10px;
    }
    .vb-field::placeholder { color: var(--text-muted); }
    .vb-field:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
    .vb-status { flex: none; font-size: 11.5px; color: var(--text-muted); font-variant-numeric: tabular-nums; white-space: nowrap; }
    /* said nothing: it takes no room, not even the host's gap before it */
    .vb-status-empty { margin-left: -6px; }
    /* a note is a sentence: it takes the line below the field and wraps its words inside the box */
    .vb-status-note { flex: 1 1 100%; white-space: normal; overflow-wrap: anywhere; }
    @media (forced-colors: active) { .vb-field { border-color: FieldText; } .vb-field:focus-visible { outline-color: Highlight; } }
  `],
  template: `
    <input #field type="search" class="vb-field" [attr.aria-label]="label()" [attr.placeholder]="label()" [attr.maxlength]="maxLength()"
      [value]="value()" [attr.aria-describedby]="count() ? countId : null" (input)="valueChange.emit(field.value)" (keydown)="onKey($event)" />
    <ng-content select="[vbSearchMode]" />
    <!-- one status from the start: a status that is created with its text in it is not said, one whose text changes is -->
    <span class="vb-status" role="status" [id]="countId" [class.vb-status-empty]="!count() && !note()" [class.vb-status-note]="!!note()">
      @if (count(); as c) { <span class="vb-count">{{ c }}</span> }
      @if (note(); as n) { <span class="vb-note">{{ n }}</span> }
    </span>
  `,
})
export class ViewBarSearchComponent {
  /** The field's accessible name and placeholder, translated. */
  readonly label = input.required<string>();
  /** The text the field shows. */
  readonly value = input<string>('');
  /** The count, already worded ("12 matches"); null shows none. */
  readonly count = input<string | null>(null);
  /** A short note beside the field (431: why a pattern is refused), said as a status; null shows none. */
  readonly note = input<string | null>(null);
  readonly maxLength = input<number>(SEARCH_MAX_CHARS);
  /** The up and down arrows step through the host's matches (`step`); off, they keep their own meaning in the field (review-b 9). */
  readonly stepping = input<boolean>(false);
  readonly valueChange = output<string>();
  readonly enter = output<void>();
  readonly step = output<1 | -1>();

  protected readonly countId = `vb-search-count-${++searchSeq}`;
  private readonly field = viewChild.required<ElementRef<HTMLInputElement>>('field');

  /** Put the focus in the field ("/" on the Graph tab). */
  focus(): void { this.field().nativeElement.focus(); }

  /** The text in the field now, which may be ahead of `value` while the host waits to run it. */
  text(): string { return this.field().nativeElement.value; }

  protected onKey(e: KeyboardEvent): void {
    const field = this.field().nativeElement;
    if (e.key === 'Escape') {
      // an empty field's Escape is the page's; one with text is the field's own (G4)
      if (field.value === '') return;
      e.preventDefault();
      field.value = '';
      this.valueChange.emit('');
    } else if (e.key === 'Enter') {
      this.enter.emit();
    } else if (this.stepping() && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      this.step.emit(e.key === 'ArrowDown' ? 1 : -1);
    }
  }
}
