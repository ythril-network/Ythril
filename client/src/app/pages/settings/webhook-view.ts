/**
 * The rules of the Settings -> Webhooks page that are not markup (Q-149, bundle-35 design question 7), in one place so the overview, the
 * slot strip and the editor cannot each restate them:
 *
 * - **Empty means all.** A subscription stored with no events receives every event, and with no spaces or networks every space and
 *   network. The editor reads `[]` back as every event ticked and both pickers at "all", and sends `[]` when every catalogue event is
 *   ticked; it never sends an empty event list for "none", which the server would read as all (`eventsToSend` answers null for it).
 * - **A slot's colour** is `off` when the subscription does not take the event, `failed` when the latest attempt of it that is still
 *   retained failed (however old: a failing subscription is sent nothing, so its last failure leaves the last day and must not turn the
 *   slot green with it; the last day only bounds the counts), `good` otherwise, and `unknown` for a subscribed event while the figures
 *   could not be read. The row's own status stays the subscription's.
 * - **Dates sort by instant** through the shared reader (`toEpochMs`), never by their text; a row with no date sorts last both ways.
 */
import { toEpochMs } from '../../core/date-format';
import type {
  WebhookCatalogue, WebhookCatalogueEvent, WebhookEventStats, WebhookEventType, WebhookStats, WebhookSubscription,
} from '../../core/webhook.types';

/** The kind of an event someone should look at; the Needs attention preset ticks these. */
export const NEEDS_ATTENTION = 'needs_attention';

export type SlotState = 'off' | 'failed' | 'good' | 'unknown';

/**
 * The colour of one event's slot in a subscription's strip. `statsFailed` (the figures could not be read) leaves a subscribed slot
 * `unknown`: with no figures nothing is known to be good, and a slot must not read green for it.
 */
export function slotState(event: string, subscribed: readonly string[], stats: WebhookEventStats | undefined, statsFailed = false): SlotState {
  if (subscribed.length > 0 && !subscribed.includes(event)) return 'off';
  if (statsFailed) return 'unknown';
  return stats && !stats.lastSuccess ? 'failed' : 'good';
}

export type EventPreset = 'all' | 'attention' | 'clear';

/** The events a preset ticks: every catalogue event, the ones that need attention, or none. */
export function presetEvents(preset: EventPreset, events: readonly WebhookCatalogueEvent[]): Set<string> {
  if (preset === 'clear') return new Set();
  return new Set(events.filter(e => preset === 'all' || e.kind === NEEDS_ATTENTION).map(e => e.id));
}

/** The preset a set of ticks equals, or null when it is a choice of its own. */
export function presetOf(ticked: ReadonlySet<string>, events: readonly WebhookCatalogueEvent[]): EventPreset | null {
  for (const p of ['all', 'attention', 'clear'] as const) {
    const want = presetEvents(p, events);
    if (want.size === ticked.size && [...want].every(id => ticked.has(id))) return p;
  }
  return null;
}

/** The editor's model of one subscription. */
export interface WebhookForm {
  id: string | null;
  url: string;
  /** Write-only; blank on an edit keeps the stored one. */
  secret: string;
  enabled: boolean;
  events: Set<string>;
  spaces: string[];
  networks: string[];
}

/** The form for `w`, or for a new subscription (every event ticked, all spaces and networks) when `w` is null. */
export function formOf(w: WebhookSubscription | null, catalogue: WebhookCatalogue): WebhookForm {
  const every = presetEvents('all', catalogue.events);
  if (!w) return { id: null, url: '', secret: '', enabled: true, events: every, spaces: [], networks: [] };
  return {
    id: w.id, url: w.url, secret: '', enabled: w.enabled,
    events: w.events.length === 0 ? every : new Set(w.events),
    spaces: [...w.spaces], networks: [...(w.networks ?? [])],
  };
}

/** The form as text, the sets in sorted order, so two forms with the same picks compare equal. */
export function formSnapshot(f: WebhookForm): string {
  return JSON.stringify({ ...f, events: [...f.events].sort(), spaces: [...f.spaces].sort(), networks: [...f.networks].sort() });
}

/** The event list to send: `[]` (all) when every catalogue event is ticked, the ticked ids otherwise, null when none is ticked. */
export function eventsToSend(ticked: ReadonlySet<string>, catalogue: WebhookCatalogue): WebhookEventType[] | null {
  if (ticked.size === 0) return null;
  const all = catalogue.events.every(e => ticked.has(e.id));
  return all ? [] : catalogue.events.filter(e => ticked.has(e.id)).map(e => e.id as WebhookEventType);
}

export type DateSortKey = 'createdAt' | 'lastAt';

/** One overview row: the subscription and its figures. */
export interface WebhookRow {
  hook: WebhookSubscription;
  stats: WebhookStats | undefined;
}

/** The instant a row sorts by, in milliseconds, or null when it has none. */
function instantOf(r: WebhookRow, key: DateSortKey): number | null {
  return toEpochMs(key === 'createdAt' ? r.hook.createdAt : r.stats?.lastAt);
}

/** The rows of `status` (all when empty), sorted by `key`, newest first when `dir` is negative; a row with no date last. */
export function visibleRows(rows: readonly WebhookRow[], status: string, key: DateSortKey, dir: number): WebhookRow[] {
  return rows.filter(r => !status || r.hook.status === status).sort((a, b) => {
    const x = instantOf(a, key), y = instantOf(b, key);
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return dir < 0 ? y - x : x - y;
  });
}
