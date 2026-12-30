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
 *
 * ## When a partial cycle says nothing
 *
 * A space a member does not carry makes every cycle partial until its operator accepts or dismisses the space (Q-1123). Raised every cycle, that
 * would page an operator for ever about one fact, so a partial whose only shortfall is the same declined spaces as the network's cycle before it
 * raises no event ({@link repeatsDeclines}). A space newly held beside them is news and raises it, and so is a
 * member still catching up: its outcome reads `not-carried` either way, so the cycle says it apart. A space at its storage limit is the same kind of
 * fact (Q-982): it is among the held ones for as long as something waits. A restart forgets the comparison and raises the event once more.
 */
import { emitNetworkWebhookEvent } from '../webhooks/dispatcher.js';
import { eventText } from '../webhooks/event-text.js';
import type { WebhookEventType } from '../webhooks/types.js';

// The shapes of `cycle-outcome.ts` and `history.ts` this module reads, written here rather than imported: those modules sit in the
// engine's import cycle, and importing them would draw this one into it. The engine hands in its own values, `REASONS` included.
type VerdictWord = 'success' | 'partial' | 'refused' | 'failed' | 'interrupted';
interface CycleMember { instanceId: string; label: string; outcome: string; reason: string }
interface SpaceMembers { spaceId: string; members: readonly string[] }
interface DeclinedMembers extends SpaceMembers { reasons?: Readonly<Record<string, string>> }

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
  /** A transfer with some member stopped at the cycle's page cap. */
  catchingUp: boolean;
  held?: readonly SpaceMembers[];
  declined?: readonly DeclinedMembers[];
}

/** Per network, the declined and held spaces of its last cycle, when no member of it fell short otherwise. One short string per network. */
const lastDeclines = new Map<string, string>();

/**
 * Did this cycle fall short only by the same declined spaces, for the same reasons, beside the same held ones, as the network's cycle before it?
 * Remembers this one, also when a member is still catching up: such a cycle never repeats, but the one after its end does.
 */
function repeatsDeclines(c: FinishedCycle): boolean {
  const onlyDeclines = c.verdict === 'partial' && c.members.every(m => ['success', 'not-carried', 'held-for-room', 'catching-up'].includes(m.outcome));
  if (!onlyDeclines) { lastDeclines.delete(c.network.id); return false; }
  const declined = (c.declined ?? []).flatMap(d => d.members.map(m => [d.spaceId, m, d.reasons?.[m] ?? ''].join(' '))).sort();
  const held = (c.held ?? []).flatMap(h => h.members.map(m => [h.spaceId, m].join(' '))).sort();
  const missing = JSON.stringify([declined, held]);
  const repeated = !c.catchingUp && lastDeclines.get(c.network.id) === missing;
  lastDeclines.set(c.network.id, missing);
  return repeated;
}

/** Each held space once, with every member it is held with: the event names no reason, so two entries of one space would read as a repetition. */
function heldOnce(held: readonly SpaceMembers[]): { spaceId: string; members: string[] }[] {
  const members = new Map<string, Set<string>>();
  for (const h of held) members.set(h.spaceId, new Set([...(members.get(h.spaceId) ?? []), ...h.members]));
  return [...members].map(([spaceId, of]) => ({ spaceId, members: [...of] }));
}

/** Raise the cycle's event, if its verdict has one and it says something new, each member's reason one of `reasons`. Never throws and never waits. */
export function announceCycle(c: FinishedCycle, reasons: Readonly<Record<string, string>>): void {
  const event = cycleWebhookEvent(c.verdict);
  if (repeatsDeclines(c) || !event) return;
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
      ...(c.held && c.held.length > 0 ? { held: heldOnce(c.held) } : {}),
      ...(c.declined && c.declined.length > 0 ? { declined: c.declined.map(d => ({ spaceId: d.spaceId, members: [...d.members], ...(d.reasons ? { reasons: { ...d.reasons } } : {}) })) } : {}),
    }),
  });
}
