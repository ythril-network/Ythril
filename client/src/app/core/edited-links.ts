import { defer, map, of, type Observable } from 'rxjs';
import type { WireRow } from './refusal-text';

/** The ids an entity field holds as one comma-separated text. */
export const idsOf = (field: string): string[] => field.split(',').map(s => s.trim()).filter(Boolean);

/**
 * The fields saves sent and no answer came for (the server may hold them or not), each with the links those saves added or took off.
 * A field that is no link list has an empty set.
 *
 * It belongs to ONE opening of a form, whose reader still sees what they sent. A form opened again, or put back by Cancel, shows an older
 * record: sending a field again from there would undo what the save stored, and what others linked since.
 */
export type Unanswered<Key> = Map<Key, Set<string>>;

/**
 * The fields of an edit form a save has to send: those that differ from what the form was filled with (Q-1065).
 *
 * The server reads an absent field as "leave it alone" and a list as the WHOLE list. So a field nobody edited is not sent: it may be
 * older than what is stored by now, and an unedited list may never have been read, so sending it empty would detach every link. An
 * emptied one is sent.
 *
 * `unanswered`: what the form was filled with says nothing about these fields any more, so they are sent whatever they hold, except an
 * empty list nobody has read.
 */
export function editedFields<T extends object>(now: T, opened: Partial<T>, unanswered: Pick<ReadonlyMap<keyof T, unknown>, 'has'>): Partial<T> {
  const goes = (key: keyof T): boolean => {
    const value = now[key], was = opened[key];
    if (was === undefined && Array.isArray(value) && value.length === 0) return false;
    return unanswered.has(key) || JSON.stringify(value) !== JSON.stringify(was);
  };
  return Object.fromEntries(Object.entries(now).filter(([key]) => goes(key as keyof T))) as Partial<T>;
}

/** Note what a save is about to send, until its answer clears it. */
export function noteUnanswered<T extends object>(unanswered: Unanswered<keyof T>, sent: Partial<T>, opened: Partial<T>): void {
  for (const field of Object.keys(sent) as (keyof T)[]) {
    const changed = unanswered.get(field) ?? new Set<string>();
    const now = sent[field], was = opened[field] ?? [];
    if (Array.isArray(now) && Array.isArray(was)) {
      for (const id of now as string[]) if (!(was as string[]).includes(id)) changed.add(id);
      for (const id of was as string[]) if (!now.includes(id)) changed.add(id);
    }
    unanswered.set(field, changed);
  }
}

/**
 * The list a save sends: the stored one with the reader's own changes made to it (Q-1065).
 *
 * The form may be older than the record: links were added or detached meanwhile by a job, another person or an earlier save. What the
 * form held when it `opened` tells the reader's change from the others': a link in both was left alone, so the stored list decides it.
 * `touched` are the links saves without an answer changed; for those the form decides, because `opened` may no longer be what is stored.
 */
export function mergedLinks(now: readonly string[], opened: readonly string[] | undefined, stored: readonly string[], touched: ReadonlySet<string> = new Set()): string[] {
  const inForm = new Set(now), inStore = new Set(stored), leftAlone = (id: string): boolean => !!opened?.includes(id) && !touched.has(id);
  const known = (id: string): boolean => !!opened?.includes(id) || touched.has(id);
  return [...[...inStore].filter(id => inForm.has(id) || !known(id)), ...[...inForm].filter(id => !inStore.has(id) && !leftAlone(id))];
}

type Lists<Name extends string> = { [K in Name]?: string[] };

/**
 * The link lists of one save: those it sends, and what every list of the record holds once it is stored (none when no list was edited:
 * nothing was read then, so whoever shows the record keeps the lists it has).
 *
 * An edited list is merged into the one `read` finds at that moment, in the same request chain as the save, so what the reader wanted is
 * fixed when Save is pressed and leaving the form changes nothing about it. Each subscriber reads anew, for a save that is sent twice.
 * A read that fails is a save that failed.
 */
export function linksToSave<Name extends string>(
  names: readonly Name[], edited: Lists<Name>, opened: Lists<Name>, unanswered: Pick<ReadonlyMap<Name, ReadonlySet<string>>, 'get'>, read: () => Observable<Lists<Name> | null | undefined>,
): Observable<{ sent: Lists<Name>; held: Lists<Name> }> {
  if (names.every(name => edited[name] === undefined)) return of({ sent: {}, held: {} });
  // Copied: another record's answer may clear it while the read is under way.
  const touched = new Map(names.map(name => [name, new Set(unanswered.get(name))]));
  return defer(read).pipe(map(stored => {
    const sent: Lists<Name> = {}, held: Lists<Name> = {};
    for (const name of names) {
      const now = edited[name];
      held[name] = stored?.[name] ?? [];
      if (now) held[name] = sent[name] = mergedLinks(now, opened[name], stored?.[name] ?? [], touched.get(name));
    }
    return { sent, held };
  }));
}

/** The entities a save's warnings say it did not link, because each was deleted while the record was written. */
export function takenBack(warnings: readonly WireRow[]): ReadonlySet<unknown> {
  return new Set(warnings.filter(w => w.code === 'link_target_removed').map(w => w.params?.['entityId'] ?? w.value));
}
