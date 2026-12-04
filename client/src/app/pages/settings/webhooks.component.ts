import { ChangeDetectionStrategy, Component, OnInit, computed, inject, signal } from '@angular/core';
import { TranslocoPipe, TranslocoService } from '@jsverse/transloco';
import { AdminApi } from '../../core/admin-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { NetworksApi } from '../../core/networks-api.service';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { PhIconComponent } from '../../shared/ph-icon.component';
import { ModalDirective } from '../../shared/modal.directive';
import { RelativeTimeComponent } from '../../shared/relative-time.component';
import { HscrollTopDirective } from '../../shared/hscroll-top.directive';
import type { Space } from '../../core/api.types';
import type { WebhookCatalogue, WebhookDelivery, WebhookStats, WebhookSubscription } from '../../core/webhook.types';
import { refusalText } from '../../core/refusal-text';
import { WebhooksOverviewComponent } from './webhooks-overview.component';
import { WebhookEditorComponent, type WebhookSave } from './webhook-editor.component';
import type { PickerOption } from './webhook-multi-picker.component';

/** The editor's target: a subscription to edit, or null to create one. */
interface EditorTarget { webhook: WebhookSubscription | null }

/**
 * Settings -> Webhooks (Q-149): loads the subscriptions, their delivery figures (`GET /api/admin/webhooks/stats`), the server's event
 * catalogue, and the spaces and networks the pickers offer; renders the overview and, on demand, the editor and the delivery log; and
 * sends what they ask for. The overview, the slot strip, the editor and the pickers are components of their own.
 */
