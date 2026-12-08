/**
 * Webhook / event subscription types.
 *
 * Webhook subscriptions allow external systems to receive real-time
 * notifications when write events occur on Ythril spaces.
 */

// ── Event types ─────────────────────────────────────────────────────────────

// The ids are the catalogue's (`event-catalogue.ts`, Q-147): no second list is kept here.
import { WEBHOOK_EVENT_CATALOGUE, type WebhookEventId, type WebhookEventGroup, type WebhookEventKind } from './event-catalogue.js';

export type WebhookEventType = WebhookEventId;

export const ALL_WEBHOOK_EVENTS: ReadonlySet<string> = new Set<string>(WEBHOOK_EVENT_CATALOGUE.map(r => r.id));

// ── Subscription ────────────────────────────────────────────────────────────

export interface WebhookSubscription {
  id: string;
  url: string;
  /**
   * Shared secret for HMAC-SHA256 signing. Stored server-side for signing
   * outbound payloads — never returned in GET responses after creation.
   */
  secret: string;
  /** Space ID filter; empty array = all spaces. Governs only an event that is about a space (Q-148). */
  spaces: string[];
  /**
   * Network ID filter (Q-148); empty array = all networks. Governs only an event that is about a network; an event about both must pass
   * both filters. A row stored before the field existed is read as `[]` (`ensureCache` in `store.ts`). An id of a network this instance
   * has left stays: the own-leave event still names it.
   */
  networks: string[];
  /** Event type filter; empty array = all events. */
  events: WebhookEventType[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  /** Current delivery status. */
  status: 'active' | 'failing' | 'disabled';
  /** Number of consecutive delivery failures. */
  consecutiveFailures: number;
  /**
   * When a FAILING subscription is next probed (ISO 8601 UTC), set by the flip to failing and moved on by each probe's claim (`Q-477`).
   * Absent on an active or disabled subscription, and on one marked failing before probing existed: that one is probed on the first tick.
   */
  nextProbeAt?: string;
  /** How many probes of this failing subscription have been made; the next probe's wait doubles from 1 min per attempt, capped at 1 h. */
  probeAttempts?: number;
  /** The retired proxy ids the 6.0 upgrade disabled this subscription for, so a later boot does not disable it again after an admin re-enabled it. */
  retiredIdsDisabledFor?: string[];
}

// ── Delivery log entry ──────────────────────────────────────────────────────

export interface WebhookDelivery {
  id: string;
  webhookId: string;
  event: WebhookEventType;
  /** The space the event is about; absent on a network event (Q-147), which names its network instead. */
  spaceId?: string;
  /** The network a network event is about (Q-147). */
  networkId?: string;
  timestamp: string;
  /** HTTP status code returned by the receiver (0 if timeout/error). */
  responseStatus: number;
  /** Round-trip latency in milliseconds. */
  latencyMs: number;
  success: boolean;
  error?: string;
}

// ── Event payload ───────────────────────────────────────────────────────────

/**
 * The body every delivery carries. `group`, `displayName`, `description` and `kind` are the catalogue's row for `event`. A record event
 * carries `spaceId` and `spaceName`; a network event carries `network` and no `spaceId`; an event about a space that a network carries
 * (a change note, a file conflict) may carry both. A receiver reads `group` before it reads `spaceId`.
 */
export interface WebhookEventPayload {
  event: WebhookEventType;
  group: WebhookEventGroup;
  displayName: string;
  description: string;
  kind: WebhookEventKind;
  timestamp: string;
  spaceId?: string;
  spaceName?: string;
  network?: { id: string; label: string };
  entry: Record<string, unknown>;
  tokenId?: string;
  tokenLabel?: string;
}
