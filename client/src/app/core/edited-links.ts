/** The ids an entity field holds as one comma-separated text. */
export const idsOf = (field: string): string[] => field.split(',').map(s => s.trim()).filter(Boolean);

/**
 * A link list a save has to send, or undefined when it was not edited (Q-1065).
 *
 * The server reads a list it is sent as the WHOLE list and an absent one as "leave it alone". So an emptied list is sent, and an
 * unedited one is not: the record may be open without its links having been read, and an empty list would detach every one of
 * them. The answer to a save carries no links either, so a caller keeps the ones it opened with or sent on the saved record.
 */
export function editedIds(now: readonly string[], opened: readonly string[] | undefined): string[] | undefined {
  const was = opened ?? [];
  return now.length === was.length && now.every((id, i) => id === was[i]) ? undefined : [...now];
}
