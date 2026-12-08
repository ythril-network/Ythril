import { ChangeDetectionStrategy, Component, ElementRef, OnInit, afterRenderEffect, computed, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { TranslocoPipe } from '@jsverse/transloco';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { ModalDirective } from '../../shared/modal.directive';
import { HelpToggleComponent } from '../../shared/help-toggle.component';
import { holdUnsavedEdits } from '../../core/unsaved-edits';
import { PluralPipe } from '../../core/plural.pipe';
import { showAndFocus } from '../../core/scroll-in-container';
import { DIALOG_STYLES } from './dialog.styles';
import type { WebhookCatalogue, WebhookSubscription, WebhookUpsert } from '../../core/webhook.types';
import { WebhookMultiPickerComponent, type PickerOption } from './webhook-multi-picker.component';
import {
  NEEDS_ATTENTION, eventsToSend, formOf, formSnapshot, presetEvents, presetOf, type EventPreset, type WebhookForm,
} from './webhook-view';

/** What the editor hands its page to send: the subscription's id (null for a new one) and the body. */
export interface WebhookSave { id: string | null; body: WebhookUpsert }

/**
 * The create and edit dialog of a webhook (Q-149, mockup v9), in the mockup's order: the endpoint (URL and signing secret side by side,
 * the secret's hint in its label, the details behind the help toggle), from where (the spaces and networks pickers, empty = all), and
 * what (presets that tick the events, the catalogue's groups beside its events, each event by its name, kind and description in the
 * reader's language). It holds its own draft: Escape, the X and Cancel ask before an edited form is discarded.
 */
@Component({
  selector: 'app-webhook-editor',
  standalone: true,
  imports: [FormsModule, TranslocoPipe, PluralPipe, PhIconComponent, ModalDirective, HelpToggleComponent, WebhookMultiPickerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [DIALOG_STYLES, `
    :host { --dialog-max-width:900px; }
    .head { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; margin-bottom:6px; }
    .section { display:grid; gap:10px; padding:16px 0; border-top:1px solid var(--border-muted); }
    .section:first-of-type { border-top:0; padding-top:10px; }
    .st { font-size:13px; font-weight:600; display:flex; align-items:center; gap:6px; flex-wrap:wrap; }
    .grid2 { display:grid; grid-template-columns:repeat(auto-fit, minmax(250px, 1fr)); gap:12px; align-items:end; }
    .field { display:grid; gap:5px; align-content:end; }
    .field > label, .lbl { font-size:12px; color:var(--text-secondary); }
    .presets { display:flex; flex-wrap:wrap; gap:8px; align-items:center; }
    .preset { display:inline-flex; align-items:center; gap:8px; font:500 13px var(--font); padding:6px 12px; border-radius:var(--radius-md); border:1px solid var(--border); background:var(--bg-surface); color:var(--text-primary); cursor:pointer; }
    .preset .c { font:11px var(--font-mono); color:var(--text-muted); }
    .preset[aria-pressed=true] { border-color:var(--accent); }
    .split { display:grid; grid-template-columns:210px 1fr; border:1px solid var(--border); border-radius:var(--radius-md); min-height:300px; }
    .nav { border-right:1px solid var(--border); padding:6px; display:grid; align-content:start; gap:2px; }
    .nav button { display:flex; justify-content:space-between; gap:8px; align-items:center; text-align:left; background:none; border:0; color:var(--text-secondary); font:13px var(--font); padding:8px 10px; border-radius:var(--radius-sm); cursor:pointer; }
    .nav button[aria-current=true] { background:var(--bg-surface); color:var(--text-primary); }
    .nav .n { font:11px var(--font-mono); color:var(--text-muted); }
    .pane { position:relative; padding:6px; overflow-y:auto; max-height:420px; }
    .grp-head { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 8px 2px; font-size:13px; font-weight:600; }
    .grp-head .sub { font-size:12px; color:var(--text-muted); font-weight:400; }
    .link-btn { background:none; border:0; color:var(--accent); font:12px var(--font); cursor:pointer; padding:2px 4px; }
    .ev { display:grid; grid-template-columns:18px 1fr auto; gap:2px 10px; align-items:start; padding:7px 8px; border-radius:var(--radius-sm); cursor:pointer; }
    .ev:hover { background:var(--bg-surface); }
    .ev .name { font-size:13px; font-weight:500; }
    .ev .desc { grid-column:2; font-size:12px; color:var(--text-secondary); }
    .ev .id { grid-column:2; font:11px var(--font-mono); color:var(--text-muted); }
    .kind { font-size:11px; font-weight:500; padding:1px 7px; border-radius:999px; white-space:nowrap; color:var(--text-muted); border:1px solid var(--border); }
    .kind.att { color:var(--warning); border-color:var(--warning); }
    .actions { display:flex; gap:8px; justify-content:flex-end; align-items:center; flex-wrap:wrap; padding-top:16px; border-top:1px solid var(--border-muted); }
    .summary { margin-right:auto; font-size:12px; color:var(--text-secondary); }
    @media (max-width: 640px) { .split { grid-template-columns:1fr; } .nav { border-right:0; border-bottom:1px solid var(--border); } }
  `],
  template: `
    <div class="dialog-backdrop">
      <div class="dialog" data-testid="webhook-editor" [appModal]="(form.id ? 'webhooks.dialog.editTitle' : 'webhooks.dialog.createTitle') | transloco"
        (dismiss)="requestClose()" (click)="$event.stopPropagation()">
        <div class="head">
          <div class="card-title">{{ (form.id ? 'webhooks.dialog.editTitle' : 'webhooks.dialog.createTitle') | transloco }}</div>
          <button class="icon-btn" type="button" [attr.aria-label]="'common.close' | transloco" (click)="requestClose()"><ph-icon name="x" [size]="16"/></button>
        </div>

        @if (error() || localError()) { <div class="alert alert-error" role="alert" tabindex="-1" data-testid="webhook-refusal">{{ error() || (localError() | transloco) }}</div> }

        <div class="section">
          <div class="st">{{ 'webhooks.editor.endpoint' | transloco }}
            <app-help-toggle label="webhooks.editor.endpointHelpLabel">{{ 'webhooks.editor.endpointHelp' | transloco }}</app-help-toggle>
          </div>
          <div class="grid2">
            <div class="field">
              <label for="wh-url">{{ 'webhooks.field.url' | transloco }}</label>
              <input id="wh-url" data-testid="webhook-url" type="url" [(ngModel)]="form.url" placeholder="https://example.com/hook" />
            </div>
            <div class="field">
              <label for="wh-secret">{{ (form.id ? 'webhooks.field.secretKeepLabel' : 'webhooks.field.secretNewLabel') | transloco }}</label>
              <input id="wh-secret" data-testid="webhook-secret" type="password" [(ngModel)]="form.secret" autocomplete="new-password"
                [placeholder]="'webhooks.field.secretPlaceholder' | transloco" />
            </div>
          </div>
          <label style="display:flex;align-items:center;gap:6px;font-size:13px;">
            <input type="checkbox" [(ngModel)]="form.enabled" /> {{ 'webhooks.field.enabled' | transloco }}
          </label>
        </div>

        <div class="section">
          <div class="st">{{ 'webhooks.editor.fromWhere' | transloco }}
            <app-help-toggle label="webhooks.editor.fromWhereHelpLabel">{{ 'webhooks.editor.fromWhereHelp' | transloco }}</app-help-toggle>
          </div>
          <div class="grid2">
            <div class="field"><span class="lbl" id="wh-lbl-spaces">{{ 'webhooks.editor.spaces' | transloco }}</span>
              <app-webhook-multi-picker kind="spaces" labelledBy="wh-lbl-spaces" [options]="spaces()" [selected]="pickedSpaces()" (selectedChange)="pickedSpaces.set($event)"/></div>
            <div class="field"><span class="lbl" id="wh-lbl-networks">{{ 'webhooks.editor.networks' | transloco }}</span>
              <app-webhook-multi-picker kind="networks" labelledBy="wh-lbl-networks" [options]="networks()" [selected]="pickedNetworks()" (selectedChange)="pickedNetworks.set($event)"/></div>
          </div>
        </div>

        <div class="section">
          <div class="st">{{ 'webhooks.editor.what' | transloco }}</div>
          <div class="presets">
            <button type="button" class="preset" data-testid="preset-all" [attr.aria-pressed]="preset() === 'all'" (click)="applyPreset('all')">
              {{ 'webhooks.preset.all' | transloco }} <span class="c">{{ catalogue().events.length }}</span></button>
            <button type="button" class="preset" data-testid="preset-attention" [attr.aria-pressed]="preset() === 'attention'" (click)="applyPreset('attention')">
              {{ 'webhooks.preset.attention' | transloco }} <span class="c">{{ attentionCount() }}</span></button>
            <button type="button" class="preset" data-testid="preset-clear" [attr.aria-pressed]="preset() === 'clear'" (click)="applyPreset('clear')">
              {{ 'webhooks.preset.clear' | transloco }}</button>
          </div>
          <div class="split">
            <div class="nav">
              @for (g of groups(); track g.id) {
                <button type="button" [attr.aria-current]="g.id === currentGroup()" (click)="showGroup(g.id)">
                  <span>{{ 'webhooks.eventGroup.' + g.id | transloco }}</span><span class="n">{{ g.on }}/{{ g.events.length }}</span></button>
              }
            </div>
            <div class="pane">
              @for (g of groups(); track g.id) {
                <div [attr.data-group]="g.id">
                  <div class="grp-head"><span>{{ 'webhooks.eventGroup.' + g.id | transloco }} <span class="sub">{{ g.on }}/{{ g.events.length }}</span></span>
                    <button type="button" class="link-btn" data-testid="group-toggle" (click)="toggleGroup(g.id)"
                      [attr.aria-label]="(g.on === g.events.length ? 'webhooks.editor.clearGroupOf' : 'webhooks.editor.selectGroupOf') | transloco: { group: ('webhooks.eventGroup.' + g.id | transloco) }">{{ (g.on === g.events.length ? 'webhooks.editor.clearGroup' : 'webhooks.editor.selectGroup') | transloco }}</button></div>
                  @for (e of g.events; track e.id) {
                    <label class="ev">
                      <input type="checkbox" data-testid="event-check" [attr.data-event]="e.id" [checked]="ticked().has(e.id)" (change)="toggleEvent(e.id)" />
                      <span class="name">{{ 'webhooks.eventName.' + e.id | transloco }}</span>
                      <span class="kind" [class.att]="e.kind === attentionKind">{{ 'webhooks.eventKind.' + e.kind | transloco }}</span>
                      <span class="desc">{{ 'webhooks.eventDesc.' + e.id | transloco }}</span>
                      <span class="id">{{ e.id }}</span>
                    </label>
                  }
                </div>
              }
            </div>
          </div>
        </div>

        <div class="actions">
          <span class="summary">{{ catalogue().events.length | plural:'webhooks.editor.summary':{ on: ticked().size } }}</span>
          <button class="btn btn-secondary btn-sm" type="button" (click)="requestClose()">{{ 'common.cancel' | transloco }}</button>
          <button class="btn btn-primary" type="button" data-testid="webhook-save" (click)="submit()" [disabled]="saving()">
            @if (saving()) { <span class="spinner" style="width:12px;height:12px;border-width:2px;"></span> }
            {{ (form.id ? 'common.save' : 'webhooks.dialog.createButton') | transloco }}
          </button>
        </div>
      </div>
    </div>
  `,
})
export class WebhookEditorComponent implements OnInit {
  /** The subscription to edit, or null to create one. Read once, when the dialog opens. */
  readonly webhook = input<WebhookSubscription | null>(null);
  readonly catalogue = input.required<WebhookCatalogue>();
  readonly spaces = input<PickerOption[]>([]);
  readonly networks = input<PickerOption[]>([]);
  readonly saving = input(false);
  /** The page's refusal of the last save, as text. */
  readonly error = input('');
  readonly save = output<WebhookSave>();
  readonly closed = output<void>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  protected readonly attentionKind = NEEDS_ATTENTION;
  protected form: WebhookForm = { id: null, url: '', secret: '', enabled: true, events: new Set(), spaces: [], networks: [] };
  protected readonly ticked = signal<ReadonlySet<string>>(new Set());
  protected readonly pickedSpaces = signal<string[]>([]);
  protected readonly pickedNetworks = signal<string[]>([]);
  protected readonly currentGroup = signal('');
  protected readonly localError = signal('');
  /** Counts the local refusals, so a second identical one is a change the view below still answers. */
  private readonly localRefusals = signal(0);
  private atOpen = '';

  constructor() {
    // The refusal sits at the top of a dialog that scrolls and Save at the bottom: when one is set it is brought into view and read out.
    afterRenderEffect(() => {
      this.localRefusals();
      if (!this.error() && !this.localError()) return;
      const alert = this.host.nativeElement.querySelector<HTMLElement>('[data-testid="webhook-refusal"]');
      if (alert) showAndFocus(alert);
    });
  }

  private readonly draft = holdUnsavedEdits(() => formSnapshot(this.current()) !== this.atOpen);

  protected readonly preset = computed(() => presetOf(this.ticked(), this.catalogue().events));
  protected readonly attentionCount = computed(() => presetEvents('attention', this.catalogue().events).size);
  protected readonly groups = computed(() => this.catalogue().groups.map(g => {
    const events = this.catalogue().events.filter(e => e.group === g.id);
    return { id: g.id, events, on: events.filter(e => this.ticked().has(e.id)).length };
  }).filter(g => g.events.length > 0));

  ngOnInit(): void {
    this.form = formOf(this.webhook(), this.catalogue());
    this.ticked.set(new Set(this.form.events));
    this.pickedSpaces.set([...this.form.spaces]);
    this.pickedNetworks.set([...this.form.networks]);
    this.currentGroup.set(this.catalogue().groups[0]?.id ?? '');
    this.atOpen = formSnapshot(this.current());
  }

  /** The form with the picks the signals hold. */
  private current(): WebhookForm {
    return { ...this.form, events: new Set(this.ticked()), spaces: this.pickedSpaces(), networks: this.pickedNetworks() };
  }

  /** Escape, the X and Cancel: close, asking first while the form differs from what it opened with. */
  requestClose(): void {
    void this.draft.closeIfConfirmed(() => this.closed.emit());
  }

  protected applyPreset(p: EventPreset): void {
    this.ticked.set(presetEvents(p, this.catalogue().events));
  }

  protected toggleEvent(id: string): void {
    const next = new Set(this.ticked());
    if (next.has(id)) next.delete(id); else next.add(id);
    this.ticked.set(next);
  }

  protected toggleGroup(group: string): void {
    const ids = this.catalogue().events.filter(e => e.group === group).map(e => e.id);
    const next = new Set(this.ticked());
    const all = ids.every(id => next.has(id));
    for (const id of ids) if (all) next.delete(id); else next.add(id);
    this.ticked.set(next);
  }

  protected showGroup(group: string): void {
    this.currentGroup.set(group);
    // The pane scrolls, never the dialog around it.
    const pane = this.host.nativeElement.querySelector<HTMLElement>('.pane');
    const el = this.host.nativeElement.querySelector<HTMLElement>(`[data-group="${group}"]`);
    if (pane && el) pane.scrollTop = el.offsetTop;
  }

  /** Hands the body to the page; a form with no event ticked is refused here, since an empty list would subscribe to every event. */
  protected submit(): void {
    const f = this.current();
    const events = eventsToSend(f.events, this.catalogue());
    if (events === null) { this.localError.set('webhooks.error.noEvents'); this.localRefusals.update(n => n + 1); return; }
    this.localError.set('');
    this.save.emit({
      id: f.id,
      body: {
        url: f.url.trim(), events, spaces: [...f.spaces], networks: [...f.networks], enabled: f.enabled,
        // Only send the secret when the user typed one (the server never returns it, so blank on edit = keep).
        ...(f.secret ? { secret: f.secret } : {}),
      },
    });
  }
}
