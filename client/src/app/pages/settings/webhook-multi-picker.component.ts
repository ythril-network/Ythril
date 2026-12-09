import { ChangeDetectionStrategy, Component, computed, input, model, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { PILL_CHIP_STYLES } from '../../shared/chip.styles';
import { PluralPipe } from '../../core/plural.pipe';

/** One choice of the picker: an id and the label a reader knows it by. */
export interface PickerOption { id: string; label: string }

/**
 * The searchable multi-picker of the webhook editor's "From where" (Q-149, mockup v9): the spaces or the networks a subscription is
 * limited to. Nothing picked means ALL, as the API stores it, and the box says so ("All spaces"); a pick shows as a chip with its
 * glyph (package for a space, link for a network, the app's own nav glyphs) and a remove button named for it in the reader's language.
 * The list filters by label or id as the reader types. Keys: Enter, Space or the down arrow on the box opens the list, while the same
 * keys on a chip's remove button stay that button's; Escape with the list open closes the list and goes no further, so the dialog around
 * it stays (with the list closed Escape goes on and closes the dialog). The popup holds a search box and checkboxes, so it is a dialog
 * with a name, not a listbox.
 */
@Component({
  selector: 'app-webhook-multi-picker',
  standalone: true,
  imports: [TranslocoPipe, PhIconComponent, PluralPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [PILL_CHIP_STYLES, `
    .mp { position:relative; }
    .mp-box { width:100%; background:var(--bg-surface); border:1px solid var(--border); border-radius:var(--radius-md); padding:5px 30px 5px 7px; display:flex; flex-wrap:wrap; gap:5px; align-items:center; min-height:38px; cursor:pointer; position:relative; }
    .mp-box:hover { border-color:var(--text-muted); }
    .mp-box[aria-expanded=true] { border-color:var(--accent); }
    .mp-box::after { content:'▾'; content:'▾' / ''; position:absolute; right:10px; top:50%; transform:translateY(-50%); color:var(--text-muted); font-size:11px; }
    .mp-box .chip-pill { font-size:12px; padding:1px 4px 1px 9px; }
    .mp-box .chip-pill.all { padding-right:9px; }
    .mp-pop { position:absolute; left:0; right:0; top:calc(100% + 4px); z-index:6; background:var(--bg-elevated); border:1px solid var(--border); border-radius:var(--radius-md); box-shadow:var(--shadow-lg); display:grid; }
    .mp-pop input[type=search] { margin:8px; width:calc(100% - 16px); }
    .mp-list { max-height:250px; overflow-y:auto; padding:0 4px 4px; display:grid; gap:1px; }
    .mp-opt { display:grid; grid-template-columns:18px 1fr; gap:1px 10px; align-items:start; padding:7px 8px; border-radius:var(--radius-sm); cursor:pointer; font-size:13px; }
    .mp-opt:hover { background:var(--bg-overlay); }
    .mp-opt .meta { grid-column:2; font-size:11px; color:var(--text-muted); font-family:var(--font-mono); }
    .mp-opt.every { border-bottom:1px solid var(--border-muted); }
    .mp-empty { padding:10px 12px; font-size:12px; color:var(--text-muted); }
    .mp-foot { display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 10px; border-top:1px solid var(--border-muted); font-size:12px; color:var(--text-muted); }
  `],
  template: `
    <div class="mp" [attr.data-testid]="'picker-' + kind()" (keydown.escape)="onEscape($event)">
      <div class="mp-box" data-testid="picker-box" role="combobox" tabindex="0" aria-haspopup="dialog"
        [attr.aria-expanded]="open()" [attr.aria-labelledby]="labelledBy()" (click)="toggle()"
        (keydown.enter)="openList($event)" (keydown.space)="openList($event)" (keydown.arrowdown)="openList($event)">
        @if (picked().length === 0) {
          <span class="chip-pill all"><ph-icon [name]="glyph()" [size]="12"/>{{ allKey() | transloco }}</span>
        } @else {
          @for (o of picked(); track o.id) {
            <span class="chip-pill"><ph-icon [name]="glyph()" [size]="12"/>{{ o.label }}
              <button type="button" class="chip-pill-rm" data-testid="picker-remove" [attr.aria-label]="'webhooks.picker.remove' | transloco: { name: o.label }"
                (click)="remove(o.id, $event)"><ph-icon name="x" [size]="11"/></button>
            </span>
          }
        }
      </div>
      @if (open()) {
        <div class="mp-pop" role="dialog" [attr.aria-label]="'webhooks.picker.popup.' + kind() | transloco">
          <input type="search" [value]="query()" (input)="query.set($any($event.target).value)"
            [placeholder]="'webhooks.picker.search.' + kind() | transloco" [attr.aria-label]="'webhooks.picker.search.' + kind() | transloco" />
          <div class="mp-list">
            @if (!query()) {
              <label class="mp-opt every"><input type="checkbox" [checked]="selected().length === 0" (change)="pickAll($event)" />
                <span>{{ allKey() | transloco }}</span></label>
            }
            @for (o of shown(); track o.id) {
              <label class="mp-opt"><input type="checkbox" [attr.data-pick]="o.id" [checked]="selected().includes(o.id)" (change)="togglePick(o.id)" />
                <span>{{ o.label }}</span><span class="meta">{{ o.id }}</span></label>
            }
            @if (shown().length === 0) { <div class="mp-empty">{{ 'webhooks.picker.noMatch' | transloco }}</div> }
          </div>
          <div class="mp-foot">
            <span>@if (selected().length) { {{ selected().length | plural:'webhooks.selected' }} } @else { {{ allKey() | transloco }} }</span>
            <button type="button" class="btn btn-secondary btn-sm" (click)="closeList($event)">{{ 'webhooks.picker.done' | transloco }}</button>
          </div>
        </div>
      }
    </div>
  `,
})
export class WebhookMultiPickerComponent {
  /** `spaces` or `networks`: the words, the glyph and the test ids follow it. */
  readonly kind = input.required<'spaces' | 'networks'>();
  readonly options = input<PickerOption[]>([]);
  /** The picked ids; empty means all. */
  readonly selected = model<string[]>([]);
  /** The id of the element that names the picker. */
  readonly labelledBy = input<string>('');

  protected readonly open = signal(false);
  protected readonly query = signal('');
  protected readonly glyph = computed(() => (this.kind() === 'spaces' ? 'package' : 'link'));
  protected readonly allKey = computed(() => (this.kind() === 'spaces' ? 'webhooks.picker.allSpaces' : 'webhooks.picker.allNetworks'));

  /** The picked ids with their labels; an id the instance no longer lists (a network it left) shows as itself. */
  protected readonly picked = computed(() => this.selected().map(id => this.options().find(o => o.id === id) ?? { id, label: id }));

  protected readonly shown = computed(() => {
    const q = this.query().trim().toLowerCase();
    return this.options().filter(o => !q || o.label.toLowerCase().includes(q) || o.id.toLowerCase().includes(q));
  });

  protected toggle(): void {
    this.open.set(!this.open());
    this.query.set('');
  }

  /** Enter, Space or the down arrow on the box itself opens the list; on a chip's remove button the key stays that button's. */
  protected openList(ev: Event): void {
    if (ev.target !== ev.currentTarget) return;
    ev.preventDefault();
    this.open.set(true);
  }

  protected closeList(ev: Event): void {
    ev.stopPropagation();
    this.open.set(false);
    this.query.set('');
  }

  /** Escape closes an open list and stops there; with the list closed the key goes on to the dialog around the picker. */
  protected onEscape(ev: Event): void {
    if (this.open()) this.closeList(ev);
  }

  protected togglePick(id: string): void {
    const s = this.selected();
    this.selected.set(s.includes(id) ? s.filter(x => x !== id) : [...s, id]);
  }

  /** The "all" box: picking it clears the picks, and it stays ticked while nothing is picked (a click on it then changes nothing). */
  protected pickAll(ev: Event): void {
    this.selected.set([]);
    (ev.target as HTMLInputElement).checked = true;
  }

  protected remove(id: string, ev: Event): void {
    ev.stopPropagation();
    this.selected.set(this.selected().filter(x => x !== id));
  }
}
