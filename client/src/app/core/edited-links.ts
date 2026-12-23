import type { WireRow } from './refusal-text';

/** The ids an entity field holds as one comma-separated text. */
export const idsOf = (field: string): string[] => field.split(',').map(s => s.trim()).filter(Boolean);

/**
 * A link list a save has to send, or undefined when it was not edited (Q-1065).
 *
 * The server reads a list it is sent as the WHOLE list and an absent one as "leave it alone". So an emptied list is sent, and an
 * unedited one is not: the record may be open without its links having been read, and an empty list would detach every one of
 * them. The answer to a save carries no links either, so a caller keeps the ones it opened with or sent on the saved record.
 *
 * `unanswered`: an earlier save sent this list and no answer came. It may be stored or not, so what was opened says nothing about
 * it any more, and the list is sent whatever it holds.
 */
export function editedIds(now: readonly string[], opened: readonly string[] | undefined, unanswered = false): string[] | undefined {
  const was = opened ?? [];
  return !unanswered && now.length === was.length && now.every((id, i) => id === was[i]) ? undefined : [...now];
}

/** The entities a save's warnings say it did not link, because each was deleted while the record was written. */
export function takenBack(warnings: readonly WireRow[]): ReadonlySet<unknown> {
  return new Set(warnings.filter(w => w.code === 'link_target_removed').map(w => w.params?.['entityId'] ?? w.value));
}
