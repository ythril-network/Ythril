import { Component, Input, Output, EventEmitter, signal, ElementRef, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@jsverse/transloco';
import { PhIconComponent } from './ph-icon.component';

@Component({
  selector: 'app-tag-input',
  standalone: true,
  imports: [FormsModule, TranslocoPipe, PhIconComponent],
  template: `
    <div class="tag-input-wrap" (click)="focusInput()">
      @for (tag of value; track tag) {
        <span class="tag-pill">
          {{ tag }}
          <button type="button" class="tag-remove" (click)="remove(tag); $event.stopPropagation()" [attr.aria-label]="'tagInput.removeAriaLabel' | transloco: { name: tag }"><ph-icon name="x" [size]="12"/></button>
        </span>
      }
      <div class="tag-input-inner" style="position:relative; flex:1; min-width:80px;">
        <input #inp
          type="text"
          class="tag-text-input"
          [placeholder]="value.length ? '' : (placeholder | transloco)"
          [(ngModel)]="query"
          [name]="inputName"
          (input)="onInput()"
          (keydown)="onKey($event)"
          (focus)="open.set(true)"
          (blur)="onBlur()"
          autocomplete="off"
          role="combobox"
          aria-autocomplete="list"
          [attr.aria-expanded]="open() && filtered().length > 0"
          [attr.aria-controls]="listId"
          [attr.aria-activedescendant]="activeId()"
        />
        @if (open() && filtered().length) {
          <div class="tag-dropdown" role="listbox" [id]="listId">
            @for (s of filtered(); track s; let i = $index) {
              <!-- The mousedown only keeps the focus in the input, so the blur does not close the list before the click lands. -->
              <div class="tag-option" role="option" [id]="listId + '-' + i" [attr.aria-selected]="i === active()" [class.active]="i === active()"
                   (mousedown)="$event.preventDefault()" (click)="addTag(s)">{{ s }}</div>
            }
          </div>
        }
      </div>
    </div>
  `,
  styles: [`
    .tag-input-wrap {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 4px;
      min-height: 34px;
      padding: 4px 6px;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm, 4px);
      background: var(--bg-secondary);
      cursor: text;
    }
    .tag-input-wrap:focus-within {
      border-color: var(--accent);
    }
    .tag-pill {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      padding: 1px 6px 1px 8px;
      border-radius: 12px;
      background: var(--accent-dim);
      color: var(--accent);
      font-size: 11px;
      white-space: nowrap;
    }
    .tag-remove {
      padding: 0;
      border: none;
      background: none;
      color: var(--accent);
      cursor: pointer;
      font-size: 13px;
      line-height: 1;
      opacity: 0.7;
    }
    .tag-remove:hover { opacity: 1; }
    .tag-text-input {
      border: none;
      outline: none;
      background: transparent;
      color: var(--text);
      font-size: 12px;
      width: 100%;
      min-width: 60px;
      padding: 2px 0;
    }
    .tag-dropdown {
      position: absolute;
      top: calc(100% + 2px);
      left: 0;
      min-width: 160px;
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-md, 6px);
      box-shadow: var(--shadow-sm);
      z-index: 300;
      max-height: 180px;
      overflow-y: auto;
    }
    .tag-option {
      padding: 6px 12px;
      font-size: 12px;
      color: var(--text);
      cursor: pointer;
      border-bottom: 1px solid var(--border);
    }
    .tag-option:last-child { border-bottom: none; }
    .tag-option:hover, .tag-option.active { background: var(--bg-elevated); }
  `]
})
export class TagInputComponent {
  private static nextId = 0;
  /** Ties the input to its list for `aria-controls` and `aria-activedescendant`; two inputs on one page must not share it. */
  readonly listId = `tag-input-list-${TagInputComponent.nextId++}`;
  @Input() value: string[] = [];
  @Output() valueChange = new EventEmitter<string[]>();
  @Input() suggestions: string[] = [];
  @Input() placeholder = 'tagInput.placeholder';
  @Input() inputName = 'tagInput';

  @ViewChild('inp') inp!: ElementRef<HTMLInputElement>;

  query = '';
  open = signal(false);
  /** The suggestion the arrow keys are on, or -1 for none (Enter then takes the typed text). */
  active = signal(-1);

  /**
   * A method, not a `computed`: it reads the plain fields `query`, `value` and `suggestions`, so a `computed` over them had no signal to
   * depend on and kept the list of its first read.
   */
  filtered(): string[] {
    const q = this.query.toLowerCase().trim();
    return this.suggestions
      .filter(s => !this.value.includes(s) && (!q || s.toLowerCase().includes(q)))
      .slice(0, 8);
  }

  activeId(): string | null {
    return this.open() && this.active() >= 0 && this.active() < this.filtered().length ? `${this.listId}-${this.active()}` : null;
  }

  focusInput(): void {
    this.inp?.nativeElement.focus();
  }

  onInput(): void {
    this.open.set(true);
    this.active.set(-1);
  }

  onKey(e: KeyboardEvent): void {
    const options = this.filtered();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this.open()) { this.open.set(true); return; }
      this.active.update(a => (e.key === 'ArrowDown' ? Math.min(a + 1, options.length - 1) : Math.max(a - 1, -1)));
    } else if (e.key === 'Enter' && this.open() && this.active() >= 0 && this.active() < options.length) {
      e.preventDefault();
      this.addTag(options[this.active()]!);
    } else if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      const val = this.query.trim().replace(/,$/, '');
      if (val) this.addTag(val);
    } else if (e.key === 'Backspace' && !this.query && this.value.length) {
      this.remove(this.value[this.value.length - 1]);
    } else if (e.key === 'Escape') {
      this.open.set(false);
    }
  }

  onBlur(): void {
    // Commit any pending typed text on blur
    const val = this.query.trim().replace(/,$/, '');
    if (val) this.addTag(val);
    setTimeout(() => this.open.set(false), 150);
  }

  addTag(tag: string): void {
    const t = tag.trim();
    if (!t || this.value.includes(t)) { this.query = ''; return; }
    this.valueChange.emit([...this.value, t]);
    this.query = '';
    this.active.set(-1);
    this.open.set(false);
  }

  remove(tag: string): void {
    this.valueChange.emit(this.value.filter(t => t !== tag));
  }
}
