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
import { eventText } from '../webhooks/event-text.js';
import type { WebhookEventType } from '../webhooks/types.js';

// The shapes of `cycle-outcome.ts` and `history.ts` this module reads, written here rather than imported: those modules sit in the
// engine's import cycle, and importing them would draw this one into it. The engine hands in its own values, `REASONS` included.
type VerdictWord = 'success' | 'partial' | 'refused' | 'failed' | 'interrupted';
interface CycleMember { instanceId: string; label: string; outcome: string; reason: string }
interface SpaceMembers { spaceId: string; members: readonly string[] }

/**
 * The event a verdict raises: success -> completed, partial -> partial, failed and refused -> failed (the status in the entry tells
 * them apart), interrupted -> none, since a shutdown is not a sync result.
 */
export function cycleWebhookEvent(outcome: VerdictWord): WebhookEventType | null {
  switch (outcome) {
    case 'success': return 'sync.cycle.completed';
    case 'partial': return 'sync.cycle.partial';
    case 'failed':
    case 'refused': return 'sync.cycle.failed';
    case 'interrupted': return null;
  }
}

/**
 * A member's reason as the entry carries it: our sentence when the turn recorded one, else the sentence for its outcome, else the one for
 * `failed`. `reasons` is the closed list of `cycle-outcome.ts`, handed in by the engine.
 */
function fixedReason(m: Pick<CycleMember, 'outcome' | 'reason'>, reasons: Readonly<Record<string, string>>): string {
  if (Object.values(reasons).includes(m.reason)) return m.reason;
  return reasons[m.outcome] ?? reasons['failed'] ?? '';
}

export interface FinishedCycle {
  network: { id: string; label: string };
  verdict: VerdictWord;
  /** The word the history row records (`cycleStatusOf`). */
  status: string;
  triggeredAt: string;
  /** When the cycle ended: the one moment the engine writes into the history row, so the event and the row agree. */
  completedAt: string;
  pulled: object;
  pushed: object;
  members: readonly CycleMember[];
  errorCount: number;
  held?: readonly SpaceMembers[];
  declined?: readonly SpaceMembers[];
}

/** Raise the cycle's event, if its verdict has one, each member's reason one of `reasons`. Never throws and never waits. */
export function announceCycle(c: FinishedCycle, reasons: Readonly<Record<string, string>>): void {
  const event = cycleWebhookEvent(c.verdict);
  if (!event) return;
  emitNetworkWebhookEvent({
    event,
    network: c.network,
    entry: () => ({
      status: c.status,
      triggeredAt: c.triggeredAt,
      completedAt: c.completedAt,
      pulled: c.pulled,
      pushed: c.pushed,
      members: c.members.map(m => ({ instanceId: eventText(m.instanceId), label: eventText(m.label), outcome: m.outcome, reason: fixedReason(m, reasons) })),
      errorCount: c.errorCount,
      ...(c.held && c.held.length > 0 ? { held: c.held.map(h => ({ spaceId: h.spaceId, members: [...h.members] })) } : {}),
      ...(c.declined && c.declined.length > 0 ? { declined: c.declined.map(d => ({ spaceId: d.spaceId, members: [...d.members] })) } : {}),
    }),
  });
}
