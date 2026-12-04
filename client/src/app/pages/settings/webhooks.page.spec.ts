/**
 * The Settings -> Webhooks page as mockup v9 draws it (Q-149, bundle-35 design question 7).
 *
 * The page is mounted whole (the host and every component it renders), against the real en, de and pl dictionaries, with the API
 * answering a fixed catalogue, three subscriptions and their delivery stats. Each case drives the DOM a reader drives:
 *
 * - **Rows**: a click on a row, or Enter on it, opens the editor with that subscription; the row has no edit button and no native
 *   `title`; its glyph-only buttons (test, delivery log, delete) carry an accessible name in every language, the endpoint's URL in it.
 * - **Slots**: one slot per catalogue event; grey when the event is not subscribed, red when the latest attempt of it in the last 24 h
 *   failed (even after earlier successes), green otherwise; each slot shows its own tooltip on hover, naming its event.
 * - **Filter and sort**: the status filter keeps only the rows of that status; Created and Last delivery sort the rows, both ways, and
 *   show each instant through the shared date formatter (`DateFormatService`), never the raw ISO string.
 * - **Editor**: the presets Everything, Needs attention and Clear tick exactly what they say; the spaces and networks pickers left empty
 *   save as all (`[]`) and an edited subscription stored with `[]` reads back as all; a picked space can be removed again.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { describe, it, expect, vi } from 'vitest';
import { of } from 'rxjs';
import { TranslocoService, TranslocoTestingModule } from '@jsverse/transloco';
import { AdminApi } from '../../core/admin-api.service';
import { SpacesApi } from '../../core/spaces-api.service';
import { NetworksApi } from '../../core/networks-api.service';
import { ToastService } from '../../core/toast.service';
import { ConfirmDialogService } from '../../core/confirm-dialog.service';
import { DateFormatService } from '../../core/date-format.service';
import { WebhooksComponent } from './webhooks.component';
import type { WebhookSubscription } from '../../core/api.types';

const LANGS = ['en', 'de', 'pl'] as const;
const dict = (lang: string): Record<string, string> =>
  JSON.parse(readFileSync(resolve(__dirname, `../../../../public/assets/i18n/${lang}.json`), 'utf8'));

const CATALOGUE = {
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
const ALL_IDS = CATALOGUE.events.map(e => e.id);
const ATTENTION_IDS = CATALOGUE.events.filter(e => e.kind === 'needs_attention').map(e => e.id);

const hook = (over: Partial<WebhookSubscription>): WebhookSubscription => ({
  id: 'w', url: 'https://w.example.com/h', spaces: [], networks: [], events: [], enabled: true,
  createdAt: '2026-09-01T10:00:00.000Z', updatedAt: '2026-09-01T10:00:00.000Z', status: 'active', consecutiveFailures: 0, ...over,
});
// Created: alpha oldest, gamma newest. Last delivery: gamma oldest, beta newest.
const ALPHA = hook({ id: 'wa', url: 'https://alpha.example.com/h', events: ['fact.created', 'entity.created', 'sync.cycle.failed'], createdAt: '2026-06-02T08:00:00.000Z' });
const BETA = hook({ id: 'wb', url: 'https://beta.example.com/h', status: 'failing', consecutiveFailures: 6, createdAt: '2026-08-21T09:02:00.000Z' });
const GAMMA = hook({ id: 'wc', url: 'https://gamma.example.com/h', status: 'disabled', enabled: false, spaces: ['notes'], networks: ['n1'], createdAt: '2026-09-28T16:45:00.000Z' });
const STATS = {
  since: '2026-09-28T00:00:00.000Z',
  webhooks: [
    { id: 'wa', lastAt: '2026-09-29T08:00:00.000Z', lastStatus: 200, lastSuccess: true, events: [
      // fact.created: the latest attempt failed after a success; entity.created: the latest succeeded after failures.
      { event: 'fact.created', sent: 5, failed: 2, lastAt: '2026-09-29T07:00:00.000Z', lastStatus: 502, lastSuccess: false },
      { event: 'entity.created', sent: 4, failed: 3, lastAt: '2026-09-29T08:00:00.000Z', lastStatus: 200, lastSuccess: true },
    ] },
    { id: 'wb', lastAt: '2026-09-29T09:05:40.000Z', lastStatus: 502, lastSuccess: false, events: [] },
    { id: 'wc', lastAt: '2026-07-11T10:30:00.000Z', lastStatus: 200, lastSuccess: true, events: [] },
  ],
};

interface Page { fixture: ComponentFixture<WebhooksComponent>; el: HTMLElement; admin: Record<string, ReturnType<typeof vi.fn>>; t: Record<string, string> }

async function mount(lang: (typeof LANGS)[number] = 'en'): Promise<Page> {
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
      { provide: SpacesApi, useValue: { listSpaces: () => of({ spaces: [{ id: 'notes', label: 'Notes' }, { id: 'general', label: 'General' }] }) } },
      { provide: NetworksApi, useValue: { listNetworks: () => of({ networks: [{ id: 'n1', label: 'Fleet', type: 'club', spaces: [], members: [] }] }) } },
      { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
      { provide: ConfirmDialogService, useValue: { confirm: vi.fn(() => Promise.resolve(false)) } },
    ],
  });
  TestBed.inject(TranslocoService).setActiveLang(lang);
  const fixture = TestBed.createComponent(WebhooksComponent);
  fixture.detectChanges();
  await fixture.whenStable();
  fixture.detectChanges();
  return { fixture, el: fixture.nativeElement as HTMLElement, admin, t: dict(lang) };
}

const settle = async (p: Page) => { p.fixture.detectChanges(); await p.fixture.whenStable(); p.fixture.detectChanges(); };
const rows = (p: Page) => [...p.el.querySelectorAll<HTMLTableRowElement>('tr[data-testid="webhook-row"]')];
const rowOf = (p: Page, host: string) => rows(p).find(r => r.textContent?.includes(host));
const order = (p: Page) => rows(p).map(r => /https:\/\/(\w+)\./.exec(r.textContent ?? '')?.[1]);
const editor = (p: Page) => p.el.querySelector<HTMLElement>('[data-testid="webhook-editor"]');
const slots = (row: Element) => [...row.querySelectorAll<HTMLElement>('[data-testid="webhook-slot"]')];
const slotOf = (row: Element, event: string) => slots(row).find(s => s.dataset['event'] === event);
const ticked = (p: Page) => [...p.el.querySelectorAll<HTMLInputElement>('input[data-testid="event-check"]')]
  .filter(i => i.checked).map(i => i.dataset['event']).sort();
const click = async (p: Page, target: Element | null | undefined) => { (target as HTMLElement).click(); await settle(p); };
const type = async (p: Page, testId: string, value: string) => {
  const input = p.el.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await settle(p);
};

describe('the webhooks page rows (Q-149)', () => {
  it('a click on a row opens the editor with that subscription, and the row has no edit button and no native title', async () => {
    const p = await mount();
    const row = rowOf(p, 'alpha.example.com');
    expect(row, 'the alpha row did not render as a webhook-row').toBeTruthy();
    expect(row!.hasAttribute('title'), 'the row carries a native title').toBe(false);
    expect(row!.querySelector('ph-icon[name="pencil-simple"]'), 'the row still has the pencil edit button').toBeNull();
    const names = [...row!.querySelectorAll('button')].map(b => b.getAttribute('aria-label') ?? b.textContent ?? '');
    expect(names.filter(n => /edit|bearbeit|edytuj/i.test(n)), 'a button of the row is an edit button').toEqual([]);
    expect(editor(p), 'an editor is open before any click').toBeNull();
    await click(p, row!.querySelector('td'));
    expect(editor(p), 'a click on the row opened no editor').toBeTruthy();
    expect(p.el.querySelector<HTMLInputElement>('[data-testid="webhook-url"]')?.value).toBe(ALPHA.url);
  });

  it('Enter on a focused row opens its editor', async () => {
    const p = await mount();
    const row = rowOf(p, 'beta.example.com')!;
    expect(row.tabIndex, 'the row is not in the tab order').toBe(0);
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await settle(p);
    expect(editor(p), 'Enter on the row opened no editor').toBeTruthy();
    expect(p.el.querySelector<HTMLInputElement>('[data-testid="webhook-url"]')?.value).toBe(BETA.url);
  });

  it('a click on a glyph button does not open the editor', async () => {
    const p = await mount();
    await click(p, rowOf(p, 'alpha.example.com')!.querySelector('[data-testid="webhook-test"]'));
    expect(p.admin['testWebhook']).toHaveBeenCalledWith('wa');
    expect(editor(p), 'the test button also opened the editor').toBeNull();
  });

  for (const lang of LANGS) {
    it(`${lang}: the test, log and delete buttons are glyphs with an accessible name in ${lang}, naming the endpoint`, async () => {
      const p = await mount(lang);
      const en = dict('en');
      const row = rowOf(p, 'alpha.example.com')!;
      for (const id of ['webhook-test', 'webhook-log', 'webhook-delete']) {
        const b = row.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);
        expect(b, `the row has no ${id} button`).toBeTruthy();
        expect((b!.textContent ?? '').trim(), `${id} is not glyph-only`).toBe('');
        const name = b!.getAttribute('aria-label') ?? '';
        expect(name, `${id} has no accessible name`).toContain(ALPHA.url);
        expect(name, `${id}'s name is a raw key`).not.toMatch(/^webhooks\./);
        if (lang !== 'en') {
          const enNames = Object.values(en).map(v => v.replace('{{url}}', ALPHA.url));
          expect(enNames, `${id}'s ${lang} name is the English text`).not.toContain(name);
        }
      }
    });
  }
});

describe('the webhooks page slots (Q-149)', () => {
  it('has one slot per catalogue event, grey when not subscribed, red when its latest attempt failed, green otherwise', async () => {
    const p = await mount();
    const alpha = rowOf(p, 'alpha.example.com')!;
    expect(slots(alpha).map(s => s.dataset['event'])).toEqual(ALL_IDS);
    const state = (e: string) => slotOf(alpha, e)?.dataset['state'];
    expect(state('fact.created'), 'latest attempt failed after a success').toBe('failed');
    expect(state('entity.created'), 'latest attempt succeeded after failures').toBe('good');
    expect(state('sync.cycle.failed'), 'subscribed, nothing sent').toBe('good');
    expect(state('link_violation.created'), 'not subscribed').toBe('off');
    expect(state('test.ping'), 'not subscribed').toBe('off');
    // A subscription to every event ([]) has every slot subscribed.
    expect(slots(rowOf(p, 'beta.example.com')!).map(s => s.dataset['state'])).toEqual(ALL_IDS.map(() => 'good'));
  });

  it('each slot shows its own tooltip on hover, naming its event, and the row stays without a title', async () => {
    const p = await mount();
    const alpha = rowOf(p, 'alpha.example.com')!;
    const tipOn = async (event: string) => {
      slotOf(alpha, event)!.dispatchEvent(new MouseEvent('mouseenter'));
      await settle(p);
      return (p.el.querySelector('[data-testid="webhook-slot-tip"]')?.textContent ?? '').replace(/\s+/g, ' ');
    };
    const fact = await tipOn('fact.created');
    expect(fact).toContain(p.t['webhooks.eventName.fact.created']);
    expect(fact).toContain('fact.created');
    const sync = await tipOn('sync.cycle.failed');
    expect(sync).toContain(p.t['webhooks.eventName.sync.cycle.failed']);
    expect(sync).not.toContain(p.t['webhooks.eventName.fact.created']);
    expect(alpha.hasAttribute('title')).toBe(false);
    expect(slots(alpha).some(s => s.hasAttribute('title')), 'a slot carries a native title beside its tooltip').toBe(false);
  });
});

describe('the webhooks page filter and sort (Q-149)', () => {
  it('the status filter keeps only the rows of that status', async () => {
    const p = await mount();
    const select = p.el.querySelector<HTMLSelectElement>('select[data-testid="webhook-status-filter"]');
    expect(select, 'the page has no status filter').toBeTruthy();
    for (const [status, host] of [['failing', 'beta'], ['disabled', 'gamma'], ['active', 'alpha']] as const) {
      select!.value = status;
      select!.dispatchEvent(new Event('change'));
      await settle(p);
      expect(order(p), `filter ${status}`).toEqual([host]);
    }
    select!.value = '';
    select!.dispatchEvent(new Event('change'));
    await settle(p);
    expect(order(p).sort()).toEqual(['alpha', 'beta', 'gamma']);
  });

  it('Created and Last delivery sort the rows both ways and show each instant through the shared date formatter', async () => {
    const p = await mount();
    const dates = TestBed.inject(DateFormatService);
    expect(order(p), 'the rows start newest created first').toEqual(['gamma', 'beta', 'alpha']);
    await click(p, p.el.querySelector('[data-testid="sort-createdAt"]'));
    expect(order(p), 'a second click on Created sorts oldest first').toEqual(['alpha', 'beta', 'gamma']);
    await click(p, p.el.querySelector('[data-testid="sort-lastAt"]'));
    expect(order(p), 'Last delivery sorts newest first').toEqual(['beta', 'alpha', 'gamma']);
    await click(p, p.el.querySelector('[data-testid="sort-lastAt"]'));
    expect(order(p), 'a second click on Last delivery sorts oldest first').toEqual(['gamma', 'alpha', 'beta']);
    const beta = rowOf(p, 'beta.example.com')!;
    const created = beta.querySelector('[data-testid="webhook-created"]')?.textContent?.trim();
    expect(created).toBe(dates.format(BETA.createdAt, 'datetime'));
    expect(created).not.toContain(BETA.createdAt);
    const last = beta.querySelector('[data-testid="webhook-last-delivery"]')?.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(last).toContain(dates.format('2026-09-29T09:05:40.000Z', 'datetime'));
    expect(last).toContain('502');
  });
});

describe('the webhooks editor (Q-149)', () => {
  it('the presets Everything, Needs attention and Clear tick what they say', async () => {
    const p = await mount();
    await click(p, p.el.querySelector('[data-testid="webhook-create"]'));
    expect(editor(p), 'the create button opened no editor').toBeTruthy();
    await click(p, p.el.querySelector('[data-testid="preset-all"]'));
    expect(ticked(p)).toEqual([...ALL_IDS].sort());
    await click(p, p.el.querySelector('[data-testid="preset-attention"]'));
    expect(ticked(p)).toEqual([...ATTENTION_IDS].sort());
    await click(p, p.el.querySelector('[data-testid="preset-clear"]'));
    expect(ticked(p)).toEqual([]);
  });

  it('empty pickers save as all, and a subscription stored with all reads back as all', async () => {
    const p = await mount();
    await click(p, p.el.querySelector('[data-testid="webhook-create"]'));
    await type(p, 'webhook-url', 'https://new.example.com/h');
    await type(p, 'webhook-secret', 'whsec_long_enough');
    await click(p, p.el.querySelector('[data-testid="preset-attention"]'));
    // A space picked and removed again leaves the picker at all.
    await click(p, p.el.querySelector('[data-testid="picker-spaces"] [data-testid="picker-box"]'));
    await click(p, p.el.querySelector('[data-testid="picker-spaces"] input[data-pick="notes"]'));
    await click(p, p.el.querySelector('[data-testid="picker-spaces"] [data-testid="picker-remove"]'));
    await click(p, p.el.querySelector('[data-testid="webhook-save"]'));
    expect(p.admin['createWebhook']).toHaveBeenCalledTimes(1);
    const body = p.admin['createWebhook'].mock.calls[0][0];
    expect(body.spaces).toEqual([]);
    expect(body.networks).toEqual([]);
    expect([...body.events].sort()).toEqual([...ATTENTION_IDS].sort());
    expect(body.secret, 'the typed secret of a new webhook was not sent').toBe('whsec_long_enough');

    const q = await mount();
    await click(q, rowOf(q, 'beta.example.com')!.querySelector('td'));
    expect(q.el.querySelector('[data-testid="picker-spaces"]')?.textContent).toContain(q.t['webhooks.picker.allSpaces']);
    expect(q.el.querySelector('[data-testid="picker-networks"]')?.textContent).toContain(q.t['webhooks.picker.allNetworks']);
    expect(ticked(q), 'a subscription to every event ([]) does not read back with every event ticked').toEqual([...ALL_IDS].sort());
  });

  it('every event ticked saves as all events, and a picked space and network are sent as picked', async () => {
    const p = await mount();
    await click(p, rowOf(p, 'gamma.example.com')!.querySelector('td'));
    expect(p.el.querySelector('[data-testid="picker-spaces"]')?.textContent).toContain('Notes');
    expect(p.el.querySelector('[data-testid="picker-networks"]')?.textContent).toContain('Fleet');
    await click(p, p.el.querySelector('[data-testid="preset-all"]'));
    await click(p, p.el.querySelector('[data-testid="webhook-save"]'));
    const [id, body] = p.admin['updateWebhook'].mock.calls[0];
    expect(id).toBe('wc');
    expect(body).toMatchObject({ events: [], spaces: ['notes'], networks: ['n1'] });
    expect('secret' in body, 'a blank secret on an edit was sent').toBe(false);
  });
});
