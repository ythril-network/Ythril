/**
 * Spec harness of the Settings -> Webhooks page (Q-149): the page mounted whole (the host and every component it renders) against the real
 * en, de and pl dictionaries, the API answering a fixed catalogue, three subscriptions and their delivery stats, and the DOM readers the
 * page specs share. A spec overrides one API call (`over`) to make it fail, hang or answer differently.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { vi } from 'vitest';
import { of, type Observable } from 'rxjs';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { AdminApi } from '../core/admin-api.service';
import { SpacesApi } from '../core/spaces-api.service';
import { NetworksApi } from '../core/networks-api.service';
import { ToastService } from '../core/toast.service';
import { ConfirmDialogService } from '../core/confirm-dialog.service';
import { WebhooksComponent } from '../pages/settings/webhooks.component';
import type { WebhookSubscription } from '../core/api.types';
import type { WebhookEventType } from '../core/webhook.types';

export const LANGS = ['en', 'de', 'pl'] as const;
export type Lang = (typeof LANGS)[number];
export const dict = (lang: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(__dirname, `../../../public/assets/i18n/${lang}.json`), 'utf8'));

export const CATALOGUE = {
  groups: [
    { id: 'crud', label: 'CRUD' }, { id: 'data_quality', label: 'Data quality' },
    { id: 'networks', label: 'Networks' }, { id: 'testing', label: 'Testing' },
  ],
  events: [
    { id: 'fact.created', group: 'crud', displayName: 'Fact created', description: 'A new fact was stored.', kind: 'for_the_record', scope: 'space' },
    { id: 'entity.created', group: 'crud', displayName: 'Entity created', description: 'A new entity was created.', kind: 'for_the_record', scope: 'space' },
    { id: 'link_violation.created', group: 'data_quality', displayName: 'Link violation', description: 'A violation.', kind: 'needs_attention', scope: 'space' },
    { id: 'sync.cycle.failed', group: 'networks', displayName: 'Sync failed', description: 'A cycle failed.', kind: 'needs_attention', scope: 'network' },
    { id: 'test.ping', group: 'testing', displayName: 'Test ping', description: 'A test.', kind: 'for_the_record', scope: 'direct' },
  ],
};
export const ALL_IDS = CATALOGUE.events.map(e => e.id);
export const ATTENTION_IDS = CATALOGUE.events.filter(e => e.kind === 'needs_attention').map(e => e.id);

const hook = (over: Partial<WebhookSubscription>): WebhookSubscription => ({
  id: 'w', url: 'https://w.example.com/h', spaces: [], networks: [], events: [], enabled: true,
  createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-01T10:00:00.000Z', status: 'active', consecutiveFailures: 0, ...over,
});
// Created: alpha oldest, gamma newest. Last delivery: gamma oldest, beta newest.
export const ALPHA = hook({ id: 'wa', url: 'https://alpha.example.com/h', events: ALL_IDS.filter(id => /^(fact|entity|sync)\./.test(id)) as WebhookEventType[], createdAt: '2026-06-02T08:00:00.000Z' });
export const BETA = hook({ id: 'wb', url: 'https://beta.example.com/h', status: 'failing', consecutiveFailures: 6, createdAt: '2026-08-21T09:02:00.000Z' });
export const GAMMA = hook({ id: 'wc', url: 'https://gamma.example.com/h', status: 'disabled', enabled: false, spaces: ['notes'], networks: ['n1'], createdAt: '2026-09-28T16:45:00.000Z' });
// One line each, so each number sits on the line of its own constant.
// fact.created: the latest attempt failed after a success; entity.created: the latest succeeded after failures.
const FACT_FIGURES = { event: 'fact.created', sent: 5, failed: 2, lastAt: '2026-09-29T07:00:00.000Z', lastStatus: 502, lastSuccess: false };
const ENTITY_FIGURES = { event: 'entity.created', sent: 4, failed: 3, lastAt: '2026-09-29T08:00:00.000Z', lastStatus: 200, lastSuccess: true };
const ALPHA_FIGURES = { id: 'wa', lastAt: '2026-09-29T08:00:00.000Z', lastStatus: 200, lastSuccess: true, events: [FACT_FIGURES, ENTITY_FIGURES] };
const BETA_FIGURES = { id: 'wb', lastAt: '2026-09-29T09:05:40.000Z', lastStatus: 502, lastSuccess: false, events: [] };
const GAMMA_FIGURES = { id: 'wc', lastAt: '2026-07-11T10:30:00.000Z', lastStatus: 200, lastSuccess: true, events: [] };
export const STATS = { since: '2026-09-28T00:00:00.000Z', webhooks: [ALPHA_FIGURES, BETA_FIGURES, GAMMA_FIGURES] };

/** What the page asks of the API; a spec replaces one of them. */
export interface AdminMock {
  listWebhooks: () => Observable<unknown>;
  getWebhookStats: () => Observable<unknown>;
  getWebhookCatalogue: () => Observable<unknown>;
  getWebhookDeliveries: (id: string) => Observable<unknown>;
}
export interface Wiring { admin?: Partial<AdminMock>; spaces?: () => Observable<unknown>; networks?: () => Observable<unknown> }

