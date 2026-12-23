/**
 * EntitySearchComponent — shared entity search with name and semantic modes.
 *
 * Modes:
 *   bar    — Full search bar with A–Z / Semantic toggle. Emits `selected` when
 *            the user picks an entity from the dropdown. Used in the Entities
 *            tab to drive list filtering (parent controls actual load).
 *   picker — Compact inline picker for form fields (edge from/to, memory/chrono
 *            linkEntities). Emits `selected` on pick. Parent owns the display text.
 *
 * Inputs:
 *   spaceId      — Required. Which space to search in.
 *   mode         — 'bar' (default) or 'picker'.
 *   placeholder  — Input placeholder text.
 *   defaultMode  — 'name' (default) or 'semantic'.
 *   showModeToggle — show the A–Z/Semantic pill (default true; pickers always keep it).
 *   value        — Controlled display value (picker mode).
 *   debounceMs   — Debounce delay (default 280ms).
 *
 * Outputs:
 *   selected     — Emits the Entity the user clicked.
 *   queryChange  — Emits raw query string on every keystroke (bar mode —
 *                  parent uses this to trigger name-filter list reload).
 *   cleared      — Emits when the clear button is clicked (bar mode).
 */

import {
  Component,
  Input,
  Output,
  EventEmitter,
  OnInit,
  OnDestroy,
  OnChanges,
  SimpleChanges,
  signal,
  inject,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Subject, Subscription, of } from 'rxjs';
import { debounceTime, switchMap, catchError, map } from 'rxjs/operators';
import { Entity } from '../core/api.types';
import { BrainApi } from '../core/brain-api.service';
import { recordOf, interactiveRecallBody } from '../pages/brain/recall-hits';
import { TranslocoPipe } from '@jsverse/transloco';

