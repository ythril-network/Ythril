import type { NetworkMember, SyncDeclinedSpace } from '../../core/api.types';

/**
 * The spaces a member declined, as the network pages say them: one sentence per reason, for the sync history and the member row (Q-1123).
 *
 * The server names a reason only when the member does not carry the space (`not-carried`) or its operator has not accepted it yet (`waiting`). A
 * decline with no reason is a space the member LEFT: its own choice, and nothing for an operator to act on. A reason this client does not know, the
 * server's `unknown` included, gets the plain sentence that the member declined the space, never the word itself.
 */

/** One declined space of one member, as the transloco key of its sentence and that sentence's parameters. */
export interface DeclinedLine { key: string; params: { space: string; member: string } }

const SENTENCES: Readonly<Record<string, string>> = {
  'not-carried': 'networks.declined.notCarried',
  'waiting': 'networks.declined.waiting',
};

const PILLS: Readonly<Record<string, string>> = {
  'not-carried': 'networks.member.declined.notCarried',
  'waiting': 'networks.member.declined.waiting',
};

/** One line per declined space and member of a cycle; a member not in `labels` is named by its instance id. */
export function declinedLines(declined: readonly SyncDeclinedSpace[] | undefined, labels: Readonly<Record<string, string>>): DeclinedLine[] {
  return (declined ?? []).flatMap(d => d.members.map(id => {
    const reason = d.reasons?.[id];
    return { key: reason ? SENTENCES[reason] ?? 'networks.declined.unknown' : 'networks.declined.left', params: { space: d.spaceId, member: labels[id] ?? id } };
  }));
}

/** The member row's pills: the spaces that never reach this member. A space it left has no reason and no pill. */
export function declinedPills(member: NetworkMember): { key: string; space: string }[] {
  return (member.declinedSpaces ?? []).flatMap(space => {
    const reason = member.declineReasons?.[space]?.reason;
    return reason ? [{ key: PILLS[reason] ?? 'networks.member.declined.unknown', space }] : [];
  });
}
