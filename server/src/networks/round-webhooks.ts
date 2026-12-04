/**
 * The webhooks a vote round raises (Q-147): `vote.round.opened` when this instance opens or adopts one, `vote.round.concluded` when it
 * records how one ended. Called from the two places that own those steps (`round-local-state.ts`, every `pendingRounds.push`, and
 * `round-outcomes.ts`, which records each round once), so a new site that opens or records a round cannot skip the event.
 *
 * ## What the entry carries
 *
 * The round's id, type, subject and dates, never its casts, its proposed schema or a credential (a join round's invite-key hash). A
 * subject label and a round id came from a peer's round, so each is cut to a length here. Both are queued and never awaited, and a throw
 * while building one is dropped and counted by the dispatcher, never thrown into the vote code.
 */
import type { NetworkConfig, VoteRound } from '../config/types.js';
import { emitNetworkWebhookEvent } from '../webhooks/dispatcher.js';
import { eventText } from '../webhooks/event-text.js';

/** `v` cut by the one cut every event's peer text goes through, or `undefined` when nothing is left. */
const text = (v: unknown): string | undefined => eventText(v) || undefined;

/** Who or what a round is about, with only the fields the round has. */
function subjectOf(round: VoteRound): Record<string, string> {
  const s: Record<string, string> = {};
  const id = text(round.subjectInstanceId), label = text(round.subjectLabel), space = text(round.spaceId);
  if (id) s['instanceId'] = id;
  if (label) s['label'] = label;
  if (space) s['spaceId'] = space;
  return s;
}

const roundEntry = (round: VoteRound): Record<string, unknown> => ({
  roundId: text(round.roundId) ?? '',
  type: round.type,
  subject: subjectOf(round),
  openedAt: text(round.openedAt) ?? '',
  deadline: text(round.deadline) ?? '',
  proposedHere: round.proposedHere === true,
});

/** A round was opened here or adopted from a peer: `proposedHere` tells them apart. */
export function announceRoundOpened(net: Pick<NetworkConfig, 'id' | 'label'>, round: VoteRound): void {
  emitNetworkWebhookEvent({ event: 'vote.round.opened', network: { id: net.id, label: net.label }, entry: () => roundEntry(round) });
}

/** A round's outcome was recorded here, once: `outcome` and `concludedAt` as the record holds them. */
export function announceRoundConcluded(net: Pick<NetworkConfig, 'id' | 'label'>, round: VoteRound, recorded: { outcome: string; concludedAt?: string }): void {
  emitNetworkWebhookEvent({
    event: 'vote.round.concluded',
    network: { id: net.id, label: net.label },
    entry: () => ({ ...roundEntry(round), outcome: recorded.outcome, concludedAt: recorded.concludedAt ?? '' }),
  });
}