@Component({
  selector: 'app-webhooks',
  standalone: true,
  imports: [TranslocoPipe, PhIconComponent, ModalDirective, RelativeTimeComponent, HscrollTopDirective, WebhooksOverviewComponent, WebhookEditorComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: [`
    .dialog-backdrop { position:fixed; inset:0; background:var(--bg-scrim); display:flex; align-items:center; justify-content:center; z-index:100; }
    .dialog { background:var(--bg-primary); border:1px solid var(--border); border-radius:var(--radius-lg); padding:24px; width:92vw; max-width:760px; max-height:88vh; overflow-y:auto; }
    .dialog-header { display:flex; align-items:center; justify-content:space-between; margin-bottom:20px; }
    .url-cell { font-family:var(--font-mono); font-size:12px; word-break:break-all; }
    .del-ok { color:var(--success, #16a34a); }
    .del-fail { color:var(--danger); }
    .muted { color:var(--text-muted); }
  `],
  template: `
    <!-- the editor reads the catalogue once, when it opens: it waits for it -->
    @if (editing(); as e) {
      @if (catalogue().events.length > 0) {
      <app-webhook-editor [webhook]="e.webhook" [catalogue]="catalogue()" [spaces]="spaceOptions()" [networks]="networkOptions()"
        [saving]="saving()" [error]="formError()" (save)="save($event)" (closed)="closeEditor()"/>
      }
    }

    <!-- DELIVERIES DIALOG -->
    @if (deliveriesFor(); as d) {
      <div class="dialog-backdrop">
        <div class="dialog" [appModal]="'webhooks.deliveries.title' | transloco" appModalCloseOnBackdrop (dismiss)="deliveriesFor.set(null)" (click)="$event.stopPropagation()">
          <div class="dialog-header">
            <div class="card-title">{{ 'webhooks.deliveries.title' | transloco }}</div>
            <button class="icon-btn" type="button" [attr.aria-label]="'common.close' | transloco" (click)="deliveriesFor.set(null)"><ph-icon name="x" [size]="16"/></button>
          </div>
          <div class="url-cell muted" style="margin-bottom:12px;">{{ d.url }}</div>
          @if (deliveriesLoading()) {
            <div style="text-align:center;padding:16px;"><span class="spinner"></span></div>
          } @else if (deliveries().length === 0) {
            <p class="muted" style="font-size:13px;">{{ 'webhooks.deliveries.empty' | transloco }}</p>
          } @else {
            <div class="table-wrapper" hscrollTop>
              <table>
                <thead><tr>
                  <th>{{ 'webhooks.deliveries.event' | transloco }}</th>
                  <th>{{ 'webhooks.deliveries.status' | transloco }}</th>
                  <th>{{ 'webhooks.deliveries.latency' | transloco }}</th>
                  <th>{{ 'webhooks.deliveries.when' | transloco }}</th>
                </tr></thead>
                <tbody>
                  @for (dl of deliveries(); track dl.id) {
                    <tr>
                      <td style="font-family:var(--font-mono);font-size:12px;">{{ dl.event }}</td>
                      <td [class]="dl.success ? 'del-ok' : 'del-fail'">
                        {{ dl.responseStatus || '—' }}
                        @if (!dl.success && dl.error) { <span class="muted" style="font-size:11px;"> · {{ dl.error }}</span> }
                      </td>
                      <td style="font-variant-numeric:tabular-nums;">{{ dl.latencyMs }} ms</td>
                      <td class="muted" style="font-size:12px;"><app-relative-time [value]="dl.timestamp"/></td>
                    </tr>
                  }
                </tbody>
              </table>
            </div>
          }
        </div>
      </div>
    }

    <app-webhooks-overview [webhooks]="webhooks()" [stats]="stats()" [catalogue]="catalogue()" [spaces]="spaceOptions()" [networks]="networkOptions()"
      [testingIds]="testingIds()" [loading]="loading()" [loadError]="loadError()"
      (create)="openCreate()" (retry)="load()" (edit)="openEdit($event)" (test)="test($event)" (log)="openDeliveries($event)" (remove)="remove($event)"/>
  `,
})
export class WebhooksComponent implements OnInit {
  private admin = inject(AdminApi);
  private spacesApi = inject(SpacesApi);
  private networksApi = inject(NetworksApi);
  private toast = inject(ToastService);
  private confirmDialog = inject(ConfirmDialogService);
  private transloco = inject(TranslocoService);

  webhooks = signal<WebhookSubscription[]>([]);
  stats = signal<WebhookStats[]>([]);
  catalogue = signal<WebhookCatalogue>({ groups: [], events: [] });
  spaces = signal<Space[]>([]);
  networks = signal<PickerOption[]>([]);
  loading = signal(true);
  loadError = signal(false);

  protected readonly spaceOptions = computed<PickerOption[]>(() => this.spaces().map(s => ({ id: s.id, label: s.label })));
  protected readonly networkOptions = computed<PickerOption[]>(() => this.networks());

  /** The open editor's target, or null when it is closed. */
  editing = signal<EditorTarget | null>(null);
  saving = signal(false);
  formError = signal('');

  deliveriesFor = signal<WebhookSubscription | null>(null);
  deliveries = signal<WebhookDelivery[]>([]);
  deliveriesLoading = signal(false);

  /** Per-row in-flight state for the Test action (spinner + disabled while queuing). */
  testingIds = signal<ReadonlySet<string>>(new Set());

  ngOnInit(): void {
    this.load();
    this.spacesApi.listSpaces().subscribe({ next: ({ spaces }) => this.spaces.set(spaces), error: () => {} });
    this.networksApi.listNetworks().subscribe({
      next: ({ networks }) => this.networks.set(networks.map(n => ({ id: n.id, label: n.label }))), error: () => {},
    });
  }

  /** The subscriptions, then their figures and the catalogue; a page without figures still lists its subscriptions. */
  load(): void {
    this.loading.set(true);
    this.loadError.set(false);
    this.admin.getWebhookCatalogue().subscribe({ next: c => this.catalogue.set(c), error: () => {} });
    this.admin.getWebhookStats().subscribe({ next: ({ webhooks }) => this.stats.set(webhooks), error: () => {} });
    this.admin.listWebhooks().subscribe({
      next: ({ webhooks }) => { this.webhooks.set(webhooks); this.loading.set(false); },
      error: () => { this.loadError.set(true); this.loading.set(false); },
    });
  }

  openCreate(): void {
    this.formError.set('');
    this.editing.set({ webhook: null });
  }

  openEdit(w: WebhookSubscription): void {
    this.formError.set('');
    this.editing.set({ webhook: w });
  }

  closeEditor(): void { this.editing.set(null); }

  save({ id, body }: WebhookSave): void {
    this.saving.set(true);
    this.formError.set('');
    const req$ = id ? this.admin.updateWebhook(id, body) : this.admin.createWebhook(body);
    req$.subscribe({
      next: () => {
        this.saving.set(false);
        this.toast.success(this.transloco.translate(id ? 'webhooks.toast.updated' : 'webhooks.toast.created'));
        this.closeEditor();
        this.load();
      },
      error: (err) => { this.saving.set(false); this.formError.set(refusalText(this.transloco, err, 'webhooks.toast.saveFailed')); },
    });
  }

  test(w: WebhookSubscription): void {
    this.testingIds.update(s => new Set(s).add(w.id));
    this.admin.testWebhook(w.id).subscribe({
      next: () => { this.clearTesting(w.id); this.toast.success(this.transloco.translate('webhooks.toast.testQueued')); },
      error: (err) => { this.clearTesting(w.id); this.toast.error(refusalText(this.transloco, err, 'webhooks.toast.testFailed')); },
    });
  }

  private clearTesting(id: string): void {
    this.testingIds.update(s => { const n = new Set(s); n.delete(id); return n; });
  }

  async remove(w: WebhookSubscription): Promise<void> {
    const ok = await this.confirmDialog.confirm({
      title: this.transloco.translate('webhooks.delete.title'),
      message: this.transloco.translate('webhooks.delete.message', { url: w.url }),
      confirmLabel: this.transloco.translate('common.delete'),
      danger: true,
    });
    if (!ok) return;
    this.admin.deleteWebhook(w.id).subscribe({
      next: () => { this.toast.success(this.transloco.translate('webhooks.toast.deleted')); this.load(); },
      error: (err) => this.toast.error(refusalText(this.transloco, err, 'webhooks.toast.deleteFailed')),
    });
  }

  openDeliveries(w: WebhookSubscription): void {
    this.deliveriesFor.set(w);
    this.deliveries.set([]);
    this.deliveriesLoading.set(true);
    this.admin.getWebhookDeliveries(w.id).subscribe({
      next: ({ deliveries }) => { this.deliveries.set(deliveries); this.deliveriesLoading.set(false); },
      error: () => { this.deliveriesLoading.set(false); this.toast.error(this.transloco.translate('webhooks.toast.deliveriesFailed')); },
    });
  }
}