@Component({
  selector: 'app-entity-search',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslocoPipe],
  styles: [`
    :host { display: block; position: relative; }

    .search-row {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    /* Visual spec kept in lockstep with the record tabs' plain search input
       (.content-header input[type=search] in brain-table.styles.ts) so the entities bar and the
       memories/edges/chrono/file-meta bars render identically. Only the layout props (flex/min-width)
       differ, because this component lives in a .search-row rather than as a display:contents child. */
    input[type="search"],
    input[type="text"] {
      flex: 1;
      min-width: 0;
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      color: var(--text-primary);
      padding: 5px 10px;
      font-size: 13px;
    }
    input:focus { outline: none; border-color: var(--accent); }

    /* pill group (reuse graph style) */
    .pill-group {
      display: flex;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      overflow: hidden;
      flex-shrink: 0;
    }
    .pill-group button {
      padding: 5px 10px;
      font-size: 11px;
      background: transparent;
      border: none;
      border-right: 1px solid var(--border);
      color: var(--text-secondary);
      cursor: pointer;
      white-space: nowrap;
    }
    .pill-group button:last-child { border-right: none; }
    .pill-group button.active {
      background: var(--accent-dim);
      color: var(--accent);
    }
    .pill-group button:hover:not(.active) { background: var(--bg-surface); }

    .btn-clear {
      padding: 5px 8px;
      font-size: 11px;
      background: transparent;
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      color: var(--text-muted);
      cursor: pointer;
      flex-shrink: 0;
    }
    .btn-clear:hover { color: var(--text-primary); border-color: var(--text-muted); }

    .dropdown {
      position: absolute;
      top: calc(100% + 4px);
      left: 0;
      right: 0;
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-md);
      z-index: 200;
      max-height: 260px;
      overflow-y: auto;
    }

    .dropdown-item {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding: 8px 12px;
      cursor: pointer;
      border-bottom: 1px solid var(--border);
    }
    .dropdown-item:last-child { border-bottom: none; }
    .dropdown-item:hover, .dropdown-item.active { background: var(--bg-elevated); }

    .item-name {
      font-size: 13px;
      font-weight: 500;
      color: var(--text-primary);
    }
    .item-meta {
      display: flex;
      gap: 6px;
      align-items: center;
    }
    .item-type {
      font-size: 10px;
      padding: 1px 5px;
      border-radius: 3px;
      background: var(--accent-dim);
      color: var(--accent);
      font-weight: 500;
    }
    .item-desc {
      font-size: 11px;
      color: var(--text-muted);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .item-id {
      font-size: 10px;
      color: var(--text-muted);
      font-family: var(--font-mono);
    }
    .item-score {
      font-size: 10px;
      color: var(--text-muted);
    }

    .dropdown-empty {
      padding: 12px;
      font-size: 12px;
      color: var(--text-muted);
      text-align: center;
    }

    .spinner-wrap {
      padding: 10px;
      display: flex;
      justify-content: center;
    }
    .spinner {
      width: 16px; height: 16px;
      border: 2px solid var(--border);
      border-top-color: var(--accent);
      border-radius: 50%;
      animation: spin 0.7s linear infinite;
    }
    @keyframes spin { to { transform: rotate(360deg); } }
  `],
  template: `
    <div class="search-row">
      <input
        [type]="mode === 'picker' ? 'text' : 'search'"
        [placeholder]="placeholder | transloco"
        [ngModel]="displayValue()"
        (ngModelChange)="onInput($event)"
        (focus)="open()"
        (blur)="schedulClose()"
        (keydown.arrowdown)="moveActive(1, $event)"
        (keydown.arrowup)="moveActive(-1, $event)"
        (keyup.enter)="selectActive()"
        role="combobox"
        aria-autocomplete="list"
        [attr.aria-expanded]="focused() && results().length > 0"
        [attr.aria-controls]="listId"
        [attr.aria-activedescendant]="activeId()"
        [attr.aria-label]="placeholder | transloco"
        autocomplete="off"
      />
      @if (mode !== 'bar' || showModeToggle) {
        <!-- The mousedown keeps the focus in the input, so the new mode's list shows under the words already typed. -->
        <div class="pill-group" [attr.title]="'common.searchMode.tooltip' | transloco">
          <button type="button" [class.active]="searchMode() === 'name'" [attr.aria-pressed]="searchMode() === 'name'" (mousedown)="$event.preventDefault()" (click)="setMode('name')">{{ 'common.sortAZ' | transloco }}</button>
          <button type="button" [class.active]="searchMode() === 'semantic'" [attr.aria-pressed]="searchMode() === 'semantic'" (mousedown)="$event.preventDefault()" (click)="setMode('semantic')">{{ 'entitySearch.semantic' | transloco }}</button>
        </div>
      }
      @if (mode === 'bar' && displayValue()) {
        <button type="button" class="btn-clear" (click)="clear()">{{ 'entitySearch.clearButton' | transloco }}</button>
      }
    </div>

    @if (focused() && (results().length > 0 || loading() || answered())) {
      <div class="dropdown" role="listbox" [id]="listId">
        @if (loading()) {
          <div class="spinner-wrap"><div class="spinner"></div></div>
        } @else if (results().length === 0) {
          <div class="dropdown-empty">{{ 'entitySearch.noResults' | transloco }}</div>
        } @else {
          @for (ent of results(); track ent._id; let i = $index) {
            <!-- The mousedown only keeps the focus in the input, so the blur does not close the list before the click lands. -->
            <div class="dropdown-item" role="option" [id]="listId + '-' + i" [attr.aria-selected]="i === active()" [class.active]="i === active()"
                 (mousedown)="$event.preventDefault()" (click)="pick(ent)">
              <span class="item-name">{{ ent.name }}</span>
              <div class="item-meta">
                @if (ent.type) { <span class="item-type">{{ ent.type }}</span> }
                @if (ent.description) { <span class="item-desc">{{ ent.description }}</span> }
              </div>
              @if (mode === 'bar') {
                <span class="item-id">{{ ent._id }}</span>
              }
            </div>
          }
        }
      </div>
    }
  `,
})
export class EntitySearchComponent implements OnInit, OnDestroy, OnChanges {
  @Input() spaceId = '';
  @Input() mode: 'bar' | 'picker' = 'bar';
  @Input() placeholder = 'entitySearch.defaultPlaceholder';
  @Input() defaultMode: 'name' | 'semantic' = 'name';
  /**
   * Show the A–Z / Semantic mode pill. Default true — pickers keep it (a search by name matters when
   * linking a known entity, e.g. "ADR002" among many, where semantic recall struggles). A `bar`-mode
   * consumer can pass false to become semantic-only (the entities tab, 2b-iii-c/d: its plain-text
   * lookup is the docked Name column freetext filter now). Ignored in `picker` mode — pickers always
   * keep the toggle.
   */
  @Input() showModeToggle = true;
  /** Controlled display value for picker mode (parent sets this after pick). */
  @Input() value = '';
  @Input() debounceMs = 280;

  @Output() selected = new EventEmitter<Entity>();
  @Output() queryChange = new EventEmitter<string>();
  @Output() cleared = new EventEmitter<void>();

  private brainApi = inject(BrainApi);

  searchMode = signal<'name' | 'semantic'>('semantic');
  results = signal<Entity[]>([]);
  focused = signal(false);
  loading = signal(false);
  /** The search for the words in the box was answered, so an empty list means "no match". False while typing and after a failed search. */
  answered = signal(false);
  /** The result the arrow keys are on, or -1 for none (Enter then takes the first). */
  active = signal(-1);

  private static nextId = 0;
  /** Ties the input to its list for `aria-controls` and `aria-activedescendant`; two searches on one page must not share it. */
  readonly listId = `entity-search-list-${EntitySearchComponent.nextId++}`;

  private query = signal('');
  private input$ = new Subject<string>();
  private subs = new Subscription();
  private closeTimer: ReturnType<typeof setTimeout> | null = null;

  displayValue(): string {
    // picker mode: prefer parent-controlled value (single-select), fall back to
    // internal query (multi-select where [value] is never bound) so the input
    // reflects what the user typed AND clears to '' after pick().
    if (this.mode === 'picker') return this.value || this.query();
    return this.query();
  }

