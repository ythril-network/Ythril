import {
  afterNextRender,
  Component,
  ElementRef,
  EventEmitter,
  inject,
  Injector,
  Input,
  Output,
  signal,
  computed,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { throwError } from 'rxjs';
import { BrainApi } from '../core/brain-api.service';
import { KnowledgeType } from '../core/api.types';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { ModalDirective } from './modal.directive';
import { MAX_DELETE_FIELDS, saveWithRetype, isRetypeCancelled, RetypeBody } from '../pages/brain/retype-flow';
import { ActiveLanguage } from '../core/active-language';
import { formatList } from '../core/list-format';
import { removalOf } from '../core/removed-fields';
import type { RefusalSource, WireRow } from '../core/refusal-text';
import { refusalViewOf } from '../core/refusal-signals';
import { splitWriteWarnings } from '../core/write-warnings';
import { RetypeConfirmService } from '../core/retype-confirm.service';
import { holdUnsavedEdits } from '../core/unsaved-edits';
import { RefusalAlertComponent } from './refusal-alert.component';
import { WriteWarningsComponent } from './write-warnings.component';

type RecordType = KnowledgeType;

interface FieldEntry {
  key: string;
  value: unknown;
  kind: 'scalar' | 'object' | 'array';
}

interface StatusLine {
  key: string;
  type: 'success' | 'error';
  params: Record<string, unknown>;
}

/** The record a text holds: a JSON object. Null for half-typed text and for JSON that is something else (null, a list, a number). */
function recordIn(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

@Component({
  selector: 'app-entry-popup',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslocoPipe, ModalDirective, RefusalAlertComponent, WriteWarningsComponent],
  styles: [
    `
      .popup-backdrop {
        position: fixed;
        inset: 0;
        background: var(--bg-overlay);
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 1000;
      }

      .popup-modal {
        background: var(--bg-surface);
        border: 1px solid var(--border);
        border-radius: var(--radius-lg);
        width: 100%;
        max-width: 640px;
        max-height: 85vh;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
      }

      .popup-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 16px 20px;
        border-bottom: 1px solid var(--border);
      }

      .popup-header h2 {
        margin: 0;
        font-size: 1rem;
        font-weight: 600;
        color: var(--text-primary);
      }

      .popup-header .badge {
        font-size: 0.75rem;
      }

      .toggle-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 20px;
        border-bottom: 1px solid var(--border);
      }

      .toggle-row label {
        font-size: 0.8rem;
        color: var(--text-secondary);
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 4px;
      }

      .popup-body {
        padding: 16px 20px;
        flex: 1;
        overflow-y: auto;
      }

      /* ── Field grid ── */
      .field-grid {
        display: grid;
        grid-template-columns: minmax(100px, auto) 1fr;
        gap: 8px 12px;
        align-items: start;
      }

      .field-label {
        text-align: right;
        color: var(--text-muted);
        font-size: 0.8rem;
        padding-top: 6px;
        font-family: var(--font-mono);
        word-break: break-all;
      }

      .field-value input,
      .field-value textarea {
        width: 100%;
        box-sizing: border-box;
      }

      .field-value textarea {
        min-height: 60px;
        resize: vertical;
      }

      /* ── Sub-tables ── */
      .sub-section {
        grid-column: 1 / -1;
        margin: 8px 0;
      }

      .sub-section-title {
        font-family: var(--font-mono);
        color: var(--text-muted);
        font-size: 0.8rem;
        margin-bottom: 4px;
      }

      .sub-table {
        width: 100%;
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        background: var(--bg-elevated);
        border-collapse: collapse;
        font-size: 0.85rem;
      }

      .sub-table th,
      .sub-table td {
        padding: 4px 8px;
        border-bottom: 1px solid var(--border);
        text-align: left;
      }

      .sub-table th {
        color: var(--text-muted);
        font-weight: 500;
        font-size: 0.75rem;
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }

      .sub-table td {
        color: var(--text-secondary);
        font-family: var(--font-mono);
        font-size: 0.8rem;
        word-break: break-all;
      }

      .sub-table tr:last-child td {
        border-bottom: none;
      }

      /* ── Raw JSON ── */
      .raw-json {
        background: var(--bg-primary);
        border: 1px solid var(--border);
        border-radius: var(--radius-sm);
        padding: 12px;
        font-family: var(--font-mono);
        font-size: 0.8rem;
        color: var(--text-secondary);
        white-space: pre-wrap;
        word-break: break-all;
        overflow-x: auto;
        max-height: 60vh;
      }

      /* ── Footer ── */
      .popup-footer {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        gap: 8px;
        padding: 12px 20px;
        border-top: 1px solid var(--border);
      }

      .popup-footer .spacer {
        flex: 1;
      }

      /* ── Status messages ── */
      .status-msg {
        font-size: 0.8rem;
        padding: 6px 12px;
        border-radius: var(--radius-sm);
        margin-bottom: 12px;
      }

      .status-msg.success {
        background: var(--success-dim);
        color: var(--success);
      }

      .status-msg.error {
        background: var(--error-dim);
        color: var(--error);
      }
    `,
  ],
  template: `
    @if (record) {
      <div class="popup-backdrop">
        <div class="popup-modal" [appModal]="recordId() || ('entryPopup.defaultTitle' | transloco)" (dismiss)="requestClose()" (click)="$event.stopPropagation()">
          <!-- Header -->
          <div class="popup-header">
            <h2>
              {{ recordId() || ('entryPopup.defaultTitle' | transloco) }}
            </h2>
            <span class="badge">{{ recordType }}</span>
          </div>

          <!-- Raw JSON toggle -->
          <div class="toggle-row">
            <label>
              <input
                type="checkbox"
                [checked]="showRaw()"
                (change)="toggleRaw($any($event.target))"
              />
              {{ 'entryPopup.rawJson' | transloco }}
            </label>
          </div>

          <!-- Body -->
          <div class="popup-body">
            <!-- A refused save and a saved-with-warnings save are told the way the record tabs tell them: the shared alert (headline and
                 one row per thing wrong) and the shared notice that stays until dismissed or replaced by the next save's. -->
            <app-refusal-alert [view]="refusal()" idPrefix="entry-popup-refusal" />
            <app-write-warnings [warnings]="writeWarnings()" [truncated]="writeWarningsTruncated()" (dismissed)="dismissWriteWarnings()" />
            <!-- Tracked by the object, so the same sentence again is a new alert and is read aloud again. -->
            @for (s of status(); track s) {
              <div
                class="status-msg"
                id="entry-popup-status"
                [attr.role]="s.type === 'error' ? 'alert' : 'status'"
                [class.success]="s.type === 'success'"
                [class.error]="s.type === 'error'"
              >
                {{ s.key | transloco: s.params }}
              </div>
            }

            @if (showRaw()) {
              @if (canEdit) {
                <textarea
                  class="raw-json"
                  style="width: 100%; min-height: 300px; resize: vertical"
                  [attr.aria-label]="'entryPopup.rawJson' | transloco"
                  [attr.aria-describedby]="status().length ? 'entry-popup-status' : null"
                  [readOnly]="saving()"
                  [ngModel]="rawJson()"
                  (ngModelChange)="onRawJsonChange($event)"
                ></textarea>
              } @else {
                <pre class="raw-json">{{ rawJson() }}</pre>
              }
            } @else {
              <div class="field-grid">
                @for (field of fields(); track field.key) {
                  @if (field.kind === 'scalar') {
                    <div class="field-label">{{ field.key }}</div>
                    <div class="field-value">
                      @if (field.key === '_id') {
                        <input
                          type="text"
                          [ngModel]="stringify(field.value)"
                          disabled
                        />
                      } @else if (isBoolean(field.value)) {
                        <input
                          type="checkbox"
                          [ngModel]="!!field.value"
                          (ngModelChange)="onFieldChange(field.key, $event)"
                          [disabled]="!canEdit || saving()"
                        />
                      } @else if (isNumber(field.value)) {
                        <input
                          type="number"
                          [ngModel]="field.value"
                          (ngModelChange)="onFieldChange(field.key, $event)"
                          [disabled]="!canEdit || saving()"
                        />
                      } @else {
                        <input
                          type="text"
                          [ngModel]="stringify(field.value)"
                          (ngModelChange)="onFieldChange(field.key, $event)"
                          [disabled]="!canEdit || saving()"
                        />
                      }
                    </div>
                  } @else {
                    <div class="sub-section">
                      <div class="sub-section-title">{{ field.key }}</div>
                      @if (field.kind === 'object' && isObject(field.value)) {
                        <table class="sub-table">
                          <thead>
                            <tr>
                              <th>{{ 'entryPopup.key' | transloco }}</th>
                              <th>{{ 'propertiesEditor.valuePlaceholder' | transloco }}</th>
                            </tr>
                          </thead>
                          <tbody>
                            @for (
                              entry of objectEntries(field.value);
                              track entry[0]
                            ) {
                              <tr>
                                <td>{{ entry[0] }}</td>
                                <td>{{ entry[1] }}</td>
                              </tr>
                            }
                          </tbody>
                        </table>
                      }
                      @if (field.kind === 'array' && isArray(field.value)) {
                        <table class="sub-table">
                          <thead>
                            <tr>
                              <th>#</th>
                              <th>{{ 'entryPopup.value' | transloco }}</th>
                            </tr>
                          </thead>
                          <tbody>
                            @for (
                              item of asArray(field.value);
                              track $index
                            ) {
                              <tr>
                                <td>{{ $index }}</td>
                                <td>{{ stringify(item) }}</td>
                              </tr>
                            }
                          </tbody>
                        </table>
                      }
                    </div>
                  }
                }
              </div>
            }
          </div>

          <!-- Footer -->
          <div class="popup-footer">
            @if (saving()) {
              <span class="badge">{{ 'entryPopup.saving' | transloco }}</span>
            }
            <div class="spacer"></div>
            @if (canEdit) {
              <button class="btn btn-secondary btn-sm" [disabled]="saving()" (click)="validate()">
                {{ 'common.confirm' | transloco }}
              </button>
              <button class="btn btn-ghost btn-sm" [disabled]="saving()" (click)="undo()">
                {{ 'common.reset' | transloco }}
              </button>
              <button class="btn btn-sm" (click)="requestClose()">{{ 'common.cancel' | transloco }}</button>
              <button
                class="btn btn-primary btn-sm"
                (click)="save()"
                [disabled]="saving()"
              >
                {{ 'common.save' | transloco }}
              </button>
            } @else {
              <button class="btn btn-sm" (click)="requestClose()">{{ 'common.close' | transloco }}</button>
            }
          </div>
        </div>
      </div>
    }
  `,
})
export class EntryPopupComponent {
  private brainApi = inject(BrainApi);
  private retype = inject(RetypeConfirmService);
  private transloco = inject(TranslocoService);
  private readonly language = inject(ActiveLanguage).language;
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);

  @Input() record: Record<string, unknown> | null = null;
  @Input() recordType: RecordType = 'entity';
  @Input() spaceId = '';
  @Input() canEdit = false;

  @Output() closed = new EventEmitter<void>();
  /** A save that carried no warnings: the stored record, as the answer had it. The host may close the popup. */
  @Output() saved = new EventEmitter<Record<string, unknown>>();
  /**
   * A save the server stored and warned about (warn mode, or a violation a strict space does not block). Emitted INSTEAD of `saved`: the
   * record changed, but the popup is where the warnings are read, so a host that closes it on `saved` leaves it open on this.
   */
  @Output() savedWithWarnings = new EventEmitter<Record<string, unknown>>();

  showRaw = signal(false);
  saving = signal(false);
  /** The popup's own status line, or none: a translation key with its values, never a sentence written here. */
  readonly status = signal<readonly StatusLine[]>([]);
  /** The refused answer of the last save, as the request gave it; `refusal` is its words and rows. */
  private failure = signal<RefusalSource | null>(null);
  readonly refusal = refusalViewOf(this.transloco, this.failure, 'refusal.failed.save');
  /** The `warnings` of the last successful save, kept until the next save replaces them or the reader dismisses them. */
  readonly writeWarnings = signal<WireRow[]>([]);
  /** The server cut the warnings (`warningsTruncated`): the notice says rows were left out. */
  readonly writeWarningsTruncated = signal(false);

  /** Working copy that can be mutated by the user. */
  private draft = signal<Record<string, unknown>>({});

  /** The JSON as the person typed it, or null while it is the working copy's own: it is never written anew under their hands. */
  private readonly typed = signal<string | null>(null);
  /** The typed text is no record: the working copy is then an older one than the person sees, so nothing may be sent or shown from it. */
  private readonly unreadable = computed(() => { const text = this.typed(); return text !== null && recordIn(text) === null; });

  /** Snapshot of the record when it was last received/saved. */
  private snapshot = signal<Record<string, unknown>>({});

  // Dirty while the text is no record, or the working copy differs from the record as received or last saved (Reset and a save restore both).
  private readonly held = holdUnsavedEdits(() => !!this.record && (this.unreadable() || JSON.stringify(this.draft()) !== JSON.stringify(this.snapshot())));

  recordId = computed(() => {
    const id = this.draft()['_id'];
    return id != null ? String(id) : '';
  });

  rawJson = computed(() => this.typed() ?? JSON.stringify(this.draft(), null, 2));

  fields = computed<FieldEntry[]>(() => {
    const d = this.draft();
    const keys = Object.keys(d);

    // _id always first
    const sorted = keys.sort((a, b) => {
      if (a === '_id') return -1;
      if (b === '_id') return 1;
      return a.localeCompare(b);
    });

    return sorted.map((key) => {
      const value = d[key];
      let kind: FieldEntry['kind'] = 'scalar';
      if (Array.isArray(value)) {
        kind = 'array';
      } else if (value !== null && typeof value === 'object') {
        kind = 'object';
      }
      return { key, value, kind };
    });
  });

  /** React to input changes — reset draft + snapshot. */
  ngOnChanges(): void {
    if (this.record) {
      const copy = structuredClone(this.record);
      this.draft.set(copy);
      this.typed.set(null);
      this.snapshot.set(structuredClone(this.record));
      this.clearStatus();
      // A different record: what the last save warned about was about the one before it.
      this.dismissWriteWarnings();
    }
  }

  // ── Template helpers ──────────────────────────────────────────────────────

  stringify(v: unknown): string {
    if (v === null) return 'null';
    if (v === undefined) return '';
    return String(v);
  }

  isBoolean(v: unknown): v is boolean {
    return typeof v === 'boolean';
  }

  isNumber(v: unknown): v is number {
    return typeof v === 'number';
  }

  isObject(v: unknown): v is Record<string, unknown> {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  isArray(v: unknown): v is unknown[] {
    return Array.isArray(v);
  }

  asArray(v: unknown): unknown[] {
    return Array.isArray(v) ? v : [];
  }

  objectEntries(v: unknown): [string, unknown][] {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      return Object.entries(v as Record<string, unknown>);
    }
    return [];
  }

  // ── Field editing ─────────────────────────────────────────────────────────

  onFieldChange(key: string, value: unknown): void {
    this.draft.update((d) => ({ ...d, [key]: value }));
    this.clearStatus();
  }

  /** The text is kept as typed, also while it is no record; the working copy follows it whenever it is one. */
  onRawJsonChange(raw: string): void {
    this.typed.set(raw);
    const parsed = recordIn(raw);
    if (parsed) this.draft.set(parsed);
    this.clearStatus();
  }

  /** Text or form. Text that is no record stays on screen: the form could only show an older one, and the typed text would be lost. */
  toggleRaw(box: HTMLInputElement): void {
    if (this.unreadable()) {
      box.checked = true;
      this.say('entryPopup.invalidJson', 'error');
      return;
    }
    this.typed.set(null);
    this.showRaw.set(!this.showRaw());
  }

  // ── Actions ───────────────────────────────────────────────────────────────

  /** Says whether Save would send this, by the same check that Save makes. */
  validate(): void {
    const why = this.whatHoldsTheSave();
    if (why) this.say(why.key, 'error', why.params); else this.say('entryPopup.valid', 'success');
  }

  undo(): void {
    this.draft.set(structuredClone(this.snapshot()));
    this.typed.set(null);
    this.clearStatus();
  }

  /** Escape, Cancel and Close: close the pop-up, asking first while the working copy differs from the record. */
  requestClose(): void {
    void this.held.closeIfConfirmed(() => this.closed.emit());
  }

  save(): void {
    const why = this.whatHoldsTheSave();
    if (why) {
      this.say(why.key, 'error', why.params);
      return;
    }
    // The record as received, never the text, says which record this is.
    const id = String(this.snapshot()['_id']);

    this.saving.set(true);
    this.clearStatus();

    const body = this.buildPatchBody();
    // Through the retype flow like every other brain update: a strict space refuses a type change that leaves keys the new type does
    // not declare, and the way out (remove them with the change) is asked of the person, not decided here.
    const call = saveWithRetype(this.retype, b => this.getUpdateCall(id, b), body as Record<string, unknown> & RetypeBody, this.retypes(body),
      { stored: [] });

    call.subscribe({
      next: (result) => {
        this.saving.set(false);
        // The answer is the record AND the `warnings` it carried: the record is what the popup holds, the warnings are the notice's.
        // What the server says about an edge it normalised is no field of the record either.
        const { normalisedFrom: _note, ...answer } = result as Record<string, unknown>;
        const { record, warnings, truncated } = splitWriteWarnings(answer);
        this.snapshot.set(structuredClone(record));
        this.draft.set(structuredClone(record));
        this.typed.set(null);
        this.writeWarnings.set(warnings);
        this.writeWarningsTruncated.set(truncated);
        if (warnings.length) {
          // "Saved, with warnings" is the notice's sentence: a second "Saved" beside it would say the same thing twice.
          this.status.set([]);
          this.savedWithWarnings.emit(record);
        } else {
          this.say('entryPopup.saved', 'success');
          this.saved.emit(record);
        }
      },
      error: (err: unknown) => {
        this.saving.set(false);
        // Declining the removal sends nothing and changes nothing: the JSON is still in the editor.
        if (isRetypeCancelled(err)) return;
        this.failure.set((err ?? {}) as RefusalSource);
      },
    });
  }

  /** The reader closed the warnings notice. */
  dismissWriteWarnings(): void {
    this.writeWarnings.set([]);
    this.writeWarningsTruncated.set(false);
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /** Does this PATCH change the record's type (an edge's label, an entity's or memory's type, a chrono entry's type) from what was loaded? */
  private retypes(body: Record<string, unknown>): boolean {
    const was = this.snapshot();
    const key = this.recordType === 'edge' ? 'label' : 'type';
    return key in body && body[key] !== was[key];
  }

  /** What the person took out of the record, as the request has to say it. */
  private removal(): ReturnType<typeof removalOf> { return removalOf(this.recordType, this.snapshot(), this.draft()); }

  /**
   * Why nothing may be sent, or null. A half-typed text, because what it lacks would count as taken out; another `_id`, because the save would
   * go to another record; and a removal the server would not make, because the popup would say "Saved" over a value that is still stored.
   */
  private whatHoldsTheSave(): { key: string; params?: Record<string, unknown> } | null {
    const id = this.snapshot()['_id'];
    if (id == null || id === '') return { key: 'entryPopup.noId' };
    if (this.unreadable()) return { key: 'entryPopup.invalidJson' };
    if (this.draft()['_id'] !== id) return { key: 'entryPopup.idFixed' };
    const { impossible, deleteFields } = this.removal();
    if (impossible.length) return { key: 'entryPopup.cannotRemove', params: { names: formatList(impossible, this.language()) } };
    if (deleteFields.length > MAX_DELETE_FIELDS) {
      return { key: 'entryPopup.tooManyRemovals', params: { max: MAX_DELETE_FIELDS, count: deleteFields.length } };
    }
    return null;
  }

  /**
   * What the editor changed or took out, and nothing else: a key the loaded record carries with the same value is not sent. A record as the server
   * answers it holds fields no update takes (its space, author, stamps, seq); sent back untouched, each was answered "unknown field —
   * ignored" beside the warning that was about the edit. A key the person added or changed is sent, so the server still says what it
   * does not take.
   */
  private buildPatchBody(): Record<string, unknown> {
    const was = this.snapshot();
    const { cleared, deleteFields } = this.removal();
    const body: Record<string, unknown> = { ...cleared, ...(deleteFields.length ? { deleteFields } : {}) };
    for (const [key, value] of Object.entries(this.draft())) {
      if (key === '_id' || deleteFields.includes(key)) continue;
      if (Object.hasOwn(was, key) && JSON.stringify(value) === JSON.stringify(was[key])) continue;
      body[key] = value;
    }
    return body;
  }

  private getUpdateCall(
    id: string,
    body: Record<string, unknown>,
  ): import('rxjs').Observable<unknown> {
    const b = body as any;
    switch (this.recordType) {
      case 'entity':
        return this.brainApi.updateEntity(this.spaceId, id, b);
      case 'edge':
        return this.brainApi.updateEdge(this.spaceId, id, b);
      case 'fact':
        return this.brainApi.updateFact(this.spaceId, id, b);
      case 'chrono':
        return this.brainApi.updateChrono(this.spaceId, id, b);
      default: {
        const _exhaustive: never = this.recordType;
        return throwError(() => new Error(`Unknown record type: ${_exhaustive}`));
      }
    }
  }

  /** The popup's own status line, by its translation key; it clears the refusal of an earlier save, which no longer describes the editor. */
  private say(key: string, type: 'success' | 'error', params: Record<string, unknown> = {}): void {
    this.failure.set(null);
    this.status.set([{ key, type, params }]);
    // The line stands above a long text, so it may be out of sight. jsdom has no `scrollIntoView`.
    afterNextRender(() => this.host.nativeElement.querySelector('.status-msg')?.scrollIntoView?.({ block: 'nearest' }), { injector: this.injector });
  }

  private clearStatus(): void {
    this.status.set([]);
    this.failure.set(null);
  }
}
