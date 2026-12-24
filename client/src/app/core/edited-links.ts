import type { WireRow } from './refusal-text';

/** The ids an entity field holds as one comma-separated text. */
export const idsOf = (field: string): string[] => field.split(',').map(s => s.trim()).filter(Boolean);

/**
 * The fields of an edit form a save has to send: those that differ from what the form was filled with (Q-1065).
 *
 * The server reads an absent field as "leave it alone" and a list as the WHOLE list. So a field nobody edited is not sent: it may be
 * older than what is stored by now, and an unedited list may never have been read, so sending it empty would detach every link. An
 * emptied one is sent. The answer to a save carries no links, so a caller keeps the ones it opened with or sent on the saved record.
 *
 * `unanswered`: fields an earlier save sent and no answer came for. They may be stored or not, so what the form was filled with says
 * nothing about them any more, and they are sent whatever they hold, except an empty list nobody has read.
 */
export function editedFields<T extends object>(now: T, opened: Partial<T>, unanswered: ReadonlySet<keyof T>): Partial<T> {
  const goes = (key: keyof T): boolean => {
    const value = now[key], was = opened[key];
    if (was === undefined && Array.isArray(value) && value.length === 0) return false;
    return unanswered.has(key) || JSON.stringify(value) !== JSON.stringify(was);
  };
  return Object.fromEntries(Object.entries(now).filter(([key]) => goes(key as keyof T))) as Partial<T>;
}

/** The entities a save's warnings say it did not link, because each was deleted while the record was written. */
export function takenBack(warnings: readonly WireRow[]): ReadonlySet<unknown> {
  return new Set(warnings.filter(w => w.code === 'link_target_removed').map(w => w.params?.['entityId'] ?? w.value));
}
