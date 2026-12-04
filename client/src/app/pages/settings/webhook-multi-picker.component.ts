import { ChangeDetectionStrategy, Component, computed, input, model, signal } from '@angular/core';
import { TranslocoPipe } from '@jsverse/transloco';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { PluralPipe } from '../../core/plural.pipe';

/** One choice of the picker: an id and the label a reader knows it by. */
export interface PickerOption { id: string; label: string }

/**
 * The searchable multi-picker of the webhook editor's "From where" (Q-149, mockup v9): the spaces or the networks a subscription is
 * limited to. Nothing picked means ALL, as the API stores it, and the box says so ("All spaces"); a pick shows as a chip with its
 * glyph (package for a space, link for a network, the app's own nav glyphs) and a remove button named for it in the reader's language.
 * The list filters by label or id as the reader types; Escape closes the list without closing the dialog around it.
 */
@Component({
  selector: 'app-webhook-multi-picker',
  standalone: true,
  imports: [TranslocoPipe, PhIconComponent, PluralPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .mp { position:relative; }
    .mp-box { width:100%; background:var(--bg-surface); border:1px solid var(--border); border-radius:var(--radius-md); padding:5px 30px 5px 7px; display:flex; flex-wrap:wrap; gap:5px; align-items:center; min-height:38px; cursor:pointer; position:relative; }
    .mp-box:hover { border-color:var(--text-muted); }
    .mp-box[aria-expanded=true] { border-color:var(--accent); }
    .mp-box::after { content:'▾'; position:absolute; right:10px; top:50%; transform:translateY(-50%); color:var(--text-muted); font-size:11px; }
    .mp-chip { display:inline-flex; align-items:center; gap:4px; font-size:12px; background:var(--bg-overlay); border:1px solid var(--border); border-radius:999px; padding:1px 4px 1px 9px; }
    .mp-chip.all { color:var(--text-secondary); padding-right:9px; }
    .mp-rm { background:none; border:0; color:var(--text-muted); cursor:pointer; padding:0 3px; border-radius:999px; display:inline-grid; place-items:center; }
    .mp-rm:hover { color:var(--text-primary); background:var(--bg-elevated); }
    .mp-pop { position:absolute; left:0; right:0; top:calc(100% + 4px); z-index:6; background:var(--bg-elevated); border:1px solid var(--border); border-radius:var(--radius-md); box-shadow:0 8px 24px rgba(0,0,0,.35); display:grid; }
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
    <div class="mp" [attr.data-testid]="'picker-' + kind()">
      <div class="mp-box" data-testid="picker-box" role="combobox" tabindex="0" aria-haspopup="listbox"
        [attr.aria-expanded]="open()" [attr.aria-labelledby]="labelledBy()" (click)="toggle()"
        (keydown.enter)="openList($event)" (keydown.space)="openList($event)" (keydown.arrowdown)="openList($event)">
        @if (picked().length === 0) {
          <span class="mp-chip all"><ph-icon [name]="glyph()" [size]="12"/>{{ allKey() | transloco }}</span>
        } @else {
          @for (o of picked(); track o.id) {
            <span class="mp-chip"><ph-icon [name]="glyph()" [size]="12"/>{{ o.label }}
              <button type="button" class="mp-rm" data-testid="picker-remove" [attr.aria-label]="'webhooks.picker.remove' | transloco: { name: o.label }"
                (click)="remove(o.id, $event)"><ph-icon name="x" [size]="11"/></button>
            </span>
          }
        }
      </div>
      @if (open()) {
        <div class="mp-pop" role="listbox" aria-multiselectable="true" (keydown.escape)="closeList($event)">
          <input type="search" [value]="query()" (input)="query.set($any($event.target).value)"
            [placeholder]="'webhooks.picker.search.' + kind() | transloco" [attr.aria-label]="'webhooks.picker.search.' + kind() | transloco" />
          <div class="mp-list">
            @if (!query()) {
              <label class="mp-opt every"><input type="checkbox" [checked]="selected().length === 0" (change)="selected.set([])" />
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

  protected openList(ev: Event): void {
    ev.preventDefault();
    this.open.set(true);
  }

  protected closeList(ev: Event): void {
    ev.stopPropagation();
    this.open.set(false);
    this.query.set('');
  }

  protected togglePick(id: string): void {
    const s = this.selected();
    this.selected.set(s.includes(id) ? s.filter(x => x !== id) : [...s, id]);
  }

  protected remove(id: string, ev: Event): void {
    ev.stopPropagation();
    this.selected.set(this.selected().filter(x => x !== id));
  }
}