export interface Page { fixture: ComponentFixture<WebhooksComponent>; el: HTMLElement; admin: Record<string, ReturnType<typeof vi.fn>>; t: Record<string, string> }

export async function mount(lang: Lang = 'en', wiring: Wiring = {}): Promise<Page> {
  const admin = {
    listWebhooks: vi.fn(() => of({ webhooks: [ALPHA, BETA, GAMMA] })),
    getWebhookStats: vi.fn(() => of(STATS)),
    getWebhookCatalogue: vi.fn(() => of(CATALOGUE)),
    createWebhook: vi.fn(() => of(ALPHA)),
    updateWebhook: vi.fn(() => of(ALPHA)),
    testWebhook: vi.fn(() => of({ ok: true, message: 'queued' })),
    deleteWebhook: vi.fn(() => of(undefined)),
    getWebhookDeliveries: vi.fn(() => of({ deliveries: [] })),
  };
  for (const [name, fn] of Object.entries(wiring.admin ?? {})) (admin as Record<string, unknown>)[name] = vi.fn(fn as () => unknown);
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    imports: [
      WebhooksComponent,
      TranslocoTestingModule.forRoot({
        langs: Object.fromEntries(LANGS.map(l => [l, dict(l)])),
        translocoConfig: { availableLangs: [...LANGS], defaultLang: 'en' },
        preloadLangs: true,
      }),
    ],
    providers: [
      { provide: AdminApi, useValue: admin },
      { provide: SpacesApi, useValue: { listSpaces: wiring.spaces ?? (() => of({ spaces: [{ id: 'notes', label: 'Notes' }, { id: 'general', label: 'General' }] })) } },
      { provide: NetworksApi, useValue: { listNetworks: wiring.networks ?? (() => of({ networks: [{ id: 'n1', label: 'Fleet', type: 'club', spaces: [], members: [] }] })) } },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
      { provide: ConfirmDialogService, useValue: { confirm: vi.fn(() => Promise.resolve(false)) } },
    ],
  });
  TestBed.inject(TranslocoService).setActiveLang(lang);
  const fixture = TestBed.createComponent(WebhooksComponent);
  // In the document, so focus and the keys a reader presses behave as they do in the browser.
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, admin, t: dict(lang) };
}

export const settle = async (p: Page) => { p.fixture.detectChanges(); await p.fixture.whenStable(); p.fixture.detectChanges(); };
export const rows = (p: Page) => [...p.el.querySelectorAll<HTMLTableRowElement>('tr[data-testid="webhook-row"]')];
export const rowOf = (p: Page, host: string) => rows(p).find(r => r.textContent?.includes(host));
export const order = (p: Page) => rows(p).map(r => /https:\/\/(\w+)\./.exec(r.textContent ?? '')?.[1]);
export const editor = (p: Page) => p.el.querySelector<HTMLElement>('[data-testid="webhook-editor"]');
export const slots = (row: Element) => [...row.querySelectorAll<HTMLElement>('[data-testid="webhook-slot"]')];
export const slotOf = (row: Element, event: string) => slots(row).find(s => s.dataset['event'] === event);
export const ticked = (p: Page) => [...p.el.querySelectorAll<HTMLInputElement>('input[data-testid="event-check"]')]
  .filter(i => i.checked).map(i => i.dataset['event']).sort();
export const click = async (p: Page, target: Element | null | undefined) => { (target as HTMLElement).click(); await settle(p); };
export const type = async (p: Page, testId: string, value: string) => {
  const input = p.el.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await settle(p);
};
export const byId = (p: Page, testId: string) => p.el.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