  ngOnInit(): void {
    // The pill is hidden only for a bar with the toggle off — there the user can't switch modes, so
    // lock to semantic regardless of defaultMode. Pickers always keep the pill, so they honour
    // defaultMode ('name' by default).
    const pillHidden = this.mode === 'bar' && !this.showModeToggle;
    this.searchMode.set(pillHidden ? 'semantic' : this.defaultMode);

    this.subs.add(
      this.input$.pipe(
        // No `distinctUntilChanged`: the same words can have another answer, after a mode switch or a pick (Q-1066).
        debounceTime(this.debounceMs),
        switchMap(q => {
          if (!q.trim() || !this.spaceId) {
            this.loading.set(false);
            return of(null);
          }
          this.loading.set(true);
          if (this.searchMode() === 'semantic') {
            return this.brainApi.recallBrain(this.spaceId, interactiveRecallBody(q, 'entity', 10)).pipe(
              map(res => ({
                // The fields are the RECORD's, not the hit's (Q-87): read off the hit, every semantic result in the
                // Graph picker and every entity picker was a blank row with an undefined id. The record calls its type
                // `type`; `entityType` was the old flat shape's rename.
                entities: res.results
                  .filter(r => r.type === 'entity')
                  .map(recordOf)
                  .map(r => ({
                    _id: r['_id'] as string,
                    spaceId: this.spaceId,
                    name: (r['name'] as string) || '',
                    type: (r['type'] as string) || '',
                    description: r['description'] as string | undefined,
                    tags: (r['tags'] as string[]) ?? [],
                    properties: (r['properties'] as Record<string, string | number | boolean>) ?? {},
                    createdAt: r['createdAt'] as string,
                    updatedAt: r['createdAt'] as string,
                    seq: 0,
                  } as Entity)),
              })),
              catchError(() => of(null)),
            );
          }
          return this.brainApi.searchEntitiesByName(this.spaceId, q).pipe(catchError(() => of(null)));
        }),
      ).subscribe(res => {
        // The box can be emptied (a pick, the clear button) while its search is under way: that answer is no longer asked for.
        const wanted = this.query().trim() ? res : null;
        this.results.set(wanted?.entities ?? []);
        this.answered.set(wanted !== null);
        this.active.set(-1);
        this.loading.set(false);
      }),
    );
  }

  ngOnChanges(changes: SimpleChanges): void {
    // If spaceId changes (user switches space), clear stale results
    if (changes['spaceId'] && !changes['spaceId'].firstChange) {
      this.results.set([]);
      this.answered.set(false);
      this.query.set('');
    }
  }

  ngOnDestroy(): void {
    this.subs.unsubscribe();
    if (this.closeTimer) clearTimeout(this.closeTimer);
  }

  /** The person is in the box: its list may show, and a close still waiting from leaving the box is called off. */
  open(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = null;
    this.focused.set(true);
  }

  onInput(v: string): void {
    // A pick closes the list and leaves the focus in the box: no focus event comes, so typing opens the list again.
    this.open();
    this.query.set(v);
    this.answered.set(false);
    this.input$.next(v);
    this.queryChange.emit(v);
    // In semantic mode we always search regardless; in name mode the parent
    // may use queryChange to filter without needing a separate API call
    // (listEntities already does server-side name filtering).
    if (!v.trim()) {
      this.results.set([]);
      this.loading.set(false);
    }
  }

  setMode(m: 'name' | 'semantic'): void {
    this.searchMode.set(m);
    // Re-fire current query in new mode
    const q = this.query();
    if (q.trim()) this.input$.next(q);
  }

  moveActive(step: 1 | -1, e: Event): void {
    const count = this.results().length;
    if (!this.focused() || count === 0) return;
    e.preventDefault();
    this.active.update(a => (step === 1 ? Math.min(a + 1, count - 1) : Math.max(a - 1, -1)));
  }

  activeId(): string | null {
    return this.focused() && this.active() >= 0 && this.active() < this.results().length ? `${this.listId}-${this.active()}` : null;
  }

  /** Enter takes the option the arrow keys are on, else the first result. */
  selectActive(): void {
    const chosen = this.results()[Math.max(this.active(), 0)];
    if (chosen) this.pick(chosen);
  }

  pick(ent: Entity): void {
    this.selected.emit(ent);
    this.results.set([]);
    this.answered.set(false);
    this.active.set(-1);
    this.focused.set(false);
    if (this.mode === 'picker') {
      // Keep display value controlled by parent — clear internal query
      this.query.set('');
    } else {
      this.query.set(ent.name);
    }
  }

  clear(): void {
    this.query.set('');
    this.results.set([]);
    this.answered.set(false);
    this.cleared.emit();
    this.queryChange.emit('');
  }

  schedulClose(): void {
    if (this.closeTimer) clearTimeout(this.closeTimer);
    this.closeTimer = setTimeout(() => {
      this.focused.set(false);
      this.results.set([]);
      this.answered.set(false);
    }, 200);
  }
}
