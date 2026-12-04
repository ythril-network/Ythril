/**
 * The webhook a finished sync cycle raises (Q-147): which event its verdict is, and the entry it carries.
 *
 * ## What it prevents
 *
 * A cycle's outcome reached the history row and the cycle metric only, so an operator could not alert on a network that stopped syncing.
 * The engine hands the cycle's own figures here once the history row is written; the event goes onto the dispatcher's queue and the cycle
 * never waits on its delivery, nor on a throw while building it (`emitNetworkWebhookEvent` swallows and counts one).
 *
 * ## What the entry never carries
 *
 * A peer's text or a raw error string: each member's `reason` is one of our fixed sentences (`REASONS`), whatever the member's turn
 * threw. The history row keeps the cycle's error lines for the operator's own pages.
 */
import { emitNetworkWebhookEvent } from '../webhooks/dispatcher.js';
import type { WebhookEventType } from '../webhooks/types.js';
import { REASONS, type MemberResult, type SyncVerdict } from './cycle-outcome.js';
import type { SyncDeclinedSpace, SyncHeldSpace } from './history.js';

/**
 * The event a verdict raises: success -> completed, partial -> partial, failed and refused -> failed (the status in the entry tells
 * them apart), interrupted -> none, since a shutdown is not a sync result.
 */
export function cycleWebhookEvent(outcome: SyncVerdict['outcome']): WebhookEventType | null {
  switch (outcome) {
    case 'success': return 'sync.cycle.completed';
    case 'partial': return 'sync.cycle.partial';
    case 'failed':
    case 'refused': return 'sync.cycle.failed';
    case 'interrupted': return null;
  }
}

const OUR_SENTENCES: ReadonlySet<string> = new Set(Object.values(REASONS));

/** A member's reason as the entry carries it: our sentence when the turn recorded one, else the sentence for its outcome. */
function fixedReason(m: Pick<MemberResult, 'outcome' | 'reason'>): string {
  if (OUR_SENTENCES.has(m.reason)) return m.reason;
  return (REASONS as Record<string, string>)[m.outcome] ?? REASONS.failed;
}

export interface FinishedCycle {
  network: { id: string; label: string };
  verdict: SyncVerdict['outcome'];
  /** The word the history row records (`cycleStatusOf`). */
  status: string;
  triggeredAt: string;
  /** When the cycle's row was written; stamped here when absent (the moment the engine hands the cycle over, after that write). */
  completedAt?: string;
  pulled: object;
  pushed: object;
  members: readonly MemberResult[];
  errorCount: number;
  held?: readonly SyncHeldSpace[];
  declined?: readonly SyncDeclinedSpace[];
}

/** Raise the cycle's event, if its verdict has one. Never throws and never waits. */
export function announceCycle(c: FinishedCycle): void {
  const event = cycleWebhookEvent(c.verdict);
  if (!event) return;
  const completedAt = c.completedAt ?? new Date().toISOString();
  emitNetworkWebhookEvent({
    event,
    network: c.network,
    entry: () => ({
      status: c.status,
      triggeredAt: c.triggeredAt,
      completedAt,
      pulled: c.pulled,
      pushed: c.pushed,
      members: c.members.map(m => ({ instanceId: m.instanceId, label: m.label, outcome: m.outcome, reason: fixedReason(m) })),
      errorCount: c.errorCount,
      ...(c.held && c.held.length > 0 ? { held: c.held.map(h => ({ spaceId: h.spaceId, members: [...h.members] })) } : {}),
      ...(c.declined && c.declined.length > 0 ? { declined: c.declined.map(d => ({ spaceId: d.spaceId, members: [...d.members] })) } : {}),
    }),
  });
}
