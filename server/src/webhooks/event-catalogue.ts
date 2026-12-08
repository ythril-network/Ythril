/**
 * The webhook event catalogue: every event this server can send, with what a receiver and a reader need to know about it. The ONE list
 * (Q-147): the dispatcher builds each payload's `group`, `displayName`, `description` and `kind` from it, the subscription bodies accept
 * exactly its ids (`ALL_WEBHOOK_EVENTS` in `types.ts`), `GET /api/admin/webhooks/events` serves it, and the integration guide's event
 * table is held to it by `a-webhook-event-comes-from-the-one-catalogue.test.js`.
 *
 * ## What it prevents
 *
 * The event set was kept by hand on the server, again in the client and a third time in the guide, so an event could be added to one and
 * not the others: the 5.0 rename of `memory.*` to `fact.*` left the page offering events the server refused for four minor releases. And
 * no event said whether it needs someone's attention, so every receiver kept its own table to tell an alert from a record.
 *
 * ## The fields
 *
 * - `group`: `crud` (a record of a space was written), `data_quality` (a space's data needs a look), `networks` (sync, members, votes and
 *   what a network carries), `testing` (the test button and the probe).
 * - `kind`: `needs_attention` (someone should look) or `for_the_record` (nothing to do).
 * - `scope`: what the event is about, and so which filter of a subscription can govern it: `space`, `network`, `both` (a space as one
 *   network carries it) or `direct` (sent to one subscription by an admin's test or a probe, whatever its filters).
 * - `displayName` and `description` are the English words; a payload carries them so a receiver can show them without a table.
 */

export type WebhookEventGroup = 'crud' | 'data_quality' | 'networks' | 'testing';
export type WebhookEventKind = 'needs_attention' | 'for_the_record';
export type WebhookEventScope = 'space' | 'network' | 'both' | 'direct';

export interface WebhookEventRow {
  readonly id: string;
  readonly group: WebhookEventGroup;
  readonly displayName: string;
  readonly description: string;
  readonly kind: WebhookEventKind;
  readonly scope: WebhookEventScope;
}

/** The groups in the order a reader meets them, with their English labels. */
export const WEBHOOK_EVENT_GROUPS: readonly { readonly id: WebhookEventGroup; readonly label: string }[] = [
  { id: 'crud', label: 'CRUD' },
  { id: 'data_quality', label: 'Data quality' },
  { id: 'networks', label: 'Networks' },
  { id: 'testing', label: 'Testing' },
];

/** A row of the CRUD group: a record of a space was written, nothing to do. Generic in `id` so the id stays a literal of {@link WebhookEventId}. */
const crud = <I extends string>(id: I, displayName: string, description: string) =>
  ({ id, group: 'crud', displayName, description, kind: 'for_the_record', scope: 'space' }) as const;

