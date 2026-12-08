/**
 * The webhook subscription types, the event catalogue and the delivery figures the Settings page reads. Moved out of `api.types.ts`
 * (bundle-231), which is past its size limit: the group is self-contained (it names no other type of that file), and `api.types.ts`
 * re-exports it so every importer keeps its path.
 *
 * The client keeps no list of events (Q-149): the picker, the slot strip and their tooltips read the server's catalogue
 * (`GET /api/admin/webhooks/events`), so an event the server adds reaches the page without a client change.
 */

/** Every event id the server's catalogue holds; `a-webhook-event-the-client-offers-is-one-the-server-accepts.test.js` holds it equal. */
export type WebhookEventType =
  | 'fact.created' | 'fact.updated' | 'fact.deleted'
  | 'entity.created' | 'entity.updated' | 'entity.deleted' | 'entity.merged'
  | 'edge.created' | 'edge.updated' | 'edge.deleted'
  | 'chrono.created' | 'chrono.updated' | 'chrono.deleted'
  | 'file.created' | 'file.updated' | 'file.deleted'
  | 'bulk.write'
  | 'link_violation.created'
  | 'duplicate.detected' | 'change_note.received'
  | 'sync.cycle.failed' | 'sync.cycle.partial' | 'sync.cycle.completed' | 'sync.file_conflict.created'
  | 'network.member.joined' | 'network.member.left' | 'network.member.ejected'
  | 'vote.round.opened' | 'vote.round.concluded'
  | 'test.ping';

/** One row of the server's event catalogue. The page shows an event by `webhooks.eventName.<id>` and `webhooks.eventDesc.<id>`. */
export interface WebhookCatalogueEvent {
  id: string;
  group: string;
  displayName: string;
  description: string;
  /** `needs_attention` (someone should look) or `for_the_record`. */
  kind: string;
  scope: string;
}

/** `GET /api/admin/webhooks/events`: the groups in reading order and every event. */
export interface WebhookCatalogue {
  groups: { id: string; label: string }[];
  events: WebhookCatalogueEvent[];
}

/** One event's attempts to one subscription in the last day (`sent`, `failed`), and its latest attempt still retained, which may be older. */
export interface WebhookEventStats {
  event: string;
  sent: number;
  failed: number;
  lastAt: string;
  lastStatus: number;
  lastSuccess: boolean;
}

/** One subscription's figures: every event it has an attempt of still retained, and its latest attempt (absent when it has none). */
export interface WebhookStats {
  id: string;
  lastAt?: string;
  lastStatus?: number;
  lastSuccess?: boolean;
  events: WebhookEventStats[];
}

/** A webhook subscription as returned by the API — the shared HMAC secret is never included. */
export interface WebhookSubscription {
  id: string;
  url: string;
  /** Space ID filter; empty = all spaces. Governs only events about a space. */
  spaces: string[];
  /** Network ID filter (Q-148); empty = all networks. Governs only events about a network. Absent from a server older than Q-148. */
  networks?: string[];
  /** Event type filter; empty = all events. */
  events: WebhookEventType[];
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
  status: 'active' | 'failing' | 'disabled';
  consecutiveFailures: number;
  /** A failing subscription's next probe (ISO 8601 UTC); absent otherwise, and on one failing since before probing existed (probed at once). */
  nextProbeAt?: string;
  /** Probes of this failing subscription so far; the wait between them doubles from 1 min to at most 1 h. */
  probeAttempts?: number;
}

/** Create/update payload. `secret` is write-only; omit on update to keep the existing one. */
export interface WebhookUpsert {
  url?: string;
  secret?: string;
  spaces?: string[];
  networks?: string[];
  events?: WebhookEventType[];
  enabled?: boolean;
}

export interface WebhookDelivery {
  id: string;
  webhookId: string;
  event: WebhookEventType;
  /** The space a record event is about; absent on a network event (Q-147), which names `networkId` instead. */
  spaceId?: string;
  /** The network a network event is about (Q-147). */
  networkId?: string;
  timestamp: string;
  responseStatus: number;
  latencyMs: number;
  success: boolean;
  error?: string;
}