export const WEBHOOK_EVENT_CATALOGUE = [
  crud('fact.created', 'Fact created', 'A new fact was stored.'),
  crud('fact.updated', 'Fact updated', 'An existing fact was updated.'),
  crud('fact.deleted', 'Fact deleted', 'A fact was deleted.'),
  crud('entity.created', 'Entity created', 'A new entity was created.'),
  crud('entity.updated', 'Entity updated', 'An existing entity was updated.'),
  crud('entity.deleted', 'Entity deleted', 'An entity was deleted.'),
  crud('entity.merged', 'Entities merged', 'Two entities were merged; the survivor keeps its id.'),
  crud('edge.created', 'Edge created', 'A new edge was created.'),
  crud('edge.updated', 'Edge updated', 'An existing edge was updated.'),
  crud('edge.deleted', 'Edge deleted', 'An edge was deleted.'),
  crud('chrono.created', 'Chrono entry created', 'A new chrono entry was created.'),
  crud('chrono.updated', 'Chrono entry updated', 'A chrono entry was updated.'),
  crud('chrono.deleted', 'Chrono entry deleted', 'A chrono entry was deleted.'),
  crud('file.created', 'File written', 'A file was written by a person or a token on this instance.'),
  crud('file.updated', 'File moved', 'A file was moved or renamed.'),
  crud('file.deleted', 'File deleted', 'A file was deleted.'),
  crud('bulk.write', 'Bulk write', 'A bulk write, an RDF import or a SPARQL Update landed records.'),
  { id: 'link_violation.created', group: 'data_quality', displayName: 'Link violation', description: 'A strict-linkage reference violation was recorded.', kind: 'needs_attention', scope: 'space' },
  { id: 'duplicate.detected', group: 'data_quality', displayName: 'Duplicate detected', description: 'The duplicate scanner found a near-duplicate pair under a notify rule.', kind: 'needs_attention', scope: 'space' },
  { id: 'change_note.received', group: 'networks', displayName: 'Change note received', description: 'A change note arrived from the instance above this one in a network.', kind: 'for_the_record', scope: 'both' },
  { id: 'sync.cycle.failed', group: 'networks', displayName: 'Sync failed', description: 'A sync cycle of a network ended with no member synced.', kind: 'needs_attention', scope: 'network' },
  { id: 'sync.cycle.partial', group: 'networks', displayName: 'Sync partial', description: 'A sync cycle of a network ended with some members not fully synced.', kind: 'needs_attention', scope: 'network' },
  { id: 'sync.cycle.completed', group: 'networks', displayName: 'Sync completed', description: 'A sync cycle of a network ended with every member synced.', kind: 'for_the_record', scope: 'network' },
  { id: 'sync.file_conflict.created', group: 'networks', displayName: 'File conflict', description: 'A peer\'s copy of a file differed from this instance\'s and was saved as a conflict copy.', kind: 'needs_attention', scope: 'both' },
  { id: 'network.member.joined', group: 'networks', displayName: 'Member joined', description: 'A member joined a network.', kind: 'for_the_record', scope: 'network' },
  { id: 'network.member.left', group: 'networks', displayName: 'Member left', description: 'A member left a network of its own accord.', kind: 'for_the_record', scope: 'network' },
  { id: 'network.member.ejected', group: 'networks', displayName: 'Member ejected', description: 'A member was removed from a network by an admin or a vote.', kind: 'needs_attention', scope: 'network' },
  { id: 'vote.round.opened', group: 'networks', displayName: 'Vote opened', description: 'A vote round opened on a network.', kind: 'needs_attention', scope: 'network' },
  { id: 'vote.round.concluded', group: 'networks', displayName: 'Vote concluded', description: 'A vote round on a network concluded.', kind: 'for_the_record', scope: 'network' },
  { id: 'test.ping', group: 'testing', displayName: 'Test ping', description: 'A test event sent by an admin, or the probe of a failing subscription.', kind: 'for_the_record', scope: 'direct' },
] as const satisfies readonly WebhookEventRow[];

/** Every event id the catalogue holds. */
export type WebhookEventId = typeof WEBHOOK_EVENT_CATALOGUE[number]['id'];

const BY_ID: ReadonlyMap<string, WebhookEventRow> = new Map(WEBHOOK_EVENT_CATALOGUE.map(r => [r.id, r]));

/** An event id the catalogue does not hold: a sender's slip, refused rather than sent without its catalogue fields. */
export class UnknownWebhookEventError extends Error {
  constructor(readonly eventId: string) {
    super(`webhook event '${eventId.slice(0, 80)}' is not in the event catalogue`);
    this.name = 'UnknownWebhookEventError';
  }
}

/**
 * Is `id` an event that is about networks (scope `network` or `both`)? Such an event carries its networks even when they come out empty (a
 * file conflict whose peer is in no carrying network), and a subscription limited to networks must refuse it then; an id the catalogue does
 * not hold is about none. The one answer both the first delivery and a retry read, so neither lets a network-limited subscription through.
 */
export function isAboutNetworks(id: string): boolean {
  const scope = BY_ID.get(id)?.scope;
  return scope === 'network' || scope === 'both';
}

/** The catalogue's row for `id`. Throws {@link UnknownWebhookEventError} for an id it does not hold; never answers an empty row. */
export function catalogueRow(id: string): WebhookEventRow {
  const row = BY_ID.get(id);
  if (!row) throw new UnknownWebhookEventError(id);
  return row;
}
